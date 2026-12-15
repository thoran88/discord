/**
 * Store configuration. This is the one place to edit for YOUR store.
 *
 * Division of responsibility:
 *   - FastSpring owns COMMERCE + PRODUCT CONTENT: which products are sellable,
 *     names, prices, artwork (`image`) and descriptions. The bot reads all of that
 *     live from the API, so changing a product in the FastSpring App shows up in
 *     Discord with no code change.
 *   - This file owns which products to feature and the store's name and look.
 *
 * There are no built-in example defaults: every product path below is checked
 * against your live catalog at startup (see validateConfig), and the bot refuses
 * to start if one is missing. Optional visuals (tagline, colour, logo, hero) are
 * simply left out when not set.
 *
 * Secrets and per-deployment values (tokens, URLs, IDs) stay in env vars, never here.
 */

const STORE = {
  // Required. Shown in /store, /announce and on the checkout page.
  name: 'Tariq FS Store',
  // Optional. Leave '' to omit.
  tagline: '',
  // Optional accent colour as a number, e.g. 0x5865f2. Leave null for none.
  color: null,
  // Optional image files in /assets. Leave '' to omit.
  //   logoFile: shown at the top of the checkout page
  //   heroFile: banner at the top of /store and /announce
  logoFile: '',
  heroFile: '',
};

// Ordered list of FastSpring product paths shown in /store. A hand-picked set,
// not the whole catalog; array order is the display order.
const FEATURED_PRODUCTS = ['100-coins', 'battle-pass', 'venomtail-egg', 'lavablast-egg'];

// VIP-exclusive products, shown in /store only to VIP players (see src/vip.js).
const VIP_PRODUCTS = ['500-coins', 'mega-pack'];

// The subscription product a non-VIP is nudged to buy to unlock VIP perks.
const VIP_UPSELL_PRODUCT = 'battle-pass';

module.exports = { STORE, FEATURED_PRODUCTS, VIP_PRODUCTS, VIP_UPSELL_PRODUCT };
