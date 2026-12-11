/**
 * 밸런스 시뮬레이션: 서버 봇 AI끼리 엔진을 직접 돌려 캐릭터별 승률/판 길이를 잰다.
 * 실행: npm run sim -- [5인전 판수] [3·4인전 판수] [--rules classic|v3] [--no-events] [--no-ghost] [--seed N]
 *  - 기본 v3, 혼돈 이벤트/유령 켬.
 *  - --rules classic 출력은 v2 시절 `npm run sim` 과 바이트 동일 (tests/fixtures/sim-classic.txt)
 */
import {
  createGame, applyAction, actorId, GameError, drainEvents, resolveWillDefault, RULES_CLASSIC, RULES_V3,
} from '../server/game/engine.js';
import { createSeededRng } from '../server/game/rng.js';
import { CHARACTER_IDS, BALANCE } from '../server/game/characters.js';
import { chooseBotAction, chooseBotGhostAction } from '../server/game/bot.js';
import { paceMs } from '../server/game/pacing.js';
import { HEAT, SWING, GRUDGE } from '../server/game/cards.js';

const CARD_CONSTS = { HEAT, SWING, GRUDGE };

// 튜닝용: BALANCE_OVERRIDE='{"duliHeal":3}' npm run sim
if (process.env.BALANCE_OVERRIDE) Object.assign(BALANCE, JSON.parse(process.env.BALANCE_OVERRIDE));
// 튜닝용: RULES_OVERRIDE='{"maxHp":34}' npm run sim
const RULES_OVERRIDE = process.env.RULES_OVERRIDE ? JSON.parse(process.env.RULES_OVERRIDE) : {};
// 튜닝용: CARDS_OVERRIDE='{"HEAT":{"startRound":4}}' npm run sim  (cards.js 상수 객체 덮어쓰기)
if (process.env.CARDS_OVERRIDE) {
  for (const [k, v] of Object.entries(JSON.parse(process.env.CARDS_OVERRIDE))) Object.assign(CARD_CONSTS[k], v);
}

const NOW = () => 1700000000000;
const BOT_TURN = 1000;
const BOT_CHAIN = 650;
const BOT_DEFENSE = 650;

const median = (arr) => {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  return s[s.length >> 1];
};

export function runGame(chars, rng, rules = RULES_V3) {
  const roster = chars.map((c, i) => ({ id: `P${i}`, nickname: `P${i}`, charId: c, isBot: true }));
  const state = createGame(roster, rng, NOW, { rules });
  const m = {
    fallbacks: 0, swings: 0, redirects: 0, perfects: 0, haunts: 0, tickerBooms: 0, big10: 0, big15: 0,
    firstOut: null, finalTwoTurn: null, idleMs: 0,
  };
  let lastActor = null;
  let lastTurn = -1;
  const scan = (events) => {
    for (const ev of events) {
      if (ev.type === 'attack' && ev.swing) m.swings++;
      else if (ev.type === 'redirect') m.redirects++;
      else if (ev.type === 'perfect') m.perfects++;
      else if (ev.type === 'haunt') m.haunts++;
      else if (ev.type === 'tickerBoom') m.tickerBooms++;
      else if (ev.type === 'damage' && ev.by === 'weapon') {
        if (ev.amount >= 10) m.big10++;
        if (ev.amount >= 15) m.big15++;
      } else if (ev.type === 'death' && m.firstOut === null) m.firstOut = state.turnCount;
      else if (ev.type === 'finalTwo') m.finalTwoTurn = state.turnCount;
    }
  };
  drainEvents(state);
  let guard = 0;
  while (state.status === 'active' && ++guard < 5000) {
    // 유령 봇: 픽/찜 (최대 2번), 유언장은 기본값으로 즉시
    for (const id of state.order) {
      for (let k = 0; k < 2 && state.status === 'active'; k++) {
        const ga = chooseBotGhostAction(state, id, rng);
        if (!ga) break;
        try { applyAction(state, id, ga, rng, NOW); } catch (err) { if (!(err instanceof GameError)) throw err; m.fallbacks++; break; }
      }
    }
    while (state.wills.length && state.status === 'active') resolveWillDefault(state, state.wills[0].fromId, rng, NOW);
    if (state.status !== 'active') break;
    scan(drainEvents(state));

    const actor = actorId(state);
    const defending = !!state.pending;
    const tempo = defending ? BOT_DEFENSE : (lastActor === actor && lastTurn === state.turnCount ? BOT_CHAIN : BOT_TURN);
    lastActor = actor;
    lastTurn = state.turnCount;
    const action = chooseBotAction(state, actor, rng);
    try {
      applyAction(state, actor, action, rng, NOW);
    } catch (err) {
      if (!(err instanceof GameError)) throw err;
      m.fallbacks++;
      applyAction(state, actor, state.pending ? { type: 'defend', cardIds: [] } : { type: 'pass' }, rng, NOW);
    }
    const events = drainEvents(state);
    scan(events);
    m.idleMs += Math.max(tempo, paceMs(events) + 250);
  }
  if (state.status !== 'ended') return { winner: null, turns: state.turnCount, stalled: true, m };
  const winner = state.winnerId ? state.players[state.winnerId].charId : null;
  m.duel = m.finalTwoTurn === null ? 0 : state.turnCount - m.finalTwoTurn;
  return { winner, turns: state.turnCount, stalled: false, m };
}

