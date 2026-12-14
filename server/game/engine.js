/**
 * CHAOS FIELD 전투 엔진 (순수 로직, 네트워크/UI 비의존).
 *
 * 서버 권한 원칙: 덱/손패, 데미지 계산, 확률 판정, 상태이상, 사망, 턴 순서, 승리 판정은
 * 전부 여기서 한다. 클라이언트는 행동 "요청"만 보낸다. 모든 난수는 주입된 rng 로만.
 *
 * 규칙 세트 (rules.js): RULES_CLASSIC (v2 완전 재현) / RULES_V3 (FUN_SPEC, 기본값)
 *
 * 전투 흐름 (V3):
 *  0. 라운드가 넘어가면 startRound: 벼락/이벤트 종료 → 라운드+1 → 과열 → 혼돈 이벤트 시작/예고
 *  1. 자기 턴 시작: 도시락 째깍 → 독 → SETER 가끔 아픔 → 필드 붕괴 → 유령 찜 → 접착 해제
 *     → 수면이면 쉬기 → 카드 1장 뽑기
 *  2. 내 턴 = 아이템 1장(선택, 턴 유지) + 마무리 1번 (무기 공격 / 기도 / 노래 / 패스)
 *     - attack : 같은 무기 1~3장 겹쳐 치기, 풀스윙(2배, 명중 반토막) → 명중 판정 → 반타블랙
 *                → 방어 대기(defend): 방어구 / 받아치기(책임 전가, 물귀신, 고무장갑)
 *  3. 방어 대기 중(state.pending)에는 공격받은 사람만 defend 로 응답할 수 있다.
 *  4. 탈락자는 유령: 유언장, 우승 픽, 참견(haunt). 게임 진행과 무관하게 즉시 처리.
 *
 * 상태이상은 중첩되지 않는다 (재적용 시 지속시간 갱신).
 */

import { CHARACTERS, MAX_HP, BALANCE as B, abilityOf } from './characters.js';
import {
  cardDef, buildDeck, START_HAND, HAND_MAX, DRAW_PER_TURN, PRAY_DRAW, POISON,
  STACK_MAX, ATK_CAP, SWING, HEAT, GRUDGE, SIEGE, GHOST, PERFECT_DMG, REDIRECT_MAX, TICKER_DMG, WILL_MS,
} from './cards.js';
import { RULES_CLASSIC, RULES_V3 } from './rules.js';
import {
  drawEvent, CHAOS_EVENTS, LIGHTNING_DMG, QUAKE_DMG, FROG_PIVOT, FRIDAY_BONUS,
} from './chaos.js';
import { buildRecap } from './recap.js';

export { RULES_CLASSIC, RULES_V3 };

export const TURN_TIME_MS = 45_000;    // 턴 제한 시간 (room 계층에서 사용)
export const DEFENSE_TIME_MS = 15_000; // 방어 선택 제한 시간
/** CLASSIC 장기전 방지 기준 (실제 판정은 state.rules.collapseTurn) */
export const COLLAPSE_TURN = 90;
export { MAX_HP };

export class GameError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/* ────────────────────────── 생성 ────────────────────────── */

function newStats() {
  return {
    dealt: 0, taken: 0, blocked: 0, healed: 0, kills: 0, attacks: 0, misses: 0, targeted: 0,
    prays: 0, items: 0, stolen: 0, swings: 0, whiffs: 0, redirects: 0, perfects: 0, tickerPasses: 0,
    hauntsSent: 0, bigHit: 0, bigHitCard: null, bigHitCount: 1, bigHitTargetId: null,
    lowHpTurns: 0, turns: 0, deathOrder: null, hitsOn: {}, minHp: null,
  };
}

/**
 * @param {Array<{id:string, nickname:string, charId:string, isBot?:boolean}>} roster 3~5명
 * @param {object} rng  rng.js 인터페이스
 * @param {() => number} now  epoch ms (로그 타임스탬프)
 * @param {{deck?: string[], rules?: object, firstPlayerId?: string}} [opts]
 *   deck: 테스트용 섞지 않은 덱 순서 (앞에서부터 뽑음) / rules: 규칙 세트 / firstPlayerId: 선공 지정
 */
