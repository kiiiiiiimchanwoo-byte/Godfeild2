/**
 * CHAOS FIELD 봇 AI (서버 전용).
 *
 * 엔진 상태를 보고 "행동 요청"만 만든다. 판정은 engine.applyAction 이 똑같이 하므로
 * 봇도 규칙을 우회할 수 없다. 봇은 자기 손패만 보고(다른 사람 손패는 장수만 참고) 판단한다.
 *
 * 성향:
 *  - 에너지 드링크는 바로 마신다 (턴이 이어짐).
 *  - 체력이 깎였으면 회복 카드부터. 막타가 보이면 가장 센 무기로 마무리.
 *  - 그 외에는 위협적이고 체력이 낮은 적을 가장 센 무기로 공격한다.
 *  - 무기가 없으면 방해 아이템이나 능력을 쓰고, 그것도 없으면 기도한다.
 *  - 방어는 공격을 막을 수 있는 가장 작은 조합을 고른다.
 */
import { livingPlayers } from './engine.js';
import { BALANCE as B, abilityOf } from './characters.js';
import { cardDef, HAND_MAX } from './cards.js';

const hasStatus = (p, type) => p.statuses.some((s) => s.type === type);

function handOf(me) {
  return me.hand.map((c) => ({ uid: c.uid, def: cardDef(c.id) }));
}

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

/**
 * @param {object} state  엔진 내부 상태
 * @param {string} botId  행동할 봇 id (현재 턴이거나 방어 차례여야 함)
 * @param {object} rng    rng.js 인터페이스
 */
export function chooseBotAction(state, botId, rng) {
  if (state.pending && state.pending.targetId === botId) return chooseBotDefense(state, botId);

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
export function chooseBotDefense(state, botId) {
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
