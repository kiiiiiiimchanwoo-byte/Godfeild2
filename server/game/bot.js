/**
 * CHAOS FIELD 봇 AI (서버 전용). 자동 조종(AFK/오프라인 사람)도 같은 AI.
 *
 * 엔진 상태를 보고 "행동 요청"만 만든다. 판정은 engine.applyAction 이 똑같이 하므로
 * 봇도 규칙을 우회할 수 없다. 봇은 자기 손패만 보고(다른 사람 손패는 장수만 참고) 판단한다.
 * 모든 확률/무작위는 주입된 rng 로만.
 *
 * CLASSIC 규칙: v2 봇 그대로 (sim 바이트 동일).
 * V3 규칙 (FUN_SPEC 5.3): PREP(아이템 1장) → MAIN(마무리) 2단계, 겹쳐 치기/풀스윙/받아치기/칼방어/
 *   도시락/혼돈 이벤트/원한·현상범/유령까지 전부 쓴다.
 */
import { livingPlayers, weaponAtk, hitChance, activeEvent } from './engine.js';
import { BALANCE as B, abilityOf } from './characters.js';
import { cardDef, HAND_MAX, STACK_MAX, REDIRECT_MAX } from './cards.js';

const hasStatus = (p, type) => p.statuses.some((s) => s.type === type);

function handOf(me) {
  return me.hand.map((c) => ({ uid: c.uid, def: cardDef(c.id) }));
}

/* ═══════════════════════ CLASSIC (v2 그대로) ═══════════════════════ */

/** 공격 대상 점수: 높을수록 우선 (캐릭터 차별 없이 체력·손패 기준 + 약간의 무작위) */
function targetScore(enemy, atk, rng) {
  let score = 40 - enemy.hp;
  score -= enemy.hand.length * 0.5;                                 // 손패가 많으면 방어구도 많을 것
  if (atk > 0 && enemy.hp <= atk) score += 20;                      // 막타 가능성
  if (!enemy.connected) score += 1;
  return score + rng.int(0, 6);
}

function bestTarget(enemies, atk, rng) {
  let best = enemies[0];
  let bestScore = -Infinity;
  for (const e of enemies) {
    const s = targetScore(e, atk, rng);
    if (s > bestScore) { bestScore = s; best = e; }
  }
  return best;
}

