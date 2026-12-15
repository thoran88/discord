const kv = require('./kv');

/**
 * PlayerLink repository: maps a Discord user to their FastSpring account.
 *
 * Storage: Upstash Redis (see kv.js), so links survive Render restarts and
 * redeploys. The functions are async; callers must await them.
 *
 * Keys:
 *   link:{discordUserId}   the PlayerLink record (below)
 *   acct:{fsAccountId}     the discordUserId that account is linked to, so
 *                          webhook events that only carry an account can find
 *                          the Discord user
 *   evt:{eventId}          marker that a webhook event was already processed
 *
 * PRIVACY: link records store the customer's email (PII). Redis is a private,
 * token-protected database; nothing here is written to disk or the repo.
 *
 * PlayerLink shape:
 *   {
 *     discordUserId: string,
 *     fsAccountId:   string|null,  // FastSpring account id (set after first purchase)
 *     email:         string,
 *     gamePlayerId:  string|null,  // reserved for future fulfillment
 *     linkSource:    'oauth' | 'purchase' | 'manual',
 *     linkedAt:      ISO string,
 *     updatedAt:     ISO string
 *   }
 */

// How long a processed webhook event id is remembered. FastSpring retries
// within a short window, so a week is far more than enough.
const EVENT_TTL_SECONDS = 7 * 24 * 60 * 60;

function getByDiscordId(discordUserId) {
  return kv.get(`link:${discordUserId}`);
}

/** Finds the link for a FastSpring account id, or null. */
async function getByAccountId(fsAccountId) {
  const discordUserId = await kv.get(`acct:${fsAccountId}`);
  return discordUserId ? getByDiscordId(discordUserId) : null;
}

/**
 * Insert or update a link, keyed on discordUserId. Idempotent: re-running with
 * the same data simply refreshes updatedAt (and preserves the original
 * linkedAt). Returns the stored record.
 */
async function upsert({ discordUserId, fsAccountId, email, gamePlayerId, linkSource }) {
  const existing = await getByDiscordId(discordUserId);
  const now = new Date().toISOString();

  const record = existing
    ? {
        ...existing,
        fsAccountId: fsAccountId ?? existing.fsAccountId,
        email: email ?? existing.email,
        gamePlayerId: gamePlayerId !== undefined ? gamePlayerId : existing.gamePlayerId,
        linkSource: linkSource ?? existing.linkSource,
        updatedAt: now,
      }
    : {
        discordUserId,
        fsAccountId: fsAccountId ?? null,
        email: email ?? null,
        gamePlayerId: gamePlayerId ?? null,
        linkSource: linkSource ?? 'manual',
        linkedAt: now,
        updatedAt: now,
      };

  await kv.set(`link:${discordUserId}`, record);
  if (record.fsAccountId) await kv.set(`acct:${record.fsAccountId}`, discordUserId);
  return record;
}

/**
 * Claims a webhook event id. Returns true the first time an id is seen and false
 * for every repeat, so a redelivered event is skipped. Atomic.
 */
function claimEvent(eventId) {
  return kv.setIfAbsent(`evt:${eventId}`, new Date().toISOString(), { ex: EVENT_TTL_SECONDS });
}

/** Gives a claim back (used when processing failed, so a redelivery can retry). */
function releaseEvent(eventId) {
  return kv.del(`evt:${eventId}`);
}

module.exports = { getByDiscordId, getByAccountId, upsert, claimEvent, releaseEvent };
