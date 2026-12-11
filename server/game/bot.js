/**
 * CHAOS FIELD 봇 AI (서버 전용).
 *
 * 엔진의 내부 상태를 보고 "행동 요청"만 만든다. 데미지/확률 판정은 일반 플레이어와
 * 똑같이 engine.applyAction 이 처리하므로 봇도 규칙을 우회할 수 없다.
 *
 * 성향 (휴리스틱):
 *  - 기본 공격으로 막타가 가능한 적을 최우선으로 노린다.
 *  - 그 외에는 체력이 낮고 위협적인(KZM, DuLi) 적을 노리고, 반타블랙이 남은 GAMJA는 피한다.
 *  - 회복 수단이 있으면 체력이 낮을 때 쓴다 (KZM 헌금은 무료 행동이라 먼저 사용).
 *  - 궁극기는 즉시 이득이 확실하거나, 게임이 어느 정도 진행된 뒤 확률적으로 쓴다.
 */
import { livingPlayers } from './engine.js';
import { BALANCE as B } from './characters.js';

const THREAT = { KZM: 3, DULI: 2, SETER: 1, JIPPER: 1, GAMJA: 0 };

const hasStatus = (p, type) => p.statuses.some((s) => s.type === type);

/** 기본 공격이 이번 턴 즉시 주는 피해 (GAMJA 감자는 도트라 즉시 피해 0) */
function immediateBasicDamage(charId) {
  switch (charId) {
    case 'JIPPER': return B.jipperBasic;
    case 'SETER': return B.seterBasic;
    case 'DULI': return B.duliHit * 2;
    case 'KZM': return B.kzmMin; // 최소 피해 기준으로만 막타 판단
    default: return 0;
  }
}

/** 공격 대상 점수: 높을수록 우선 */
function targetScore(me, enemy, killDmg) {
  let score = 40 - enemy.hp;
  score += THREAT[enemy.charId] ?? 0;
  if (killDmg > 0 && enemy.hp <= killDmg) score += 100;             // 막타
  if (enemy.charId === 'GAMJA' && !enemy.vantaUsed) score -= 8;      // 60% 회피가 남아 있음
  if (me.charId === 'GAMJA' && hasStatus(enemy, 'dot')) score -= 15; // 감자 재적용은 낭비
  if (!enemy.connected) score += 1;                                  // 오프라인 플레이어는 반격 못 함
  return score;
}

function bestTarget(me, enemies, killDmg, rng) {
  let best = [];
  let bestScore = -Infinity;
  for (const e of enemies) {
    const s = targetScore(me, e, killDmg);
    if (s > bestScore) { bestScore = s; best = [e]; } else if (s === bestScore) best.push(e);
  }
  return rng.pick(best);
}

/**
 * @param {object} state  엔진 내부 상태
 * @param {string} botId  행동할 봇 플레이어 id (현재 턴이어야 함)
 * @param {object} rng    rng.js 인터페이스 (판단용 무작위성)
 * @returns {{type:string, targetId?:string}}
 */
export function chooseBotAction(state, botId, rng) {
  const me = state.players[botId];
  const enemies = livingPlayers(state).filter((p) => p.id !== botId);
  if (!me || !me.alive || enemies.length === 0) return { type: 'pass' };

  const alive = enemies.length + 1;
  const midGame = state.turnCount >= alive * 2; // 모두 두 바퀴 정도 돈 뒤
  // 교착 방지: 오래 끌린 게임에서는 회복을 멈추고 공격만 한다 (회복량 ≥ 받는 피해로 영원히 안 끝나는 판 방지)
  const lateGame = state.turnCount >= 60;
  const killDmg = immediateBasicDamage(me.charId);
  const canKill = killDmg > 0 && enemies.some((e) => e.hp <= killDmg && !(e.charId === 'GAMJA' && !e.vantaUsed));
  const basicAt = (t) => ({ type: 'basic', targetId: t.id });
  const target = bestTarget(me, enemies, killDmg, rng);

  // KZM 헌금 회복: 턴을 쓰지 않는 무료 행동이므로 필요하면 먼저 사용
  if (me.charId === 'KZM' && me.offering > 0 && !me.turnFlags.offeringHeal && me.hp < me.maxHp) {
    return { type: 'skill' };
  }

  if (canKill) return basicAt(target);

  switch (me.charId) {
    case 'JIPPER': {
      if (!me.ultUsed) {
        // 카멜리아: 7 데미지로 막타 가능한 적이 있으면 즉시, 아니면 강한 적을 탈진시킨다
        const ultKill = enemies.find((e) => e.hp <= B.jipperUltDmg && !(e.charId === 'GAMJA' && !e.vantaUsed));
        if (ultKill) return { type: 'ultimate', targetId: ultKill.id };
        if (midGame && rng.chance(40)) {
          const strongest = enemies.reduce((a, b) => (THREAT[b.charId] * 3 + b.hp > THREAT[a.charId] * 3 + a.hp ? b : a));
          return { type: 'ultimate', targetId: strongest.id };
        }
      }
      return basicAt(target);
    }

    case 'SETER': {
      if (!me.ultUsed) {
        const lastEnemyLow = enemies.length === 1 && enemies[0].hp <= B.seterUltMin;
        if (lastEnemyLow || (midGame && rng.chance(35))) return { type: 'ultimate' };
      }
      // 해킹: 궁극기가 남은 위협적인 적에게 가끔
      const hackable = enemies.filter((e) => e.id !== me.lastHackTargetId && !hasStatus(e, 'hacked') && !e.ultUsed
        && (e.charId === 'KZM' || e.charId === 'DULI' || e.charId === 'JIPPER'));
      if (hackable.length && rng.chance(20)) return { type: 'skill', targetId: rng.pick(hackable).id };
      return basicAt(target);
    }

    case 'GAMJA': {
      // 알러지 유발: 자신도 맞으므로 사람이 많고 체력이 넉넉할 때만
      if (!me.ultUsed && alive >= 4 && me.hp >= 14 && rng.chance(30)) return { type: 'ultimate' };
      const fresh = enemies.filter((e) => !hasStatus(e, 'dot'));
      return basicAt(fresh.length ? bestTarget(me, fresh, 0, rng) : target);
    }

    case 'DULI': {
      // 회복: 단, 도트 피해가 회복량 이상이면 회복해도 HP가 그대로라 교착 → 공격으로 전환
      const dot = me.statuses.find((st) => st.type === 'dot');
      const healIsFutile = dot && dot.damage >= B.duliHeal;
      if (!healIsFutile && !lateGame && me.hp <= 16 && me.hp <= me.maxHp - B.duliHeal) return { type: 'skill' };
      if (!me.ultUsed && rng.chance(30)) {
        // 현재 HP 비례 피해 → 체력이 가장 많은 적에게 도박
        const fattest = enemies.reduce((a, b) => (b.hp > a.hp ? b : a));
        if (fattest.hp >= 15) return { type: 'ultimate', targetId: fattest.id };
      }
      return basicAt(target);
    }

    case 'KZM': {
      if (!me.ultUsed && me.hp > B.kzmUltDmg + 6) {
        const finishers = enemies.filter((e) => e.hp <= B.kzmUltDmg).length;
        if (finishers >= 1 || (alive >= 3 && rng.chance(35))) return { type: 'ultimate' };
      }
      return basicAt(target);
    }

    default:
      return basicAt(target);
  }
}
