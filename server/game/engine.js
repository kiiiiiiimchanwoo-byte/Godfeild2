/**
 * CHAOS FIELD 전투 엔진 (순수 로직, 네트워크/UI 비의존).
 *
 * 서버 권한 원칙: 덱/손패, 데미지 계산, 확률 판정, 상태이상, 사망, 턴 순서, 승리 판정은
 * 전부 여기서 한다. 클라이언트는 행동 "요청"만 보낸다.
 *
 * 전투 흐름 (카드 방식):
 *  1. 자기 턴 시작: 독 피해 → SETER 가끔 아픔 → 필드 붕괴(장기전) → 탈진이면 쉬기 → 카드 1장 뽑기
 *  2. 행동 하나:
 *     - attack  : 무기 카드로 적 공격 → 명중 판정(실명 50%, 해킹 60%) → GAMJA 반타블랙
 *                 → 공격받은 사람이 방어구 선택(defend) → 피해 = 공격력 - 방어력 합
 *     - use     : 아이템 카드 사용 (에너지 드링크만 턴이 이어짐)
 *     - ability : 직접 쓰는 패시브 (SETER 해킹은 턴을 안 씀, DuLi 이동둘리주는 턴 소비)
 *     - pray    : 기도. 카드 2장 받고 턴 종료
 *     - pass    : 턴 넘기기 (시간 초과 포함)
 *  3. 방어 대기 중(state.pending)에는 공격받은 사람만 defend 로 응답할 수 있다.
 *
 * 상태이상은 중첩되지 않는다 (재적용 시 지속시간 갱신).
 */

import { CHARACTERS, MAX_HP, BALANCE as B, abilityOf } from './characters.js';
import { cardDef, buildDeck, START_HAND, HAND_MAX, DRAW_PER_TURN, PRAY_DRAW, POISON } from './cards.js';

export const TURN_TIME_MS = 60_000;    // 턴 제한 시간 (room 계층에서 사용)
export const DEFENSE_TIME_MS = 20_000; // 방어 선택 제한 시간
/** 장기전 방지: 이 턴 수를 넘기면 매 턴 시작마다 필드 붕괴 피해 (20턴마다 1씩 증가) */
export const COLLAPSE_TURN = 90;

export class GameError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/* ────────────────────────── 생성 ────────────────────────── */

/**
 * @param {Array<{id:string, nickname:string, charId:string, isBot?:boolean}>} roster 3~5명
 * @param {object} rng  rng.js 인터페이스
 * @param {() => number} now  epoch ms (로그 타임스탬프)
 * @param {{deck?: string[]}} [opts]  테스트용: 섞지 않은 덱 순서 지정 (앞에서부터 뽑음)
 */
export function createGame(roster, rng, now = Date.now, opts = {}) {
  if (roster.length < 3 || roster.length > 5) {
    throw new GameError('BAD_PLAYER_COUNT', '플레이어는 3~5명이어야 합니다.');
  }
  const state = {
    status: 'active',          // 'active' | 'ended'
    winnerId: undefined,       // 플레이어 id | null(무승부)
    turnCount: 0,
    order: rng.shuffle(roster.map((p) => p.id)),
    currentIdx: 0,
    players: {},
    deck: opts.deck ? opts.deck.slice() : rng.shuffle(buildDeck()),
    discard: [],
    uidSeq: 0,
    pending: null,             // 방어 대기 중인 공격
    phaseSeq: 0,               // 행동해야 하는 사람이 바뀔 때마다 증가 (타이머/봇 예약용)
    log: [],
    events: [],
    processedActionIds: [],
  };
  for (const p of roster) {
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
      hand: [],                // [{uid, id}]
      statuses: [],            // {type:'blind'|'hacked'|'dot'|'exhaust', ...}
      vantaUsed: false,        // GAMJA 반타블랙: 게임당 1회
      lastHackTargetId: null,  // SETER 해킹 연속 사용 제한
      hackUsedTurn: false,     // SETER 해킹: 턴당 1회 (턴을 소비하지 않음)
    };
  }
  for (const id of state.order) drawCards(state, rng, now, state.players[id], START_HAND, { silent: true });
  addLog(state, now, `게임 시작! 턴 순서: ${state.order.map((id) => state.players[id].nickname).join(' → ')}`);
  beginTurnLoop(state, rng, now);
  return state;
}

/* ────────────────────────── 조회 헬퍼 ────────────────────────── */

