const crypto = require('crypto');
const {
  SlashCommandBuilder,
  ContainerBuilder,
  SectionBuilder,
  TextDisplayBuilder,
  ThumbnailBuilder,
  SeparatorBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits,
  MessageFlags,
} = require('discord.js');
const fsApi = require('../fastspring/api');
const kv = require('../store/kv');
const playerLinks = require('../store/repository');
const { fetchProducts } = require('../fastspring/catalog');
const { buildBuyLink, buildConnectLink } = require('../fastspring/session');
const { STORE } = require('../config');
const { isCommunityManager } = require('./announce');
const { postAdmin } = require('../webhooks/notify');

/**
 * /drop: a flash sale in one command.
 *
 * A community manager picks a product, a percent off, how long it lasts and
 * (optionally) how many uses. The bot shows a preview with Confirm / Cancel, and
 * only on Confirm does it create the FastSpring coupon and post a public
 * announcement with a "claim" button. Clicking the button gives that player a
 * personal checkout link with the discount already applied, so nobody types a code.
 *
 * Facts from FastSpring's coupon API (POST /coupons):
 *   - create and update are the SAME call keyed on the coupon id, so every drop
 *     gets a fresh unique id (an existing id would silently be overwritten);
 *   - validation errors come back as HTTP 200 with result "error", so we check
 *     the `result` field, not the status code;
 *   - `limit` caps total uses across all customers and codes; `available.end`
 *     is the expiry.
 *
 * Each drop's state is kept in Redis (drop:{CODE}) until it expires. The claim
 * button checks it, so an ended offer never reaches checkout.
 */

const CLAIM_PREFIX = 'drop:';
const DURATIONS = {
  '1h': { label: '1 hour', ms: 60 * 60 * 1000 },
  '6h': { label: '6 hours', ms: 6 * 60 * 60 * 1000 },
  '24h': { label: '24 hours', ms: 24 * 60 * 60 * 1000 },
  '3d': { label: '3 days', ms: 3 * 24 * 60 * 60 * 1000 },
  '7d': { label: '7 days', ms: 7 * 24 * 60 * 60 * 1000 },
};
const CODE_PATTERN = /^[A-Za-z0-9_-]{3,30}$/; // FastSpring allows letters, digits, - and _
const MAX_PERCENT = 90; // guard against typing 100 (free) by accident

const data = new SlashCommandBuilder()
  .setName('drop')
  .setDescription('Run a flash sale: create a coupon and announce it (community managers).')
  .setDMPermission(false)
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .addStringOption((o) =>
    o.setName('product').setDescription('Product to discount (type to search)').setRequired(true).setAutocomplete(true)
  )
  .addIntegerOption((o) =>
    o.setName('percent').setDescription(`Percent off (1-${MAX_PERCENT})`).setRequired(true).setMinValue(1).setMaxValue(MAX_PERCENT)
  )
  .addStringOption((o) =>
    o
      .setName('duration')
      .setDescription('How long the sale lasts')
      .setRequired(true)
      .addChoices(...Object.entries(DURATIONS).map(([value, d]) => ({ name: d.label, value })))
  )
  .addIntegerOption((o) =>
    o.setName('uses').setDescription('Maximum total uses (leave empty for unlimited)').setMinValue(1)
  )
  .addStringOption((o) =>
    o.setName('code').setDescription('Coupon code (letters, numbers, - and _). Generated if empty.').setMaxLength(30)
  )
  .addStringOption((o) => o.setName('message').setDescription('Extra text for the announcement').setMaxLength(500));

function generateCode() {
  return 'DROP' + crypto.randomBytes(4).toString('hex').toUpperCase();
}

function couponId() {
  return `drop-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`;
}

/** Epoch ms -> "2026-12-20" (UTC calendar date). */
function isoDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

const unixSeconds = (ms) => Math.floor(ms / 1000);

