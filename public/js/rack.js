/**
 * 5x2 카드 랙 (F13): 정렬, 타일 모델, 키 기반 제자리 갱신 + FLIP.
 * 항상 state.hand 에서 재조정한다 (이벤트에서 파생하지 않음 → 재접속 안전).
 * 타일 숫자 = 서버가 준 me.atk[id].plain[0] (없으면 카드 기본값).
 */
import { $, h, reducedMotion } from './util.js';
import { ctxOf, cardAvail, prayAvail, isReact } from './input.js';

const tileMap = new Map(); // key(uid | 'pray') -> element

/** 무기(실효 atk 내림차순, 같은 id 인접, 동률 uid) -> 일반 armor(def 내림차순) -> 받아치기 -> 구르기 -> 아이템 sort */
export function sortHand(hand, defs, meAtk) {
  const atkOf = (c) => meAtk?.[c.id]?.plain?.[0] ?? defs[c.id]?.atk ?? 0;
  const group = (d) => {
    if (!d) return 9;
    if (d.type === 'weapon') return 0;
    if (d.type === 'armor') return d.evade ? 3 : isReact(d) ? 2 : 1;
    return 4;
  };
  const reactOrder = { blame: 0, drag: 1, gloves: 2 };
  const uidNum = (u) => parseInt(String(u).replace(/\D/g, ''), 10) || 0;
  return [...hand].sort((a, b) => {
    const da = defs[a.id]; const db = defs[b.id];
    const ga = group(da); const gb = group(db);
    if (ga !== gb) return ga - gb;
    if (ga === 0) {
      const d = atkOf(b) - atkOf(a);
      if (d) return d;
      if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    } else if (ga === 1) {
      const d = (db.def || 0) - (da.def || 0);
      if (d) return d;
      if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    } else if (ga === 2) {
      const d = (reactOrder[da.id] ?? 9) - (reactOrder[db.id] ?? 9);
      if (d) return d;
    } else if (ga === 4) {
      const d = (da.sort ?? 99) - (db.sort ?? 99);
      if (d) return d;
      if (a.id !== b.id) return a.id < b.id ? -1 : 1;
    }
    return uidNum(a.uid) - uidNum(b.uid);
  });
}

/** 아이템/방어구 타일 큰 글자 (서버 face 우선) */
function faceOf(def) {
  if (def.face != null) return String(def.face);
  if (def.type === 'armor') return def.evade ? '회피' : String(def.def ?? '');
  switch (def.effect) {
    case 'heal': return `+${def.amount}`;
    case 'draw': return `+${def.amount}장`;
    case 'cleanse': return '해독';
    case 'blind': return '실명';
    case 'sleep': return '재움';
    case 'poison': return '독';
    case 'steal': return '훔침';
    case 'bomb': return `전체${def.amount}`;
    case 'sauce': return 'x2';
    case 'seal': return '접착';
    case 'ticker': return '째깍';
    default: return def.name.slice(0, 2);
  }
}

function tagOf(def) {
  if (def.tag != null) return String(def.tag);
  if (def.pierce) return '관통';
  if (def.poison) return '독';
  if (def.drain) return '흡혈';
  if (def.reflect) return '반사';
  return '';
}

/** 랙 타일 모델 목록 */
export function rackModel(app) {
  const x = ctxOf(app);
  const s = x.s;
  const defs = app.cards || {};
  const meAtk = s?.me?.atk || null;
  const sel = app.sel;
  const tiles = [];
  const hand = sortHand((app.deathHold && app.heldHand) || s?.hand || [], defs, meAtk);
  const selIds = new Set(sel?.cardIds || (sel?.uid ? [sel.uid] : []));
  const attackId = sel?.kind === 'attack' ? s.hand.find((c) => c.uid === sel.cardIds[0])?.id : null;
  const stackOn = x.rules.stack !== false && !!x.rules.stack;
  for (const c of hand) {
    const def = defs[c.id];
    if (!def) continue;
    const av = cardAvail(app, c, def);
    const t = {
      key: c.uid, uid: c.uid, id: c.id, def, type: def.type, react: isReact(def),
      name: def.name, desc: def.desc, tag: tagOf(def), enabled: av.enabled && !x.acting, reason: av.reason, mode: av.mode,
      value: '', valueCls: '', plus: '', chip: '', stamp: '', classes: [],
    };
    if (def.type === 'weapon') {
      const a = meAtk?.[c.id];
      const v = a?.plain?.[0] ?? def.atk;
      t.value = String(v);
      if (v > def.atk) { t.valueCls = 'boosted'; t.plus = `+${v - def.atk}`; }
      else if (v < def.atk) { t.valueCls = 'nerfed'; t.plus = `${v - def.atk}`; }
      let chance = a?.hitChance ?? 100;
      if (sel?.kind === 'attack' && selIds.has(c.uid) && sel.swing) chance = a?.swingChance ?? Math.floor(chance / 2);
      if (chance < 100) t.chip = `명중 ${chance}%`;
    } else {
      t.value = faceOf(def);
    }
    if (x.chaosId === 'blackout' && def.type === 'armor') t.stamp = '정전';
    if (x.chaosId === 'closed' && def.effect === 'heal') t.stamp = '휴진';
    if (!t.enabled) t.classes.push('off');
    if (selIds.has(c.uid)) t.classes.push('sel');
    if (x.defending && av.enabled && !selIds.has(c.uid)) t.classes.push('pick');
    if (attackId && c.id === attackId && !selIds.has(c.uid) && stackOn && sel.cardIds.length < 3 && av.enabled) t.classes.push('stack');
    if (app.newUids?.has(c.uid)) t.classes.push('new');
    if (app.stolenUids?.has(c.uid)) t.classes.push('stolen');
    tiles.push(t);
  }
  const pa = prayAvail(app);
  tiles.push({
    key: 'pray', uid: 'pray', id: 'pray', def: null, type: 'pray', name: '기도', desc: '카드 2장을 받고 턴을 끝낸다.',
    tag: '+2장', value: '기도', valueCls: '', plus: '', chip: '', stamp: '',
    enabled: pa.enabled && !x.acting, reason: pa.reason, mode: 'pray',
    classes: [...(pa.enabled && !x.acting ? [] : ['off']), ...(sel?.kind === 'card' && sel.uid === 'pray' ? ['sel'] : [])],
  });
  return tiles;
}

