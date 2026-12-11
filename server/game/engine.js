/**
 * CHAOS FIELD 전투 엔진 (순수 로직, 네트워크/UI 비의존).
 *
 * 서버 권한 원칙 (SPEC 6): 데미지 계산, 확률 판정, 회피 판정, 상태이상 적용,
 * HP 변경, 사망 처리, 턴 순서, 궁극기 사용 여부, 승리 판정은 전부 여기서 수행한다.
 * 클라이언트는 행동 "요청"만 보내고, 엔진이 결과를 반환한다.
 *
 * 상태이상 규칙 (SPEC 2): 동일 효과 중첩 불가 → 재적용 시 지속시간 갱신(refresh).
 *
 * 명중/성공 판정 파이프라인 (문서화된 해석):
 *   유효 성공률 = min( 스킬 자체 성공률, 해킹 시 70, 실명 시 50 )
 *   - 기본 공격/해킹 오버로드/싹튼 감자 적용은 자체 성공률 100 → 해킹 70%, 실명 50% 적용.
 *   - DuLi 궁극기는 자체 발동 확률 15% (해킹/실명 상한보다 낮아 영향 없음).
 *   - 비공격 행동(SETER 해킹 액티브, DuLi 이동둘리주 회복, KZM 헌금 회복)은 성공 판정
 *     자체가 없는 행동이므로 해킹 70% 제한/실명의 영향을 받지 않고 항상 적용.
 *   - GAMJA/KZM 궁극기의 전체 피해는 '공격'이 아닌 광역 효과로, 명중/회피/피격 패시브와 무관.
 */

import { CHARACTERS, MAX_HP, BALANCE as B } from './characters.js';

export const TURN_TIME_MS = 60_000; // 턴 제한 시간 (room 계층에서 사용)

export class GameError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/* ────────────────────────── 생성 ────────────────────────── */

/**
 * @param {Array<{id:string, nickname:string, charId:string}>} roster 3~5명
 * @param {object} rng  rng.js 인터페이스
 * @param {() => number} now  epoch ms (로그 타임스탬프)
 */
export function createGame(roster, rng, now = Date.now) {
  if (roster.length < 3 || roster.length > 5) {
    throw new GameError('BAD_PLAYER_COUNT', '플레이어는 3~5명이어야 합니다.');
  }
  const state = {
    status: 'active',          // 'active' | 'ended'
    winnerId: undefined,       // 플레이어 id | null(무승부)
    turnCount: 0,              // 진행된 턴 수 (현재 턴 번호)
    order: rng.shuffle(roster.map((p) => p.id)), // 턴 순서 (SPEC 2.턴 시스템 1)
    currentIdx: 0,
    players: {},
    log: [],
    events: [],                // 직전 처리에서 발생한 연출용 이벤트 (브로드캐스트 후 비움)
    processedActionIds: [],    // 중복 행동 방지 (SPEC 6)
  };
  for (const p of roster) {
    // own-property 검사: '__proto__', 'constructor' 등 프로토타입 체인 키 차단
    if (typeof p.charId !== 'string' || !Object.hasOwn(CHARACTERS, p.charId)) {
      throw new GameError('BAD_CHAR', `알 수 없는 캐릭터: ${p.charId}`);
    }
    state.players[p.id] = {
      id: p.id,
      nickname: p.nickname,
      charId: p.charId,
      isBot: !!p.isBot,
      hp: MAX_HP,
      maxHp: MAX_HP,
      alive: true,
      connected: true,
      statuses: [],            // {type:'blind'|'hacked'|'dot', ...}
      ultUsed: false,
      vantaUsed: false,        // GAMJA 반타블랙: 게임당 1회 발동
      offering: 0,             // KZM 헌금
      lastHackTargetId: null,  // SETER 해킹 연속 사용 제한
      turnFlags: { kzmBasicHeal: false, offeringHeal: false },
    };
  }
  addLog(state, now, `게임 시작! 턴 순서: ${state.order.map((id) => state.players[id].nickname).join(' → ')}`);
  beginTurnLoop(state, rng, now, true);
  return state;
}