/** Creates the coupon in FastSpring. Throws with FastSpring's message on failure. */
async function createCoupon({ id, code, productPath, percent, endMs, uses }) {
  const body = {
    coupon: id,
    discount: { type: 'percent', percent },
    products: [productPath],
    codes: [code],
    // FastSpring keeps only the DATE of available.end (a timestamp comes back as
    // "2026-12-15"), and a coupon ending today was rejected at checkout with
    // ErrorCoupon. So give it a whole extra day of room: FastSpring's date is
    // only a backstop. The exact cutoff is enforced here, in the claim button,
    // using the endMs saved with the drop.
    available: { end: isoDate(endMs + 24 * 60 * 60 * 1000) },
    reason: { en: `${percent}% off` },
    combine: false,
  };
  if (uses) body.limit = uses;

  const { data: res } = await fsApi.post('/coupons', body);
  // Validation problems arrive as HTTP 200 with result "error".
  if (res?.result !== 'success') {
    throw new Error(res?.error || `FastSpring did not confirm the coupon (${JSON.stringify(res)})`);
  }
  return res;
}

async function execute(interaction) {
  if (!isCommunityManager(interaction)) {
    return interaction.reply({ content: '⛔ Only community managers can run drops.', flags: MessageFlags.Ephemeral });
  }

  const productPath = interaction.options.getString('product', true);
  const percent = interaction.options.getInteger('percent', true);
  const duration = DURATIONS[interaction.options.getString('duration', true)];
  const uses = interaction.options.getInteger('uses') || null;
  const customCode = interaction.options.getString('code');
  const extra = interaction.options.getString('message');

  if (!duration) {
    return interaction.reply({ content: 'Pick one of the listed durations.', flags: MessageFlags.Ephemeral });
  }
  if (customCode && !CODE_PATTERN.test(customCode)) {
    return interaction.reply({
      content: '⚠️ The code must be 3-30 characters: letters, numbers, - and _ only.',
      flags: MessageFlags.Ephemeral,
    });
  }

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const item = (await fetchProducts([productPath]).catch(() => []))[0];
  if (!item) {
    return interaction.editReply({ content: `⚠️ Product \`${productPath}\` was not found in the store. Nothing was created.` });
  }

  const code = (customCode || generateCode()).toUpperCase();
  const endMs = Date.now() + duration.ms;

  // Preview first. Nothing exists in FastSpring until Confirm is pressed.
  const preview =
    `**Review this drop**\n` +
    `Product: **${item.displayName}** (${item.price})\n` +
    `Discount: **${percent}% off**\n` +
    `Lasts: ${duration.label}, ends <t:${unixSeconds(endMs)}:f>\n` +
    `Uses: ${uses ? `first ${uses}` : '**unlimited**'}\n` +
    `Code: \`${code}\`\n\n` +
    `Confirm to create the coupon and post the announcement in this channel.`;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('drop_confirm').setLabel('Confirm').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('drop_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary)
  );
  const message = await interaction.editReply({ content: preview, components: [row] });

  let click;
  try {
    click = await message.awaitMessageComponent({ filter: (i) => i.user.id === interaction.user.id, time: 60_000 });
  } catch {
    return interaction.editReply({ content: 'Timed out. Nothing was created.', components: [] });
  }
  if (click.customId === 'drop_cancel') {
    return click.update({ content: 'Cancelled. Nothing was created.', components: [] });
  }
  await click.update({ content: 'Creating the coupon...', components: [] });

  // 1. Create the coupon in FastSpring.
  try {
    await createCoupon({ id: couponId(), code, productPath, percent, endMs, uses });
  } catch (err) {
    console.error('[/drop] Coupon creation failed:', err.response?.data || err.message);
    return interaction.editReply({ content: `⚠️ FastSpring rejected the coupon: ${err.response?.data?.message || err.message}\nNothing was announced.` });
  }

  // 2. Remember the drop until it expires so the claim button can check it.
  try {
    await kv.set(
      `drop:${code}`,
      { code, productPath, percent, uses, endMs, createdBy: interaction.user.id },
      { ex: Math.ceil(duration.ms / 1000) + 60 }
    );
  } catch (err) {
    console.error('[/drop] Could not save the drop state:', err.message);
    return interaction.editReply({
      content: `⚠️ The coupon \`${code}\` was created in FastSpring, but the bot could not save the drop, so no announcement was posted. Check the coupon in the App.`,
    });
  }

  // 3. Public announcement with the claim button.
  try {
    await interaction.channel.send({ components: [announcement({ item, percent, endMs, uses, code, extra })], flags: MessageFlags.IsComponentsV2 });
  } catch (err) {
    console.error('[/drop] Announcement failed:', err.message);
    return interaction.editReply({
      content: `⚠️ The coupon \`${code}\` is live, but I could not post the announcement here (check my permissions in this channel).`,
    });
  }

  await postAdmin(
    `🎟️ Drop created by <@${interaction.user.id}>: **${percent}% off ${item.displayName}** · code \`${code}\` · ${uses ? `first ${uses} uses` : 'unlimited uses'} · ends <t:${unixSeconds(endMs)}:f>`
  );
  return interaction.editReply({ content: `✅ Drop live. Code \`${code}\`, ends <t:${unixSeconds(endMs)}:R>.` });
}