export function currentPlayer(state) {
  return state.players[state.order[state.currentIdx]];
}

export function livingPlayers(state) {
  return state.order.map((id) => state.players[id]).filter((p) => p.alive);
}

/** 지금 행동해야 하는 플레이어 id (방어 대기 중이면 공격받은 사람) */
export function actorId(state) {
  if (state.status !== 'active') return null;
  return state.pending ? state.pending.targetId : state.order[state.currentIdx];
}

function getStatus(p, type) {
  return p.statuses.find((s) => s.type === type);
}

function addStatus(p, status) {
  const existing = getStatus(p, status.type);
  if (existing) {
    Object.assign(existing, status);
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

export function drainEvents(state) {
  const ev = state.events;
  state.events = [];
  return ev;
}

/* ────────────────────────── 덱 / 손패 ────────────────────────── */

/** 덱에서 n장 뽑기. 손패가 꽉 차면 멈춘다. 덱이 비면 버린 더미를 섞는다. */
function drawCards(state, rng, now, p, n, { silent = false } = {}) {
  let drawn = 0;
  for (let i = 0; i < n; i++) {
    if (p.hand.length >= HAND_MAX) break;
    if (state.deck.length === 0) {
      if (state.discard.length === 0) break;
      state.deck = rng.shuffle(state.discard);
      state.discard = [];
      addLog(state, now, '덱이 비어 버린 카드를 다시 섞었다.');
    }
    p.hand.push({ uid: 'c' + (++state.uidSeq), id: state.deck.shift() });
    drawn++;
  }
  if (drawn > 0 && !silent) pushEvent(state, { type: 'draw', playerId: p.id, count: drawn });
  return drawn;
}

/** 손패에서 카드 꺼내기 (없으면 GameError) */
function takeCard(p, uid) {
  const idx = p.hand.findIndex((c) => c.uid === uid);
  if (idx < 0) throw new GameError('NO_CARD', '손패에 없는 카드입니다.');
  return p.hand.splice(idx, 1)[0];
}

function findCard(p, uid) {
  const card = p.hand.find((c) => c.uid === uid);
  if (!card) throw new GameError('NO_CARD', '손패에 없는 카드입니다.');
  return { card, def: cardDef(card.id) };
}

/* ────────────────────────── 핵심 판정 ────────────────────────── */

/** 명중률: 기본 100, 해킹 B.hackHitChance, 실명 50 (낮은 쪽 적용) */
function hitChance(attacker) {
  let c = 100;
  if (getStatus(attacker, 'hacked')) c = Math.min(c, B.hackHitChance);
  if (getStatus(attacker, 'blind')) c = Math.min(c, 50);
  return c;
}

/** HP 차감 + 사망 처리. 실제 차감량을 반환한다. */
function applyDamage(state, now, target, amount, opts = {}) {
  if (!target.alive || state.status !== 'active' || amount <= 0) return 0;
  const actual = Math.min(amount, target.hp);
  target.hp -= actual;
  pushEvent(state, { type: 'damage', targetId: target.id, amount: actual, cause: opts.cause || '' });
  if (target.hp <= 0) killPlayer(state, now, target, `${target.nickname}이(가) 사망했다.`);
  return actual;
}

function killPlayer(state, now, p, text, extra = {}) {
  p.hp = 0;
  p.alive = false;
  p.statuses = [];
  state.discard.push(...p.hand.map((c) => c.id)); // 손패는 버린 더미로
  p.hand = [];
  addLog(state, now, text);
  pushEvent(state, { type: 'death', targetId: p.id, ...extra });
  checkGameEnd(state, now);
}

function heal(state, p, amount, label) {
  if (!p.alive) return 0;
  const actual = Math.min(amount, p.maxHp - p.hp);
  if (actual > 0) {
    p.hp += actual;
    pushEvent(state, { type: 'heal', targetId: p.id, amount: actual, cause: label });
  }
  return actual;
}

function checkGameEnd(state, now) {
  if (state.status !== 'active') return;
  const alive = livingPlayers(state);
  if (alive.length <= 1) {
    state.status = 'ended';
    state.pending = null;
    state.winnerId = alive.length ? alive[0].id : null;
    addLog(state, now, alive.length
      ? `${alive[0].nickname}이(가) 최후의 생존자가 되었다! 승리!`
      : '모든 플레이어가 사망했다. 무승부!');
    pushEvent(state, { type: 'gameOver', winnerId: state.winnerId });
  }
}

/* ────────────────────────── 턴 진행 ────────────────────────── */

/** 현재 플레이어의 턴 시작 처리. 턴 시작 효과로 죽거나 쉬면 다음 생존자로 넘어간다. */
function beginTurnLoop(state, rng, now) {
  let guard = 0;
  while (state.status === 'active') {
    if (++guard > 50) throw new GameError('TURN_LOOP', '턴 루프 오류');
    const p = currentPlayer(state);
    if (!p.alive) { advanceIdx(state); continue; }

    state.turnCount += 1;
    state.phaseSeq += 1;
    addLog(state, now, `— ${p.nickname}의 턴 —`);
    pushEvent(state, { type: 'turnStart', playerId: p.id, turn: state.turnCount });

    // 1) 독
    const dot = getStatus(p, 'dot');
    if (dot) {
      addLog(state, now, `${p.nickname}이(가) 독으로 ${dot.damage}의 피해를 입었다.`);
      applyDamage(state, now, p, dot.damage, { cause: '독' });
      if (p.alive && --dot.remaining <= 0) {
        removeStatus(p, 'dot');
        addLog(state, now, `${p.nickname}의 독이 풀렸다.`);
      }
    }
    if (state.status !== 'active') return;
    if (!p.alive) { advanceIdx(state); continue; }

    // 2) SETER 가끔 아픔
    if (p.charId === 'SETER' && rng.chance(B.seterSelfHurtChance)) {
      addLog(state, now, `${p.nickname}의 가끔 아픔... HP가 ${B.seterSelfHurt} 감소했다.`);
      applyDamage(state, now, p, B.seterSelfHurt, { cause: '가끔 아픔' });
    }
    if (state.status !== 'active') return;
    if (!p.alive) { advanceIdx(state); continue; }

    // 3) 필드 붕괴 (장기전 방지)
    if (state.turnCount > COLLAPSE_TURN) {
      const dmg = 1 + Math.floor((state.turnCount - COLLAPSE_TURN - 1) / 20);
      addLog(state, now, `필드가 무너진다! ${p.nickname}의 HP가 ${dmg} 감소했다.`);
      applyDamage(state, now, p, dmg, { cause: '필드 붕괴' });
    }
    if (state.status !== 'active') return;
    if (!p.alive) { advanceIdx(state); continue; }

    // 4) 탈진(수면제): 이번 턴을 쉰다
    if (getStatus(p, 'exhaust')) {
      removeStatus(p, 'exhaust');
      addLog(state, now, `${p.nickname}은(는) 잠들어서 이번 턴을 쉰다.`);
      pushEvent(state, { type: 'exhaustSkip', playerId: p.id });
      tickTurnEndStatuses(state, now, p);
      advanceIdx(state);
      continue;
    }

    // 5) 드로우
    p.hackUsedTurn = false;
    drawCards(state, rng, now, p, DRAW_PER_TURN);
    return; // 플레이어 행동 대기
  }
}

function advanceIdx(state) {
  for (let i = 0; i < state.order.length; i++) {
    state.currentIdx = (state.currentIdx + 1) % state.order.length;
    if (state.players[state.order[state.currentIdx]].alive) return;
  }
}

/** 자신의 턴 종료 시 줄어드는 상태: 실명, 해킹 */
function tickTurnEndStatuses(state, now, p) {
  for (const type of ['blind', 'hacked']) {
    const st = getStatus(p, type);
    if (st && --st.turnsLeft <= 0) {
      removeStatus(p, type);
      addLog(state, now, `${p.nickname}의 ${type === 'blind' ? '실명' : '해킹'} 상태가 풀렸다.`);
    }
  }
}

function endTurn(state, rng, now) {
  state.pending = null;
  if (state.status !== 'active') return;
  const p = currentPlayer(state);
  if (p.alive) tickTurnEndStatuses(state, now, p);
  advanceIdx(state);
  beginTurnLoop(state, rng, now);
}

/* ────────────────────────── 행동 처리 ────────────────────────── */

/**
 * 클라이언트 행동 요청 처리 (서버 전용 진입점).
 * @param {object} action {actionId, type, cardId?, cardIds?, targetId?, timeout?}
 * @throws {GameError} 불법 행동 시
 */
export function applyAction(state, playerId, action, rng, now = Date.now) {
  const p = state.players[playerId];
  if (!p) throw new GameError('NO_PLAYER', '게임에 참가하지 않은 플레이어입니다.');

  if (action.actionId && state.processedActionIds.includes(action.actionId)) {
    return { duplicate: true };
  }
  if (state.status !== 'active') throw new GameError('GAME_OVER', '게임이 이미 종료되었습니다.');
  if (!p.alive) throw new GameError('DEAD', '사망한 플레이어는 행동할 수 없습니다.');

  if (action.type === 'defend') {
    if (!state.pending || state.pending.targetId !== playerId) {
      throw new GameError('NOT_DEFENDING', '지금은 방어할 차례가 아닙니다.');
    }
    defend(state, rng, now, p, action);
  } else {
    if (state.pending) throw new GameError('WAIT_DEFENSE', '상대의 방어를 기다리는 중입니다.');
    if (currentPlayer(state).id !== playerId) throw new GameError('NOT_YOUR_TURN', '자신의 턴이 아닙니다.');

    switch (action.type) {
      case 'attack': attack(state, rng, now, p, action); break;
      case 'use': useItem(state, rng, now, p, action); break;
      case 'ability': useAbility(state, rng, now, p, action); break;
      case 'pray': {
        const n = drawCards(state, rng, now, p, PRAY_DRAW);
        addLog(state, now, n > 0
          ? `${p.nickname}이(가) 기도해서 카드 ${n}장을 받았다.`
          : `${p.nickname}이(가) 기도했지만 손패가 가득 찼다.`);
        pushEvent(state, { type: 'pray', playerId: p.id });
        endTurn(state, rng, now);
        break;
      }
      case 'pass':
        addLog(state, now, action.timeout ? `${p.nickname}이(가) 시간 초과로 턴을 넘겼다.` : `${p.nickname}이(가) 턴을 넘겼다.`);
        pushEvent(state, { type: 'pass', playerId: p.id });
        endTurn(state, rng, now);
        break;
      default:
        throw new GameError('BAD_ACTION', '알 수 없는 행동입니다.');
    }
  }

  if (action.actionId) {
    state.processedActionIds.push(action.actionId);
    if (state.processedActionIds.length > 100) state.processedActionIds.shift();
  }
  return { duplicate: false };
}

function resolveTargetEnemy(state, p, targetId) {
  if (!targetId) throw new GameError('NO_TARGET', '대상을 지정해야 합니다.');
  if (targetId === p.id) throw new GameError('SELF_TARGET', '자신을 대상으로 지정할 수 없습니다.');
  const target = Object.hasOwn(state.players, targetId) ? state.players[targetId] : null;
  if (!target || !target.alive) throw new GameError('BAD_TARGET', '유효하지 않은 대상입니다.');
  return target;
}

/* ───────────── 무기 공격 ───────────── */

function attack(state, rng, now, p, action) {
  const { def } = findCard(p, action.cardId);
  if (def.type !== 'weapon') throw new GameError('NOT_WEAPON', '무기 카드로만 공격할 수 있습니다.');
  const target = resolveTargetEnemy(state, p, action.targetId);
  takeCard(p, action.cardId);
  state.discard.push(def.id);

  addLog(state, now, `${p.nickname}이(가) ${target.nickname}을(를) [${def.name}]로 공격! (공격 ${def.atk})`);
  pushEvent(state, { type: 'attack', fromId: p.id, targetId: target.id, card: def.id, atk: def.atk });

  // 1) 명중 판정 (실명/해킹)
  if (!rng.chance(hitChance(p))) {
    addLog(state, now, `${p.nickname}의 공격이 빗나갔다!`);
    pushEvent(state, { type: 'miss', fromId: p.id, targetId: target.id });
    endTurn(state, rng, now);
    return;
  }

  // 2) GAMJA 반타블랙: 게임당 1회 판정 (성공/실패 모두 소모)
  if (target.charId === 'GAMJA' && !target.vantaUsed) {
    target.vantaUsed = true;
    if (rng.chance(B.gamjaDodge)) {
      addLog(state, now, `${target.nickname}의 반타블랙 발동! 공격을 회피했다.`);
      pushEvent(state, { type: 'dodge', targetId: target.id, fromId: p.id });
      jipperPassive(state, rng, now, p, target);
      endTurn(state, rng, now);
      return;
    }
    addLog(state, now, `${target.nickname}의 반타블랙이 실패했다...`);
  }

  const pending = {
    attackerId: p.id, targetId: target.id, card: def.id,
    atk: def.atk, pierce: !!def.pierce, poison: !!def.poison, drain: !!def.drain,
  };
  // 3) 관통이거나 방어구가 없으면 바로 판정, 아니면 방어 선택 대기
  const hasArmor = target.hand.some((c) => cardDef(c.id).type === 'armor');
  if (pending.pierce || !hasArmor) {
    resolveHit(state, rng, now, pending, []);
    endTurn(state, rng, now);
    return;
  }
  state.pending = pending;
  state.phaseSeq += 1;
  addLog(state, now, `${target.nickname}이(가) 방어구를 고르는 중...`);
  pushEvent(state, { type: 'defendStart', fromId: p.id, targetId: target.id });
}

function defend(state, rng, now, p, action) {
  const ids = Array.isArray(action.cardIds) ? action.cardIds : [];
  if (new Set(ids).size !== ids.length) throw new GameError('DUP_CARD', '같은 카드를 두 번 고를 수 없습니다.');
  for (const uid of ids) {
    const { def } = findCard(p, uid);
    if (def.type !== 'armor') throw new GameError('NOT_ARMOR', '방어구 카드만 고를 수 있습니다.');
  }
  const armors = ids.map((uid) => cardDef(takeCard(p, uid).id));
  state.discard.push(...armors.map((d) => d.id));
  resolveHit(state, rng, now, state.pending, armors, action.timeout);
  endTurn(state, rng, now);
}

/** 공격 최종 판정: 방어구 적용 → 피해 → 무기 효과 → 패시브 */
function resolveHit(state, rng, now, pend, armors, timedOut = false) {
  const attacker = state.players[pend.attackerId];
  const target = state.players[pend.targetId];
  if (!attacker.alive || !target.alive) return;

  if (timedOut) addLog(state, now, `${target.nickname}이(가) 시간 안에 방어하지 못했다.`);
  else if (armors.length) addLog(state, now, `${target.nickname}이(가) [${armors.map((a) => a.name).join(', ')}]로 막는다!`);

  if (armors.some((a) => a.evade)) {
    addLog(state, now, `${target.nickname}이(가) 구르기로 공격을 완전히 피했다!`);
    pushEvent(state, { type: 'dodge', targetId: target.id, fromId: attacker.id });
  } else {
    const defSum = armors.reduce((s, a) => s + a.def, 0);
    const blocked = Math.min(pend.atk, defSum);
    const dmg = pend.atk - blocked;
    if (dmg > 0) {
      applyDamage(state, now, target, dmg, { cause: cardDef(pend.card).name });
      addLog(state, now, `${target.nickname}에게 ${dmg}의 피해!${blocked ? ` (${blocked} 막음)` : ''}`);
      if (pend.poison && target.alive) {
        addStatus(target, { type: 'dot', damage: POISON.damage, remaining: POISON.turns });
        addLog(state, now, `${target.nickname}이(가) 독에 걸렸다! (매 턴 ${POISON.damage}, ${POISON.turns}턴)`);
        pushEvent(state, { type: 'status', targetId: target.id, status: 'dot' });
      }
      if (pend.drain) {
        const h = heal(state, attacker, dmg, '흡혈');
        if (h > 0) addLog(state, now, `${attacker.nickname}이(가) 흡혈로 HP를 ${h} 회복했다.`);
      }
      if (attacker.charId === 'KZM' && rng.chance(B.kzmLeechChance)) {
        const h = heal(state, attacker, B.kzmLeech, '입털기');
        if (h > 0) addLog(state, now, `${attacker.nickname}의 입털기! HP를 ${h} 회복했다.`);
      }
    } else {
      addLog(state, now, `${target.nickname}이(가) 공격을 전부 막아냈다!`);
      pushEvent(state, { type: 'block', targetId: target.id });
    }
    // 거울 방패: 막아낸 피해 중 거울 방패 몫만큼 반사
    const mirrorDef = armors.filter((a) => a.reflect).reduce((s, a) => s + a.def, 0);
    const reflected = Math.min(mirrorDef, blocked);
    if (reflected > 0 && attacker.alive && state.status === 'active') {
      addLog(state, now, `거울 방패가 ${attacker.nickname}에게 ${reflected}의 피해를 되돌려줬다!`);
      applyDamage(state, now, attacker, reflected, { cause: '거울 방패' });
    }
  }
  jipperPassive(state, rng, now, attacker, target);
}

/** Jipper 이펙트 지옥: 무기 공격을 받을 때 공격자 실명 */
function jipperPassive(state, rng, now, attacker, target) {
  if (state.status !== 'active') return;
  if (target.charId !== 'JIPPER' || !target.alive || !attacker.alive) return;
  if (!rng.chance(B.jipperBlindChance)) return;
  // 공격자는 지금 자기 턴 → 2로 설정 (이번 턴 종료 -1, 다음 턴 동안 유지, 다음 턴 종료 시 해제)
  addStatus(attacker, { type: 'blind', turnsLeft: 2 });
  addLog(state, now, `${target.nickname}의 이펙트 지옥! ${attacker.nickname}이(가) 실명되었다. (다음 턴까지 명중률 50%)`);
  pushEvent(state, { type: 'status', targetId: attacker.id, status: 'blind' });
}

/* ───────────── 아이템 ───────────── */

function useItem(state, rng, now, p, action) {
  const { def } = findCard(p, action.cardId);
  if (def.type !== 'item') throw new GameError('NOT_ITEM', '아이템 카드가 아닙니다.');
  const target = def.needsTarget ? resolveTargetEnemy(state, p, action.targetId) : null;
  if (def.effect === 'heal' && p.hp >= p.maxHp) throw new GameError('FULL_HP', '이미 HP가 가득 찼습니다.');
  if (def.effect === 'steal' && target.hand.length === 0) throw new GameError('EMPTY_HAND', '상대 손패가 비어 있습니다.');

  takeCard(p, action.cardId);
  state.discard.push(def.id);
  addLog(state, now, target
    ? `${p.nickname}이(가) ${target.nickname}에게 [${def.name}]을(를) 썼다.`
    : `${p.nickname}이(가) [${def.name}]을(를) 썼다.`);
  pushEvent(state, { type: 'useItem', playerId: p.id, card: def.id, targetId: target?.id });

  switch (def.effect) {
    case 'heal': {
      const h = heal(state, p, def.amount, def.name);
      addLog(state, now, `${p.nickname}의 HP가 ${h} 회복되었다.`);
      break;
    }
    case 'draw': {
      const n = drawCards(state, rng, now, p, def.amount);
      addLog(state, now, `${p.nickname}이(가) 카드 ${n}장을 뽑았다. 턴이 이어진다.`);
      return; // 턴 유지
    }
    case 'cleanse': {
      p.statuses = [];
      const h = heal(state, p, def.amount, def.name);
      addLog(state, now, `${p.nickname}의 상태이상이 모두 풀렸다.${h ? ` HP ${h} 회복.` : ''}`);
      break;
    }
    case 'blind':
      // 대상의 다음 자기 턴 종료 시 해제
      addStatus(target, { type: 'blind', turnsLeft: 1 });
      addLog(state, now, `${target.nickname}이(가) 실명되었다! (다음 턴 명중률 50%)`);
      pushEvent(state, { type: 'status', targetId: target.id, status: 'blind' });
      break;
    case 'sleep':
      addStatus(target, { type: 'exhaust' });
      addLog(state, now, `${target.nickname}이(가) 잠들었다! 다음 턴을 쉰다.`);
      pushEvent(state, { type: 'status', targetId: target.id, status: 'exhaust' });
      break;
    case 'poison':
      addStatus(target, { type: 'dot', damage: POISON.damage, remaining: POISON.turns });
      addLog(state, now, `${target.nickname}이(가) 독에 걸렸다! (매 턴 ${POISON.damage}, ${POISON.turns}턴)`);
      pushEvent(state, { type: 'status', targetId: target.id, status: 'dot' });
      break;
    case 'steal': {
      const stolen = rng.pick(target.hand);
      target.hand = target.hand.filter((c) => c !== stolen);
      p.hand.push(stolen);
      addLog(state, now, `${p.nickname}이(가) ${target.nickname}의 카드 1장을 훔쳤다!`);
      pushEvent(state, { type: 'steal', playerId: p.id, targetId: target.id });
      break;
    }
    case 'bomb':
      for (const id of state.order) {
        const pl = state.players[id];
        if (id === p.id || !pl.alive || state.status !== 'active') continue;
        applyDamage(state, now, pl, def.amount, { cause: def.name });
      }
      addLog(state, now, `폭발! 모든 상대가 ${def.amount}의 피해를 입었다.`);
      break;
    default:
      throw new GameError('BAD_CARD', '알 수 없는 카드 효과입니다.');
  }
  endTurn(state, rng, now);
}

/* ───────────── 직접 쓰는 패시브 ───────────── */

function useAbility(state, rng, now, p, action) {
  const ab = abilityOf(p.charId);
  if (!ab) throw new GameError('NO_ABILITY', '이 캐릭터는 직접 쓰는 능력이 없습니다.');

  if (ab.key === 'hack') {
    // 해킹: 턴을 소비하지 않는 행동, 턴당 1회
    if (p.hackUsedTurn) throw new GameError('HACK_USED', '해킹은 턴당 1번만 쓸 수 있습니다.');
    const target = resolveTargetEnemy(state, p, action.targetId);
    if (p.lastHackTargetId === target.id) {
      throw new GameError('HACK_REPEAT', '같은 대상에게 해킹을 연속으로 쓸 수 없습니다.');
    }
    addStatus(target, { type: 'hacked', turnsLeft: 2 });
    p.lastHackTargetId = target.id;
    p.hackUsedTurn = true;
    addLog(state, now, `${p.nickname}이(가) ${target.nickname}을(를) 해킹했다! (2턴간 명중률 ${B.hackHitChance}%)`);
    pushEvent(state, { type: 'useAbility', playerId: p.id, ability: '해킹', targetId: target.id });
    pushEvent(state, { type: 'status', targetId: target.id, status: 'hacked' });
    return; // 턴 유지
  } else if (ab.key === 'song') {
    if (p.hp >= p.maxHp) throw new GameError('FULL_HP', '이미 HP가 가득 찼습니다.');
    addLog(state, now, `${p.nickname}이(가) 이동둘리주 노래를 부른다~`);
    pushEvent(state, { type: 'useAbility', playerId: p.id, ability: '이동둘리주' });
    const h = heal(state, p, B.duliHeal, '이동둘리주');
    addLog(state, now, `${p.nickname}의 HP가 ${h} 회복되었다.`);
  }
  endTurn(state, rng, now);
}

/* ────────────────────────── 이탈 처리 ────────────────────────── */

/** 게임 중 방을 명시적으로 떠나면 탈락 처리 (끊김은 connected=false 로만 표시) */
export function forfeit(state, playerId, rng, now = Date.now) {
  const p = state.players[playerId];
  if (!p || !p.alive || state.status !== 'active') return;
  const wasCurrent = currentPlayer(state).id === playerId;
  const wasDefending = state.pending?.targetId === playerId;
  killPlayer(state, now, p, `${p.nickname}이(가) 게임을 떠나 탈락 처리되었다.`, { forfeit: true });
  if (state.status !== 'active') return;
  if (wasCurrent) {
    state.pending = null;
    advanceIdx(state);
    beginTurnLoop(state, rng, now);
  } else if (wasDefending) {
    endTurn(state, rng, now); // 공격자의 턴을 마저 끝낸다
  }
}

export function setConnected(state, playerId, connected) {
  const p = state.players[playerId];
  if (p) p.connected = connected;
}

/* ────────────────────────── 클라이언트용 뷰 ────────────────────────── */

/**
 * 클라이언트에 보낼 상태 스냅샷. 손패는 본인(viewerId) 것만 보이고
 * 다른 사람은 장수만 보인다.
 */
export function publicState(state, turnDeadline = null, viewerId = null) {
  const pend = state.pending;
  return {
    status: state.status,
    winnerId: state.winnerId,
    turnCount: state.turnCount,
    order: state.order,
    currentPlayerId: state.status === 'active' ? state.order[state.currentIdx] : null,
    actorId: actorId(state),
    turnDeadline,
    aliveCount: livingPlayers(state).length,
    deckCount: state.deck.length,
    pending: pend ? {
      attackerId: pend.attackerId, targetId: pend.targetId,
      card: pend.card, atk: pend.atk, pierce: pend.pierce,
    } : null,
    hand: viewerId && state.players[viewerId] ? state.players[viewerId].hand.map((c) => ({ ...c })) : [],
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
        handCount: p.hand.length,
        statuses: p.statuses.map((s) => ({ type: s.type, turnsLeft: s.turnsLeft, remaining: s.remaining })),
        vantaUsed: p.vantaUsed,
        lastHackTargetId: p.lastHackTargetId,
        hackUsedTurn: p.hackUsedTurn,
      }]),
    ),
    log: state.log,
  };
}