/* ────────────────────────── 조회 헬퍼 ────────────────────────── */

export function currentPlayer(state) {
  return state.players[state.order[state.currentIdx]];
}

export function livingPlayers(state) {
  return state.order.map((id) => state.players[id]).filter((p) => p.alive);
}

function getStatus(p, type) {
  return p.statuses.find((s) => s.type === type);
}

/** 동일 효과 중첩 불가 → 이미 있으면 지속시간만 갱신 */
function addStatus(p, status) {
  const existing = getStatus(p, status.type);
  if (existing) {
    Object.assign(existing, status);
    existing.refreshed = true;
    return existing;
  }
  p.statuses.push(status);
  return status;
}

function removeStatus(p, type) {
  p.statuses = p.statuses.filter((s) => s.type !== type);
}

function addLog(state, now, text) {
  state.log.push({ ts: now(), text });
  if (state.log.length > 300) state.log.splice(0, state.log.length - 300);
}

function pushEvent(state, ev) {
  state.events.push(ev);
}

/** 브로드캐스트 직후 호출: 연출 이벤트 비우기 */
export function drainEvents(state) {
  const ev = state.events;
  state.events = [];
  return ev;
}

/* ────────────────────────── 핵심 판정 ────────────────────────── */

/** 유효 성공률: min(자체 성공률, 해킹 70, 실명 50) */
function effectiveChance(attacker, baseChance) {
  let c = baseChance;
  if (getStatus(attacker, 'hacked')) c = Math.min(c, 70); // 스킬 성공 확률 70% 제한
  if (getStatus(attacker, 'blind')) c = Math.min(c, 50);  // 명중률 50%로 감소
  return c;
}

/**
 * HP 차감 + 사망 처리. 실제 차감량을 반환한다 (KZM 헌금 계산용).
 * @param {object} opts {instaKill?:boolean, cause:string}
 */
function applyDamage(state, rng, now, target, amount, opts = {}) {
  if (!target.alive || state.status !== 'active') return 0;
  const actual = Math.min(amount, target.hp);
  target.hp -= actual;
  pushEvent(state, {
    type: opts.instaKill ? 'instakill' : 'damage',
    targetId: target.id,
    amount: actual,
    cause: opts.cause || '',
  });
  if (target.hp <= 0) {
    target.hp = 0;
    target.alive = false;
    target.statuses = [];
    addLog(state, now, `${target.nickname}이(가) 사망했다.`);
    pushEvent(state, { type: 'death', targetId: target.id });
    checkGameEnd(state, now);
  }
  return actual;
}

function heal(state, now, p, amount, label) {
  if (!p.alive) return 0;
  const actual = Math.min(amount, p.maxHp - p.hp); // 최대 HP 30 초과 불가
  if (actual > 0) {
    p.hp += actual;
    pushEvent(state, { type: 'heal', targetId: p.id, amount: actual, cause: label });
  }
  return actual;
}

function checkGameEnd(state, now) {
  if (state.status !== 'active') return;
  const alive = livingPlayers(state);
  if (alive.length === 1) {
    state.status = 'ended';
    state.winnerId = alive[0].id;
    addLog(state, now, `${alive[0].nickname}이(가) 최후의 생존자가 되었다! 승리!`);
    pushEvent(state, { type: 'gameOver', winnerId: alive[0].id });
  } else if (alive.length === 0) {
    state.status = 'ended';
    state.winnerId = null;
    addLog(state, now, `모든 플레이어가 사망했다. 무승부!`);
    pushEvent(state, { type: 'gameOver', winnerId: null });
  }
}

