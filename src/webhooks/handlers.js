const playerLinks = require('../store/repository');
const {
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
} = require('./notify');

/**
 * One handler per FastSpring webhook event type. Each gets the event's `data`.
 * They send Discord messages only: a DM to the buyer where it helps, and a short
 * line to the admin channel (no emails or links in the admin channel).
 *
 * Payload shapes are from FastSpring's webhook reference. Notes:
 *   - order.completed fires only for the FIRST purchase; renewals are
 *     subscription.charge.completed.
 *   - subscription.canceled means "scheduled to end" (access continues);
 *     subscription.deactivated means access has actually ended.
 *   - account / subscription arrive as bare ids unless webhook expansion is on, so
 *     everything below works from ids and only uses extra fields when present.
 */

async function orderCompleted(data) {
  const orderId = data?.id || data?.order;
  const reference = data?.reference || orderId;
  const user = await findDiscordUser(data);
  console.log(`[Fulfillment] Order ${orderId} completed | Discord user: ${user?.discordUserId || 'unknown'}`);

  // PASSIVE IDENTITY LINK: a completed order proves the buyer controls BOTH the
  // Discord id we tagged on the checkout and the FastSpring account that paid.
  const tags = data?.tags || {};
  const fsAccountId = idOf(data?.account);
  const email = data?.customer?.email || data?.account?.contact?.email;
  if (tags.discordUserId && fsAccountId) {
    try {
      await playerLinks.upsert({ discordUserId: tags.discordUserId, fsAccountId, email, linkSource: 'purchase' });
      console.log(`[Link] Linked Discord ${tags.discordUserId} <-> FastSpring account ${fsAccountId}`);
    } catch (err) {
      console.warn('[Link] Failed to persist identity link:', err.message);
    }
  }

  const names = await productNames((data?.items || []).map((i) => i.product));
  if (user) await dm(user.discordUserId, `✅ **Purchase confirmed!** Your order \`${reference}\` is complete. Thanks for your purchase!`);
  await postAdmin(`🛒 Order \`${reference}\` completed${names ? `: ${names}` : ''}${money(data) ? ` · ${money(data)}` : ''} · ${who(user)}`);
}

async function orderFailed(data) {
  const reference = data?.reference || data?.id || data?.order;
  const user = await findDiscordUser(data);
  const names = await productNames((data?.items || []).map((i) => i.product));
  await postAdmin(
    `⚠️ Order \`${reference}\` failed (${humanReason(data?.reason)})${names ? `: ${names}` : ''}${money(data) ? ` · ${money(data)}` : ''} · ${who(user)}`
  );
}

async function subscriptionChargeCompleted(data) {
  const subscriptionId = idOf(data?.subscription);
  const user = await findDiscordUser(data);
  const sub = typeof data?.subscription === 'object' ? data.subscription : null;
  const orderItems = typeof data?.order === 'object' ? data.order?.items || [] : [];
  const name = await productName(sub?.product || orderItems[0]?.product);
  const next = dateTag(sub?.nextChargeDate);
  const amount = money(data);

  if (user) {
    await dm(
      user.discordUserId,
      `🔁 **Renewal received.**${name ? ` ${name}` : ' Your subscription'} renewed${amount ? ` for ${amount}` : ''}.${next ? ` Next charge: ${next}.` : ''}`
    );
  }
  await postAdmin(`🔁 Renewal paid${name ? `: ${name}` : ''}${amount ? ` · ${amount}` : ''} · sub \`${subscriptionId}\` · ${who(user)}`);
}