function buildTile(key) {
  const el = h('button', 'tile');
  el.type = 'button';
  el.dataset.key = key;
  const row = h('span', 'tvrow');
  row.append(h('b', 'tv'), h('sub', 'tplus'));
  el.append(row, h('i', 'ttag'), h('span', 'tname'), h('span', 'tdesc'), h('span', 'tchip'), h('span', 'tstamp'), h('span', 'tcorner'));
  return el;
}

function setText(el, sel, text) {
  const n = el.querySelector(sel);
  if (n.textContent !== text) n.textContent = text;
}

function updateTile(el, t) {
  const cls = ['tile', `t-${t.type}`];
  if (t.react) cls.push('t-react');
  if (t.valueCls) cls.push(t.valueCls);
  cls.push(...t.classes);
  const next = cls.join(' ');
  if (el.className !== next) el.className = next;
  setText(el, '.tv', t.value);
  setText(el, '.tplus', t.plus);
  setText(el, '.ttag', t.tag);
  setText(el, '.tname', t.name);
  setText(el, '.tdesc', t.desc);
  setText(el, '.tchip', t.chip);
  setText(el, '.tstamp', t.stamp);
  setText(el, '.tcorner', t.classes.includes('stolen') ? '훔침!' : t.classes.includes('new') ? 'NEW' : t.classes.includes('stack') ? '+겹치기' : '');
  el.setAttribute('aria-disabled', t.enabled ? 'false' : 'true');
  el.setAttribute('aria-label', `${t.name} ${t.value}${t.reason ? ` - ${t.reason}` : ''}`);
  el.dataset.uid = t.uid;
  el.dataset.reason = t.reason || '';
}

/** 키 기반 제자리 갱신 + FLIP (이동 180 / 신규 200 / 제거 150ms) */
export function renderRack(app) {
  const rack = $('#hand');
  const tiles = rackModel(app);
  const anim = !reducedMotion() && app.settings?.shake !== false && rack.offsetParent !== null;
  const first = new Map();
  if (anim) for (const [k, el] of tileMap) first.set(k, el.getBoundingClientRect());
  const keys = new Set(tiles.map((t) => t.key));
  for (const [k, el] of tileMap) {
    if (keys.has(k)) continue;
    tileMap.delete(k);
    if (anim && first.has(k)) {
      const r = first.get(k);
      const ghost = el.cloneNode(true);
      Object.assign(ghost.style, { position: 'fixed', left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, margin: '0', pointerEvents: 'none' });
      $('#fx-layer').append(ghost);
      ghost.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(.9)' }], { duration: 150, easing: 'ease-out' }).onfinish = () => ghost.remove();
    }
    el.remove();
  }
  const created = [];
  tiles.forEach((t, i) => {
    let el = tileMap.get(t.key);
    if (!el) { el = buildTile(t.key); tileMap.set(t.key, el); created.push(el); }
    updateTile(el, t);
    if (rack.children[i] !== el) rack.insertBefore(el, rack.children[i] || null);
  });
  rack.dataset.cols = tiles.length > 10 ? '6' : '5';
  if (!anim) return tiles;
  for (const [k, r0] of first) {
    const el = tileMap.get(k);
    if (!el) continue;
    const r1 = el.getBoundingClientRect();
    const dx = r0.left - r1.left; const dy = r0.top - r1.top;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: 180, easing: 'cubic-bezier(.2,.8,.2,1)' });
    }
  }
  for (const el of created) {
    if (first.size) el.animate([{ scale: '0.6', opacity: 0 }, { scale: '1', opacity: 1 }], { duration: 200, easing: 'ease-out' });
  }
  return tiles;
}

export function tileEl(uid) {
  return tileMap.get(uid) || null;
}

export function resetRack() {
  tileMap.clear();
  $('#hand').replaceChildren();
}

/** 내 탈락: 타일이 떨어져 나감 */
export function dropRack() {
  if (reducedMotion()) return;
  let i = 0;
  for (const el of tileMap.values()) {
    const rot = (i % 2 ? 1 : -1) * 8;
    el.animate([{ transform: 'none', opacity: 1 }, { transform: `translateY(140%) rotate(${rot}deg)`, opacity: 0 }],
      { duration: 400, delay: i * 30, easing: 'cubic-bezier(.5,0,.9,.4)', fill: 'forwards' });
    i++;
  }
}