/**
 * 공격 처리 공통 파이프라인.
 * instances: [{ damage: (rng)=>number }]  — DuLi 2회 타격은 instance 2개 (독립 처리)
 * opts: { skillName, baseChance=100, isBasic=false, applyDot=false, failText }
 */
function resolveAttack(state, rng, now, attacker, target, instances, opts) {
  const baseChance = opts.baseChance ?? 100;
  let landedAny = false;

  for (const inst of instances) {
    if (state.status !== 'active' || !attacker.alive || !target.alive) break;

    // 1) 명중/발동 판정 (서버 확률 판정)
    const chance = effectiveChance(attacker, baseChance);
    if (!rng.chance(chance)) {
      addLog(state, now, opts.failText
        ? `${attacker.nickname}의 ${opts.skillName} — ${opts.failText}`
        : `${attacker.nickname}의 ${opts.skillName}이(가) 빗나갔다!`);
      pushEvent(state, { type: 'miss', fromId: attacker.id, targetId: target.id, skill: opts.skillName });
      continue;
    }

    // 2) GAMJA 반타블랙: 게임당 1회, 공격을 받을 때 60% 회피 판정 (성공/실패 모두 1회 소모)
    if (target.charId === 'GAMJA' && !target.vantaUsed) {
      target.vantaUsed = true;
      if (rng.chance(B.gamjaDodge)) {
        addLog(state, now, `${target.nickname}의 반타블랙 발동!`);
        addLog(state, now, `${target.nickname}이(가) 공격을 회피했다.`);
        pushEvent(state, { type: 'dodge', targetId: target.id, fromId: attacker.id });
        continue;
      }
      addLog(state, now, `${target.nickname}의 반타블랙이 빗나갔다... 피해를 그대로 받는다.`);
    }

    // 3) 효과 적용
    if (opts.applyDot) {
      // GAMJA 싹튼 감자: 매 턴 3 데미지 × 3턴 (재적용 시 지속시간 갱신 — 중첩 불가)
      addStatus(target, { type: 'dot', damage: B.gamjaDot, remaining: B.gamjaDotTurns, sourceId: attacker.id, label: '싹튼 감자' });
      addLog(state, now, `${target.nickname}에게 싹튼 감자가 뿌리내렸다! (매 턴 ${B.gamjaDot} 데미지, ${B.gamjaDotTurns}턴)`);
      pushEvent(state, { type: 'status', targetId: target.id, status: 'dot' });
    } else {
      const dmg = inst.damage(rng);
      applyDamage(state, rng, now, target, dmg, { cause: opts.skillName });
      addLog(state, now, `${target.nickname}에게 ${dmg}의 데미지를 입혔다.`);
      // 탈진(카멜리아 소환): 피해 후 생존 시 다음 자신의 턴을 쉰다 (중첩 불가)
      if (opts.exhaust && target.alive) {
        addStatus(target, { type: 'exhaust' });
        addLog(state, now, `${target.nickname}이(가) 탈진했다! 다음 턴을 쉰다.`);
        pushEvent(state, { type: 'status', targetId: target.id, status: 'exhaust' });
      }
    }
    landedAny = true;

    // 4) 피격 패시브: Jipper 이펙트 지옥 — 공격을 받을 때 20% 확률로 공격자 실명
    //    (해석: 공격이 실제로 명중했을 때, Jipper가 생존해 있으면 판정)
    if (target.charId === 'JIPPER' && target.alive && attacker.alive && rng.chance(B.jipperBlindChance)) {
      // 실명: 공격자의 다음 턴까지 지속 → 자신의 턴 종료 시 1 감소, 0이 되면 해제
      // 공격자는 지금 자기 턴 중이므로 2로 설정 (이번 턴 종료 -1 → 다음 턴 동안 유지 → 다음 턴 종료 -1 → 해제)
      addStatus(attacker, { type: 'blind', turnsLeft: 2 });
      addLog(state, now, `${target.nickname}의 이펙트 지옥! ${attacker.nickname}이(가) 실명되었다. (다음 턴까지 명중률 50%)`);
      pushEvent(state, { type: 'status', targetId: attacker.id, status: 'blind' });
    }
  }

  // 5) 공격자 패시브: KZM 입털기 — 기본 공격 성공 시 HP 2 회복 (턴당 1회)
  if (landedAny && opts.isBasic && attacker.charId === 'KZM' && attacker.alive && !attacker.turnFlags.kzmBasicHeal) {
    attacker.turnFlags.kzmBasicHeal = true;
    const healed = heal(state, now, attacker, B.kzmLeech, '입털기');
    if (healed > 0) addLog(state, now, `${attacker.nickname}의 입털기! HP를 ${healed} 회복했다.`);
  }

  return landedAny;
}

