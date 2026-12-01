// POST /.netlify/functions/action  { playerId, action, ... }
// Economy/game actions: startLevel, finishLevel, convertToken, listTokens,
// cancelListing, buyWithWallet, claimQuest, simulateReferral, guidedSale.
const {
  sb, PACKS, botListings, getOrCreatePlayer, savePlayer, addTransaction,
  creditLives, scheduleRegen, json,
} = require('./lib/economy');

const BOT_BUYER_NAMES = ['Nora', 'Kenji', 'Sofia', 'Marco', 'PixelPete', 'Diego'];

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'POST only' });
  try {
    const body = JSON.parse(event.body || '{}');
    const { playerId, action } = body;
    if (!playerId || !action) return json(400, { error: 'playerId and action required' });
    const player = await getOrCreatePlayer(playerId, body.name);
    const today = new Date().toISOString().slice(0, 10);
    let message = '';

    switch (action) {
      case 'startLevel': {
        if (player.lives <= 0) return json(409, { error: 'No lives left' });
        message = 'Level started';
        break;
      }

      case 'finishLevel': {
        const level = Number(body.level) || 1;
        const score = Number(body.score) || 0;
        const won = !!body.won;
        const starsEarned = Math.max(0, Math.min(3, Number(body.stars) || 0));
        if (!won) {
          player.lives = Math.max(0, player.lives - 1);
          scheduleRegen(player);
          message = 'Level failed: 1 life spent';
          break;
        }
        // Win bookkeeping
        player.highest_level = Math.max(player.highest_level, level);
        player.best_score = Math.max(player.best_score, score);
        const stars = player.stars || {};
        if (starsEarned > (stars[level] || 0)) stars[level] = starsEarned;
        player.stars = stars;
        if (player.last_play_day !== today) {
          const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
          player.streak = player.last_play_day === yesterday ? player.streak + 1 : 1;
          player.last_play_day = today;
        }
        await sb('level_progress', {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify({
            player_id: player.id, level, stars: starsEarned,
            best_score: score, wins: 1, updated_at: new Date().toISOString(),
          }),
        });
        // Token grants: level 3 first time (early taste), then every 5 levels.
        if (level === 3 && !player.early_token_done) {
          player.early_token_done = true;
          player.tokens += 1;
          await addTransaction(player.id, {
            kind: 'token_grant', description: 'Life Token: first boss level (level 3)',
            tokens_delta: 1,
          });
          message = 'You earned a Life Token!';
        } else if (level % 5 === 0) {
          player.tokens += 1;
          await addTransaction(player.id, {
            kind: 'token_grant', description: `Life Token: boss level ${level}`,
            tokens_delta: 1,
          });
          message = 'Boss cleared: +1 Life Token';
        } else {
          message = 'Level complete';
        }
        break;
      }

      case 'convertToken': {
        if (player.tokens <= 0) return json(409, { error: 'No tokens in the Life Bank' });
        if (player.lives >= player.lives_cap) return json(409, { error: 'Lives are full' });
        player.tokens -= 1;
        player.lives += 1;
        if (player.lives >= player.lives_cap) player.next_life_at = null;
        await addTransaction(player.id, {
          kind: 'token_convert', description: 'Converted 1 Life Token into a life',
          lives_delta: 1, tokens_delta: -1,
        });
        message = 'Token converted into a life';
        break;
      }

      case 'listTokens': {
        const quantity = Number(body.quantity);
        const pack = PACKS.find((p) => p.quantity === quantity);
        if (!pack) return json(400, { error: 'Invalid pack size' });
        const priceCents = Number(body.priceCents) || pack.priceCents;
        const perLife = priceCents / quantity;
        if (perLife < 75 || perLife > 260) {
          return json(400, { error: 'Price per life must stay between $0.75 and $2.60' });
        }
        if (player.tokens < quantity) return json(409, { error: 'Not enough tokens' });
        player.tokens -= quantity;
        await sb('listings', {
          method: 'POST',
          body: JSON.stringify({
            seller_id: player.id, seller_name: player.name,
            quantity, price_cents: priceCents,
          }),
          prefer: 'return=minimal',
        });
        message = `Listed ${quantity} ${quantity === 1 ? 'life' : 'lives'} for sale`;
        break;
      }

      case 'cancelListing': {
        const rows = await sb(
          `listings?id=eq.${body.listingId}&seller_id=eq.${player.id}&status=eq.open&select=*`
        );
        if (!rows || !rows.length) return json(404, { error: 'Listing not found' });
        const listing = rows[0];
        await sb(`listings?id=eq.${listing.id}`, {
          method: 'PATCH', body: JSON.stringify({ status: 'cancelled' }), prefer: 'return=minimal',
        });
        player.tokens += listing.quantity;
        message = 'Listing cancelled, tokens returned';
        break;
      }

      case 'buyWithWallet': {
        // Demo-wallet purchase from the simulated marketplace (bots or players).
        const all = botListings();
        let listing = all.find((l) => l.id === body.listingId);
        let dbListing = null;
        if (!listing) {
          const rows = await sb(`listings?id=eq.${body.listingId}&status=eq.open&select=*`);
          if (rows && rows.length) {
            dbListing = rows[0];
            listing = {
              id: dbListing.id, sellerName: dbListing.seller_name,
              quantity: dbListing.quantity, priceCents: dbListing.price_cents, isBot: false,
            };
          }
        }
        if (!listing) return json(404, { error: 'Listing no longer available' });
        if (player.wallet_cents < listing.priceCents) {
          return json(409, { error: 'Not enough demo wallet balance' });
        }
        const sellerShare = Math.floor(listing.priceCents / 2);
        const platformShare = listing.priceCents - sellerShare;
        player.wallet_cents -= listing.priceCents;
        player.platform_fees_cents += platformShare;
        const { livesDelta, tokensDelta } = creditLives(player, listing.quantity);
        if (dbListing) {
          await sb(`listings?id=eq.${dbListing.id}`, {
            method: 'PATCH',
            body: JSON.stringify({
              status: 'sold', buyer_id: player.id, sold_at: new Date().toISOString(),
            }),
            prefer: 'return=minimal',
          });
          // Credit the human seller their 50%.
          const sellers = await sb(`players?id=eq.${dbListing.seller_id}&select=*`);
          if (sellers && sellers.length) {
            const seller = sellers[0];
            seller.wallet_cents += sellerShare;
            seller.earned_cents += sellerShare;
            await savePlayer(seller);
            await addTransaction(seller.id, {
              kind: 'sell',
              description: `Sold ${listing.quantity} ${listing.quantity === 1 ? 'life' : 'lives'} to ${player.name}: you kept 50% ($${(sellerShare / 100).toFixed(2)}), platform 50% ($${(platformShare / 100).toFixed(2)})`,
              amount_cents: sellerShare, seller_share_cents: sellerShare,
              platform_share_cents: platformShare,
            });
          }
        }
        await addTransaction(player.id, {
          kind: 'buy',
          description: `Bought ${listing.quantity} ${listing.quantity === 1 ? 'life' : 'lives'} from ${listing.sellerName} (seller 50% $${(sellerShare / 100).toFixed(2)} / platform 50% $${(platformShare / 100).toFixed(2)})`,
          amount_cents: -listing.priceCents, seller_share_cents: sellerShare,
          platform_share_cents: platformShare, lives_delta: livesDelta, tokens_delta: tokensDelta,
        });
        message = 'Purchase complete';
        break;
      }

      case 'guidedSale': {
        // One-time instant buyer for the player's first token, at $1.49.
        if (player.guided_sale_done) return json(409, { error: 'Guided sale already used' });
        if (player.tokens <= 0) return json(409, { error: 'No tokens to sell' });
        const priceCents = 149;
        const sellerShare = Math.floor(priceCents / 2);
        const platformShare = priceCents - sellerShare;
        player.tokens -= 1;
        player.wallet_cents += sellerShare;
        player.earned_cents += sellerShare;
        player.platform_fees_cents += platformShare;
        player.guided_sale_done = true;
        const buyer = BOT_BUYER_NAMES[player.referrals % BOT_BUYER_NAMES.length];
        await addTransaction(player.id, {
          kind: 'sell',
          description: `First sale to ${buyer}: you kept 50% ($${(sellerShare / 100).toFixed(2)}), platform 50% ($${(platformShare / 100).toFixed(2)})`,
          amount_cents: sellerShare, seller_share_cents: sellerShare,
          platform_share_cents: platformShare, tokens_delta: -1,
        });
        message = 'First sale complete!';
        break;
      }

      case 'claimQuest': {
        if (player.quest_day !== today) { player.quest_day = today; player.quest_done = false; }
        if (player.quest_done) return json(409, { error: 'Daily quest already claimed' });
        if (Number(body.levelsWonToday || 0) < 3) {
          return json(409, { error: 'Win 3 levels today to claim the quest token' });
        }
        player.quest_done = true;
        player.tokens += 1;
        await addTransaction(player.id, {
          kind: 'quest', description: 'Daily quest complete: +1 Life Token', tokens_delta: 1,
        });
        message = 'Daily quest: +1 Life Token';
        break;
      }

      case 'simulateReferral': {
        player.referrals += 1;
        player.tokens += 1;
        await addTransaction(player.id, {
          kind: 'referral', description: 'A friend joined with your code and reached level 5: +1 Life Token',
          tokens_delta: 1,
        });
        message = 'Referral bonus: +1 Life Token';
        break;
      }

      default:
        return json(400, { error: `Unknown action: ${action}` });
    }

    await savePlayer(player);
    return json(200, { ok: true, message });
  } catch (err) {
    return json(500, { error: String(err.message || err) });
  }
};