function chooseBotActionClassic(state, botId, rng) {
  if (state.pending && state.pending.targetId === botId) return chooseBotDefenseClassic(state, botId);

  const me = state.players[botId];
  const enemies = livingPlayers(state).filter((p) => p.id !== botId);
  if (!me || !me.alive || enemies.length === 0) return { type: 'pass' };

  const hand = handOf(me);
  const lateGame = state.turnCount >= 60;
  const missing = me.maxHp - me.hp;
  const of = (pred) => hand.filter((c) => pred(c.def));
  const use = (c, target) => (target ? { type: 'use', cardId: c.uid, targetId: target.id } : { type: 'use', cardId: c.uid });

  // 0) SETER 해킹: 턴을 쓰지 않으니 쓸 수 있으면 먼저
  const ability = abilityOf(me.charId);
  if (ability?.key === 'hack' && !me.hackUsedTurn) {
    const hackable = enemies.filter((e) => e.id !== me.lastHackTargetId && !hasStatus(e, 'hacked'));
    if (hackable.length) return { type: 'ability', targetId: bestTarget(hackable, 0, rng).id };
  }

  // 1) 에너지 드링크: 턴이 이어지므로 공간만 있으면 바로
  const energy = of((d) => d.effect === 'draw')[0];
  if (energy && me.hand.length <= HAND_MAX - 2) return use(energy);

  // 2) 회복
  const heals = of((d) => d.effect === 'heal').sort((a, b) => a.def.amount - b.def.amount);
  const fitHeal = heals.find((c) => c.def.amount <= missing) ?? (me.hp <= 10 ? heals[heals.length - 1] : null);
  if (fitHeal && (me.hp <= 20 || missing >= fitHeal.def.amount + 2)) return use(fitHeal);
  const antidote = of((d) => d.effect === 'cleanse')[0];
  if (antidote && (hasStatus(me, 'dot') || hasStatus(me, 'blind') || hasStatus(me, 'hacked'))) return use(antidote);

  const weapons = of((d) => d.type === 'weapon').sort((a, b) => b.def.atk - a.def.atk);

  // 3) 막타: 관통 무기는 확실, 그 외엔 상대 손패가 적을 때
  for (const w of weapons) {
    const victim = enemies
      .filter((e) => e.hp <= w.def.atk && (w.def.pierce || e.hand.length <= 2))
      .filter((e) => !(e.charId === 'GAMJA' && !e.vantaUsed))[0];
    if (victim) return { type: 'attack', cardId: w.uid, targetId: victim.id };
  }

  // 4) 폭탄: 마무리 가능하거나 상대가 많을 때
  const bomb = of((d) => d.effect === 'bomb')[0];
  if (bomb && (enemies.some((e) => e.hp <= bomb.def.amount) || (enemies.length >= 3 && rng.chance(50)))) return use(bomb);

  // 5) DuLi 이동둘리주 (장기전에선 공격 위주)
  const canSing = ability?.key === 'song' && me.hp <= 16 && missing >= B.duliHeal && !lateGame;
  if (canSing && !(weapons.length && rng.chance(30))) return { type: 'ability' };

  // 6) 방해 아이템 (무기가 없거나, 가끔)
  const debuffs = of((d) => ['blind', 'sleep', 'poison', 'steal'].includes(d.effect));
  if (debuffs.length && (!weapons.length || rng.chance(25))) {
    const c = rng.pick(debuffs);
    const pool = enemies.filter((e) => {
      if (c.def.effect === 'steal') return e.hand.length > 0;
      if (c.def.effect === 'blind') return !hasStatus(e, 'blind');
      if (c.def.effect === 'sleep') return !hasStatus(e, 'exhaust');
      if (c.def.effect === 'poison') return !hasStatus(e, 'dot');
      return true;
    });
    if (pool.length) return use(c, bestTarget(pool, 0, rng));
  }

  // 7) 무기 공격 (실명 중이면 절반은 참는다)
  if (weapons.length && !(hasStatus(me, 'blind') && rng.chance(50))) {
    const w = weapons[0];
    return { type: 'attack', cardId: w.uid, targetId: bestTarget(enemies, w.def.atk, rng).id };
  }

  // 9) 남은 회복 카드
  if (heals.length && missing > 0) return use(heals[0]);
  if (canSing) return { type: 'ability' };

  // 10) 기도
  return { type: 'pray' };
}

/** 방어 선택: 공격을 다 막는 가장 작은 조합, 못 막으면 가진 걸 큰 순서로 */
function chooseBotDefenseClassic(state, botId) {
  const me = state.players[botId];
  const pend = state.pending;
  const armors = handOf(me).filter((c) => c.def.type === 'armor');
  if (!pend || pend.pierce || armors.length === 0) return { type: 'defend', cardIds: [] };
  const atk = pend.atk;

  // 큰 공격은 구르기로
  const roll = armors.find((c) => c.def.evade);
  if (roll && (atk >= 5 || atk >= me.hp)) return { type: 'defend', cardIds: [roll.uid] };

  const plain = armors.filter((c) => !c.def.evade);
  // 한 장으로 막을 수 있으면 가장 작은 것 (거울 방패 우선)
  const single = plain
    .filter((c) => c.def.def >= atk)
    .sort((a, b) => a.def.def - b.def.def || Number(!!b.def.reflect) - Number(!!a.def.reflect))[0];
  if (single) return { type: 'defend', cardIds: [single.uid] };

  // 여러 장: 큰 것부터 쌓되, 다 막으면 멈춘다
  const chosen = [];
  let sum = 0;
  for (const c of plain.sort((a, b) => b.def.def - a.def.def)) {
    if (sum >= atk) break;
    chosen.push(c.uid);
    sum += c.def.def;
  }
  return { type: 'defend', cardIds: chosen };
}

/* ═══════════════════════ V3 ═══════════════════════ */