/* ────────────────────────── 턴 진행 ────────────────────────── */

/**
 * 현재 플레이어의 턴 시작 처리.
 * 턴 시작 효과(도트, SETER 가끔 아픔)로 사망하면 자동으로 다음 생존자에게 턴을 넘긴다.
 * @param {boolean} isFirst 게임 시작 직후 첫 턴 여부
 */
function beginTurnLoop(state, rng, now, isFirst = false) {
  let guard = 0;
  while (state.status === 'active') {
    if (++guard > 50) throw new GameError('TURN_LOOP', '턴 루프 오류'); // 안전장치
    const p = currentPlayer(state);
    if (!p.alive) { advanceIdx(state); continue; }

    state.turnCount += 1;
    p.turnFlags = { kzmBasicHeal: false, offeringHeal: false };
    addLog(state, now, `— ${p.nickname}의 턴 —`);
    pushEvent(state, { type: 'turnStart', playerId: p.id, turn: state.turnCount });

    // 1) 도트 데미지 (싹튼 감자): 자신의 턴마다 3 데미지, 3턴
    const dot = getStatus(p, 'dot');
    if (dot) {
      addLog(state, now, `${p.nickname}이(가) 싹튼 감자로 ${dot.damage}의 데미지를 입었다.`);
      applyDamage(state, rng, now, p, dot.damage, { cause: '싹튼 감자' });
      if (p.alive) {
        dot.remaining -= 1;
        if (dot.remaining <= 0) {
          removeStatus(p, 'dot');
          addLog(state, now, `${p.nickname}의 싹튼 감자 효과가 끝났다.`);
        }
      }
    }
    if (state.status !== 'active') return;
    if (!p.alive) { advanceIdx(state); continue; }

    // 2) SETER 패시브: 가끔 아픔 — 자신의 턴마다 3% 확률로 HP 2 감소
    if (p.charId === 'SETER' && rng.chance(B.seterSelfHurtChance)) {
      addLog(state, now, `${p.nickname}의 가끔 아픔... HP가 ${B.seterSelfHurt} 감소했다.`);
      applyDamage(state, rng, now, p, B.seterSelfHurt, { cause: '가끔 아픔' });
    }
    if (state.status !== 'active') return;
    if (!p.alive) { advanceIdx(state); continue; }

    // 3) 탈진: 이번 턴을 쉰다 (행동 없이 턴 종료 처리)
    if (getStatus(p, 'exhaust')) {
      removeStatus(p, 'exhaust');
      addLog(state, now, `${p.nickname}은(는) 탈진해서 이번 턴을 쉰다.`);
      pushEvent(state, { type: 'exhaustSkip', playerId: p.id });
      tickTurnEndStatuses(state, now, p);
      advanceIdx(state);
      continue;
    }

    // 플레이어 행동 대기
    return;
  }
}

function advanceIdx(state) {
  // 사망한 플레이어는 자동으로 턴 순서에서 제외 (순서 배열은 유지, 스킵)
  for (let i = 0; i < state.order.length; i++) {
    state.currentIdx = (state.currentIdx + 1) % state.order.length;
    if (state.players[state.order[state.currentIdx]].alive) return;
  }
}

