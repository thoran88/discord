const fsApi = require('./api');
const { FEATURED_PRODUCTS } = require('../config');

/**
 * Fetches the curated set of featured products from FastSpring.
 *
 * This fork highlights a hand-picked list (see FEATURED_PRODUCTS in
 * config.js) rather than the whole catalog, so we skip `GET /products`
 * and fetch each featured product's detail directly:
 *   GET /products/{path}   → full product detail per item (parallel)
 *
 * Display order matches the FEATURED_PRODUCTS array order. Any path that
 * doesn't resolve (typo, unpublished) is logged and skipped, not fatal.
 * Returns a clean array ready to render as /store product cards.
 */
async function fetchCatalog() {
  return fetchProducts(FEATURED_PRODUCTS);
}

/**
 * Fetches full detail for a specific, ordered list of FastSpring product paths.
 * Used for both the featured catalog and the VIP-exclusive set.
 *
 * Display order matches the input array. Any path that doesn't resolve (typo,
 * unpublished) is logged and skipped, not fatal. Returns normalized products.
 */
async function fetchProducts(paths) {
  const list = (paths || []).slice(0, 25); // Discord component/embed practical cap

  if (list.length === 0) return [];

  // Fetch details in parallel; Promise.all preserves the input order.
  // Note: GET /products/{path} wraps the product in a "products" array,
  // so we unwrap the first element.
  const results = await Promise.all(
    list.map((path) =>
      fsApi
        .get(`/products/${path}`)
        .then((r) => r.data.products?.[0] || null)
        .catch((err) => {
          console.warn(`Could not fetch product "${path}":`, err.message);
          return null;
        })
    )
  );

  return results.filter(Boolean).map(normalizeProduct);
}

/**
 * Normalizes a raw FastSpring product response into the shape the bot needs.
 *
 * FastSpring is the source of truth for everything that affects display of a
 * sellable product, including its artwork and description (both configured in
 * the FastSpring dashboard):
 *   - display:     localized name object, e.g. { "en": "Battle Pass" }
 *   - pricing:     { price: { USD: 4.99 }, ... }
 *   - image:       a public CDN URL string (Discord can load it directly)
 *   - description: { summary: { en }, full: { en } } when set; often empty {}
 *
 * image/description may be absent if not configured for that product — callers
 * fall back gracefully.
 */
function normalizeProduct(p) {
  const displayName =
    (typeof p.display === 'object' ? p.display?.en : p.display) || p.product;

  const usdPrice = p.pricing?.price?.USD;
  const price = usdPrice !== undefined ? `$${Number(usdPrice).toFixed(2)}` : 'See store';

  const imageUrl = typeof p.image === 'string' ? p.image : null;

  const desc = p.description || {};
  const description = desc.summary?.en || desc.full?.en || null;

  return {
    path: p.product,
    displayName,
    price,
    imageUrl,
    description,
  };
}

/**
 * Returns every product path in the FastSpring catalog (GET /products).
 * Used to power /announce's live product autocomplete, so a community manager
 * can feature any product without touching code — new products in FastSpring
 * appear in the suggestions automatically.
 */
async function fetchAllProductPaths() {
  const { data } = await fsApi.get('/products');
  return data.products || [];
}

/**
 * Startup check: every product path in src/config.js must exist in the live
 * catalog. Throws one error listing everything missing, so a typo or an
 * unpublished product stops the bot at boot instead of silently vanishing from
 * /store later.
 */
async function validateConfig() {
  const { STORE, FEATURED_PRODUCTS, VIP_PRODUCTS, VIP_UPSELL_PRODUCT } = require('../config');
  const problems = [];
  if (!STORE.name) problems.push('STORE.name is empty');

  // Required env vars. No example defaults: a missing value stops the bot here
  // with a clear message instead of failing later in a confusing way.
  const requiredEnv = [
    'DISCORD_BOT_TOKEN', 'DISCORD_CLIENT_ID', 'DISCORD_GUILD_ID', 'DISCORD_CLIENT_SECRET',
    'DISCORD_ADMIN_CHANNEL_ID',
    'FS_API_USERNAME', 'FS_API_PASSWORD', 'FS_WEBHOOK_SECRET',
    'FS_STOREFRONT_PATH', 'FS_SBL_STOREFRONT', 'SERVER_URL', 'LINK_TOKEN_SECRET',
    'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN',
  ];
  for (const name of requiredEnv) {
    if (!process.env[name]) problems.push(`env var ${name} is not set`);
  }
  if (process.env.SERVER_URL && /localhost|127\.0\.0\.1/.test(process.env.SERVER_URL) && process.env.RENDER) {
    problems.push('SERVER_URL points at localhost but this is running on Render');
  }
  // Without credentials we can't read the catalog, so report what we have so far.
  if (problems.length) {
    throw new Error(`Invalid configuration:\n - ${problems.join('\n - ')}`);
  }

  const wanted = [...new Set([...FEATURED_PRODUCTS, ...VIP_PRODUCTS, VIP_UPSELL_PRODUCT].filter(Boolean))];
  const live = new Set(await fetchAllProductPaths());
  for (const path of wanted) {
    if (!live.has(path)) problems.push(`product "${path}" is not in the FastSpring catalog`);
  }

  if (problems.length) {
    throw new Error(`Invalid store config (src/config.js):\n - ${problems.join('\n - ')}`);
  }
}

module.exports = { fetchCatalog, fetchProducts, fetchAllProductPaths, validateConfig };
