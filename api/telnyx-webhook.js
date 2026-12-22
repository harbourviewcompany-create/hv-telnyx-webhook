// Simple auto-reply webhook for Telnyx on Vercel
import crypto from "node:crypto";

// Verify Telnyx's Ed25519 signature over `timestamp|rawBody`. Fails closed.
function isFromTelnyx(req, raw) {
  const publicKey = process.env.TELNYX_PUBLIC_KEY;
  const signature = req.headers["telnyx-signature-ed25519"];
  const timestamp = req.headers["telnyx-timestamp"];
  if (!publicKey || !signature || !timestamp) return false;
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300)) return false;
  try {
    const key = crypto.createPublicKey({
      key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(publicKey, "base64")]),
      format: "der",
      type: "spki",
    });
    const signed = Buffer.concat([Buffer.from(`${timestamp}|`), raw]);
    return crypto.verify(null, signed, key, Buffer.from(signature, "base64"));
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).send("POST only");

  // Read the raw bytes before anything touches req.body: the signature covers them exactly.
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100_000) return res.status(413).send("Too large");
    chunks.push(Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks);
  if (!isFromTelnyx(req, raw)) return res.status(401).send("Invalid signature");

  let body;
  try {
    body = JSON.parse(raw.toString("utf8"));
  } catch {
    return res.status(400).send("Invalid JSON");
  }
  const event = body?.data?.event_type;

  try {
    if (event === "message.received") {
      const p = body.data.payload;
      const fromNumber = p?.from?.phone_number;      // who texted you
      const textIn     = p?.text ?? "";              // their message

      // Build send-body; include messaging_profile_id if you add it as an env (optional)
      const sendBody = {
        from: process.env.TELNYX_FROM_NUMBER,        // your Telnyx number (E.164, e.g. +1613...)
        to: fromNumber,
        text: `Thanks! We got your message: "${textIn}". We'll follow up shortly. —SednaMetrix`
      };
      if (process.env.TELNYX_MESSAGING_PROFILE_ID) {
        sendBody.messaging_profile_id = process.env.TELNYX_MESSAGING_PROFILE_ID;
      }

      // Send SMS via Telnyx Messages API
      const r = await fetch("https://api.telnyx.com/v2/messages", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${process.env.TELNYX_API_KEY}`
        },
        body: JSON.stringify(sendBody)
      });

      console.log("Auto-reply status:", r.status);
      if (!r.ok) console.error("Auto-reply error:", await r.text());
    }

    // Always ACK quickly so Telnyx doesn't retry
    return res.status(200).json({ ok: true });
  } catch (err) {
    console.error("Webhook error:", err);
    // Still return 200 so Telnyx doesn't hammer you
    return res.status(200).json({ ok: true });
  }
}