/** 자신의 턴 종료 시 감소하는 상태: 실명(blind), 해킹(hacked). 탈진으로 쉰 턴에도 동일하게 적용. */
function tickTurnEndStatuses(state, now, p) {
  for (const type of ['blind', 'hacked']) {
    const st = getStatus(p, type);
    if (st) {
      st.turnsLeft -= 1;
      if (st.turnsLeft <= 0) {
        removeStatus(p, type);
        addLog(state, now, `${p.nickname}의 ${type === 'blind' ? '실명' : '해킹'} 상태가 해제되었다.`);
      }
    }
  }
}

/** 메인 행동 종료 → 상태이상 지속시간 갱신 → 다음 턴 */
function endTurn(state, rng, now) {
  if (state.status !== 'active') return;
  const p = currentPlayer(state);
  tickTurnEndStatuses(state, now, p);
  advanceIdx(state);
  beginTurnLoop(state, rng, now);
}

/* ────────────────────────── 행동 처리 ────────────────────────── */

/**
 * 클라이언트 행동 요청 처리 (서버 전용 진입점).
 * @param {object} action {actionId, type:'basic'|'skill'|'ultimate'|'pass', targetId?}
 * @throws {GameError} 불법 행동 시
 */
export function applyAction(state, playerId, action, rng, now = Date.now) {
  const p = state.players[playerId];
  if (!p) throw new GameError('NO_PLAYER', '게임에 참가하지 않은 플레이어입니다.');

  // 중복 행동 방지: 이미 처리된 actionId 재전송은 (턴이 넘어갔어도) 조용히 무시
  if (action.actionId && state.processedActionIds.includes(action.actionId)) {
    return { duplicate: true };
  }

  if (state.status !== 'active') throw new GameError('GAME_OVER', '게임이 이미 종료되었습니다.');
  if (!p.alive) throw new GameError('DEAD', '사망한 플레이어는 행동할 수 없습니다.');
  if (currentPlayer(state).id !== playerId) throw new GameError('NOT_YOUR_TURN', '자신의 턴이 아닙니다.');

  const def = CHARACTERS[p.charId];

  switch (action.type) {
    case 'basic': {
      const target = resolveTargetEnemy(state, p, action.targetId);
      addLog(state, now, `${p.nickname}이(가) ${def.basic.name}을(를) 사용했다.`);
      pushEvent(state, { type: 'useSkill', playerId: p.id, skill: def.basic.name, targetId: target.id });
      executeBasic(state, rng, now, p, target);
      endTurn(state, rng, now);
      break;
    }

    case 'skill': {
      if (!def.skill) throw new GameError('NO_SKILL', '이 캐릭터는 사용할 수 있는 스킬이 없습니다.');
      if (p.charId === 'SETER') {
        // 해킹: 대상 지정, 동일 대상 연속 사용 불가
        const target = resolveTargetEnemy(state, p, action.targetId);
        if (p.lastHackTargetId === target.id) {
          throw new GameError('HACK_REPEAT', '동일 대상에게 해킹을 연속으로 사용할 수 없습니다.');
        }
        addLog(state, now, `${p.nickname}이(가) ${target.nickname}을(를) 해킹했다! (2턴간 스킬 성공 확률 70% 제한)`);
        pushEvent(state, { type: 'useSkill', playerId: p.id, skill: '해킹', targetId: target.id });
        addStatus(target, { type: 'hacked', turnsLeft: 2 });
        pushEvent(state, { type: 'status', targetId: target.id, status: 'hacked' });
        p.lastHackTargetId = target.id;
        endTurn(state, rng, now);
      } else if (p.charId === 'DULI') {
        // 이동둘리주: 자신 HP 4 회복
        if (p.hp >= p.maxHp) throw new GameError('FULL_HP', '이미 HP가 가득 찼습니다.');
        addLog(state, now, `${p.nickname}이(가) 이동둘리주 노래를 부른다~`);
        pushEvent(state, { type: 'useSkill', playerId: p.id, skill: '이동둘리주' });
        const healed = heal(state, now, p, B.duliHeal, '이동둘리주');
        addLog(state, now, `${p.nickname}의 HP가 ${healed} 회복되었다.`);
        endTurn(state, rng, now);
      } else if (p.charId === 'KZM') {
        // 헌금 회복: 무료 행동 (턴을 소비하지 않음, 턴당 1회)
        if (p.turnFlags.offeringHeal) throw new GameError('OFFERING_USED', '헌금 회복은 턴당 1회만 가능합니다.');
        if (p.offering <= 0) throw new GameError('NO_OFFERING', '헌금이 없습니다.');
        if (p.hp >= p.maxHp) throw new GameError('FULL_HP', '이미 HP가 가득 찼습니다.');
        const amount = Math.min(B.kzmOfferingHeal, p.offering, p.maxHp - p.hp);
        p.offering -= amount;
        heal(state, now, p, amount, '헌금 회복');
        p.turnFlags.offeringHeal = true;
        addLog(state, now, `${p.nickname}이(가) 헌금 ${amount}을 소비해 HP를 ${amount} 회복했다. (남은 헌금 ${p.offering})`);
        pushEvent(state, { type: 'useSkill', playerId: p.id, skill: '헌금 회복' });
        // 턴 유지 — endTurn 호출하지 않음
      } else {
        throw new GameError('NO_SKILL', '이 캐릭터는 사용할 수 있는 스킬이 없습니다.');
      }
      break;
    }

    case 'ultimate': {
      if (!def.ultimate) throw new GameError('ULT_UNDEFINED', '이 캐릭터는 궁극기가 없습니다.');
      if (p.ultUsed) throw new GameError('ULT_USED', '궁극기는 게임당 1회만 사용할 수 있습니다.');
      // 대상 지정형 궁극기는 상태 변경(ultUsed/로그/이벤트) 전에 대상을 먼저 검증한다.
      // 검증 실패 시 궁극기가 효과 없이 소모되는 것을 방지.
      if (def.ultimate.needsTarget) resolveTargetEnemy(state, p, action.targetId);
      p.ultUsed = true;
      addLog(state, now, `${p.nickname}이(가) 궁극기 [${def.ultimate.name}]을(를) 사용했다!`);
      pushEvent(state, { type: 'ultimate', playerId: p.id, skill: def.ultimate.name });
      executeUltimate(state, rng, now, p, action);
      endTurn(state, rng, now);
      break;
    }

    case 'pass': {
      addLog(state, now, action.timeout
        ? `${p.nickname}이(가) 시간 초과로 턴을 넘겼다.`
        : `${p.nickname}이(가) 턴을 넘겼다.`);
      pushEvent(state, { type: 'pass', playerId: p.id });
      endTurn(state, rng, now);
      break;
    }

    default:
      throw new GameError('BAD_ACTION', '알 수 없는 행동입니다.');
  }

  // 여기까지 도달 = 행동이 정상 처리됨 → 이때만 actionId 기록
  if (action.actionId) {
    state.processedActionIds.push(action.actionId);
    if (state.processedActionIds.length > 100) state.processedActionIds.shift();
  }

  return { duplicate: false };
}

