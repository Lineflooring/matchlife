// POST /.netlify/functions/create-checkout  { playerId, quantity }
// Creates a Stripe Checkout session (TEST mode) for one of the standard
// "MATCHLIFE Lives" prices. The webhook credits the lives after payment.
const Stripe = require('stripe');
const { PACKS, json } = require('./lib/economy');

const PRICE_ENV = {
  1: 'STRIPE_PRICE_LIFE_X1',
  3: 'STRIPE_PRICE_PACK_3',
  5: 'STRIPE_PRICE_PACK_5',
  10: 'STRIPE_PRICE_PACK_10',
};

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  try {
    const { playerId, quantity } = JSON.parse(event.body || '{}');
    const pack = PACKS.find((p) => p.quantity === Number(quantity));
    if (!playerId || !pack) return json(400, { error: 'playerId and a valid quantity (1, 3, 5, 10) required' });
    const priceId = process.env[PRICE_ENV[pack.quantity]];
    if (!priceId) return json(500, { error: `Missing env var ${PRICE_ENV[pack.quantity]}` });
    if (!process.env.STRIPE_SECRET_KEY) return json(500, { error: 'Missing STRIPE_SECRET_KEY' });

    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    const site = process.env.SITE_URL || `https://${event.headers.host}`;
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${site}/?checkout=success&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${site}/?checkout=cancelled`,
      metadata: {
        playerId,
        livesQuantity: String(pack.quantity),
        priceCents: String(pack.priceCents),
        product: 'MATCHLIFE Lives',
      },
    });
    return json(200, { url: session.url, sessionId: session.id });
  } catch (err) {
    return json(500, { error: String(err.message || err) });
  }
};
