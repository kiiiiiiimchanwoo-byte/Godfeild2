/**
 * 밸런스 시뮬레이션 (PHASE 6): 엔진을 직접 구동해 캐릭터별 승률 측정.
 * 5인전 목표 승률: 15~25% (SPEC 4).
 * 실행: npm run sim  [-- <5인전 판수> <3·4인전 판수>]
 */
import { createGame, applyAction, currentPlayer, livingPlayers } from '../server/game/engine.js';
import { createSeededRng } from '../server/game/rng.js';
import { CHARACTER_IDS, BALANCE } from '../server/game/characters.js';

// 튜닝용: BALANCE_OVERRIDE='{"kzmMax":5}' npm run sim
if (process.env.BALANCE_OVERRIDE) Object.assign(BALANCE, JSON.parse(process.env.BALANCE_OVERRIDE));

const NOW = () => 1700000000000;

/** 단순 봇 정책: 기본 공격 위주 + 가끔 스킬/궁극기 (e2e 봇과 동일 성향) */
function chooseAction(state, rng) {
  const me = currentPlayer(state);
  const enemies = livingPlayers(state).filter((p) => p.id !== me.id);
  if (!enemies.length) return { type: 'pass' };
  const pickEnemy = () => rng.pick(enemies);

  // KZM 헌금 회복: 무료 행동이므로 가능하면 우선 사용
  if (me.charId === 'KZM' && me.offering > 0 && !me.turnFlags.offeringHeal && me.hp < me.maxHp) {
    return { type: 'skill' };
  }

  const options = [];
  for (let i = 0; i < 5; i++) options.push({ type: 'basic', targetId: pickEnemy().id });

  if (me.charId === 'SETER') {
    const hackable = enemies.filter((e) => e.id !== me.lastHackTargetId);
    if (hackable.length) options.push({ type: 'skill', targetId: rng.pick(hackable).id });
  } else if (me.charId === 'DULI' && me.hp <= me.maxHp - 4) {
    options.push({ type: 'skill' }, { type: 'skill' }); // 체력이 깎이면 회복 선호
  }

  if (!me.ultUsed) {
    if (me.charId === 'SETER' || me.charId === 'KZM') options.push({ type: 'ultimate' });
    else if (me.charId === 'GAMJA' && livingPlayers(state).length >= 3) options.push({ type: 'ultimate' });
    else if (me.charId === 'DULI' || me.charId === 'JIPPER') options.push({ type: 'ultimate', targetId: pickEnemy().id });
  }
  return rng.pick(options);
}

function runGame(chars, rng) {
  const roster = chars.map((c, i) => ({ id: `P${i}`, nickname: `P${i}`, charId: c }));
  const state = createGame(roster, rng, NOW);
  let guard = 0;
  while (state.status === 'active' && ++guard < 2000) {
    const me = currentPlayer(state);
    const action = chooseAction(state, rng);
    try {
      applyAction(state, me.id, action, rng, NOW);
    } catch {
      applyAction(state, me.id, { type: 'pass' }, rng, NOW); // 봇 선택 오류 시 패스
    }
  }
  if (state.status !== 'ended') return { winner: null, turns: state.turnCount, stalled: true };
  const winnerChar = state.winnerId ? state.players[state.winnerId].charId : null;
  return { winner: winnerChar, turns: state.turnCount, stalled: false };
}

function simulate(label, games, pickChars, rng) {
  const wins = Object.fromEntries(CHARACTER_IDS.map((c) => [c, 0]));
  const plays = Object.fromEntries(CHARACTER_IDS.map((c) => [c, 0]));
  let draws = 0;
  let stalled = 0;
  let totalTurns = 0;

  for (let i = 0; i < games; i++) {
    const chars = pickChars(rng);
    for (const c of chars) plays[c]++;
    const result = runGame(chars, rng);
    totalTurns += result.turns;
    if (result.stalled) stalled++;
    else if (result.winner) wins[result.winner]++;
    else draws++;
  }

  console.log(`\n═══ ${label} — ${games.toLocaleString()}판 ═══`);
  console.log(`평균 턴 수: ${(totalTurns / games).toFixed(1)}  무승부: ${draws}  미종료: ${stalled}`);
  console.log('캐릭터     출전      승리     승률');
  const rows = [];
  for (const c of CHARACTER_IDS) {
    if (!plays[c]) continue;
    const rate = (wins[c] / plays[c]) * 100;
    rows.push({ char: c, plays: plays[c], wins: wins[c], rate });
    console.log(`${c.padEnd(8)} ${String(plays[c]).padStart(7)} ${String(wins[c]).padStart(8)} ${rate.toFixed(1).padStart(7)}%`);
  }
  return rows;
}

const argGames5 = Number(process.argv[2]) || 20000;
const argGamesSmall = Number(process.argv[3]) || 10000;

const rng = createSeededRng(20251210);

// 5인전: 전 캐릭터 출전
const rows5 = simulate('5인전 (전원 출전)', argGames5, () => CHARACTER_IDS.slice(), rng);

// 4인전 / 3인전: 무작위 고유 조합
const pickN = (n) => (r) => r.shuffle(CHARACTER_IDS).slice(0, n);
simulate('4인전 (무작위 조합)', argGamesSmall, pickN(4), rng);
simulate('3인전 (무작위 조합)', argGamesSmall, pickN(3), rng);

// 5인전 목표 승률 밴드(15~25%) 점검
console.log('\n═══ 5인전 목표 승률(15~25%) 점검 ═══');
let allInBand = true;
for (const row of rows5) {
  const inBand = row.rate >= 15 && row.rate <= 25;
  if (!inBand) allInBand = false;
  console.log(`${row.char.padEnd(8)} ${row.rate.toFixed(1)}%  ${inBand ? '✔ 범위 내' : '⚠ 범위 밖'}`);
}
console.log(allInBand
  ? '\n모든 캐릭터가 목표 범위(15~25%) 안에 있습니다.'
  : '\n⚠ 일부 캐릭터가 목표 범위를 벗어났습니다. 수치는 SPEC 고정값이므로 보고만 하고 임의 조정하지 않습니다.');
