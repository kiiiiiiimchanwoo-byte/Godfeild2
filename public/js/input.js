/**
 * 입력 상태 파생 (app.state 기준, 렌더링/탭 처리 공용).
 * 게임 판정은 하지 않는다: 서버가 준 값(me.atk, pending.*, rules)으로 "지금 누를 수 있는가"만 정한다.
 * 서버가 최종 검증하므로, 여기서 애매하면 눌리게 두고 서버 에러 토스트에 맡긴다.
 */
import { statusCount } from './util.js';

const REACT_IDS = new Set(['blame', 'drag', 'gloves']);

export function isReact(def) {
  return !!(def && (def.react || REACT_IDS.has(def.id) || def.redirect || def.counter || def.snatch));
}

/** 지금 화면의 입력 맥락 */
export function ctxOf(app) {
  const s = app.state;
  const me = s?.players?.[app.myId] || null;
  const active = s?.status === 'active';
  const rules = s?.rules || {};
  const chaosId = s?.chaos?.id || null;
  const alive = !!me?.alive;
  const pend = active ? s.pending || null : null;
  const defending = !!(pend && pend.targetId === app.myId && alive);
  const myTurn = !!(active && alive && !pend && s.currentPlayerId === app.myId);
  const enemies = active ? s.order.map((id) => s.players[id]).filter((p) => p && p.alive && p.id !== app.myId) : [];
  const itemLocked = !!(rules.itemFree && me?.itemUsedTurn);
  const ghost = active && me && !alive;
  const myWill = (s?.wills || []).find((w) => w.fromId === app.myId) || null;
  return {
    s, me, active, rules, chaosId, alive, pend, defending, myTurn, enemies, itemLocked, ghost, myWill,
    auto: !!me?.auto, acting: !!app.acting,
  };
}

export const hasStatus = (p, type) => !!p?.statuses?.some((x) => x.type === type);
export const statusOf = (p, type) => p?.statuses?.find((x) => x.type === type) || null;

/** 카드 1장의 사용 가능 여부와 이유 */
export function cardAvail(app, c, def) {
  const x = ctxOf(app);
  const out = { enabled: false, reason: '', mode: null };
  if (!def) return out;
  if (!x.active || !x.alive) { out.reason = '지금은 못 써요'; return out; }
  if (x.auto) { out.reason = '자동 조종 중이에요'; return out; }
  if (x.defending) {
    if (def.type !== 'armor') { out.reason = '지금은 방어구만!'; return out; }
    if (x.chaosId === 'blackout') { out.reason = '정전이라 못 써요'; return out; }
    if (def.redirect || def.id === 'blame') {
      if (x.pend.attackerId === app.myId) { out.reason = '내 공격은 못 떠넘겨요'; return out; }
      if (x.pend.canRedirect === false) { out.reason = '이 공격은 더 못 떠넘겨요'; return out; }
      out.mode = 'redirect';
    } else out.mode = 'defend';
    out.enabled = true;
    return out;
  }
  if (!x.myTurn) {
    out.reason = def.type === 'armor' ? '방어구는 맞을 때 써요' : '내 차례가 아니에요';
    return out;
  }
  if (def.type === 'armor') { out.reason = '방어구는 맞을 때 써요'; return out; }
  if (def.type === 'weapon') {
    if (!x.enemies.length) { out.reason = '때릴 사람이 없어요'; return out; }
    out.enabled = true; out.mode = 'attack';
    return out;
  }
  // 아이템
  if (x.itemLocked) { out.reason = '이번 턴 아이템은 이미 썼어요'; return out; }
  if (def.effect === 'heal') {
    if (x.chaosId === 'closed') { out.reason = '병원 휴진 중'; return out; }
    if (x.me.hp >= x.me.maxHp) { out.reason = 'HP가 가득!'; return out; }
  }
  if (def.needsTarget) {
    const ok = targetsFor(app, { kind: 'use', def }).length > 0;
    if (!ok) {
      out.reason = def.effect === 'steal' ? '훔칠 카드가 없어요'
        : def.effect === 'ticker' ? '다들 도시락을 들고 있어요' : '대상이 없어요';
      return out;
    }
    out.enabled = true; out.mode = 'useTarget';
    return out;
  }
  out.enabled = true; out.mode = 'useNow';
  return out;
}

/** 기도 타일 */
export function prayAvail(app) {
  const x = ctxOf(app);
  if (!x.active || !x.alive) return { enabled: false, reason: '지금은 못 해요' };
  if (x.auto) return { enabled: false, reason: '자동 조종 중이에요' };
  if (!x.myTurn) return { enabled: false, reason: x.defending ? '지금은 방어구만!' : '내 차례가 아니에요' };
  return { enabled: true, reason: '' };
}

