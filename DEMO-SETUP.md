# Demo setup checklist (tariqh store, Render free tier)

The bot code is unchanged from the FastSpring example. Only `render.yaml` and this
file were added. Never put real values in this file or in git.

## 1. Discord (you do these)
1. Discord app: Add a Server > Create My Own (demo server).
2. Server Settings > Roles: create VIP, Community Manager, Player.
3. User Settings > Advanced: turn on Developer Mode.
   Copy the Server ID (DISCORD_GUILD_ID) and the VIP and Community Manager role IDs.
4. https://discord.com/developers/applications > New Application.
   - General Information: Application ID is DISCORD_CLIENT_ID.
   - Bot: Reset Token is DISCORD_BOT_TOKEN.
   - OAuth2: Reset Secret is DISCORD_CLIENT_SECRET. Add the redirect
     `<SERVER_URL>/auth/discord/callback` once the Render URL exists (exact match).
5. Invite the bot (replace CLIENT_ID):
   `https://discord.com/api/oauth2/authorize?client_id=CLIENT_ID&permissions=2147567616&scope=bot%20applications.commands`
6. Server Settings > Integrations > the bot > Command Permissions: allow `/announce`
   for the Community Manager role only.

## 2. FastSpring, tariqh store (each item is a store change, confirm first)
- Products with these paths must exist, or edit `src/config.js`:
  `100-coins`, `battle-pass` (subscription), `venomtail-egg`, `lavablast-egg`,
  and for VIP: `500-coins`, `mega-pack`.
- Embedded storefront: DONE, `tariqh.test.onfastspring.com/embedded-discord-bot`.
  FS_STOREFRONT_PATH=`tariqh/embedded-discord-bot`.
  FS_SBL_STOREFRONT=`tariqh.test.onfastspring.com/embedded-discord-bot` (must be set,
  because the store is test mode and the bot would otherwise derive the live domain).
  STILL TO DO: add the Render URL to this storefront's allowed domains.
- The bot's checkout page loads SBL 1.0.9, the storefront snippet shows 1.0.10. Both
  are fine for a demo. Bump the version in `src/web/routes/checkout.js` only if needed.
- API credentials for the store (FS_API_USERNAME, FS_API_PASSWORD).
- Products: DONE (six created in tariqh, no descriptions or images yet).
- A second webhook endpoint (leave the existing one, `fastspring-api-dev.onrender.com/webhooks`,
  alone. It never reaches the bot, so bot orders will not DM confirmations without this):
  URL `<SERVER_URL>/webhook`. Subscribe it to: order.completed, order.failed,
  subscription.charge.completed, subscription.charge.failed,
  subscription.payment.overdue, subscription.canceled, subscription.deactivated,
  return.created. Turn on "Enable Webhook Expansion" (and personal data) so account
  and subscription details arrive; the bot also works from ids alone.
  Its HMAC SHA256 secret is FS_WEBHOOK_SECRET.
- A private Discord channel for store alerts. Give the bot View Channel and Send
  Messages in it and set its ID as DISCORD_ADMIN_CHANNEL_ID.

## 3. Render (free web service)
1. Push this folder to its own GitHub repo, then New > Blueprint and pick the repo.
2. Fill the sync:false values in the dashboard. LINK_TOKEN_SECRET is generated.
3. After the first deploy, set SERVER_URL to the service URL and redeploy.
4. Free services sleep without traffic. Add a free uptime monitor (UptimeRobot) that
   requests `<SERVER_URL>/healthz` every 5 minutes.

## 4. Known limits (from the example's own docs)
- Links and processed webhook event ids are kept in Upstash Redis, so they survive
  Render restarts and redeploys. Create a free database at console.upstash.com and set
  UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN in Render (the token is a secret,
  never put it in the repo). Without them the bot refuses to start.
- Webhook events are claimed by id before handling, so a redelivered event is skipped.
- After a purchase the bot only sends a confirmation DM. Item fulfilment is a TODO in
  the example.
- Store name, featured products and VIP products live in `src/config.js`. The bot
  checks them against the live catalog and the required env vars at startup and
  refuses to start if something is missing. There are no example defaults.

## 5. Test
1. In the demo server run `/store`, choose Connect account (Discord OAuth).
2. Click Buy, pay with a test card, check the DM arrives.
3. Check the Render logs for `[Webhook]` lines.