/** V3 타깃 점수 (F2 분산 타게팅) */
function targetScoreV3(me, e, atk, rng) {
  return (me.grudgeId === e.id ? 6 : 0) + (e.wanted ? 4 : 0)
    + (e.hp - 15) * 0.3 + (e.hp <= 12 ? (12 - e.hp) * 1.5 + 6 : 0)
    - e.hand.length * 0.5 + (atk > 0 && e.hp <= atk ? 20 : 0)
    + (!e.connected ? 1 : 0) + rng.int(0, 6);
}

function pickTarget(state, me, enemies, atk, rng) {
  if (!state.rules.spreadTargeting) return bestTarget(enemies, atk, rng);
  let best = enemies[0];
  let bestScore = -Infinity;
  for (const e of enemies) {
    const s = targetScoreV3(me, e, atk, rng);
    if (s > bestScore) { bestScore = s; best = e; }
  }
  return best;
}

/** 같은 id 무기 묶음 후보: [{id, def, uids, n}] (n = 1..min(3, 보유)) */
function stackCandidates(state, me) {
  const groups = new Map();
  for (const c of handOf(me)) {
    if (c.def.type !== 'weapon') continue;
    if (!groups.has(c.def.id)) groups.set(c.def.id, { def: c.def, uids: [] });
    groups.get(c.def.id).uids.push(c.uid);
  }
  const out = [];
  for (const { def, uids } of groups.values()) {
    const maxN = state.rules.stack ? Math.min(STACK_MAX, uids.length) : 1;
    for (let n = 1; n <= maxN; n++) {
      if (me.sauce && n >= 3) continue; // SAUCE_STACK
      out.push({ def, n, uids: uids.slice(0, n) });
    }
  }
  return out;
}

function attackAction(cand, targetId, swing = false) {
  const a = cand.n === 1 ? { type: 'attack', cardId: cand.uids[0], targetId } : { type: 'attack', cardIds: cand.uids.slice(), targetId };
  if (swing) a.swing = true;
  return a;
}

function atkFor(state, me, cand, target, extra = {}) {
  const revenge = !!state.rules.grudge && !!target && me.grudgeId === target.id;
  return weaponAtk(state, cand.def, { count: cand.n, sauce: me.sauce, revenge, ...extra }).atk;
}

/** 풀스윙 기본 조건 (F4) */
function swingAllowed(state, me, cand) {
  return !!state.rules.swing && cand.n < 3 && !me.sauce && activeEvent(state) !== 'blackout'
    && !hasStatus(me, 'ticker') && me.hp > 2;
}

/** 공격 계획: 최대 atk 후보 (동률이면 적은 장수) + 대상 */
function bestPlay(state, me, enemies, rng) {
  let cands = stackCandidates(state, me);
  if (!cands.length) return null;
  let pool = enemies;
  if (hasStatus(me, 'ticker')) {
    // 도시락 보유: 관통 우선, 도시락 없는 적 중 손패 최소
    const pierce = cands.filter((c) => c.def.pierce);
    if (pierce.length) cands = pierce;
    const free = enemies.filter((e) => !hasStatus(e, 'ticker'));
    if (free.length) {
      const minHand = Math.min(...free.map((e) => e.hand.length));
      pool = free.filter((e) => e.hand.length === minHand);
    }
  }
  let best = null;
  let bestAtk = -1;
  for (const c of cands) {
    const a = atkFor(state, me, c, null);
    if (a > bestAtk || (a === bestAtk && c.n < best.n)) { best = c; bestAtk = a; }
  }
  const target = pickTarget(state, me, pool, bestAtk, rng);
  const baseAtk = weaponAtk(state, best.def, { count: best.n }).atk;
  return { cand: best, atk: bestAtk, baseAtk, target, pierce: !!best.def.pierce };
}

/** 내가 HP 단독 1등인가 */
function soleTop(state, me) {
  const alive = livingPlayers(state);
  return alive.every((p) => p.id === me.id || p.hp < me.hp);
}