/** 대상 검증: 살아있는 적(자신 제외) */
function resolveTargetEnemy(state, p, targetId) {
  if (!targetId) throw new GameError('NO_TARGET', '대상을 지정해야 합니다.');
  if (targetId === p.id) throw new GameError('SELF_TARGET', '자신을 대상으로 지정할 수 없습니다.');
  const target = state.players[targetId];
  if (!target || !target.alive) throw new GameError('BAD_TARGET', '유효하지 않은 대상입니다.');
  return target;
}

/* ────────────────────────── 캐릭터별 실행 ────────────────────────── */

function executeBasic(state, rng, now, p, target) {
  switch (p.charId) {
    case 'JIPPER': // 아콘 M1 PROMAX2: 고정 4
      resolveAttack(state, rng, now, p, target, [{ damage: () => B.jipperBasic }], { skillName: '아콘 M1 PROMAX2', isBasic: true });
      break;
    case 'SETER': // 카포에라: 고정 5
      resolveAttack(state, rng, now, p, target, [{ damage: () => B.seterBasic }], { skillName: '카포에라', isBasic: true });
      break;
    case 'GAMJA': // 싹튼 감자: 도트 3×3턴
      resolveAttack(state, rng, now, p, target, [{ damage: () => 0 }], { skillName: '싹튼 감자', isBasic: true, applyDot: true });
      break;
    case 'DULI': // 링강둘리: 3 데미지 × 2회, 독립 처리
      resolveAttack(state, rng, now, p, target, [{ damage: () => B.duliHit }, { damage: () => B.duliHit }], { skillName: '링강둘리', isBasic: true });
      break;
    case 'KZM': // 사이버러브: 3~7 랜덤 (정수)
      resolveAttack(state, rng, now, p, target, [{ damage: (r) => r.int(B.kzmMin, B.kzmMax) }], { skillName: '사이버러브', isBasic: true });
      break;
    default:
      throw new GameError('BAD_CHAR', '알 수 없는 캐릭터입니다.');
  }
}

