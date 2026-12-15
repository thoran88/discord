const client = require('../discord-client');
const fsApi = require('../fastspring/api');
const playerLinks = require('../store/repository');

/**
 * Shared helpers for the webhook handlers: working out WHO an event is about,
 * and sending Discord messages (DMs to the buyer, posts to the admin channel).
 */

/**
 * FastSpring sends account / subscription / order either as a bare id string or,
 * when webhook expansion is on, as an object. This returns the id either way.
 */
function idOf(x) {
  if (!x) return null;
  if (typeof x === 'string') return x;
  return x.id ?? x.account ?? null;
}

/** Order tags can sit in different places depending on the event type. */
function tagsFrom(data) {
  return (
    data?.tags ||
    data?.original?.tags ||
    (typeof data?.order === 'object' ? data.order?.tags : null) ||
    (typeof data?.subscription === 'object' ? data.subscription?.tags : null) ||
    {}
  );
}

/**
 * Finds the Discord user an event is about: first the discordUserId order tag we
 * set when we created the checkout, then the stored account link. Returns
 * { discordUserId, source } or null when we can't tell. Callers must treat null
 * as "unknown buyer" and never guess.
 */
async function findDiscordUser(data) {
  const tags = tagsFrom(data);
  if (tags.discordUserId) return { discordUserId: String(tags.discordUserId), source: 'tag' };

  const accountId = idOf(data?.account);
  if (accountId) {
    try {
      const link = await playerLinks.getByAccountId(accountId);
      if (link) return { discordUserId: link.discordUserId, source: 'account' };
    } catch (err) {
      console.warn('[Webhook] Account link lookup failed:', err.message);
    }
  }
  return null;
}

/** Sends a DM to a guild member. Returns true if sent; failures are non-fatal. */
async function dm(discordUserId, content) {
  if (!discordUserId || !client.isReady()) return false;
  try {
    // Resolve through the guild (not client.users.fetch) so Discord can establish
    // the mutual-guild link needed to open a DM.
    const guild = await client.guilds.fetch(process.env.DISCORD_GUILD_ID);
    const member = await guild.members.fetch(discordUserId);
    await member.send(content);
    return true;
  } catch (err) {
    // The player may have DMs from server members turned off.
    console.warn(`[Notify] Could not DM ${discordUserId}:`, err.message);
    return false;
  }
}

/** Posts one line to the store admin channel. Mentions never ping. */
async function postAdmin(content) {
  if (!client.isReady()) return false;
  try {
    const channel = await client.channels.fetch(process.env.DISCORD_ADMIN_CHANNEL_ID);
    await channel.send({ content, allowedMentions: { parse: [] } });
    return true;
  } catch (err) {
    console.warn('[Notify] Could not post to the admin channel:', err.message);
    return false;
  }
}

// Product display names, cached briefly. Events only carry product paths.
const nameCache = new Map();
const NAME_TTL_MS = 10 * 60 * 1000;

/** The product's display name from FastSpring; its path if that lookup fails. */
async function productName(path) {
  if (!path) return null;
  const hit = nameCache.get(path);
  if (hit && hit.exp > Date.now()) return hit.name;
  let name = path;
  try {
    const { data } = await fsApi.get(`/products/${path}`);
    const p = data.products?.[0];
    name = (typeof p?.display === 'object' ? p.display?.en : p?.display) || path;
  } catch (err) {
    console.warn(`[Notify] Could not look up product "${path}":`, err.message);
  }
  nameCache.set(path, { name, exp: Date.now() + NAME_TTL_MS });
  return name;
}

async function productNames(paths) {
  const names = await Promise.all([...new Set(paths.filter(Boolean))].map(productName));
  return names.join(', ');
}

/**
 * A one-hour login link to the buyer's FastSpring account page (Subscriptions
 * tab), or null if it can't be generated. This URL logs whoever opens it into
 * that account, so callers must only ever DM it to the verified owner, never
 * post it in a channel.
 */
async function accountManagementUrl(accountId) {
  if (!accountId) return null;
  try {
    const { data } = await fsApi.get(`/accounts/${accountId}/authenticate`, {
      params: { sessionExpireMinutes: 60 },
    });
    const url = data.accounts?.[0]?.url;
    return url ? `${url}#/subscriptions` : null;
  } catch (err) {
    console.warn('[Notify] Could not create an account management link:', err.response?.data || err.message);
    return null;
  }
}

/** "$9.99" style amount from an event, using FastSpring's display value if sent. */
function money(data) {
  if (data?.totalDisplay) return data.totalDisplay;
  if (data?.totalReturnDisplay) return data.totalReturnDisplay;
  const amount = data?.total ?? data?.totalReturn;
  if (amount === undefined || amount === null) return null;
  return `${amount}${data.currency ? ' ' + data.currency : ''}`;
}

/** Discord timestamp (renders in each reader's own timezone) from epoch ms. */
function dateTag(ms) {
  return typeof ms === 'number' ? `<t:${Math.floor(ms / 1000)}:D>` : null;
}

/** "<@id>" for a known user, otherwise plain text. */
function who(user) {
  return user ? `<@${user.discordUserId}>` : 'unidentified buyer';
}

module.exports = {
  idOf,
  findDiscordUser,
  dm,
  postAdmin,
  productName,
  productNames,
  accountManagementUrl,
  money,
  dateTag,
  who,
};