function announcement({ item, percent, endMs, uses, code, extra }) {
  const lines = [
    `# 🎟️ ${percent}% off ${item.displayName}`,
    extra,
    `**${item.price}** before discount`,
    `Ends <t:${unixSeconds(endMs)}:R>${uses ? ` · first ${uses} buyers` : ''}`,
    'Tap the button to get your discount. It is applied automatically.',
  ].filter(Boolean);
  const container = new ContainerBuilder();
  if (STORE.color !== null) container.setAccentColor(STORE.color);
  const text = new TextDisplayBuilder().setContent(lines.join('\n'));
  if (item.imageUrl) {
    container.addSectionComponents(
      new SectionBuilder().addTextDisplayComponents(text).setThumbnailAccessory(new ThumbnailBuilder().setURL(item.imageUrl))
    );
  } else {
    container.addTextDisplayComponents(text);
  }
  container.addSeparatorComponents(new SeparatorBuilder());
  container.addActionRowComponents(
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`${CLAIM_PREFIX}${item.path}:${code}`)
        .setLabel(`Get ${percent}% off`)
        .setEmoji('🎟️')
        .setStyle(ButtonStyle.Primary)
    )
  );
  return container;
}

/**
 * The announcement's button. Replies privately to whoever clicked with their own
 * checkout link (or the one-time connect link), with the discount attached.
 */
async function claim(interaction) {
  const rest = interaction.customId.slice(CLAIM_PREFIX.length);
  const split = rest.lastIndexOf(':');
  const productPath = rest.slice(0, split);
  const code = rest.slice(split + 1);
  const reply = (content, components = []) =>
    interaction.reply({ content, components, flags: MessageFlags.Ephemeral });

  let drop;
  try {
    drop = await kv.get(`drop:${code}`);
  } catch (err) {
    console.error('[/drop] Claim lookup failed:', err.message);
    return reply('⚠️ Something went wrong. Please try again in a moment.');
  }
  if (!drop || drop.productPath !== productPath || Date.now() > drop.endMs) {
    return reply('This offer has ended.');
  }

  const { id: discordUserId, username: discordUsername } = interaction.user;
  let link;
  try {
    link = await playerLinks.getByDiscordId(discordUserId);
  } catch (err) {
    console.error('[/drop] Link lookup failed:', err.message);
    return reply('⚠️ Something went wrong. Please try again in a moment.');
  }
  const connected = Boolean(link && (link.email || link.fsAccountId));

  if (!connected) {
    return reply(
      'Connect your Discord account once so we can set up your checkout, then tap the button again.',
      [new ActionRowBuilder().addComponents(
        new ButtonBuilder().setLabel('Connect your account').setEmoji('🔗').setStyle(ButtonStyle.Link).setURL(buildConnectLink(discordUserId))
      )]
    );
  }
  return reply(
    `Your **${drop.percent}% off** link is ready (code \`${code}\`). It's personal to you and expires in 15 minutes.`,
    [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('Checkout with discount').setEmoji('🛒').setStyle(ButtonStyle.Link).setURL(buildBuyLink(productPath, discordUserId, discordUsername, code))
    )]
  );
}

module.exports = { data, execute, claim, CLAIM_PREFIX };
