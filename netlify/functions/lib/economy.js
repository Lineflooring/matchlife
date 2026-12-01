// Shared server-side helpers for MATCHLIFE Netlify functions.
// Lives in a subfolder so Netlify does not expose it as an endpoint.

const SUPABASE_URL = process.env.SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

async function sb(path, options = {}) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: options.prefer || 'return=representation',
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Supabase ${res.status}: ${text}`);
  }
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

const PACKS = [
  { quantity: 1, priceCents: 149, label: 'Life x1' },
  { quantity: 3, priceCents: 399, label: 'Pack 3' },
  { quantity: 5, priceCents: 599, label: 'Pack 5', badge: 'BEST VALUE' },
  { quantity: 10, priceCents: 999, label: 'Pack 10', badge: 'BEST PRICE PER LIFE' },
];

const BOT_SELLERS = [
  { name: 'Kenji', rating: 4.9 }, { name: 'Nora', rating: 4.8 },
  { name: 'Marco', rating: 4.7 }, { name: 'LemonLuna', rating: 5.0 },
  { name: 'BerryQueen', rating: 4.9 }, { name: 'PixelPete', rating: 4.6 },
  { name: 'Sofia', rating: 4.8 }, { name: 'Diego', rating: 4.7 },
];

// Deterministic-ish bot marketplace: standard packs plus a few single lives
// priced inside the $0.80-$2.50 band.
function botListings() {
  const out = [];
  PACKS.forEach((p, i) => {
    const bot = BOT_SELLERS[i % BOT_SELLERS.length];
    out.push({
      id: `bot-pack-${p.quantity}`, sellerId: 'bot', sellerName: bot.name,
      sellerRating: bot.rating, quantity: p.quantity, priceCents: p.priceCents,
      badge: p.badge || null, isBot: true,
    });
  });
  [99, 129, 149, 189].forEach((price, i) => {
    const bot = BOT_SELLERS[(i + 3) % BOT_SELLERS.length];
    out.push({
      id: `bot-single-${i}`, sellerId: 'bot', sellerName: bot.name,
      sellerRating: bot.rating, quantity: 1, priceCents: price, badge: null, isBot: true,
    });
  });
  return out;
}

const REGEN_STEPS_MIN = [30, 45, 60]; // escalates within the day

// Applies life regeneration up to the cap based on elapsed time.
function applyRegen(player, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  if (player.regen_day !== today) { player.regens_today = 0; player.regen_day = today; }
  if (player.lives >= player.lives_cap) { player.next_life_at = null; return player; }
  if (!player.next_life_at) {
    const step = REGEN_STEPS_MIN[Math.min(player.regens_today, REGEN_STEPS_MIN.length - 1)];
    player.next_life_at = new Date(now.getTime() + step * 60000).toISOString();
    return player;
  }
  let nextAt = new Date(player.next_life_at).getTime();
  while (player.lives < player.lives_cap && nextAt <= now.getTime()) {
    player.lives += 1;
    player.regens_today += 1;
    if (player.lives >= player.lives_cap) { player.next_life_at = null; nextAt = null; break; }
    const step = REGEN_STEPS_MIN[Math.min(player.regens_today, REGEN_STEPS_MIN.length - 1)];
    nextAt = nextAt + step * 60000;
    player.next_life_at = new Date(nextAt).toISOString();
  }
  return player;
}

// Starts the regen clock after a life is spent.
function scheduleRegen(player, now = new Date()) {
  if (player.lives < player.lives_cap && !player.next_life_at) {
    const step = REGEN_STEPS_MIN[Math.min(player.regens_today, REGEN_STEPS_MIN.length - 1)];
    player.next_life_at = new Date(now.getTime() + step * 60000).toISOString();
  }
}

async function getOrCreatePlayer(id, name) {
  const rows = await sb(`players?id=eq.${id}&select=*`);
  if (rows && rows.length) {
    const p = applyRegen(rows[0]);
    await savePlayer(p);
    return p;
  }
  const referral = 'ML-' + id.replace(/-/g, '').slice(0, 6).toUpperCase();
  const fresh = {
    id, name: name || 'Player', lives: 5, lives_cap: 5, next_life_at: null,
    regens_today: 0, regen_day: new Date().toISOString().slice(0, 10),
    tokens: 0, wallet_cents: 500, earned_cents: 0, platform_fees_cents: 0,
    highest_level: 0, best_score: 0, stars: {}, streak: 0, last_play_day: null,
    quest_day: null, quest_done: false, guided_sale_done: false,
    early_token_done: false, referral_code: referral, referrals: 0,
  };
  const created = await sb('players', { method: 'POST', body: JSON.stringify(fresh) });
  return created[0];
}

async function savePlayer(p) {
  p.updated_at = new Date().toISOString();
  await sb(`players?id=eq.${p.id}`, { method: 'PATCH', body: JSON.stringify(p) });
  return p;
}

async function addTransaction(playerId, tx) {
  await sb('transactions', {
    method: 'POST',
    body: JSON.stringify({ player_id: playerId, ...tx }),
    prefer: 'return=minimal',
  });
}

// Credits purchased lives: fill play lives to the cap, overflow becomes tokens.
function creditLives(player, quantity) {
  let livesDelta = 0, tokensDelta = 0;
  const room = Math.max(0, player.lives_cap - player.lives);
  livesDelta = Math.min(room, quantity);
  tokensDelta = quantity - livesDelta;
  player.lives += livesDelta;
  player.tokens += tokensDelta;
  if (player.lives >= player.lives_cap) player.next_life_at = null;
  return { livesDelta, tokensDelta };
}

function publicState(player, listings, transactions) {
  return {
    player: {
      id: player.id, name: player.name, lives: player.lives, livesCap: player.lives_cap,
      nextLifeAt: player.next_life_at, tokens: player.tokens,
      walletCents: player.wallet_cents, earnedCents: player.earned_cents,
      platformFeesCents: player.platform_fees_cents,
      highestLevel: player.highest_level, bestScore: player.best_score,
      stars: player.stars || {}, streak: player.streak,
      questDone: player.quest_done, guidedSaleDone: player.guided_sale_done,
      referralCode: player.referral_code, referrals: player.referrals,
    },
    listings,
    transactions,
    packs: PACKS,
  };
}

const json = (statusCode, body) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

module.exports = {
  sb, PACKS, botListings, applyRegen, scheduleRegen, getOrCreatePlayer,
  savePlayer, addTransaction, creditLives, publicState, json,
};