function chooseBotActionV3(state, botId, rng) {
  const rules = state.rules;
  if (state.pending && state.pending.targetId === botId) return chooseBotDefense(state, botId, rng);

  const me = state.players[botId];
  const enemies = livingPlayers(state).filter((p) => p.id !== botId);
  if (!me || !me.alive || enemies.length === 0) return { type: 'pass' };

  const hand = handOf(me);
  const missing = me.maxHp - me.hp;
  const ev = activeEvent(state);
  const closed = ev === 'closed';
  const blackout = ev === 'blackout';
  const of = (pred) => hand.filter((c) => pred(c.def));
  const use = (c, target) => (target ? { type: 'use', cardId: c.uid, targetId: target.id } : { type: 'use', cardId: c.uid });
  const ability = abilityOf(me.charId);

  // 0) SETER 해킹
  if (ability?.key === 'hack' && !me.hackUsedTurn) {
    const hackable = enemies.filter((e) => e.id !== me.lastHackTargetId && !hasStatus(e, 'hacked'));
    if (hackable.length) return { type: 'ability', targetId: pickTarget(state, me, hackable, 0, rng).id };
  }

  // PREP: 아이템 1장
  if (rules.itemFree && !me.itemUsedTurn) {
    const plan = bestPlay(state, me, enemies, rng);
    const heals = of((d) => d.effect === 'heal').sort((a, b) => a.def.amount - b.def.amount);
    // a) 회복
    const fitHeal = heals.find((c) => c.def.amount <= missing) ?? (me.hp <= 10 ? heals[heals.length - 1] : null);
    const lightningTop = ev === 'lightning' && soleTop(state, me);
    if (fitHeal && missing > 0 && !closed && !lightningTop && (me.hp <= 20 || missing >= fitHeal.def.amount + 2)) return use(fitHeal);
    // b) 해독제
    const antidote = of((d) => d.effect === 'cleanse')[0];
    if (antidote && ['dot', 'blind', 'hacked', 'sealed'].some((t) => hasStatus(me, t))) return use(antidote);
    // c) 도시락
    const lunch = of((d) => d.effect === 'ticker')[0];
    if (lunch) {
      const free = enemies.filter((e) => !hasStatus(e, 'ticker'));
      if (free.length) return use(lunch, free.reduce((a, b) => (b.hp > a.hp ? b : a)));
    }
    // d) 폭탄
    const bomb = of((d) => d.effect === 'bomb')[0];
    if (bomb && (enemies.some((e) => e.hp <= bomb.def.amount) || enemies.length >= 2)) return use(bomb);
    // e) 순간접착제
    const glue = of((d) => d.effect === 'seal')[0];
    if (glue && plan && plan.atk >= 6 && !plan.pierce && !blackout && plan.target.hand.length >= 3
      && !hasStatus(plan.target, 'sealed')) return use(glue, plan.target);
    // f) 핫소스
    const sauce = of((d) => d.effect === 'sauce')[0];
    if (sauce && !me.sauce && plan && plan.cand.n < 3 && !hasStatus(me, 'blind') && plan.baseAtk >= 5) return use(sauce);
    // g) 에너지 드링크
    const energy = of((d) => d.effect === 'draw')[0];
    if (energy && me.hand.length <= 7) return use(energy);
    // h) 디버프
    const debuffs = of((d) => ['blind', 'sleep', 'poison', 'steal'].includes(d.effect));
    if (debuffs.length) {
      const first = rng.pick(debuffs);
      for (const c of [first, ...debuffs.filter((x) => x !== first)]) {
        const pool = enemies.filter((e) => {
          if (c.def.effect === 'steal') return e.hand.length > 0;
          if (c.def.effect === 'blind') return !hasStatus(e, 'blind');
          if (c.def.effect === 'sleep') return !hasStatus(e, 'exhaust');
          if (c.def.effect === 'poison') return !hasStatus(e, 'dot');
          return true;
        });
        if (pool.length) return use(c, pickTarget(state, me, pool, 0, rng));
      }
    }
    // i) 남은 회복
    const rest = heals.find((c) => missing >= c.def.amount);
    if (rest && !closed) return use(rest);
  }

  // MAIN: 마무리
  const cands = stackCandidates(state, me);
  const gamjaShield = (e) => e.charId === 'GAMJA' && !e.vantaUsed;
  const topHp = Math.max(...livingPlayers(state).map((p) => p.hp));
  // 1) 막타: 죽이는 가장 작은 n
  for (const n of [1, 2, 3]) {
    for (const c of cands.filter((x) => x.n === n)) {
      for (const e of enemies) {
        if (gamjaShield(e)) continue;
        const sure = c.def.pierce || e.hand.length <= 2 || blackout || hasStatus(e, 'sealed');
        if (sure && atkFor(state, me, c, e) >= e.hp) return attackAction(c, e.id);
      }
    }
  }
  // 1-b) 일반으론 안 되고 스윙으로 되는 막타 (F4 a)
  for (const c of cands) {
    if (!swingAllowed(state, me, c)) continue;
    for (const e of enemies) {
      if (gamjaShield(e) || e.hand.length > 3) continue;
      if (atkFor(state, me, c, e) < e.hp && atkFor(state, me, c, e, { swing: true, sauce: false }) >= e.hp) {
        return attackAction(c, e.id, true);
      }
    }
  }

  // 2) DuLi 노래
  const weaponsHeld = cands.length > 0;
  const canSing = ability?.key === 'song' && me.hp <= 16 && missing >= B.duliHeal + state.heat
    && !closed && state.heat < 3;
  if (canSing && !(weaponsHeld && rng.chance(30))) return { type: 'ability' };

  // 3) 공격
  if (weaponsHeld && !(hasStatus(me, 'blind') && rng.chance(50))) {
    const plan = bestPlay(state, me, enemies, rng);
    const t = plan.target;
    const c = plan.cand;
    let swing = false;
    if (swingAllowed(state, me, c)) {
      const normal = atkFor(state, me, c, t);
      const sw = atkFor(state, me, c, t, { swing: true, sauce: false });
      const swingKills = sw >= t.hp;
      const condA = normal < t.hp && swingKills && t.hand.length <= 3;
      const condB = me.hp <= topHp - 8 && normal >= 4 && state.round >= 2;
      const condC = t.hand.length >= 6 && normal >= 5 && state.round >= 2;
      if ((!c.def.pierce || swingKills) && (condA || condB || condC)) swing = true;
    }
    return attackAction(c, t.id, swing);
  }

  // 4) 참았던 노래
  if (canSing) return { type: 'ability' };
  // 5) 기도
  return { type: 'pray' };
}