function executeUltimate(state, rng, now, p, action) {
  switch (p.charId) {
    case 'SETER': {
      // 해킹 오버로드: 무작위 적 한 명에게 4~8 랜덤 데미지
      const enemies = livingPlayers(state).filter((e) => e.id !== p.id);
      if (enemies.length === 0) return;
      const target = rng.pick(enemies);
      addLog(state, now, `해킹 오버로드가 ${target.nickname}을(를) 조준한다!`);
      resolveAttack(state, rng, now, p, target, [{ damage: (r) => r.int(B.seterUltMin, B.seterUltMax) }], { skillName: '해킹 오버로드' });
      break;
    }

    case 'GAMJA': {
      // 알러지 유발: 전원(자신 포함) 5% 즉사 판정, 아니면 HP 2 감소. 최대 3회 반복.
      for (let round = 1; round <= 3; round++) {
        if (state.status !== 'active') break;
        addLog(state, now, `알러지 유발 ${round}회차!`);
        for (const id of state.order) {
          if (state.status !== 'active') break;
          const pl = state.players[id];
          if (!pl.alive) continue; // 사망한 플레이어는 이후 판정에서 제외
          if (rng.chance(B.gamjaUltDeath)) {
            addLog(state, now, `${pl.nickname}에게 치명적인 알러지 반응! 즉사!`);
            applyDamage(state, rng, now, pl, pl.hp, { instaKill: true, cause: '알러지 유발(즉사)' });
          } else {
            addLog(state, now, `${pl.nickname}이(가) 알러지로 HP ${B.gamjaUltDmg}를 잃었다.`);
            applyDamage(state, rng, now, pl, B.gamjaUltDmg, { cause: '알러지 유발' });
          }
        }
      }
      break;
    }

    case 'DULI': {
      // 이둘둘둘막스둘스타펜: 지정한 적, 15% 확률 발동, 성공 시 현재 HP 40% 감소(올림)
      const target = resolveTargetEnemy(state, p, action.targetId);
      resolveAttack(
        state, rng, now, p, target,
        [{ damage: () => Math.ceil(target.hp * B.duliUltPct) }],
        { skillName: '이둘둘둘막스둘스타펜', baseChance: B.duliUltChance, failText: '발동 실패! 아무 일도 일어나지 않았다.' },
      );
      break;
    }

    case 'JIPPER': {
      // 카멜리아 소환 — HELLO 2025: 지정 대상 7 데미지 + 탈진(다음 턴 1턴 쉬기). 대상 지정 공격이라 명중/회피 규칙 적용.
      const target = resolveTargetEnemy(state, p, action.targetId);
      addLog(state, now, `카멜리아가 소환되어 ${target.nickname}에게 HELLO 2025를 시작한다!`);
      resolveAttack(state, rng, now, p, target, [{ damage: () => B.jipperUltDmg }], { skillName: 'HELLO 2025', exhaust: true });
      break;
    }

    case 'KZM': {
      // 67교 교주: 전원(자신 포함) HP 3 차감, 차감 총량을 헌금으로 저장
      let total = 0;
      for (const id of state.order) {
        if (state.status !== 'active') break;
        const pl = state.players[id];
        if (!pl.alive) continue;
        total += applyDamage(state, rng, now, pl, B.kzmUltDmg, { cause: '67교 교주' });
      }
      p.offering += total;
      addLog(state, now, `모든 생존 플레이어의 HP가 3 감소했다.`);
      addLog(state, now, `${p.nickname}이(가) 헌금 ${total}을 거두었다. (보유 헌금 ${p.offering})`);
      pushEvent(state, { type: 'offering', playerId: p.id, amount: total });
      break;
    }

    default:
      throw new GameError('ULT_UNDEFINED', '이 캐릭터의 궁극기는 사용할 수 없습니다.');
  }
}

