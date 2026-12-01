// POST /.netlify/functions/stripe-webhook
// Stripe calls this after a Checkout payment. The signature is verified with
// STRIPE_WEBHOOK_SECRET; on checkout.session.completed the buyer's lives are
// credited (fill to cap, overflow becomes Life Tokens) exactly once.
const Stripe = require('stripe');
const {
  sb, getOrCreatePlayer, savePlayer, addTransaction, creditLives, json,
} = require('./lib/economy');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const stripeKey = process.env.STRIPE_SECRET_KEY;
  if (!secret || !stripeKey) return json(500, { error: 'Stripe webhook not configured' });

  const stripe = new Stripe(stripeKey);
  const sig = event.headers['stripe-signature'];
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;

  let stripeEvent;
  try {
    stripeEvent = stripe.webhooks.constructEvent(raw, sig, secret);
  } catch (err) {
    return json(400, { error: `Signature verification failed: ${err.message}` });
  }

  if (stripeEvent.type !== 'checkout.session.completed') {
    return json(200, { received: true, ignored: stripeEvent.type });
  }

  try {
    const session = stripeEvent.data.object;
    if (session.payment_status !== 'paid') return json(200, { received: true, unpaid: true });
    const { playerId, livesQuantity, priceCents } = session.metadata || {};
    if (!playerId || !livesQuantity) return json(200, { received: true, noMetadata: true });

    // Idempotency: one credit per Checkout session.
    const existing = await sb(
      `transactions?stripe_session_id=eq.${session.id}&select=id`
    );
    if (existing && existing.length) return json(200, { received: true, duplicate: true });

    const player = await getOrCreatePlayer(playerId);
    const qty = Number(livesQuantity);
    const { livesDelta, tokensDelta } = creditLives(player, qty);
    await savePlayer(player);
    await addTransaction(player.id, {
      kind: 'stripe_credit',
      description: `Stripe purchase: ${qty} ${qty === 1 ? 'life' : 'lives'} credited ($${((Number(priceCents) || 0) / 100).toFixed(2)})`,
      lives_delta: livesDelta, tokens_delta: tokensDelta,
      stripe_session_id: session.id,
    });
    return json(200, { received: true, credited: qty });
  } catch (err) {
    return json(500, { error: String(err.message || err) });
  }
};
