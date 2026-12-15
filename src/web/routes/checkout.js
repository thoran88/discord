const { Router } = require('express');
const tokens = require('../../tokens');
const playerLinks = require('../../store/repository');
const { createCheckout } = require('../../fastspring/sessions');
const { STORE } = require('../../config');

const router = Router();

/**
 * GET /checkout/:token
 *
 * The destination of every /store BUY button. Creates the FastSpring session on
 * CLICK, then serves a page that renders the EMBEDDED checkout for that session.
 *
 * Why not just redirect to the session's webcheckoutUrl? That URL is FastSpring's
 * HOSTED checkout page — it takes the buyer off to onfastspring.com. To keep the
 * embedded (inline) checkout experience while still setting tags + purchaser
 * server-side, we create the session via the API, then load it into the Store
 * Builder Library with `fastspring.builder.checkout(sessionId)`. On an EMBEDDED
 * storefront that renders inline in #fsc-embedded-checkout-container.
 *
 * The token is a signed payload (see tokens.js) holding the productPath + the
 * buyer's Discord identity, minted in commands/store.js — so nothing sensitive
 * rides in the URL and it can't be tampered with.
 */
router.get('/:token', async (req, res) => {
  const claims = tokens.verify(req.params.token);
  if (!claims?.discordUserId || !claims?.productPath) {
    return res.status(400).send('This buy link is invalid or has expired. Run /store in Discord again.');
  }

  let link;
  try {
    link = await playerLinks.getByDiscordId(claims.discordUserId);
  } catch (err) {
    console.error('[Checkout] Link lookup failed:', err.message);
    return res.status(502).send("We couldn't open checkout right now. Please try again from /store in a moment.");
  }
  if (!link || (!link.email && !link.fsAccountId)) {
    // Buttons only point here once a player is connected; guard anyway.
    return res.status(409).send('Your account isn\'t connected yet. Run /store in Discord and choose "Connect account".');
  }

  try {
    const { id: sessionId } = await createCheckout({
      productPath: claims.productPath,
      couponCode: claims.couponCode || undefined,
      // Prefer the linked FastSpring account (returning buyer); otherwise use
      // the email captured via OAuth (first purchase).
      accountId: link.fsAccountId || undefined,
      contact: link.email ? { email: link.email } : undefined,
      tags: {
        discordUserId: claims.discordUserId,
        discordUsername: claims.discordUsername || '',
      },
    });
    res.set('Content-Type', 'text/html; charset=utf-8');
    return res.send(embeddedCheckoutPage(sblStorefront(), sessionId));
  } catch (err) {
    console.error('[Checkout] Failed to create session:', err.response?.data || err.message);
    return res.status(502).send("We couldn't open checkout right now. Please try again from /store in a moment.");
  }
});

/**
 * The SBL `data-storefront` value: "<account>.onfastspring.com/<path>" (or
 * "<account>.test.onfastspring.com/<path>" for a test-mode store). Required, and
 * checked at startup (see validateConfig), so there is no derived default that
 * could silently point at the wrong domain.
 */
function sblStorefront() {
  return process.env.FS_SBL_STOREFRONT;
}

/** Minimal HTML escaping for values interpolated into the page. */
function esc(v) {
  return String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** Deep link to the Discord server the bot runs in. */
function discordServerUrl() {
  return `https://discord.com/channels/${process.env.DISCORD_GUILD_ID}`;
}

/**
 * The embedded-checkout page. Loads the Store Builder Library for the embedded
 * storefront and, once ready, calls checkout(sessionId) to render the session's
 * checkout inline. The session already carries the product, tags and purchaser
 * (set server-side), so nothing sensitive is in this page.
 */
function embeddedCheckoutPage(storefront, sessionId) {
  const sf = String(storefront).replace(/"/g, '&quot;');
  const sid = String(sessionId).replace(/[^A-Za-z0-9]/g, '');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Complete your purchase — ${esc(STORE.name)}</title>
  <script
    id="fsc-api"
    src="https://sbl.onfastspring.com/sbl/1.0.9/fastspring-builder.min.js"
    type="text/javascript"
    data-storefront="${sf}"
    data-error-callback="fscError"
    data-popup-webhook-received="fscOrderComplete">
  </script>
  <style>
    :root{--bg:#ffffff;--ink:#1c1c28;--muted:#6b6b7b;--accent:#8a2be2}
    *{box-sizing:border-box}
    body{margin:0;background:var(--bg);color:var(--ink);font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
    .wrap{max-width:640px;margin:0 auto;padding:28px 16px 60px;text-align:center}
    .logo{width:200px;max-width:60%;height:auto;margin:0 auto 24px;display:block}
    /* The embedded checkout renders left-aligned inside this centered wrapper. */
    #fsc-embedded-checkout-container{min-height:520px;text-align:left}
    #msg{color:var(--muted);font-size:.9rem;margin-top:12px}
    /* Post-purchase next steps — hidden until the order completes. */
    #next{display:none;flex-direction:column;gap:10px;max-width:360px;margin:0 auto 16px}
    #next.show{display:flex}
    /* Once paid, drop the loading min-height so the buttons hug the thank-you. */
    #fsc-embedded-checkout-container.done{min-height:0}
    .next-btn{display:block;padding:13px 16px;border-radius:8px;font-weight:700;font-size:1rem;
      text-decoration:none;color:#fff;text-align:center}
    .next-btn.discord{background:#5865f2}
  </style>
</head>
<body>
  <div class="wrap">
    ${STORE.logoFile ? `<img class="logo" src="/assets/${esc(STORE.logoFile)}" alt="${esc(STORE.name)}" />` : ''}
    <!-- Shown after the order completes. Opens the Discord server. -->
    <div id="next">
      <a class="next-btn discord" href="${esc(discordServerUrl())}" role="button">Return to Discord</a>
    </div>
    <div id="fsc-embedded-checkout-container"></div>
    <p id="msg">Loading your checkout…</p>
  </div>
  <script>
    var SESSION_ID = ${JSON.stringify(sid)};
    window.fscError = function (err) {
      console.error('[SBL error]', err);
      document.getElementById('msg').textContent =
        'We couldn\\'t load the checkout. This storefront may not allow this domain yet — see the console.';
    };
    // SBL calls this once FastSpring confirms the order. For EMBEDDED checkouts,
    // data-popup-webhook-received is the reliable completion signal
    // (data-popup-closed doesn't fire for an inline checkout).
    window.fscOrderComplete = function () {
      document.getElementById('fsc-embedded-checkout-container').classList.add('done');
      document.getElementById('next').classList.add('show');
    };
    (function waitForSbl(tries) {
      if (window.fastspring && window.fastspring.builder) {
        try {
          window.fastspring.builder.checkout(SESSION_ID); // renders inline on an embedded storefront
          document.getElementById('msg').textContent = '';
        } catch (e) { window.fscError(e); }
        return;
      }
      if (tries <= 0) { window.fscError('SBL did not initialize'); return; }
      setTimeout(function () { waitForSbl(tries - 1); }, 300);
    })(20);
  </script>
</body>
</html>`;
}

module.exports = router;
module.exports.embeddedCheckoutPage = embeddedCheckoutPage;
module.exports.sblStorefront = sblStorefront;