export function createGame(roster, rng, now = Date.now, opts = {}) {
  if (roster.length < 3 || roster.length > 5) {
    throw new GameError('BAD_PLAYER_COUNT', '플레이어는 3~5명이어야 합니다.');
  }
  const rules = { ...(opts.rules || RULES_V3) };
  const maxHp = rules.maxHpByCount?.[roster.length] ?? rules.maxHp;
  let order = rng.shuffle(roster.map((p) => p.id));
  // 광탈 보상: 지정된 선공을 맨 앞으로 회전 (rng 호출 수 불변)
  if (opts.firstPlayerId && order.includes(opts.firstPlayerId)) {
    const i = order.indexOf(opts.firstPlayerId);
    order = [...order.slice(i), ...order.slice(0, i)];
  }
  const state = {
    status: 'active',          // 'active' | 'ended'
    winnerId: undefined,       // 플레이어 id | null(무승부, 방어 코드)
    turnCount: 0,
    order,
    currentIdx: 0,
    players: {},
    deck: opts.deck ? opts.deck.slice() : rng.shuffle(buildDeck(rules)),
    discard: [],
    uidSeq: 0,
    pending: null,             // 방어 대기 중인 공격
    phaseSeq: 0,               // 행동해야 하는 사람이 바뀔 때마다 증가 (타이머/봇 예약용)
    log: [],
    events: [],
    processedActionIds: [],
    rules,
    maxHp,
    round: 1,
    roundWrapped: false,
    heat: 0,
    roundHeat: 0,
    duelHeat: 0,
    finalTwoDone: false,
    chaos: { id: null, nextId: null, nextRound: null, bag: [], lastId: null },
    wills: [],
    deathSeq: 0,
    startedAt: now(),
    endedAt: null,
    recap: null,
    lastDeath: null,
    stats: { leadChanges: 0, leaderId: null, firstBlood: null, maxHit: null },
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
      hp: maxHp,
      maxHp,
      alive: true,
      connected: true,
      hand: [],                // [{uid, id}]
      statuses: [],            // {type:'blind'|'hacked'|'dot'|'exhaust'|'sealed'|'ticker', ...}
      vantaUsed: false,        // GAMJA 반타블랙: 게임당 1회
      lastHackTargetId: null,  // SETER 해킹 연속 사용 제한
      hackUsedTurn: false,     // SETER 해킹: 턴당 1회 (턴을 소비하지 않음)
      itemUsedTurn: false,     // V3: 아이템은 턴당 1장
      sauce: false,            // 핫소스 장전
      grudgeId: null,          // 원한: 나에게 마지막으로 무기 피해를 준 사람
      hitBy: [],               // 포위 보정: 내 지난 턴 이후 나에게 무기 피해를 준 서로 다른 사람
      wanted: false,           // 현상범
      kills: 0,
      place: null,
      killerId: null,
      deathCause: null,
      deathTurn: null,
      left: false,
      ghost: null,
      haunt: null,             // {byId} 유령 찜 표식
      stats: newStats(),
    };
    state.players[p.id].stats.minHp = maxHp;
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

/** 현재 과열 합계 (weaponAtk 가산값) */
export function heatLevel(state) {
  return state.heat || 0;
}

/** 지금 유효한 혼돈 이벤트 id (없으면 null) */
export function activeEvent(state) {
  return state.chaos?.id || null;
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

/**
 * 비공개 필터 (FUN_SPEC 4.3.4). 숨은 카드 정보는 reveal:{to, cards} 로만 싣고,
 * viewer 가 reveal.to 에 있을 때만 cards (steal 은 card 도) 를 채운다.
 */
export function eventsFor(events, viewerId) {
  return (events || []).map((ev) => {
    if (!ev || !ev.reveal) return ev;
    const { reveal, ...rest } = ev;
    if (viewerId && Array.isArray(reveal.to) && reveal.to.includes(viewerId)) {
      rest.cards = reveal.cards.slice();
      if (ev.type === 'steal') rest.card = reveal.cards[0];
    }
    return rest;
  });
}

/* ────────────────────────── 공격력 ────────────────────────── */

/**
 * 유일한 무기 공격력 계산기 (FUN_SPEC F0). 반환 객체가 곧 mods.
 * @param {object} def 무기 카드 정의
 */
export function weaponAtk(state, def, { count = 1, swing = false, sauce = false, revenge = false } = {}) {
  const ev = activeEvent(state);
  const base = ev === 'frog' ? FROG_PIVOT - def.atk : def.atk;
  let atk = base * count;
  const mult = (swing || sauce) ? SWING.atkMult : 1;
  atk *= mult;
  const friday = ev === 'friday' ? FRIDAY_BONUS : 0;
  const heat = heatLevel(state);
  const rev = revenge ? GRUDGE.revengeBonus : 0;
  const raw = atk + friday + heat + rev;
  const final = Math.max(1, Math.min(ATK_CAP, raw));
  return {
    atk: final, base, count, mult, multBy: swing ? 'swing' : sauce ? 'sauce' : null,
    friday, heat, revenge: rev, capped: raw > ATK_CAP,
  };
}

/** 로그용 공격력 내역 '4x2 +과열2' */
function modsText(m) {
  let s = m.count > 1 ? `${m.base}x${m.count}` : `${m.base}`;
  if (m.mult > 1) s += m.multBy === 'swing' ? ' 풀스윙x2' : ' 핫소스x2';
  if (m.friday) s += ` +불금${m.friday}`;
  if (m.heat) s += ` +과열${m.heat}`;
  if (m.revenge) s += ` +복수${m.revenge}`;
  if (m.capped) s += ' (상한)';
  return s;
}

/* ────────────────────────── 덱 / 손패 ────────────────────────── */

/** 덱에서 n장 뽑기. 손패가 꽉 차면 멈춘다. 덱이 비면 버린 더미를 섞는다. */
function drawCards(state, rng, now, p, n, { silent = false, reason } = {}) {
  // V3: dryTurn 을 넘기면 방어구와 회복 아이템은 더 이상 뽑히지 않는다 (끝없이 버티기 방지)
  const dry = Number.isFinite(state.rules.dryTurn) && state.turnCount > state.rules.dryTurn;
  const banned = (id) => { const d = cardDef(id); return d.type === 'armor' || d.effect === 'heal'; };
  let drawn = 0;
  for (let i = 0; i < n; i++) {
    if (p.hand.length >= HAND_MAX) break;
    let idx = dry ? state.deck.findIndex((id) => !banned(id)) : (state.deck.length ? 0 : -1);
    if (idx < 0) {
      if (state.discard.length === 0) break;
      state.deck = dry ? rng.shuffle([...state.deck, ...state.discard]) : rng.shuffle(state.discard);
      state.discard = [];
      addLog(state, now, '덱이 비어 버린 카드를 다시 섞었다.');
      idx = dry ? state.deck.findIndex((id) => !banned(id)) : 0;
      if (idx < 0) break;
    }
    p.hand.push({ uid: newUid(state), id: state.deck.splice(idx, 1)[0] });
    drawn++;
  }
  if (drawn > 0 && !silent) {
    pushEvent(state, reason ? { type: 'draw', playerId: p.id, count: drawn, reason } : { type: 'draw', playerId: p.id, count: drawn });
  }
  return drawn;
}

function newUid(state) {
  return 'c' + (++state.uidSeq);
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
export function hitChance(attacker) {
  let c = 100;
  if (getStatus(attacker, 'hacked')) c = Math.min(c, B.hackHitChance);
  if (getStatus(attacker, 'blind')) c = Math.min(c, 50);
  return c;
}

function hitReason(p, swing) {
  if (swing) return 'swing';
  if (getStatus(p, 'blind')) return 'blind';
  return 'hacked';
}

/** 막타 귀속 (FUN_SPEC F0 표) */
function killerOf(target, by, fromId) {
  if (!fromId || fromId === target.id) return null;
  if (['weapon', 'reflect', 'counter', 'perfect', 'bomb', 'ticker', 'dot'].includes(by)) return fromId;
  return null;
}

/**
 * HP 차감 + 사망 처리. 실제 차감량을 반환한다. 게임이 끝났으면 no-op.
 * @param {{by:string, fromId?:string|null, card?:string|null, cause?:string}} opts
 */
function applyDamage(state, rng, now, target, amount, opts = {}) {
  if (!target.alive || state.status !== 'active' || amount <= 0) return 0;
  const { by = 'weapon', fromId = null, card = null, cause = '' } = opts;
  const actual = Math.min(amount, target.hp);
  target.hp -= actual;
  target.stats.taken += actual;
  if (target.stats.minHp === null || target.hp < target.stats.minHp) target.stats.minHp = target.hp;
  pushEvent(state, { type: 'damage', targetId: target.id, amount: actual, hp: target.hp, cause, by, fromId });
  trackLeader(state);
  if (target.hp <= 0) {
    killPlayer(state, rng, now, target, `${target.nickname}이(가) 사망했다.`, {
      by, killerId: killerOf(target, by, fromId), card,
    });
  }
  return actual;
}

/** 치명 불가 피해 (지진/벼락/유령 딱밤): 최대 hp-1 */
function nonLethal(p, amount) {
  return Math.max(0, Math.min(amount, p.hp - 1));
}

function killPlayer(state, rng, now, p, text, { by = 'weapon', killerId = null, card = null, forfeit: isForfeit = false } = {}) {
  const rules = state.rules;
  // 1) 순위 = 죽기 직전 생존자 수
  p.place = livingPlayers(state).length;
  // 2) 사망 처리
  p.alive = false;
  p.hp = 0;
  p.statuses = [];
  p.sauce = false;
  p.deathTurn = state.turnCount;
  p.killerId = killerId;
  p.deathCause = isForfeit ? 'forfeit' : by;
  p.stats.deathOrder = ++state.deathSeq;
  p.haunt = null;
  for (const o of Object.values(state.players)) if (o.grudgeId === p.id) o.grudgeId = null;
  const killer = killerId ? state.players[killerId] : null;
  if (killer && killer.id !== p.id) {
    killer.kills++;
    killer.stats.kills++;
  }
  if (!state.stats.firstBlood) state.stats.firstBlood = { turn: state.turnCount, killerId, targetId: p.id };
  state.lastDeath = { targetId: p.id, killerId, cause: p.deathCause, card };
  addLog(state, now, text);
  const deathEv = { type: 'death', targetId: p.id, killerId, cause: p.deathCause, card, place: p.place };
  if (isForfeit) deathEv.forfeit = true;

  // 3) 마지막 한 명이 남으면 바로 종료
  if (livingPlayers(state).length <= 1) {
    state.discard.push(...p.hand.map((c) => c.id));
    p.hand = [];
    pushEvent(state, deathEv);
    checkGameEnd(state, now);
    return;
  }
  // 4) 사망 이벤트
  pushEvent(state, deathEv);

  // 5) 전리품 + 현상범
  if (rules.grudge && killer && killer.alive && killer.id !== p.id) {
    const looted = [];
    for (let i = 0; i < GRUDGE.lootCards; i++) {
      if (p.hand.length === 0 || killer.hand.length >= HAND_MAX) break;
      const c = rng.pick(p.hand);
      p.hand = p.hand.filter((x) => x !== c);
      killer.hand.push({ uid: newUid(state), id: c.id });
      looted.push(c.id);
    }
    if (looted.length) {
      addLog(state, now, `${killer.nickname}이(가) 전리품으로 카드 ${looted.length}장을 챙겼다.`);
      pushEvent(state, { type: 'loot', playerId: killer.id, fromId: p.id, count: looted.length, reveal: { to: [killer.id], cards: looted } });
    }
    if (!killer.wanted) {
      killer.wanted = true;
      addLog(state, now, `${killer.nickname}이(가) 현상범이 되었다! 때리면 카드 1장 보너스.`);
      pushEvent(state, { type: 'wanted', playerId: killer.id });
    }
  }

  // 6) 유언장 (아니면 손패는 버린 더미로)
  if (rules.will && !isForfeit && p.hand.length > 0) {
    openWill(state, rng, now, p, killerId);
  } else {
    state.discard.push(...p.hand.map((c) => c.id));
    p.hand = [];
  }

  // 7) 유령
  if ((rules.ghost || rules.will) && !isForfeit) {
    p.ghost = { charge: 1, chargedTurn: state.turnCount, pick: null, pickAlive: 0, sent: 0 };
  }

  // 8) 결승전
  if (livingPlayers(state).length === 2 && !state.finalTwoDone) {
    state.finalTwoDone = true;
    const ids = livingPlayers(state).map((x) => x.id);
    addLog(state, now, '마지막 둘!');
    pushEvent(state, { type: 'finalTwo', ids });
    if (rules.heat) {
      state.duelHeat = HEAT.duel;
      state.heat = state.roundHeat + state.duelHeat;
      addLog(state, now, `결승전! 과열 +${HEAT.duel} - 이제 한 방이다`);
      pushEvent(state, { type: 'heatUp', heat: state.heat, reason: 'duel' });
    }
  }
  // 9) 종료 판정 (생존 2명 이상이라 종료되지 않음)
  checkGameEnd(state, now);
}

/** 회복. 휴진 중이면 0. 실제 회복량 반환 */
function heal(state, p, amount, label) {
  if (!p.alive || state.status !== 'active') return 0; // 게임이 끝났으면 no-op (recap 고정)
  if (activeEvent(state) === 'closed') return 0;
  const actual = Math.min(amount, p.maxHp - p.hp);
  if (actual > 0) {
    p.hp += actual;
    p.stats.healed += actual;
    pushEvent(state, { type: 'heal', targetId: p.id, amount: actual, hp: p.hp, cause: label });
    trackLeader(state);
  }
  return actual;
}

/** 단독 HP 1등이 바뀌면 선두 교체 +1 (시상식 요약용) */
function trackLeader(state) {
  const alive = livingPlayers(state);
  if (!alive.length) return;
  const top = Math.max(...alive.map((p) => p.hp));
  const leaders = alive.filter((p) => p.hp === top);
  if (leaders.length !== 1) return;
  const id = leaders[0].id;
  if (state.stats.leaderId !== id) {
    if (state.stats.leaderId !== null) state.stats.leadChanges++;
    state.stats.leaderId = id;
  }
}

function checkGameEnd(state, now) {
  if (state.status !== 'active') return;
  const alive = livingPlayers(state);
  if (alive.length <= 1) {
    state.status = 'ended';
    state.pending = null;
    state.winnerId = alive.length ? alive[0].id : null;
    if (alive.length) alive[0].place = 1;
    state.endedAt = now();
    // 미해결 유언장 카드는 버린 더미로
    for (const w of state.wills) state.discard.push(...w.cards);
    state.wills = [];
    addLog(state, now, alive.length
      ? `${alive[0].nickname}이(가) 최후의 생존자가 되었다! 승리!`
      : '모든 플레이어가 사망했다. 무승부!');
    state.recap = buildRecap(state);
    pushEvent(state, { type: 'gameOver', winnerId: state.winnerId, lastDeath: state.lastDeath });
  }
}

/* ────────────────────────── 턴 진행 ────────────────────────── */

/** 라운드 시작 (FUN_SPEC 5.1.3 단계 0) */
function startRound(state, rng, now) {
  const rules = state.rules;
  // (a) 끝나는 라운드의 이벤트 정리 (벼락은 라운드 종료에 터진다)
  const ending = state.chaos.id;
  if (ending === 'lightning') {
    const alive = livingPlayers(state);
    const top = Math.max(...alive.map((p) => p.hp));
    for (const p of alive.filter((x) => x.hp === top)) {
      const dmg = nonLethal(p, LIGHTNING_DMG);
      addLog(state, now, `벼락! HP 1등 ${p.nickname}에게 ${dmg} 피해.`);
      applyDamage(state, rng, now, p, dmg, { by: 'lightning', cause: '벼락' });
    }
  }
  if (ending) {
    pushEvent(state, { type: 'chaosEnd', id: ending });
    state.chaos.id = null;
  }
  // (b) 라운드 +1
  state.round += 1;
  pushEvent(state, { type: 'roundStart', round: state.round });
  // (c) 과열
  if (rules.heat) {
    const r = state.round;
    const rh = r < HEAT.startRound ? 0 : Math.min(HEAT.max, Math.floor((r - HEAT.startRound) / HEAT.every) + 1);
    if (rh > state.roundHeat) {
      state.roundHeat = rh;
      state.heat = state.roundHeat + state.duelHeat;
      addLog(state, now, `필드 과열! 모든 무기 공격 +${state.heat}`);
      pushEvent(state, { type: 'heatUp', heat: state.heat, reason: 'round' });
    }
  }
  // (d) 혼돈 이벤트 시작 / 예고
  if (rules.events) {
    const r = state.round;
    if (r % 2 === 0 && r >= 4 && state.chaos.nextId) {
      const id = state.chaos.nextId;
      state.chaos.id = id;
      state.chaos.nextId = null;
      state.chaos.nextRound = null;
      const info = CHAOS_EVENTS[id];
      addLog(state, now, `혼돈 이벤트: ${info.name}! ${info.text}`);
      pushEvent(state, { type: 'chaosStart', id });
      if (id === 'quake') {
        for (const p of livingPlayers(state)) {
          const dmg = nonLethal(p, QUAKE_DMG);
          applyDamage(state, rng, now, p, dmg, { by: 'quake', cause: '지진' });
        }
      }
    } else if (r % 2 === 1 && r >= 3) {
      const id = drawEvent(state, rng);
      state.chaos.nextId = id;
      state.chaos.nextRound = r + 1;
      addLog(state, now, `다음 라운드 예고: ${CHAOS_EVENTS[id].name}`);
      pushEvent(state, { type: 'chaosForecast', id, round: r + 1 });
    }
  }
}

/** 다음 과열 단계가 오는 라운드 (최대치면 null) */
function heatNextRound(state) {
  if (!state.rules.heat || state.roundHeat >= HEAT.max) return null;
  return HEAT.startRound + state.roundHeat * HEAT.every;
}

/** 현재 플레이어의 턴 시작 처리. 턴 시작 효과로 죽거나 쉬면 다음 생존자로 넘어간다. */
function beginTurnLoop(state, rng, now) {
  let guard = 0;
  const rules = state.rules;
  while (state.status === 'active') {
    if (++guard > 50) throw new GameError('TURN_LOOP', '턴 루프 오류');
    // 0) 라운드 넘김
    if (state.roundWrapped) {
      state.roundWrapped = false;
      startRound(state, rng, now);
      if (state.status !== 'active') return;
    }
    const p = currentPlayer(state);
    if (!p.alive) { advanceIdx(state); continue; }

    state.turnCount += 1;
    state.phaseSeq += 1;
    p.hitBy = [];
    addLog(state, now, `— ${p.nickname}의 턴 —`);
    pushEvent(state, { type: 'turnStart', playerId: p.id, turn: state.turnCount, round: state.round });

    // 3) 수상한 도시락 째깍
    tickTickers(state, rng, now);
    if (state.status !== 'active') return;
    if (!p.alive) { advanceIdx(state); continue; }

    // 4) 독
    const dot = getStatus(p, 'dot');
    if (dot) {
      addLog(state, now, `${p.nickname}이(가) 독으로 ${dot.damage}의 피해를 입었다.`);
      applyDamage(state, rng, now, p, dot.damage, { by: 'dot', fromId: dot.byId ?? null, cause: '독' });
      if (p.alive && --dot.remaining <= 0) {
        removeStatus(p, 'dot');
        addLog(state, now, `${p.nickname}의 독이 풀렸다.`);
      }
    }
    if (state.status !== 'active') return;
    if (!p.alive) { advanceIdx(state); continue; }

    // 5) SETER 가끔 아픔
    if (p.charId === 'SETER' && rng.chance(B.seterSelfHurtChance)) {
      addLog(state, now, `${p.nickname}의 가끔 아픔... HP가 ${B.seterSelfHurt} 감소했다.`);
      applyDamage(state, rng, now, p, B.seterSelfHurt, { by: 'selfHurt', cause: '가끔 아픔' });
    }
    if (state.status !== 'active') return;
    if (!p.alive) { advanceIdx(state); continue; }

    // 6) 필드 붕괴 (장기전 방지)
    if (Number.isFinite(rules.collapseTurn) && state.turnCount > rules.collapseTurn) {
      const dmg = 1 + Math.floor((state.turnCount - rules.collapseTurn - 1) / rules.collapseEvery);
      addLog(state, now, `필드가 무너진다! ${p.nickname}의 HP가 ${dmg} 감소했다.`);
      applyDamage(state, rng, now, p, dmg, { by: 'collapse', cause: '필드 붕괴' });
    }
    if (state.status !== 'active') return;
    if (!p.alive) { advanceIdx(state); continue; }

    // 7) 유령 찜
    if (p.haunt) resolveHaunt(state, rng, now, p);
    if (state.status !== 'active') return;
    if (!p.alive) { advanceIdx(state); continue; }

    // 8) 순간접착제는 본인 턴 시작에 풀린다
    if (getStatus(p, 'sealed')) {
      removeStatus(p, 'sealed');
      addLog(state, now, `${p.nickname}의 접착이 풀렸다.`);
    }

    // 9) 탈진(수면제): 이번 턴을 쉰다
    if (getStatus(p, 'exhaust')) {
      removeStatus(p, 'exhaust');
      addLog(state, now, `${p.nickname}은(는) 잠들어서 이번 턴을 쉰다.`);
      pushEvent(state, { type: 'exhaustSkip', playerId: p.id });
      tickTurnEndStatuses(state, now, p);
      advanceIdx(state);
      continue;
    }

    // 10) 드로우
    p.hackUsedTurn = false;
    p.itemUsedTurn = false;
    p.sauce = false;
    p.stats.turns++;
    if (p.hp <= 5) p.stats.lowHpTurns++;
    drawCards(state, rng, now, p, DRAW_PER_TURN, { reason: 'turn' });
    return; // 플레이어 행동 대기
  }
}

/** 턴 포인터 이동. 0번 자리로 넘어가면 라운드 넘김 표시, 유령 자리를 밟으면 충전. */
function advanceIdx(state) {
  for (let i = 0; i < state.order.length; i++) {
    state.currentIdx = (state.currentIdx + 1) % state.order.length;
    if (state.currentIdx === 0) state.roundWrapped = true;
    const p = state.players[state.order[state.currentIdx]];
    if (!p.alive && p.ghost && !p.left && p.ghost.charge === 0) {
      p.ghost.charge = 1;
      p.ghost.chargedTurn = state.turnCount;
      pushEvent(state, { type: 'ghostCharge', playerId: p.id });
    }
    if (p.alive) return;
  }
}

/** 모든 도시락 -1, 0 이면 폭발 (order 순) */
function tickTickers(state, rng, now) {
  for (const holder of livingPlayers(state)) {
    const t = getStatus(holder, 'ticker');
    if (!t) continue;
    t.turnsLeft -= 1;
    if (t.turnsLeft > 0) continue;
    removeStatus(holder, 'ticker');
    const self = holder.id === t.originId;
    addLog(state, now, self
      ? `수상한 도시락이 ${holder.nickname}의 손에서 터졌다! 자업자득!`
      : `수상한 도시락이 ${holder.nickname}의 손에서 터졌다!`);
    pushEvent(state, { type: 'tickerBoom', targetId: holder.id, fromId: t.byId, self });
    applyDamage(state, rng, now, holder, TICKER_DMG, { by: 'ticker', fromId: t.byId, cause: '수상한 도시락' });
    if (state.status !== 'active') return;
  }
}

/** 유령 찜 해결: 딱밤(55%) 또는 떡고물(카드 +1) */
function resolveHaunt(state, rng, now, p) {
  const { byId } = p.haunt;
  p.haunt = null;
  const ghost = state.players[byId];
  const gname = ghost ? ghost.nickname : '유령';
  if (rng.chance(GHOST.hexChance)) {
    const amount = nonLethal(p, GHOST.hexDamage);
    addLog(state, now, amount > 0 ? `${gname}의 유령 딱밤! ${p.nickname} HP -${amount}` : `${gname}의 유령 딱밤이 빗나갔다.`);
    pushEvent(state, { type: 'hauntResult', fromId: byId, targetId: p.id, result: 'hex', amount });
    if (amount > 0) applyDamage(state, rng, now, p, amount, { by: 'haunt', fromId: byId, cause: '유령 딱밤' });
  } else {
    const n = drawCards(state, rng, now, p, 1, { silent: true });
    addLog(state, now, `${gname}의 떡고물! ${p.nickname}이(가) 카드 ${n}장을 받았다.`);
    pushEvent(state, { type: 'hauntResult', fromId: byId, targetId: p.id, result: 'boon', amount: n });
    if (n > 0) pushEvent(state, { type: 'draw', playerId: p.id, count: n, reason: 'haunt' });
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
  p.sauce = false;
  advanceIdx(state);
  beginTurnLoop(state, rng, now);
}

/* ────────────────────────── 행동 처리 ────────────────────────── */

/**
 * 클라이언트 행동 요청 처리 (서버 전용 진입점).
 * @param {object} action {actionId, type, cardId?, cardIds?, targetId?, swing?, timeout?}
 * @throws {GameError} 불법 행동 시
 */
export function applyAction(state, playerId, action, rng, now = Date.now) {
  const p = state.players[playerId];
  if (!p) throw new GameError('NO_PLAYER', '게임에 참가하지 않은 플레이어입니다.');

  if (action.actionId && state.processedActionIds.includes(action.actionId)) {
    return { duplicate: true };
  }
  if (state.status !== 'active') throw new GameError('GAME_OVER', '게임이 이미 종료되었습니다.');

  if (action.type === 'haunt' || action.type === 'pick' || action.type === 'will') {
    ghostAction(state, rng, now, p, action);
  } else {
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
          const n = drawCards(state, rng, now, p, PRAY_DRAW, { reason: 'pray' });
          p.stats.prays++;
          addLog(state, now, n > 0
            ? `${p.nickname}이(가) 기도해서 카드 ${n}장을 받았다.`
            : `${p.nickname}이(가) 기도했지만 손패가 가득 찼다.`);
          pushEvent(state, { type: 'pray', playerId: p.id, count: n });
          endTurn(state, rng, now);
          break;
        }
        case 'pass':
          addLog(state, now, action.timeout ? `${p.nickname}이(가) 시간 초과로 턴을 넘겼다.` : `${p.nickname}이(가) 턴을 넘겼다.`);
          pushEvent(state, { type: 'pass', playerId: p.id, timeout: !!action.timeout });
          endTurn(state, rng, now);
          break;
        default:
          throw new GameError('BAD_ACTION', '알 수 없는 행동입니다.');
      }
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

function clashEvent(pend, extra) {
  return {
    type: 'clash', fromId: pend.attackerId, targetId: pend.targetId, card: pend.card,
    count: pend.count, atk: pend.atk, result: 'hit', armors: [], defSum: 0, blocked: 0, dmg: 0,
    reflected: 0, perfect: false, counter: false, snatch: false, direct: false, directReason: null,
    timedOut: false, selfHit: pend.targetId === pend.attackerId, ...extra,
  };
}

function attack(state, rng, now, p, action) {
  const rules = state.rules;
  const ids = Array.isArray(action.cardIds) && action.cardIds.length
    ? action.cardIds
    : (action.cardId ? [action.cardId] : []);
  if (ids.length === 0) throw new GameError('NO_CARD', '손패에 없는 카드입니다.');
  if (new Set(ids).size !== ids.length) throw new GameError('DUP_CARD', '같은 카드를 두 번 고를 수 없습니다.');
  if (ids.length > 1 && !rules.stack) throw new GameError('STACK_OFF', '겹쳐 치기는 같은 무기 3장까지!');
  if (ids.length > STACK_MAX) throw new GameError('STACK_MAX', '겹쳐 치기는 같은 무기 3장까지!');
  const defs = ids.map((uid) => findCard(p, uid).def);
  if (defs.some((d) => d.type !== 'weapon')) throw new GameError('NOT_WEAPON', '무기 카드로만 공격할 수 있습니다.');
  if (defs.some((d) => d.id !== defs[0].id)) throw new GameError('MIXED_STACK', '같은 이름 무기만 겹쳐 낼 수 있어요');
  const def = defs[0];
  const n = ids.length;
  const target = resolveTargetEnemy(state, p, action.targetId);
  const swing = action.swing === true;
  if (swing) {
    if (!rules.swing) throw new GameError('SWING_OFF', '풀스윙을 쓸 수 없는 판이에요');
    if (n >= 3) throw new GameError('SWING_STACK', '세 장 묶음은 풀스윙 불가');
    if (p.sauce) throw new GameError('SWING_SAUCE', '핫소스랑 풀스윙은 같이 못 써요');
  }
  if (p.sauce && n >= 3) throw new GameError('SAUCE_STACK', '핫소스는 세 장 묶음에 못 뿌려요');

  for (const uid of ids) takeCard(p, uid);
  for (let i = 0; i < n; i++) state.discard.push(def.id);

  const revenge = !!rules.grudge && p.grudgeId === target.id;
  const sauce = p.sauce;
  p.sauce = false;
  const m = weaponAtk(state, def, { count: n, swing, sauce, revenge });
  p.stats.attacks++;
  if (swing) p.stats.swings++;
  target.stats.targeted++;
  p.stats.hitsOn[target.id] = (p.stats.hitsOn[target.id] || 0) + 1;

  const chance = swing ? Math.floor(hitChance(p) * SWING.hitMult) : hitChance(p);
  const label = n > 1 ? `${def.name} x${n}` : def.name;
  addLog(state, now, `${p.nickname}이(가) ${target.nickname}을(를) [${label}]로 공격! (공격 ${m.atk}${rules.id === 'classic' ? '' : ` = ${modsText(m)}`})${swing ? ' 풀스윙!' : ''}`);
  pushEvent(state, {
    type: 'attack', fromId: p.id, targetId: target.id, card: def.id, cardIds: ids.slice(), count: n,
    atk: m.atk, mods: m, swing, sauced: sauce, pierce: !!def.pierce, poison: !!def.poison, drain: !!def.drain,
    hitChance: chance,
  });

  const pend = {
    attackerId: p.id, targetId: target.id, card: def.id, cardIds: ids.slice(), count: n,
    atk: m.atk, mods: m, pierce: !!def.pierce, poison: !!def.poison, drain: !!def.drain,
    swing, sauced: sauce, revenge, via: [], redirects: 0,
  };

  // 1) 명중 판정 (실명/해킹/풀스윙). 100 이면 rng 소비 없음
  const hit = rng.chance(chance);
  if (chance < 100) {
    pushEvent(state, { type: 'roll', kind: 'hit', playerId: p.id, chance, success: hit, reason: hitReason(p, swing) });
  }
  if (!hit) {
    p.stats.misses++;
    addLog(state, now, swing ? `${p.nickname}의 풀스윙이 빗나갔다!` : `${p.nickname}의 공격이 빗나갔다!`);
    pushEvent(state, { type: 'miss', fromId: p.id, targetId: target.id, swing });
    pushEvent(state, clashEvent(pend, { result: 'miss' }));
    if (swing) {
      p.stats.whiffs++;
      addLog(state, now, `헛스윙! ${p.nickname}이(가) 허리를 삐끗했다. (HP -${SWING.whiff})`);
      applyDamage(state, rng, now, p, SWING.whiff, { by: 'whiff', cause: '헛스윙' });
    }
    finishAttack(state, rng, now);
    return;
  }

  // 2) GAMJA 반타블랙
  if (vantaDodges(state, rng, now, target, pend)) { finishAttack(state, rng, now); return; }
  proceedAttack(state, rng, now, pend);
}

/** GAMJA 반타블랙: 게임당 1회 판정 (성공/실패 모두 소모). 회피하면 true */
function vantaDodges(state, rng, now, t, pend) {
  if (t.charId !== 'GAMJA' || t.vantaUsed) return false;
  t.vantaUsed = true;
  const ok = rng.chance(B.gamjaDodge);
  pushEvent(state, { type: 'roll', kind: 'vanta', playerId: t.id, chance: B.gamjaDodge, success: ok, reason: 'vanta' });
  if (!ok) {
    addLog(state, now, `${t.nickname}의 반타블랙이 실패했다...`);
    return false;
  }
  const attacker = state.players[pend.attackerId];
  addLog(state, now, `${t.nickname}의 반타블랙 발동! 공격을 회피했다.`);
  pushEvent(state, { type: 'dodge', targetId: t.id, fromId: attacker.id, by: 'vanta' });
  pushEvent(state, clashEvent({ ...pend, targetId: t.id }, { result: 'vanta' }));
  if (attacker.id !== t.id) jipperPassive(state, rng, now, attacker, t);
  return true;
}

/** 명중한 공격: 방어 단계를 열거나 바로 판정 */
function proceedAttack(state, rng, now, pend) {
  const t = state.players[pend.targetId];
  // 접착은 이 단계에 도달하면 관통/정전 여부와 무관하게 소모
  let sealedHit = false;
  if (getStatus(t, 'sealed')) {
    removeStatus(t, 'sealed');
    sealedHit = true;
  }
  const reason = pend.pierce ? 'pierce'
    : activeEvent(state) === 'blackout' ? 'blackout'
      : sealedHit ? 'sealed'
        : !t.hand.some((c) => cardDef(c.id).type === 'armor') ? 'noArmor' : null;
  if (reason) {
    resolveHit(state, rng, now, pend, [], { directReason: reason });
    finishAttack(state, rng, now);
    return;
  }
  state.pending = pend;
  state.phaseSeq += 1;
  addLog(state, now, `${t.nickname}이(가) 방어구를 고르는 중...`);
  pushEvent(state, { type: 'defendStart', fromId: pend.attackerId, targetId: t.id, atk: pend.atk, redirected: pend.via.length > 0 });
}

function finishAttack(state, rng, now) {
  state.pending = null;
  endTurn(state, rng, now);
}

/** 책임 전가 후보: 살아 있는 사람 중 방어자와 공격자 제외 */
function redirectCandidates(state, pend) {
  return livingPlayers(state).filter((x) => x.id !== pend.targetId && x.id !== pend.attackerId);
}

function defend(state, rng, now, p, action) {
  const pend = state.pending;
  const ids = Array.isArray(action.cardIds) ? action.cardIds : [];
  if (new Set(ids).size !== ids.length) throw new GameError('DUP_CARD', '같은 카드를 두 번 고를 수 없습니다.');
  const defs = [];
  for (const uid of ids) {
    const { def } = findCard(p, uid);
    if (def.type !== 'armor') throw new GameError('NOT_ARMOR', '방어구 카드만 고를 수 있습니다.');
    defs.push(def);
  }
  if (ids.length && activeEvent(state) === 'blackout') throw new GameError('BLACKOUT', '정전이라 방어구를 못 써요');

  if (defs.some((d) => d.redirect)) {
    if (ids.length >= 2) throw new GameError('REDIRECT_ALONE', '책임 전가는 혼자만 낼 수 있어요');
    if (pend.redirects >= REDIRECT_MAX) throw new GameError('REDIRECT_MAX', '이 공격은 더 못 떠넘겨요');
    if (pend.attackerId === p.id) throw new GameError('REDIRECT_SELF', '내 공격은 못 떠넘겨요');
    const cands = redirectCandidates(state, pend);
    let newTarget;
    if (cands.length) {
      if (!action.targetId) throw new GameError('NO_TARGET', '대상을 지정해야 합니다.');
      newTarget = cands.find((x) => x.id === action.targetId);
      if (!newTarget) throw new GameError('BAD_TARGET', '유효하지 않은 대상입니다.');
    } else {
      newTarget = state.players[pend.attackerId]; // 둘만 남음: 공격자에게 되돌아감
    }
    takeCard(p, ids[0]);
    state.discard.push(defs[0].id);
    pend.via.push(p.id);
    pend.redirects += 1;
    pend.targetId = newTarget.id;
    p.stats.redirects++;
    const attacker = state.players[pend.attackerId];
    addLog(state, now, newTarget === attacker
      ? `${p.nickname}의 책임 전가! 공격이 ${attacker.nickname}에게 되돌아간다!`
      : `${p.nickname}의 책임 전가! 공격이 ${newTarget.nickname}에게 넘어간다!`);
    pushEvent(state, { type: 'redirect', fromId: p.id, targetId: newTarget.id, attackerId: attacker.id, card: pend.card, n: pend.redirects });
    state.pending = null;
    if (newTarget !== attacker && vantaDodges(state, rng, now, newTarget, pend)) { finishAttack(state, rng, now); return; }
    proceedAttack(state, rng, now, pend);
    return;
  }

  for (const uid of ids) takeCard(p, uid);
  state.discard.push(...defs.map((d) => d.id));
  resolveHit(state, rng, now, pend, defs, { timedOut: !!action.timeout });
  finishAttack(state, rng, now);
}

/** 공격 최종 판정 (FUN_SPEC 5.1.5): 방어구 적용 → 피해 → 무기 효과 → 받아치기 → 패시브 */
function resolveHit(state, rng, now, pend, armors, { timedOut = false, directReason = null } = {}) {
  const rules = state.rules;
  const A = state.players[pend.attackerId];
  const T = state.players[pend.targetId];
  const selfHit = A.id === T.id;
  const credit = selfHit ? pend.via[pend.via.length - 1] : A.id;
  if (!A.alive || !T.alive) return;

  if (timedOut) addLog(state, now, `${T.nickname}이(가) 시간 안에 방어하지 못했다.`);
  else if (armors.length) addLog(state, now, `${T.nickname}이(가) [${armors.map((a) => a.name).join(', ')}]로 막는다!`);
  else if (directReason === 'blackout') addLog(state, now, `정전이라 ${T.nickname}은(는) 방어구를 쓸 수 없다!`);
  else if (directReason === 'sealed') addLog(state, now, `접착! ${T.nickname}은(는) 방어할 수 없다!`);

  const atk = pend.atk;
  const evade = armors.some((a) => a.evade);
  const defSum = armors.reduce((s, a) => s + a.def, 0);
  const blocked = evade ? 0 : Math.min(atk, defSum);
  const dmg = evade ? 0 : atk - blocked;
  const perfect = !!rules.perfect && !evade && dmg === 0 && atk > 0 && defSum === atk
    && armors.some((a) => a.def > 0) && !armors.some((a) => a.redirect);
  const counter = !selfHit && armors.some((a) => a.counter) && dmg > 0;
  const snatchOk = !selfHit && armors.some((a) => a.snatch) && T.hand.length < HAND_MAX
    && state.discard.includes(pend.card) && dmg < T.hp;
  const reflected = selfHit ? 0 : Math.min(armors.filter((a) => a.reflect).reduce((s, a) => s + a.def, 0), blocked);
  const result = evade ? 'roll' : dmg === 0 ? 'block' : blocked > 0 ? 'partial' : 'hit';
  const cardName = cardDef(pend.card).name;

  pushEvent(state, clashEvent(pend, {
    result, armors: armors.map((a) => a.id), defSum, blocked, dmg, reflected, perfect, counter,
    snatch: snatchOk, direct: !!directReason, directReason, timedOut, selfHit,
  }));
  T.stats.blocked += blocked;

  if (evade) {
    addLog(state, now, `${T.nickname}이(가) 구르기로 공격을 완전히 피했다!`);
    pushEvent(state, { type: 'dodge', targetId: T.id, fromId: A.id, by: 'roll' });
    if (!selfHit) jipperPassive(state, rng, now, A, T);
    return;
  }

  if (dmg > 0) {
    addLog(state, now, `${T.nickname}에게 ${dmg}의 피해!${blocked ? ` (${blocked} 막음)` : ''}`);
    // 통계는 피해 적용 전에 기록 (막타로 게임이 끝나면 그 자리에서 recap 이 만들어진다)
    const actual = Math.min(dmg, T.hp);
    if (!selfHit) {
      A.stats.dealt += actual;
      if (actual > A.stats.bigHit) {
        A.stats.bigHit = actual;
        A.stats.bigHitCard = pend.card;
        A.stats.bigHitCount = pend.count;
        A.stats.bigHitTargetId = T.id;
      }
      const mh = state.stats.maxHit;
      if (!mh || actual > mh.amount) {
        state.stats.maxHit = { fromId: A.id, targetId: T.id, card: pend.card, count: pend.count, amount: actual };
      }
    }
    applyDamage(state, rng, now, T, dmg, { by: 'weapon', fromId: credit, card: pend.card, cause: cardName });
    if (T.alive && pend.poison) {
      addStatus(T, { type: 'dot', damage: POISON.damage, remaining: POISON.turns, byId: A.id });
      addLog(state, now, `${T.nickname}이(가) 독에 걸렸다! (매 턴 ${POISON.damage}, ${POISON.turns}턴)`);
      pushEvent(state, { type: 'status', targetId: T.id, status: 'dot', byId: A.id });
    }
    if (!selfHit && rules.siege && T.alive && A.id !== T.id) {
      if (!T.hitBy.includes(A.id)) T.hitBy.push(A.id);
      if (T.hitBy.length >= SIEGE.minAttackers && state.status === 'active') {
        const n = drawCards(state, rng, now, T, SIEGE.draw, { reason: 'siege' });
        if (n > 0) {
          addLog(state, now, `집중포화! ${T.nickname}이(가) 오기로 카드 ${n}장을 뽑았다.`);
          pushEvent(state, { type: 'siege', playerId: T.id, count: n });
        }
      }
    }
    if (!selfHit && rules.grudge && state.status === 'active') {
      if (T.alive) T.grudgeId = A.id;
      if (pend.revenge && A.grudgeId === T.id) {
        A.grudgeId = null;
        addLog(state, now, `${A.nickname}의 복수 성공!`);
      }
    }
    if (!selfHit && T.alive && T.wanted && A.alive && state.status === 'active') {
      pushEvent(state, { type: 'bountyDraw', playerId: A.id, targetId: T.id });
      const n = drawCards(state, rng, now, A, GRUDGE.bountyDraw, { reason: 'bounty' });
      addLog(state, now, `현상금! ${A.nickname}이(가) 카드 ${n}장을 받았다.`);
    }
    if (!selfHit && T.alive && A.alive && state.status === 'active') {
      const tk = getStatus(A, 'ticker');
      if (tk && !getStatus(T, 'ticker')) {
        removeStatus(A, 'ticker');
        T.statuses.push({ type: 'ticker', turnsLeft: tk.turnsLeft, byId: A.id, originId: tk.originId });
        A.stats.tickerPasses++;
        addLog(state, now, `${A.nickname}이(가) 수상한 도시락을 ${T.nickname}에게 넘겼다!`);
        pushEvent(state, { type: 'tickerPass', fromId: A.id, targetId: T.id, turnsLeft: tk.turnsLeft });
      }
    }
    if (!selfHit && pend.drain) {
      const h = heal(state, A, dmg, '흡혈');
      if (h > 0) addLog(state, now, `${A.nickname}이(가) 흡혈로 HP를 ${h} 회복했다.`);
    }
    if (!selfHit && A.charId === 'KZM' && rng.chance(B.kzmLeechChance)) {
      const h = heal(state, A, B.kzmLeech, '입털기');
      if (h > 0) addLog(state, now, `${A.nickname}의 입털기! HP를 ${h} 회복했다.`);
    }
    if (counter && A.alive && state.status === 'active') {
      addLog(state, now, `물귀신 작전! ${A.nickname}도 ${dmg}의 피해를 같이 받는다!`);
      pushEvent(state, { type: 'counter', fromId: T.id, targetId: A.id, amount: dmg });
      applyDamage(state, rng, now, A, dmg, { by: 'counter', fromId: T.id, cause: '물귀신 작전' });
    }
  } else {
    addLog(state, now, `${T.nickname}이(가) 공격을 전부 막아냈다!`);
    pushEvent(state, { type: 'block', targetId: T.id, swing: !!pend.swing });
    if (perfect && A.alive && state.status === 'active') {
      T.stats.perfects++;
      addLog(state, now, `칼방어! ${A.nickname}에게 ${PERFECT_DMG} 반격!`);
      pushEvent(state, { type: 'perfect', targetId: T.id, fromId: A.id });
      applyDamage(state, rng, now, A, PERFECT_DMG, { by: 'perfect', fromId: T.id, cause: '칼방어' });
    }
  }
  // 거울 방패: 막아낸 피해 중 거울 방패 몫만큼 반사
  if (reflected > 0 && A.alive && state.status === 'active') {
    addLog(state, now, `거울 방패가 ${A.nickname}에게 ${reflected}의 피해를 되돌려줬다!`);
    applyDamage(state, rng, now, A, reflected, { by: 'reflect', fromId: T.id, cause: '거울 방패' });
  }
  // 고무장갑: 맞은 무기 1장 압수
  if (snatchOk && T.alive && state.status === 'active' && T.hand.length < HAND_MAX) {
    const idx = state.discard.lastIndexOf(pend.card);
    if (idx >= 0) {
      state.discard.splice(idx, 1);
      T.hand.push({ uid: newUid(state), id: pend.card });
      addLog(state, now, `고무장갑! ${T.nickname}이(가) [${cardName}]을(를) 압수했다.`);
      pushEvent(state, { type: 'snatch', playerId: T.id, fromId: A.id, card: pend.card });
    }
  }
  if (!selfHit) jipperPassive(state, rng, now, A, T);
}

/** Jipper 이펙트 지옥: 무기 공격을 받을 때 공격자 실명 */
function jipperPassive(state, rng, now, attacker, target) {
  if (state.status !== 'active') return;
  if (target.charId !== 'JIPPER' || !target.alive || !attacker.alive) return;
  if (!rng.chance(B.jipperBlindChance)) return;
  // 공격자는 지금 자기 턴 → 2로 설정 (이번 턴 종료 -1, 다음 턴 동안 유지, 다음 턴 종료 시 해제)
  addStatus(attacker, { type: 'blind', turnsLeft: 2 });
  addLog(state, now, `${target.nickname}의 이펙트 지옥! ${attacker.nickname}이(가) 실명되었다. (다음 턴까지 명중률 50%)`);
  pushEvent(state, { type: 'status', targetId: attacker.id, status: 'blind', byId: target.id });
}

/* ───────────── 아이템 ───────────── */

const CLEANSE_TYPES = ['blind', 'hacked', 'dot', 'exhaust', 'sealed'];

function useItem(state, rng, now, p, action) {
  const rules = state.rules;
  const { def } = findCard(p, action.cardId);
  if (def.type !== 'item') throw new GameError('NOT_ITEM', '아이템 카드가 아닙니다.');
  if (rules.itemFree && p.itemUsedTurn) throw new GameError('ITEM_USED', '아이템은 한 턴에 1장만!');
  const target = def.needsTarget ? resolveTargetEnemy(state, p, action.targetId) : null;
  if (def.effect === 'heal') {
    if (activeEvent(state) === 'closed') throw new GameError('NO_HEAL', '병원 휴진 중엔 회복 못 해요');
    if (p.hp >= p.maxHp) throw new GameError('FULL_HP', '이미 HP가 가득 찼습니다.');
  }
  if (def.effect === 'steal' && target.hand.length === 0) throw new GameError('EMPTY_HAND', '상대 손패가 비어 있습니다.');
  if (def.effect === 'ticker' && getStatus(target, 'ticker')) throw new GameError('HAS_TICKER', '이미 도시락이 있어요');

  takeCard(p, action.cardId);
  state.discard.push(def.id);
  p.stats.items++;
  const continues = rules.itemFree || def.effect === 'draw';
  addLog(state, now, target
    ? `${p.nickname}이(가) ${target.nickname}에게 [${def.name}]을(를) 썼다.`
    : `${p.nickname}이(가) [${def.name}]을(를) 썼다.`);
  const useEv = { type: 'useItem', playerId: p.id, card: def.id, continues };
  if (target) useEv.targetId = target.id;
  pushEvent(state, useEv);

  switch (def.effect) {
    case 'heal': {
      const h = heal(state, p, def.amount, def.name);
      addLog(state, now, `${p.nickname}의 HP가 ${h} 회복되었다.`);
      break;
    }
    case 'draw': {
      const n = drawCards(state, rng, now, p, def.amount, { reason: 'item' });
      addLog(state, now, `${p.nickname}이(가) 카드 ${n}장을 뽑았다. 턴이 이어진다.`);
      break;
    }
    case 'cleanse': {
      p.statuses = p.statuses.filter((s) => !CLEANSE_TYPES.includes(s.type)); // 도시락은 못 푼다
      const h = heal(state, p, def.amount, def.name);
      addLog(state, now, `${p.nickname}의 상태이상이 모두 풀렸다.${h ? ` HP ${h} 회복.` : ''}`);
      break;
    }
    case 'blind':
      // 대상의 다음 자기 턴 종료 시 해제
      addStatus(target, { type: 'blind', turnsLeft: 1 });
      addLog(state, now, `${target.nickname}이(가) 실명되었다! (다음 턴 명중률 50%)`);
      pushEvent(state, { type: 'status', targetId: target.id, status: 'blind', byId: p.id });
      break;
    case 'sleep':
      addStatus(target, { type: 'exhaust' });
      addLog(state, now, `${target.nickname}이(가) 잠들었다! 다음 턴을 쉰다.`);
      pushEvent(state, { type: 'status', targetId: target.id, status: 'exhaust', byId: p.id });
      break;
    case 'poison':
      addStatus(target, { type: 'dot', damage: POISON.damage, remaining: POISON.turns, byId: p.id });
      addLog(state, now, `${target.nickname}이(가) 독에 걸렸다! (매 턴 ${POISON.damage}, ${POISON.turns}턴)`);
      pushEvent(state, { type: 'status', targetId: target.id, status: 'dot', byId: p.id });
      break;
    case 'steal': {
      const stolen = rng.pick(target.hand);
      target.hand = target.hand.filter((c) => c !== stolen);
      p.hand.push(stolen);
      p.stats.stolen++;
      addLog(state, now, `${p.nickname}이(가) ${target.nickname}의 카드 1장을 훔쳤다!`);
      pushEvent(state, { type: 'steal', playerId: p.id, targetId: target.id, reveal: { to: [p.id, target.id], cards: [stolen.id] } });
      break;
    }
    case 'bomb':
      for (const id of state.order) {
        const pl = state.players[id];
        if (id === p.id || !pl.alive || state.status !== 'active') continue;
        applyDamage(state, rng, now, pl, def.amount, { by: 'bomb', fromId: p.id, card: def.id, cause: def.name });
      }
      addLog(state, now, `폭발! 모든 상대가 ${def.amount}의 피해를 입었다.`);
      break;
    case 'sauce':
      p.sauce = true;
      addLog(state, now, `${p.nickname}이(가) 핫소스를 뿌렸다! 이번 턴 다음 무기 공격력 2배.`);
      break;
    case 'seal':
      addStatus(target, { type: 'sealed', byId: p.id });
      addLog(state, now, `${target.nickname}에게 순간접착제! 다음 무기 공격을 방어할 수 없다.`);
      pushEvent(state, { type: 'status', targetId: target.id, status: 'sealed', byId: p.id });
      break;
    case 'ticker': {
      const turnsLeft = livingPlayers(state).length;
      target.statuses.push({ type: 'ticker', turnsLeft, byId: p.id, originId: p.id });
      addLog(state, now, `${target.nickname}에게 수상한 도시락이 붙었다! (${turnsLeft}턴 뒤 ${TICKER_DMG} 피해)`);
      pushEvent(state, { type: 'status', targetId: target.id, status: 'ticker', byId: p.id });
      break;
    }
    default:
      throw new GameError('BAD_CARD', '알 수 없는 카드 효과입니다.');
  }
  if (continues) {
    if (rules.itemFree) p.itemUsedTurn = true;
    return; // 턴 유지 (폭탄으로 게임이 끝났으면 이미 종료)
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
    pushEvent(state, { type: 'status', targetId: target.id, status: 'hacked', byId: p.id });
    return; // 턴 유지
  } else if (ab.key === 'song') {
    if (activeEvent(state) === 'closed') throw new GameError('NO_HEAL', '병원 휴진 중엔 회복 못 해요');
    if (p.hp >= p.maxHp) throw new GameError('FULL_HP', '이미 HP가 가득 찼습니다.');
    const amount = B.duliHeal + heatLevel(state);
    addLog(state, now, `${p.nickname}이(가) 이동둘리주 노래를 부른다~`);
    pushEvent(state, { type: 'useAbility', playerId: p.id, ability: '이동둘리주', amount });
    const h = heal(state, p, amount, '이동둘리주');
    addLog(state, now, `${p.nickname}의 HP가 ${h} 회복되었다.`);
  }
  endTurn(state, rng, now);
}

/* ───────────── 유령 / 유언장 ───────────── */

function ghostAction(state, rng, now, p, action) {
  const rules = state.rules;
  if (action.type === 'haunt') {
    if (p.alive) throw new GameError('NOT_GHOST', '유령만 할 수 있어요');
    if (!rules.ghost) throw new GameError('GHOST_OFF', '이 방은 유령 참견이 꺼져 있어요');
    if (p.left || !p.ghost) throw new GameError('NOT_GHOST', '유령만 할 수 있어요');
    if (p.ghost.charge < 1) throw new GameError('NO_CHARGE', '혼이 아직 충전 중이에요');
    const t = typeof action.targetId === 'string' && Object.hasOwn(state.players, action.targetId) ? state.players[action.targetId] : null;
    if (!t || !t.alive) throw new GameError('BAD_TARGET', '유효하지 않은 대상입니다.');
    if (t.haunt) throw new GameError('ALREADY_HAUNTED', '이미 누가 찜했어요');
    t.haunt = { byId: p.id };
    p.ghost.charge = 0;
    p.ghost.sent++;
    p.stats.hauntsSent++;
    addLog(state, now, `유령 ${p.nickname}이(가) ${t.nickname}을(를) 찜했다.`);
    pushEvent(state, { type: 'haunt', fromId: p.id, targetId: t.id });
  } else if (action.type === 'pick') {
    if (p.alive || !p.ghost) throw new GameError('NOT_GHOST', '유령만 할 수 있어요');
    if (p.ghost.pick) throw new GameError('PICKED', '우승 픽은 한 번만!');
    const t = typeof action.targetId === 'string' && Object.hasOwn(state.players, action.targetId) ? state.players[action.targetId] : null;
    if (!t || !t.alive) throw new GameError('BAD_TARGET', '유효하지 않은 대상입니다.');
    p.ghost.pick = t.id;
    p.ghost.pickAlive = livingPlayers(state).length;
    addLog(state, now, `유령 ${p.nickname}의 우승 픽: ${t.nickname}`);
    pushEvent(state, { type: 'ghostPick', playerId: p.id, targetId: t.id });
  } else {
    if (p.alive) throw new GameError('NOT_GHOST', '유령만 할 수 있어요');
    const will = state.wills.find((w) => w.fromId === p.id);
    if (!will) throw new GameError('NO_WILL', '남길 유언장이 없어요');
    const heir = typeof action.targetId === 'string' && Object.hasOwn(state.players, action.targetId) ? state.players[action.targetId] : null;
    if (!heir || !heir.alive || !will.eligibleIds.includes(heir.id)) throw new GameError('BAD_HEIR', '그 사람에게는 못 남겨요');
    resolveWill(state, rng, now, p.id, heir.id, { auto: false });
  }
}

/** 유언장 생성 (killPlayer 6단계) */
function openWill(state, rng, now, p, killerId) {
  const eligibleIds = livingPlayers(state).filter((x) => x.id !== killerId).map((x) => x.id);
  if (eligibleIds.length === 0) {
    state.discard.push(...p.hand.map((c) => c.id));
    p.hand = [];
    return;
  }
  const cards = rng.shuffle(p.hand.map((c) => c.id));
  p.hand = [];
  const will = { fromId: p.id, killerId, cards, eligibleIds, deadline: now() + WILL_MS };
  state.wills.push(will);
  if (eligibleIds.length === 1) {
    resolveWill(state, rng, now, p.id, eligibleIds[0], { auto: true });
    return;
  }
  addLog(state, now, `${p.nickname}이(가) 유언장을 쓴다... (손패 ${cards.length}장)`);
  pushEvent(state, { type: 'willOpen', fromId: p.id, count: cards.length, eligibleIds: eligibleIds.slice(), deadline: will.deadline });
}

/** 기본 상속자: eligible 중 생존 + HP 최저 (동점은 order 앞) */
function defaultHeir(state, will) {
  let best = null;
  for (const id of state.order) {
    if (!will.eligibleIds.includes(id)) continue;
    const pl = state.players[id];
    if (!pl.alive) continue;
    if (!best || pl.hp < best.hp) best = pl;
  }
  return best;
}

function resolveWill(state, rng, now, fromId, heirId, { auto }) {
  const idx = state.wills.findIndex((w) => w.fromId === fromId);
  if (idx < 0) return false;
  const will = state.wills[idx];
  state.wills.splice(idx, 1);
  let heir = heirId ? state.players[heirId] : null;
  if (!heir || !heir.alive || !will.eligibleIds.includes(heir.id)) { heir = defaultHeir(state, will); auto = true; }
  const from = state.players[fromId];
  if (!heir) {
    state.discard.push(...will.cards);
    addLog(state, now, `${from.nickname}의 유언장을 받을 사람이 없다.`);
    return true;
  }
  const given = [];
  for (const id of will.cards) {
    if (heir.hand.length < HAND_MAX) {
      heir.hand.push({ uid: newUid(state), id });
      given.push(id);
    } else {
      state.discard.push(id);
    }
  }
  addLog(state, now, `${from.nickname}의 유산 ${given.length}장이 ${heir.nickname}에게!`);
  pushEvent(state, { type: 'willDone', fromId, heirId: heir.id, count: given.length, auto: !!auto, reveal: { to: [fromId, heir.id], cards: given } });
  return true;
}

/** 시간 초과/봇/오프라인: 기본 상속자로 유언장 해결 (rooms/sim 에서 호출) */
export function resolveWillDefault(state, fromId, rng, now = Date.now) {
  if (state.status !== 'active') return false;
  return resolveWill(state, rng, now, fromId, null, { auto: true });
}

/* ────────────────────────── 이탈 처리 ────────────────────────── */

/** 게임 중 방을 명시적으로 떠나면 탈락 처리 (끊김은 connected=false 로만 표시) */
export function forfeit(state, playerId, rng, now = Date.now) {
  const p = state.players[playerId];
  if (!p || state.status !== 'active') return;
  if (!p.alive) { p.left = true; return; } // 유령이 떠남: 참견 불가
  const wasCurrent = currentPlayer(state).id === playerId;
  const wasDefending = state.pending?.targetId === playerId;
  p.left = true;
  killPlayer(state, rng, now, p, `${p.nickname}이(가) 게임을 떠나 탈락 처리되었다.`, { by: 'forfeit', forfeit: true });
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

/** 내 손패 무기 id별 실효 공격력 미리보기 (FUN_SPEC 4.2.1 me.atk) */
function atkPreview(state, me) {
  const rules = state.rules;
  const counts = {};
  for (const c of me.hand) {
    const d = cardDef(c.id);
    if (d && d.type === 'weapon') counts[d.id] = (counts[d.id] || 0) + 1;
  }
  const hc = hitChance(me);
  const atk = {};
  for (const [id, k] of Object.entries(counts)) {
    const def = cardDef(id);
    const plain = [];
    const swing = [];
    const mods = [];
    for (let i = 0; i < Math.min(k, STACK_MAX); i++) {
      const m = weaponAtk(state, def, { count: i + 1, sauce: me.sauce });
      plain.push(m.atk);
      mods.push(m);
      swing.push(i === 2 || me.sauce || !rules.swing ? null : weaponAtk(state, def, { count: i + 1, swing: true }).atk);
    }
    atk[id] = { plain, swing, mods, hitChance: hc, swingChance: rules.swing ? Math.floor(hc * SWING.hitMult) : null };
  }
  return { atk };
}

/**
 * 클라이언트에 보낼 상태 스냅샷. 손패는 본인(viewerId) 것만 보이고
 * 다른 사람은 장수만 보인다.
 */
export function publicState(state, turnDeadline = null, viewerId = null) {
  const pend = state.pending;
  const rules = state.rules;
  const viewer = viewerId && Object.hasOwn(state.players, viewerId) ? state.players[viewerId] : null;
  let pending = null;
  if (pend) {
    const t = state.players[pend.targetId];
    pending = {
      attackerId: pend.attackerId, targetId: pend.targetId, card: pend.card,
      cardIds: pend.cardIds.slice(), count: pend.count, atk: pend.atk, mods: { ...pend.mods },
      pierce: pend.pierce, poison: pend.poison, drain: pend.drain,
      swing: pend.swing, sauced: pend.sauced,
      via: pend.via.slice(), redirects: pend.redirects,
      canRedirect: pend.redirects < REDIRECT_MAX && pend.targetId !== pend.attackerId,
      redirectTargets: redirectCandidates(state, pend).map((x) => x.id),
      lethal: pend.atk >= t.hp,
    };
  }
  return {
    status: state.status,
    winnerId: state.winnerId,
    turnCount: state.turnCount,
    round: state.round,
    order: state.order,
    currentPlayerId: state.status === 'active' ? state.order[state.currentIdx] : null,
    actorId: actorId(state),
    turnDeadline,
    aliveCount: livingPlayers(state).length,
    deckCount: state.deck.length,
    rules: {
      id: rules.id, itemFree: rules.itemFree, heat: rules.heat, stack: rules.stack, swing: rules.swing,
      perfect: rules.perfect, deckV3: rules.deckV3, events: rules.events, ghost: rules.ghost,
      will: rules.will, grudge: rules.grudge, maxHp: state.maxHp,
    },
    heat: heatLevel(state),
    heatParts: { round: state.roundHeat, duel: state.duelHeat },
    heatNextRound: heatNextRound(state),
    chaos: { id: state.chaos.id, nextId: state.chaos.nextId, nextRound: state.chaos.nextRound },
    pending,
    wills: state.wills.map((w) => ({ fromId: w.fromId, count: w.cards.length, eligibleIds: w.eligibleIds.slice(), deadline: w.deadline })),
    hand: viewer ? viewer.hand.map((c) => ({ ...c })) : [],
    me: viewer && viewer.alive && viewer.hand.length ? atkPreview(state, viewer) : null,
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
        statuses: p.statuses.map((s) => ({ type: s.type, turnsLeft: s.turnsLeft, remaining: s.remaining, byId: s.byId })),
        vantaUsed: p.vantaUsed,
        lastHackTargetId: p.lastHackTargetId,
        hackUsedTurn: p.hackUsedTurn,
        itemUsedTurn: p.itemUsedTurn,
        sauce: p.sauce,
        grudgeId: p.grudgeId,
        revengeFor: !!viewer && viewer.grudgeId === p.id,
        wanted: p.wanted,
        kills: p.kills,
        place: p.place,
        killerId: p.killerId,
        deathCause: p.deathCause,
        left: p.left,
        ghost: p.ghost ? { charge: p.ghost.charge, pick: p.ghost.pick, sent: p.ghost.sent } : null,
        hauntBy: p.haunt ? p.haunt.byId : null,
      }]),
    ),
    recap: state.status === 'ended' ? state.recap : null,
    log: state.log,
  };
}