/** 최소 장수(그다음 최소 합) 부분집합 찾기. pred(sum) 를 만족하는 것 */
function bestSubset(cards, pred) {
  let best = null;
  const n = Math.min(cards.length, 9);
  for (let mask = 1; mask < (1 << n); mask++) {
    let sum = 0;
    let cnt = 0;
    for (let i = 0; i < n; i++) if (mask & (1 << i)) { sum += cards[i].def.def; cnt++; }
    if (!pred(sum)) continue;
    if (!best || cnt < best.cnt || (cnt === best.cnt && sum < best.sum)) best = { mask, cnt, sum };
  }
  if (!best) return null;
  return cards.filter((_, i) => best.mask & (1 << i));
}

/**
 * 방어 선택. CLASSIC 은 v2 그대로 (rng 무시).
 * V3 (FUN_SPEC 5.3): 책임 전가 → 도시락 공격자 대응 → 구르기 → 칼방어 → 최소 완전 방어/쌓기 → 물귀신
 */
export function chooseBotDefense(state, botId, rng) {
  if (state.rules?.id === 'classic' || !state.rules) return chooseBotDefenseClassic(state, botId);
  const me = state.players[botId];
  const pend = state.pending;
  const armors = handOf(me).filter((c) => c.def.type === 'armor');
  if (!pend || pend.pierce || armors.length === 0 || activeEvent(state) === 'blackout') {
    return { type: 'defend', cardIds: [] };
  }
  const atk = pend.atk;
  const attacker = state.players[pend.attackerId];

  // 2) 책임 전가
  const blame = armors.find((c) => c.def.redirect);
  if (blame && pend.redirects < REDIRECT_MAX && pend.targetId !== pend.attackerId && (atk >= 5 || atk >= me.hp)) {
    const cands = livingPlayers(state).filter((p) => p.id !== me.id && p.id !== pend.attackerId);
    if (!cands.length) return { type: 'defend', cardIds: [blame.uid] };
    const top = cands.reduce((a, b) => (b.hp > a.hp ? b : a));
    return { type: 'defend', cardIds: [blame.uid], targetId: top.id };
  }

  const plain = armors.filter((c) => !c.def.evade && !c.def.redirect && !c.def.counter);
  const positive = plain.filter((c) => c.def.def > 0);
  const roll = armors.find((c) => c.def.evade);
  const drag = armors.find((c) => c.def.counter);
  const ids = (cs) => cs.map((c) => c.uid);

  // 3) 공격자가 도시락 보유: 완전 방어 가능하면 최소 비용, 아니면 치명일 때만 방어
  if (hasStatus(attacker, 'ticker')) {
    const full = bestSubset(positive, (s) => s >= atk);
    if (full) return { type: 'defend', cardIds: ids(full) };
    if (roll) return { type: 'defend', cardIds: [roll.uid] };
    if (atk < me.hp) return { type: 'defend', cardIds: [] };
  }

  // 4) 구르기
  if (roll && (atk >= 5 || atk >= me.hp)) return { type: 'defend', cardIds: [roll.uid] };

  // 5) 칼방어
  if (state.rules.perfect) {
    const exact = bestSubset(positive, (s) => s === atk);
    if (exact) return { type: 'defend', cardIds: ids(exact) };
  }

  // 6) 한 장으로 막는 최소 (동률이면 고무장갑, 거울 방패 우선) → 큰 것부터 쌓기
  let chosen;
  const single = positive
    .filter((c) => c.def.def >= atk)
    .sort((a, b) => a.def.def - b.def.def || Number(!!b.def.snatch) - Number(!!a.def.snatch)
      || Number(!!b.def.reflect) - Number(!!a.def.reflect))[0];
  if (single) chosen = [single];
  else {
    chosen = [];
    let sum = 0;
    for (const c of positive.slice().sort((a, b) => b.def.def - a.def.def)) {
      if (sum >= atk) break;
      chosen.push(c);
      sum += c.def.def;
    }
  }

  // 7) 물귀신 추가
  const remaining = Math.max(0, atk - chosen.reduce((s, c) => s + c.def.def, 0));
  if (drag && remaining > 0 && (remaining >= me.hp || (atk >= 6 && me.hp > attacker.hp && remaining < me.hp))) {
    chosen.push(drag);
  }
  return { type: 'defend', cardIds: ids(chosen) };
}