/* ────────────────────────── 이탈 처리 ────────────────────────── */

/**
 * 게임 중 플레이어가 명시적으로 방을 떠나면 탈락 처리한다. (SPEC 6. 게임 중 접속 종료 처리)
 * 단순 연결 끊김은 탈락이 아니라 connected=false 로만 표시하고 재접속을 기다린다.
 */
export function forfeit(state, playerId, rng, now = Date.now) {
  const p = state.players[playerId];
  if (!p || !p.alive || state.status !== 'active') return;
  const wasCurrent = currentPlayer(state).id === playerId;
  p.hp = 0;
  p.alive = false;
  p.statuses = [];
  addLog(state, now, `${p.nickname}이(가) 게임을 떠나 탈락 처리되었다.`);
  pushEvent(state, { type: 'death', targetId: p.id, forfeit: true });
  checkGameEnd(state, now);
  if (state.status === 'active' && wasCurrent) {
    advanceIdx(state);
    beginTurnLoop(state, rng, now);
  }
}

export function setConnected(state, playerId, connected) {
  const p = state.players[playerId];
  if (p) p.connected = connected;
}

/* ────────────────────────── 클라이언트용 뷰 ────────────────────────── */

/**
 * 클라이언트에 보낼 상태 스냅샷.
 * 숨길 정보는 없지만(모두 공개 정보), 내부 전용 필드는 제외한다.
 */
export function publicState(state, turnDeadline = null) {
  return {
    status: state.status,
    winnerId: state.winnerId,
    turnCount: state.turnCount,
    order: state.order,
    currentPlayerId: state.status === 'active' ? state.order[state.currentIdx] : null,
    turnDeadline,
    aliveCount: livingPlayers(state).length,
    players: Object.fromEntries(
      Object.values(state.players).map((p) => [p.id, {
        id: p.id,
        nickname: p.nickname,
        charId: p.charId,
        isBot: p.isBot,
        hp: p.hp,
        maxHp: p.maxHp,
        alive: p.alive,
        connected: p.connected,
        statuses: p.statuses.map((s) => ({ type: s.type, turnsLeft: s.turnsLeft, remaining: s.remaining })),
        ultUsed: p.ultUsed,
        vantaUsed: p.vantaUsed,
        offering: p.offering,
        offeringHealUsed: p.turnFlags.offeringHeal,
        lastHackTargetId: p.lastHackTargetId,
      }]),
    ),
    log: state.log,
  };
}