function report(title, games, results, extra) {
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
  if (!extra) return;
  const ms = results.map((r) => r.res.m);
  const avg = (k) => (ms.reduce((s, x) => s + x[k], 0) / ms.length).toFixed(2);
  console.log(`  fallbacks ${ms.reduce((s, x) => s + x.fallbacks, 0)}, 최대 턴 ${turns[turns.length - 1]}, 첫 탈락 턴 중앙값 ${median(ms.filter((x) => x.firstOut !== null).map((x) => x.firstOut))}, 결승 구간 중앙값 ${median(ms.filter((x) => x.duel !== undefined).map((x) => x.duel))}`);
  console.log(`  판당 평균: 스윙 ${avg('swings')}, 떠넘기기 ${avg('redirects')}, 칼방어 ${avg('perfects')}, 찜 ${avg('haunts')}, 도시락 폭발 ${avg('tickerBooms')}, 10+ 피해 ${avg('big10')}, 15+ 피해 ${avg('big15')}`);
  console.log(`  추정 무인 진행 시간 중앙값 ${Math.round(median(ms.map((x) => x.idleMs)) / 1000)}초`);
}

function parseArgs(argv) {
  const opts = { n5: 0, nSmall: 0, rules: 'v3', events: true, ghost: true, seed: 20250101 };
  const nums = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--rules') opts.rules = argv[++i];
    else if (a.startsWith('--rules=')) opts.rules = a.slice(8);
    else if (a === '--no-events') opts.events = false;
    else if (a === '--no-ghost') opts.ghost = false;
    else if (a === '--seed') opts.seed = Number(argv[++i]);
    else if (a.startsWith('--seed=')) opts.seed = Number(a.slice(7));
    else nums.push(Number(a));
  }
  opts.n5 = nums[0] || 4000;
  opts.nSmall = nums[1] || 3000;
  return opts;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = parseArgs(process.argv.slice(2));
  const classic = opts.rules === 'classic';
  const rules = classic ? RULES_CLASSIC : { ...RULES_V3, events: opts.events, ghost: opts.ghost, ...RULES_OVERRIDE };
  const rng = createSeededRng(opts.seed);
  const extra = !classic;

  const r5 = [];
  for (let i = 0; i < opts.n5; i++) r5.push({ chars: CHARACTER_IDS, res: runGame(CHARACTER_IDS, rng, rules) });
  report('5인전', opts.n5, r5, extra);

  for (const size of [3, 4]) {
    const rs = [];
    for (let i = 0; i < opts.nSmall; i++) {
      const chars = rng.shuffle(CHARACTER_IDS).slice(0, size);
      rs.push({ chars, res: runGame(chars, rng, rules) });
    }
    report(`${size}인전 (무작위 조합)`, opts.nSmall, rs, extra);
  }
}