/** subscription.charge.failed, and subscription.payment.overdue (same handling). */
function subscriptionPaymentProblem(label) {
  return async function handler(data) {
    const subscriptionId = idOf(data?.subscription);
    const accountId = idOf(data?.account);
    const user = await findDiscordUser(data);
    const sub = typeof data?.subscription === 'object' ? data.subscription : null;
    const name = await productName(sub?.product);
    const reason = humanReason(data?.reason);

    if (user) {
      // The link logs whoever opens it into the buyer's account, so it goes only
      // to the Discord user we identified for THIS account, and only by DM.
      const link = await accountManagementUrl(accountId);
      await dm(
        user.discordUserId,
        `❌ **A subscription payment failed**${name ? ` (${name})` : ''}${data?.reason ? ` — ${reason}` : ''}.\n` +
          (link
            ? `Update your payment method to keep access (link valid for 1 hour): ${link}`
            : 'Check the email FastSpring sent you for how to update your payment method.')
      );
    }
    await postAdmin(`❌ ${label}${name ? `: ${name}` : ''}${data?.reason ? ` (${reason})` : ''} · sub \`${subscriptionId}\` · ${who(user)}`);
  };
}

async function subscriptionCanceled(data) {
  // The payload is the subscription object itself.
  const subscriptionId = data?.id || data?.subscription;
  const user = await findDiscordUser(data);
  const name = await productName(typeof data?.product === 'string' ? data.product : data?.product?.product);
  const end = dateTag(data?.end) || data?.endDisplay || null;

  if (user) {
    await dm(
      user.discordUserId,
      `🚫 Your${name ? ` **${name}**` : ''} subscription was cancelled. ` +
        (end ? `It stays active until ${end}.` : 'It stays active until the end of the current period.')
    );
  }
  await postAdmin(`🚫 Subscription cancelled${name ? `: ${name}` : ''}${end ? ` · ends ${end}` : ''} · sub \`${subscriptionId}\` · ${who(user)}`);
}

async function subscriptionDeactivated(data) {
  const subscriptionId = data?.id || data?.subscription;
  const user = await findDiscordUser(data);
  const name = await productName(typeof data?.product === 'string' ? data.product : data?.product?.product);

  if (user) {
    await dm(user.discordUserId, `⛔ Your${name ? ` **${name}**` : ''} subscription has ended. Run /store any time to subscribe again.`);
  }
  await postAdmin(`⛔ Subscription ended${name ? `: ${name}` : ''} · sub \`${subscriptionId}\` · ${who(user)}`);
}

async function returnCreated(data) {
  const user = await findDiscordUser(data);
  const orderRef = data?.original?.reference || data?.original?.id || data?.original?.order;
  const amount = money(data);
  const names = await productNames((data?.items || []).map((i) => i.product));
  const chargeback = data?.type === 'CHARGEBACK';

  if (user) {
    await dm(
      user.discordUserId,
      chargeback
        ? `💸 A chargeback was recorded${amount ? ` for ${amount}` : ''}${orderRef ? ` on order \`${orderRef}\`` : ''}.`
        : `💸 **Refund issued**${amount ? ` of ${amount}` : ''}${orderRef ? ` for order \`${orderRef}\`` : ''}.`
    );
  }
  await postAdmin(
    `💸 ${chargeback ? 'Chargeback' : 'Refund'} \`${data?.reference || data?.return}\`${amount ? ` · ${amount}` : ''}` +
      `${orderRef ? ` on order \`${orderRef}\`` : ''}${names ? ` (${names})` : ''}${data?.reason ? ` · ${data.reason}` : ''} · ${who(user)}`
  );
}

/** "EXPIRED_CARD" -> "expired card". */
function humanReason(reason) {
  return reason ? String(reason).toLowerCase().replace(/_/g, ' ') : 'no reason given';
}

// payment.overdue's payload isn't documented in the pages we read, so it is
// handled defensively with the same fields as charge.failed.
const handlers = {
  'order.completed': orderCompleted,
  'order.failed': orderFailed,
  'subscription.charge.completed': subscriptionChargeCompleted,
  'subscription.charge.failed': subscriptionPaymentProblem('Renewal failed'),
  'subscription.payment.overdue': subscriptionPaymentProblem('Payment overdue'),
  'subscription.canceled': subscriptionCanceled,
  'subscription.deactivated': subscriptionDeactivated,
  'return.created': returnCreated,
};

module.exports = { handlers };