/** 내 능력 (해킹/노래) */
export function abilityInfo(app) {
  const x = ctxOf(app);
  if (!x.me) return null;
  const ch = app.characters?.[x.me.charId];
  const pas = ch?.passives?.find((p) => p.ability);
  if (!pas) return null;
  const ab = pas.ability;
  let enabled = x.myTurn && !x.auto;
  let reason = x.myTurn ? '' : '내 차례가 아니에요';
  let label = pas.name;
  if (ab.key === 'hack') {
    label = '해킹';
    if (x.me.hackUsedTurn) { enabled = false; reason = '해킹은 턴당 1번'; }
    else if (!x.enemies.some((e) => e.id !== x.me.lastHackTargetId)) { enabled = false; reason = '해킹할 대상이 없어요'; }
  } else if (ab.key === 'song') {
    // 노래 회복량: 패시브 기본값(서버 문구의 숫자) + 서버가 준 과열값
    const base = parseInt(String(ab.effectText || '').replace(/[^0-9]/g, ''), 10) || 5;
    label = `노래 +${base + (x.s?.heat || 0)}`;
    if (x.chaosId === 'closed') { enabled = false; reason = '병원 휴진 중'; }
    else if (x.me.hp >= x.me.maxHp) { enabled = false; reason = 'HP가 가득!'; }
  }
  return { key: ab.key, needsTarget: !!ab.needsTarget, name: pas.name, desc: pas.desc, label, enabled, reason };
}

/** 선택 상태별 고를 수 있는 대상 id 목록 */
export function targetsFor(app, sel) {
  const x = ctxOf(app);
  if (!sel || !x.active) return [];
  if (sel.kind === 'redirect') return x.pend?.redirectTargets || [];
  if (sel.kind === 'haunt') {
    return x.s.order.filter((id) => {
      const p = x.s.players[id];
      return p?.alive && !p.hauntBy;
    });
  }
  let list = x.enemies;
  if (sel.kind === 'ability') list = list.filter((e) => e.id !== x.me?.lastHackTargetId);
  if (sel.kind === 'use') {
    const def = sel.def || app.cards?.[(x.s.hand || []).find((c) => c.uid === sel.uid)?.id];
    if (def?.effect === 'steal') list = list.filter((e) => e.handCount > 0);
    if (def?.effect === 'ticker') list = list.filter((e) => !hasStatus(e, 'ticker'));
  }
  return list.map((e) => e.id);
}

/** 내 결정을 기다리는 중인가 (타이머 숫자/도화선 tick 용) */
export function myDecision(app) {
  const x = ctxOf(app);
  return !!(x.myTurn || x.defending) && !x.auto;
}

/** 클라이언트 추천 방어: 칼방어 부분집합(최소 장수) -> 한 장 최소 완전 방어 -> 큰 것부터 쌓기. 구르기/받아치기 제외 */
export function suggestDefense(hand, defs, atk, perfectOn) {
  const pool = hand
    .map((c) => ({ uid: c.uid, def: defs[c.id] }))
    .filter((x) => x.def && x.def.type === 'armor' && !x.def.evade && !isReact(x.def) && (x.def.def || 0) > 0);
  if (!pool.length || !(atk > 0)) return [];
  if (perfectOn && pool.length <= 12) {
    let best = null;
    const n = pool.length;
    for (let mask = 1; mask < (1 << n); mask++) {
      let sum = 0; let cnt = 0;
      for (let i = 0; i < n; i++) if (mask & (1 << i)) { sum += pool[i].def.def; cnt++; }
      if (sum === atk && (!best || cnt < best.cnt)) best = { mask, cnt };
    }
    if (best) return pool.filter((_, i) => best.mask & (1 << i)).map((x) => x.uid);
  }
  const singles = pool.filter((x) => x.def.def >= atk).sort((a, b) => a.def.def - b.def.def);
  if (singles.length) return [singles[0].uid];
  const sorted = [...pool].sort((a, b) => b.def.def - a.def.def);
  const pick = [];
  let sum = 0;
  for (const x of sorted) {
    if (sum >= atk) break;
    pick.push(x.uid); sum += x.def.def;
  }
  return pick;
}

/** 내 상태 문장 (정보 카드용) */
export function statusSentence(meta, s) {
  if (!meta) return '';
  const n = statusCount(s);
  return meta.text ? meta.text(s) : `${meta.label}${n ? ` ${n}` : ''}`;
}
