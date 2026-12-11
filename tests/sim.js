/**
 * 밸런스 시뮬레이션: 서버 봇 AI끼리 엔진을 직접 돌려 캐릭터별 승률을 잰다.
 * 5인전 목표 승률: 캐릭터당 15~25%.
 * 실행: npm run sim  [-- <5인전 판수> <3·4인전 판수>]
 */
import { createGame, applyAction, actorId, GameError } from '../server/game/engine.js';
import { createSeededRng } from '../server/game/rng.js';
import { CHARACTER_IDS, BALANCE } from '../server/game/characters.js';
import { chooseBotAction } from '../server/game/bot.js';

// 튜닝용: BALANCE_OVERRIDE='{"duliHeal":3}' npm run sim
if (process.env.BALANCE_OVERRIDE) Object.assign(BALANCE, JSON.parse(process.env.BALANCE_OVERRIDE));

const NOW = () => 1700000000000;

export function runGame(chars, rng) {
  const roster = chars.map((c, i) => ({ id: `P${i}`, nickname: `P${i}`, charId: c, isBot: true }));
  const state = createGame(roster, rng, NOW);
  let guard = 0;
  while (state.status === 'active' && ++guard < 5000) {
    const actor = actorId(state);
    const action = chooseBotAction(state, actor, rng);
    try {
      applyAction(state, actor, action, rng, NOW);
    } catch (err) {
      if (!(err instanceof GameError)) throw err;
      applyAction(state, actor, state.pending ? { type: 'defend', cardIds: [] } : { type: 'pass' }, rng, NOW);
    }
  }
  if (state.status !== 'ended') return { winner: null, turns: state.turnCount, stalled: true };
  const winner = state.winnerId ? state.players[state.winnerId].charId : null;
  return { winner, turns: state.turnCount, stalled: false };
}

function report(title, games, results) {
  const wins = Object.fromEntries(CHARACTER_IDS.map((c) => [c, 0]));
  const played = Object.fromEntries(CHARACTER_IDS.map((c) => [c, 0]));
  let draws = 0;
  let stalls = 0;
  const turns = [];
  for (const { chars, res } of results) {
    for (const c of chars) played[c]++;
    if (res.stalled) stalls++;
    else if (res.winner) wins[res.winner]++;
    else draws++;
    turns.push(res.turns);
  }
  turns.sort((a, b) => a - b);
  console.log(`\n=== ${title} (${games}판) ===`);
  for (const c of CHARACTER_IDS) {
    const rate = played[c] ? (wins[c] / played[c]) * 100 : 0;
    console.log(`  ${c.padEnd(7)} 승률 ${rate.toFixed(1).padStart(5)}%  (${wins[c]}/${played[c]})`);
  }
  console.log(`  무승부 ${draws}, 미종료 ${stalls}, 턴 수 중앙값 ${turns[turns.length >> 1]}, 90% ${turns[Math.floor(turns.length * 0.9)]}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const n5 = Number(process.argv[2]) || 4000;
  const nSmall = Number(process.argv[3]) || 3000;
  const rng = createSeededRng(20250101);

  const r5 = [];
  for (let i = 0; i < n5; i++) r5.push({ chars: CHARACTER_IDS, res: runGame(CHARACTER_IDS, rng) });
  report('5인전', n5, r5);

  for (const size of [3, 4]) {
    const rs = [];
    for (let i = 0; i < nSmall; i++) {
      const chars = rng.shuffle(CHARACTER_IDS).slice(0, size);
      rs.push({ chars, res: runGame(chars, rng) });
    }
    report(`${size}인전 (무작위 조합)`, nSmall, rs);
  }
}
