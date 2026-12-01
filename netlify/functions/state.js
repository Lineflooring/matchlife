// GET /.netlify/functions/state?playerId=<uuid>&name=<name>
// Returns the full player state, the marketplace (bot listings + open player
// listings) and the last 20 wallet transactions.
const {
  sb, botListings, getOrCreatePlayer, publicState, json,
} = require('./lib/economy');

exports.handler = async (event) => {
  try {
    const { playerId, name } = event.queryStringParameters || {};
    if (!playerId) return json(400, { error: 'playerId required' });
    const player = await getOrCreatePlayer(playerId, name);

    const openRows = await sb(
      `listings?status=eq.open&seller_id=neq.${playerId}&select=*&order=price_cents.asc&limit=30`
    );
    const playerListings = (openRows || []).map((l) => ({
      id: l.id, sellerId: l.seller_id, sellerName: l.seller_name, sellerRating: 5.0,
      quantity: l.quantity, priceCents: l.price_cents, badge: null, isBot: false,
    }));
    const myRows = await sb(
      `listings?seller_id=eq.${playerId}&status=eq.open&select=*&order=created_at.desc`
    );
    const myListings = (myRows || []).map((l) => ({
      id: l.id, quantity: l.quantity, priceCents: l.price_cents, createdAt: l.created_at,
    }));

    const txRows = await sb(
      `transactions?player_id=eq.${playerId}&select=*&order=created_at.desc&limit=20`
    );
    const transactions = (txRows || []).map((t) => ({
      kind: t.kind, description: t.description, amountCents: t.amount_cents,
      sellerShareCents: t.seller_share_cents, platformShareCents: t.platform_share_cents,
      livesDelta: t.lives_delta, tokensDelta: t.tokens_delta, createdAt: t.created_at,
    }));

    const state = publicState(player, [...botListings(), ...playerListings], transactions);
    state.myListings = myListings;
    return json(200, state);
  } catch (err) {
    return json(500, { error: String(err.message || err) });
  }
};
