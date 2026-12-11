/**
 * 시상식 결과 카드 (FUN_SPEC F19 / 5.1.9). 순수 함수: 게임 종료 상태 → recap.
 * 순위, 1인 1칭호, 상세 수치, 명장면 최대 3줄, 한 줄 요약, 유령 우승 픽 결과.
 */
import { cardDef } from './cards.js';

/** [통계 키, 칭호, 최소값, detail 문구] - 이 순서로 수여 */
const TITLES = [
  ['stolen', '손버릇', 2, (n) => `훔친 카드 ${n}장`],
  ['redirects', '떠넘기기 장인', 2, (n) => `${n}번 떠넘김`],
  ['tickerPasses', '도시락 배달부', 2, (n) => `도시락 ${n}번 배달`],
  ['lowHpTurns', '좀비', 3, (n) => `HP 5 이하로 ${n}턴 버팀`],
  ['swings', '도박사', 3, (n) => `풀스윙 ${n}번`],
  ['whiffs', '허리 조심', 2, (n) => `헛스윙 ${n}번`],
  ['perfects', '칼각', 2, (n) => `칼방어 ${n}번`],
  ['prays', '기도 메타', 3, (n) => `기도 ${n}번`],
  ['misses', '허공 가르기', 3, (n) => `빗나감 ${n}번`],
  ['bigHit', '한 방 인생', 10, (n) => `한 방에 ${n}`],
  ['kills', '막타 장인', 2, (n) => `${n}킬`],
  ['healed', '반창고 부자', 14, (n) => `회복 ${n}`],
  ['items', '아이템 중독', 6, (n) => `아이템 ${n}개`],
  ['blocked', '인간 방파제', 14, (n) => `막은 피해 ${n}`],
  ['targeted', '동네북', 8, (n) => `${n}번 지목당함`],
  ['dealt', '딜 깡패', 24, (n) => `준 피해 ${n}`],
  ['hauntsSent', '참견왕', 3, (n) => `참견 ${n}번`],
];

function cardLabel(card, count) {
  const name = cardDef(card)?.name ?? card;
  return count > 1 ? `${name} x${count}` : name;
}

export function buildRecap(state) {
  const players = Object.values(state.players);
  const nick = (id) => state.players[id]?.nickname ?? '?';
  const winner = state.winnerId ? state.players[state.winnerId] : null;

  // 순위: 승자 → 늦게 죽은 순
  const dead = players.filter((p) => !p.alive).sort((a, b) => (b.stats.deathOrder ?? 0) - (a.stats.deathOrder ?? 0));
  const ordered = [...(winner ? [winner] : []), ...dead];

  // 칭호
  const titles = new Map(); // id -> {title, detail}
  for (const [key, title, min, detail] of TITLES) {
    const cands = ordered.filter((p) => !titles.has(p.id));
    if (!cands.length) break;
    const best = Math.max(...cands.map((p) => p.stats[key] || 0));
    if (best < min) continue;
    const holders = cands.filter((p) => (p.stats[key] || 0) === best);
    if (holders.length !== 1) continue;
    titles.set(holders[0].id, { title, detail: detail(best) });
  }
  const untitled = () => ordered.filter((p) => !titles.has(p.id));
  const peace = untitled().filter((p) => p.stats.turns >= 4 && p.stats.dealt <= 6);
  if (peace.length === 1) titles.set(peace[0].id, { title: '평화주의자', detail: '평화를 사랑함' });
  const sharp = untitled().find((p) => p.ghost && p.ghost.pick && p.ghost.pick === state.winnerId && p.ghost.pickAlive >= 3);
  if (sharp) titles.set(sharp.id, { title: '족집게', detail: '우승자를 맞힘' });
  const firstOut = dead.length ? dead[dead.length - 1] : null;
  if (firstOut && !titles.has(firstOut.id)) titles.set(firstOut.id, { title: '광탈', detail: `${firstOut.deathTurn}턴 만에 퇴장` });
  const lastOut = dead.length ? dead[0] : null;
  if (lastOut && !titles.has(lastOut.id)) titles.set(lastOut.id, { title: '아까운 2등', detail: '끝까지 버팀' });
  for (const p of ordered) if (!titles.has(p.id)) titles.set(p.id, { title: '무난한 시민', detail: '딱히 한 게 없다' });

  const ranking = ordered.map((p) => ({
    id: p.id,
    place: p.place ?? (p.alive ? 1 : null),
    title: titles.get(p.id).title,
    detail: titles.get(p.id).detail,
    dealt: p.stats.dealt,
    taken: p.stats.taken,
    blocked: p.stats.blocked,
    healed: p.stats.healed,
    kills: p.stats.kills,
    killerId: p.killerId,
    deathTurn: p.deathTurn,
  }));

  // 명장면
  const highlights = [];
  const mh = state.stats.maxHit;
  if (mh) {
    highlights.push({ kind: 'bigHit', text: `최고의 한 방: ${nick(mh.fromId)} -> ${nick(mh.targetId)} [${cardLabel(mh.card, mh.count)}] ${mh.amount}` });
  }
  let feud = null;
  for (let i = 0; i < players.length; i++) {
    for (let j = i + 1; j < players.length; j++) {
      const a = players[i];
      const b = players[j];
      const n = (a.stats.hitsOn[b.id] || 0) + (b.stats.hitsOn[a.id] || 0);
      if (n >= 6 && (!feud || n > feud.n)) feud = { a, b, n };
    }
  }
  if (feud) highlights.push({ kind: 'feud', text: `${feud.a.nickname} 와 ${feud.b.nickname}, 서로 ${feud.n}대` });
  const fb = state.stats.firstBlood;
  if (fb) {
    highlights.push({
      kind: 'firstBlood',
      text: fb.killerId ? `${fb.turn}턴, ${nick(fb.killerId)}이(가) ${nick(fb.targetId)}을(를) 보냄` : `${fb.turn}턴, ${nick(fb.targetId)} 첫 탈락`,
    });
  }

  // 한 줄 요약
  let summary;
  if (winner && winner.stats.minHp !== null && winner.stats.minHp <= 3) summary = `승자는 HP ${winner.stats.minHp}까지 몰렸었다`;
  else if (mh && mh.amount >= 15) summary = `최고의 한 방은 무려 ${mh.amount}`;
  else summary = `선두가 ${state.stats.leadChanges}번 바뀐 판`;

  const picks = players.filter((p) => p.ghost && p.ghost.pick)
    .map((p) => ({ ghostId: p.id, pickId: p.ghost.pick, correct: p.ghost.pick === state.winnerId }));

  return {
    turns: state.turnCount,
    rounds: state.round,
    durationMs: Math.max(0, (state.endedAt ?? state.startedAt) - state.startedAt),
    ranking,
    highlights: highlights.slice(0, 3),
    summary,
    picks,
  };
}