/**
 * @param {object} state  엔진 내부 상태
 * @param {string} botId  행동할 봇 id (현재 턴이거나 방어 차례여야 함)
 * @param {object} rng    rng.js 인터페이스
 */
export function chooseBotAction(state, botId, rng) {
  if (!state.rules || state.rules.id === 'classic') return chooseBotActionClassic(state, botId, rng);
  return chooseBotActionV3(state, botId, rng);
}

/**
 * 유령 봇 (FUN_SPEC 5.3): 우승 픽 → 찜. 할 게 없으면 null.
 */
export function chooseBotGhostAction(state, botId, rng) {
  const me = state.players[botId];
  if (!me || me.alive || !me.ghost || me.left || state.status !== 'active') return null;
  const alive = livingPlayers(state);
  if (!alive.length) return null;
  const topOf = (arr) => arr.reduce((a, b) => (b.hp > a.hp ? b : a));
  if (!me.ghost.pick) return { type: 'pick', targetId: topOf(alive).id };
  if (state.rules.ghost && me.ghost.charge === 1 && me.ghost.chargedTurn < state.turnCount) {
    const cands = alive.filter((p) => !p.haunt);
    if (!cands.length) return null;
    const killer = cands.find((p) => p.id === me.killerId);
    if (killer && rng.chance(70)) return { type: 'haunt', targetId: killer.id };
    return { type: 'haunt', targetId: topOf(cands).id };
  }
  return null;
}

export { hitChance };
