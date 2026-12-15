const { Router } = require('express');
const crypto = require('crypto');
const playerLinks = require('../../store/repository');
const { handlers } = require('../../webhooks/handlers');

const router = Router();

/**
 * POST /webhook
 *
 * Receives FastSpring webhook events. Configure this URL in the FastSpring App
 * (Developer Tools > Webhooks) and subscribe it to the event types listed in
 * src/webhooks/handlers.js. Event types with no handler are logged and ignored.
 * HMAC secret: set FS_WEBHOOK_SECRET in your .env to match the dashboard value.
 */
router.post('/', (req, res) => {
  // Verify the HMAC signature before touching the payload.
  // FastSpring signs the raw request body with HMAC-SHA256 and sends it
  // as the X-FS-Signature header (Base64-encoded).
  const signature = req.headers['x-fs-signature'];

  if (!verifySignature(req.rawBody, signature)) {
    console.warn('[Webhook] Signature verification failed — possible spoofed request.');
    return res.status(401).json({ error: 'Invalid signature' });
  }

  // Respond 200 immediately. FastSpring retries on non-2xx responses,
  // so we acknowledge first and process asynchronously.
  res.status(200).json({ received: true });

  const events = req.body.events || [];
  for (const event of events) {
    processEvent(event).catch((err) =>
      console.error(`[Webhook] Error processing event ${event.id}:`, err.message)
    );
  }
});

function verifySignature(rawBody, signature) {
  if (!rawBody || !signature) return false;

  const hmac = crypto.createHmac('sha256', process.env.FS_WEBHOOK_SECRET);
  hmac.update(rawBody);
  const computed = hmac.digest('base64');

  try {
    // timingSafeEqual prevents timing-based attacks.
    return crypto.timingSafeEqual(Buffer.from(computed), Buffer.from(signature));
  } catch {
    return false;
  }
}

/**
 * Dispatch a single FastSpring event.
 *
 * Idempotency: FastSpring may deliver the same event more than once (network
 * retries, etc.), so each event id is claimed in the database first and repeats
 * are skipped. Two deliberate choices:
 *   - If the database can't be reached we still process the event. A possible
 *     duplicate is better than a missed purchase.
 *   - If processing throws, the claim is released so a redelivery can retry.
 */
async function processEvent(event) {
  console.log(`[Webhook] Event received | type: ${event.type} | id: ${event.id}`);

  let claimed = false;
  if (event.id) {
    try {
      claimed = await playerLinks.claimEvent(event.id);
      if (!claimed) {
        console.log(`[Webhook] Duplicate event ${event.id} skipped.`);
        return;
      }
    } catch (err) {
      console.warn(`[Webhook] Duplicate check failed, processing anyway: ${err.message}`);
    }
  }

  try {
    const handler = handlers[event.type];
    if (handler) {
      await handler(event.data);
    } else {
      console.log(`[Webhook] No handler for ${event.type}, ignored.`);
    }
  } catch (err) {
    if (claimed) await playerLinks.releaseEvent(event.id).catch(() => {});
    throw err;
  }
}

module.exports = router;
