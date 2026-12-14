/**
 * 비트 큐 + 중앙 격돌 무대 (F14, F15, F16 연출).
 *
 * 입력은 app.state 로 즉시 그려지고(main.js), 보드(HP 등)는 이 큐가 이벤트 순서대로 app.shown 을 따라잡는다.
 * 각 업데이트의 마지막 비트가 app.shown = 그 state 로 맞춘다 (수렴 보장).
 * 비트 길이 = /api/cards.beatMs x 속도 배율. 0ms 이벤트는 병렬 연출만 하고 큐를 막지 않는다.
 */
import { $, h, ellip, josa, clone, sleep, reducedMotion, DEFAULT_BEAT_MS, STATUS_META, charOf } from './util.js';
import { Sound, Haptic, Alert } from './sound.js';
import { panelEl, badgeEl } from './ui.js';
import { tileEl, dropRack } from './rack.js';

let app = null;
let hooks = {};
const queue = [];
let running = false;
let gen = 0;
let queuedMs = 0;
let duel = null;          // 현재 무대 상태 {fromId, targetId, root, ...}
let exitTimer = null;
let heartbeatTimer = null;
let lastWhiteFlash = 0;

const B = () => app.meta?.beatMs || DEFAULT_BEAT_MS;
const bm = (k) => B()[k] ?? DEFAULT_BEAT_MS[k] ?? 0;
const sound = (n) => Sound.play(n);
const nk = (id, n = 6) => {
  const p = app.shown?.players?.[id] || app.state?.players?.[id];
  return p ? ellip(p.nickname, n) : '???';
};
const cardName = (id) => app.cards?.[id]?.name || id || '';

/** 흔들림 끔 또는 reduced-motion: 정적 무대 */
export const staticMode = () => reducedMotion() || app?.settings?.shake === false;
/** 비행/플립 생략: 정적 무대 또는 '빠르게' */
const noFly = () => staticMode() || app?.settings?.speed === 'fast';

function rate() {
  let r = app.settings?.speed === 'fast' ? 0.6 : 1;
  if (staticMode()) r = Math.min(r, 0.5);
  if (app.state?.fastForward) r = Math.min(r, 0.4);
  if (queuedMs * r > 2500) r *= 0.5;
  return r;
}

export function init(theApp, theHooks) {
  app = theApp;
  hooks = theHooks;
  document.addEventListener('visibilitychange', () => { if (!document.hidden && (queue.length || running)) flush(); });
}

/* ═══════════════ 큐 ═══════════════ */

export function enqueue({ state, events }) {
  if (!app.shown) {
    app.shown = clone(state);
    hooks.renderBoard();
  }
  const beats = buildBeats(state, events || []);
  for (const b of beats) { queue.push(b); queuedMs += b.ms; }
  syncHeartbeat(state);
  if (queuedMs * rate() > 6000) { flush(); return; }
  pump();
}

async function pump() {
  if (running) return;
  running = true;
  const g = gen;
  while (queue.length && g === gen) {
    const b = queue.shift();
    queuedMs -= b.ms;
    const r = rate();
    let extra = 0;
    try { extra = b.run(r) || 0; } catch (e) { console.error('beat', e); }
    const wait = b.ms * r + extra;
    if (wait > 0) await sleep(wait);
  }
  if (g === gen) running = false;
}

/** 남은 비트 폐기, app.shown = app.state, 무대 비움 */
export function flush() {
  gen++;
  running = false;
  queue.length = 0;
  queuedMs = 0;
  const s = app.state;
  if (!s) return;
  const prevHp = app.shown?.players?.[app.myId]?.hp;
  app.shown = clone(s);
  app.deathHold = false;
  // 큐를 건너뛰어 turnStart 비트가 사라져도 '그동안' 요약은 남긴다
  if (app.awayOn && s.status === 'active' && s.currentPlayerId === app.myId && !s.pending) {
    const hp = s.players?.[app.myId]?.hp;
    const sum = awaySummary(s) || (prevHp != null && hp != null && prevHp !== hp ? `그동안: HP ${prevHp} -> ${hp}` : '');
    app.away = [];
    app.awayOn = false;
    if (sum) setTicker(sum, 'away', 2200);
  }
  clearDuel(true);
  hooks.renderBoard();
  hooks.renderInput();
  renderIdle();
  if (s.status === 'ended') hooks.onGameOver?.(s, true);
}

export function reset() {
  gen++;
  running = false;
  queue.length = 0;
  queuedMs = 0;
  app.shown = null;
  app.away = [];
  app.awayOn = false;
  clearDuel(true);
  stopHeartbeat();
  stampQ.length = 0;
  stampCur = null;
  $('#stage-stamp').classList.add('hidden');
  $('#fx-layer').replaceChildren();
  setTicker('');
}

/* ═══════════════ 비트 빌더 ═══════════════ */

function buildBeats(state, events) {
  const beats = [];
  const callout = findCallout(state, events);
  const push = (ms, run, i) => beats.push({
    ms,
    run: (r) => {
      const extra = run(r) || 0;
      if (callout && callout.index === i) stamp({ text: callout.text, pri: 50, cls: 'callout', ms: 900 });
      return extra;
    },
  });
  let lastAtk = null;
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    switch (ev.type) {
      case 'attack':
        lastAtk = ev;
        push(bm('attack'), (r) => beatAttack(ev, r, state), i);
        break;
      case 'roll':
        push(bm('roll'), (r) => beatRoll(ev, r, state), i);
        break;
      case 'defendStart':
        push(0, () => beatHold(ev, state), i);
        break;
      case 'redirect':
        push(bm('redirect'), (r) => beatRedirect(ev, r), i);
        break;
      case 'clash': {
        if (ev.result === 'miss' || ev.result === 'vanta') {
          push(0, () => { setTicker(clashLine(ev, events, i)); scheduleExit(500); }, i);
          break;
        }
        // 직후 weapon damage 는 clash 비트가 흡수
        let dmgEv = null;
        const j = events.findIndex((e, k) => k > i && e.type === 'damage' && (e.by === 'weapon' || (!e.by && e.targetId === ev.targetId)));
        if (j > i) { dmgEv = events[j]; dmgEv._absorbed = true; }
        const n = Math.min((ev.armors || []).length, bm('clashArmorMax') || 3);
        const ms = bm('clash') + (bm('clashPerArmor') || 110) * n + (ev.reflected > 0 ? bm('reflect') : 0);
        push(ms, (r) => beatClash(ev, dmgEv, r, events, i), i);
        break;
      }
      case 'miss':
        push(bm('miss'), (r) => beatMiss(ev, r), i);
        break;
      case 'dodge':
        push(bm('dodge'), (r) => beatDodge(ev, r), i);
        break;
      case 'damage': {
        if (ev._absorbed) { push(0, () => {}, i); break; }
        if (ev.by === 'bomb' || ev.by === 'quake') {
          // 같은 원인의 연속 피해는 70ms 간격으로 한 비트에
          const group = [ev];
          while (events[i + 1]?.type === 'damage' && events[i + 1].by === ev.by) group.push(events[++i]);
          const ms = ev.by === 'bomb' ? 120 + group.length * 70 : bm('damage') + group.length * 70;
          push(ms, (r) => beatDamageGroup(group, r), i);
          break;
        }
        push(bm('damage'), (r) => beatDamage(ev, r), i);
        break;
      }
      case 'heal':
        push(bm('heal'), (r) => beatHeal(ev, r), i);
        break;
      case 'status': {
        // 이펙트 지옥: 같은 공격의 clash 뒤 공격자에게 걸린 실명
        let jip = false;
        if (ev.status === 'blind') {
          for (let k = i - 1; k >= 0 && events[k].type !== 'attack' && events[k].type !== 'turnStart'; k--) {
            if (events[k].type === 'clash' && events[k].fromId === ev.targetId) { jip = true; break; }
            if (events[k].type === 'dodge' && events[k].fromId === ev.targetId) { jip = true; break; }
          }
        }
        push(bm('status'), (r) => { if (jip) floatText(ev.targetId, '이펙트 지옥!', 'gold'); return beatStatus(ev, r); }, i);
        break;
      }
      case 'useItem':
        push(ev.card === 'bomb' ? bm('bombItem') : bm('useItem'), (r) => beatUseItem(ev, r, events, i), i);
        break;
      case 'useAbility':
        push(bm('useAbility'), (r) => beatAbility(ev, r), i);
        break;
      case 'steal':
        push(bm('steal'), (r) => beatSteal(ev, r), i);
        break;
      case 'pray':
        push(bm('pray'), () => beatPray(ev), i);
        break;
      case 'pass':
        push(bm('pass'), () => setTicker(ev.timeout ? `${nk(ev.playerId)} 시간 초과` : `${nk(ev.playerId)} 패스`), i);
        break;
      case 'exhaustSkip':
        push(bm('exhaustSkip'), () => beatSkip(ev), i);
        break;
      case 'death':
        push(bm('death'), (r) => beatDeath(ev, r), i);
        break;
      case 'finalTwo':
        push(bm('finalTwo'), () => beatFinalTwo(ev), i);
        break;
      case 'heatUp':
        push(bm('heatUp'), () => beatHeatUp(ev), i);
        break;
      case 'chaosStart':
        push(bm('chaosStart'), () => beatChaosStart(ev), i);
        break;
      case 'chaosForecast':
        push(0, () => { pulse($('#chaos-chip'), 'chip-pulse'); hooks.tip?.('chaos'); }, i);
        break;
      case 'chaosEnd':
        push(0, () => { if (app.shown?.chaos) app.shown.chaos.id = null; hooks.renderBoard(); }, i);
        break;
      case 'roundStart':
        push(0, () => { if (app.shown) app.shown.round = ev.round; hooks.renderBoard(); }, i);
        break;
      case 'turnStart':
        push(0, () => beatTurnStart(ev, state), i);
        break;
      case 'draw':
        push(0, () => { if (ev.playerId === app.myId) sound('draw'); }, i);
        break;
      case 'tickerPass':
        push(bm('tickerPass'), (r) => beatTickerPass(ev, r), i);
        break;
      case 'tickerBoom':
        push(bm('tickerBoom'), (r) => beatTickerBoom(ev, r), i);
        break;
      case 'loot':
        push(bm('loot'), (r) => beatCardsFly(ev.fromId, ev.playerId, ev.count, `전리품 +${ev.count}`, r), i);
        break;
      case 'wanted':
        push(bm('wanted'), () => beatWanted(ev), i);
        break;
      case 'bountyDraw':
        push(0, () => floatText(ev.playerId, '+1장 현상금', 'gold'), i);
        break;
      case 'siege':
        push(0, () => { floatText(ev.playerId, `오기 +${ev.count}장`, 'gold'); if (ev.playerId === app.myId) sound('draw'); }, i);
        break;
      case 'counter':
        push(bm('counter'), () => { caption('같이 가자!', 'blue'); sound('hitS'); }, i);
        break;
      case 'perfect':
        push(bm('perfect'), () => beatPerfect(ev), i);
        break;
      case 'snatch':
        push(bm('snatch'), (r) => beatSnatch(ev, r), i);
        break;
      case 'block':
        push(0, () => {}, i);
        break;
      case 'ghostCharge':
        push(0, () => {
          if (ev.playerId === app.myId) {
            Haptic.pulse(30); sound('ghost');
            pulse($('#btn-haunt'), 'charge-pulse');
          }
          const p = app.shown?.players?.[ev.playerId];
          if (p?.ghost) p.ghost.charge = 1;
        }, i);
        break;
      case 'haunt':
        push(0, () => {
          const p = app.shown?.players?.[ev.targetId];
          if (p) p.hauntBy = ev.fromId;
          hooks.renderBoard();
          floatText(ev.targetId, '찜', 'ghost');
          sound('ghost');
        }, i);
        break;
      case 'hauntResult':
        push(bm('hauntResult'), () => {
          const txt = ev.result === 'boon' ? (ev.amount > 0 ? `떡고물 +${ev.amount}장` : '떡고물 꽝') : ev.amount > 0 ? `딱밤 -${ev.amount}` : '딱밤 빗나감';
          floatText(ev.targetId, txt, 'ghost');
          setTicker(`${nk(ev.fromId)} 유령의 참견: ${nk(ev.targetId)} ${txt}`);
          sound('ghost');
          const p = app.shown?.players?.[ev.targetId];
          if (p) p.hauntBy = null;
        }, i);
        break;
      case 'ghostPick':
        push(0, () => {
          const p = app.shown?.players?.[ev.playerId];
          if (p) p.ghost = { ...(p.ghost || {}), pick: ev.targetId };
          hooks.renderBoard();
        }, i);
        break;
      case 'willOpen':
        push(0, () => {}, i);
        break;
      case 'willDone':
        push(bm('willDone'), (r) => beatCardsFly(ev.fromId, ev.heirId, ev.count, `유산 ${ev.count}장`, r), i);
        break;
      case 'gameOver':
        push(bm('gameOver'), (r) => beatGameOver(ev, r, state), i);
        break;
      default:
        push(bm(ev.type) || 0, () => {}, i);
    }
  }
  // 마지막 비트: 수렴
  beats.push({
    ms: 0,
    run: () => {
      app.shown = clone(state);
      // 유령 패널 보류는 내 탈락이 들어 있는 묶음에서만 푼다 (앞선 묶음의 수렴 비트가 먼저 풀면 랙이 떨어지기 전에 유령 패널이 뜬다)
      if (app.deathHold && events.some((e) => e.type === 'death' && e.targetId === app.myId)) { app.deathHold = false; hooks.renderInput(); }
      hooks.renderBoard();
      if (duel && !duel.done && !(state.status === 'active' && state.pending)) scheduleExit(300);
      if (!duel || duel.done) renderIdle();
      hooks.onBatchDone?.(state, events);
      if (state.status === 'ended' && events.some((e) => e.type === 'gameOver')) hooks.onGameOver?.(state, false);
    },
  });
  return beats;
}

/* ═══════════════ 콜아웃 (업데이트 한 묶음에서 최대 1개) ═══════════════ */

function findCallout(state, events) {
  const heat = state.heat || 0;
  const hp = {};
  const base = app.shown || state;
  for (const [id, p] of Object.entries(base.players || {})) hp[id] = p.hp;
  const cands = [];
  let deaths = 0;
  let lastAtk = null;
  events.forEach((ev, i) => {
    if (ev.type === 'attack') lastAtk = ev;
    if (ev.type === 'damage' || ev.type === 'heal') if (ev.hp != null) hp[ev.targetId] = ev.hp;
    if (ev.type === 'death') {
      deaths++;
      if (deaths === 2) cands.push({ p: 1, index: i, text: '동반 탈락!' });
      if (ev.killerId && ev.killerId !== ev.targetId && hp[ev.killerId] != null && hp[ev.killerId] <= 5) cands.push({ p: 2, index: i, text: '역전타!' });
      if (ev.cause === 'whiff') cands.push({ p: 4, index: i, text: '삐끗사...' });
      if (ev.cause === 'counter') cands.push({ p: 5, index: i, text: '물귀신 성공!' });
    }
    if (ev.type === 'tickerBoom' && ev.self) cands.push({ p: 3, index: i, text: '자업자득!' });
    if (ev.type === 'damage' && ev.by === 'weapon') {
      if (ev.amount >= Math.max(15, 12 + heat)) cands.push({ p: 6, index: i, text: `초대박! -${ev.amount}` });
      else if (ev.amount >= Math.max(10, 8 + heat)) cands.push({ p: 6, index: i, text: `대박! -${ev.amount}` });
    }
    if (ev.type === 'block' && ev.swing) cands.push({ p: 7, index: i, text: '철벽!' });
    if (ev.type === 'perfect') cands.push({ p: 8, index: i, text: '칼방어!' });
    if (ev.type === 'dodge' && (lastAtk?.atk ?? 0) >= 8) cands.push({ p: 9, index: i, text: '슉!' });
    if (ev.type === 'redirect') {
      const alive = Object.values(base.players || {}).filter((p) => p.alive);
      const top = Math.max(...alive.map((p) => hp[p.id] ?? p.hp));
      const leaders = alive.filter((p) => (hp[p.id] ?? p.hp) === top);
      if (leaders.length === 1 && leaders[0].id === ev.targetId) cands.push({ p: 10, index: i, text: '폭탄 돌리기!' });
    }
  });
  cands.sort((a, b) => a.p - b.p);
  return cands[0] || null;
}

/* ═══════════════ 무대 DOM ═══════════════ */

function stageDuel() { return $('#stage-duel'); }

function setDueling(on) {
  $('#stage').classList.toggle('dueling', !!on);
}

function buildSide(cls, id) {
  const side = h('div', `dside ${cls}`);
  const p = app.shown?.players?.[id] || app.state?.players?.[id];
  const ch = charOf(app, p?.charId);
  const b = h('span', 'ibadge dbadge', ch.mark || '?');
  b.style.setProperty('--char-color', ch.color);
  side.style.setProperty('--char-color', ch.color);
  side.append(b, h('span', 'dname', p ? ellip(p.nickname, 6) : '?'), h('div', 'dslot'));
  return side;
}

function ensureDuel(fromId, targetId) {
  clearTimeout(exitTimer);
  if (duel && !duel.done && duel.fromId === fromId && duel.targetId === targetId) return duel;
  const root = stageDuel();
  root.replaceChildren();
  const wrap = h('div', 'duel');
  const mid = h('div', 'dmid');
  const nums = h('div', 'dnums');
  nums.append(h('span', 'dnum atk'), h('span', 'dvs', ''), h('span', 'dnum def'));
  mid.append(nums, h('div', 'dial-wrap'), h('div', 'dcap'), h('div', 'dtags'));
  const l = buildSide('l', fromId);
  const r = buildSide('r', targetId);
  wrap.append(l, mid, r);
  root.append(wrap, h('div', 'dstatic'));
  duel = { fromId, targetId, root, wrap, l, r, mid, done: false };
  setDueling(true);
  return duel;
}

function clearDuel(immediate = false) {
  clearTimeout(exitTimer);
  clearAim();
  const root = stageDuel();
  if (!duel) { if (immediate) root.replaceChildren(); return; }
  const d = duel;
  duel = null;
  if (immediate || staticMode()) {
    root.replaceChildren();
    setDueling(false);
    return;
  }
  d.wrap.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, fill: 'forwards' }).onfinish = () => {
    if (!duel) { root.replaceChildren(); setDueling(false); renderIdle(); }
  };
}

function scheduleExit(ms) {
  if (!duel) return;
  duel.done = true;
  clearTimeout(exitTimer);
  exitTimer = setTimeout(() => { if (duel?.done) clearDuel(); }, ms);
}

/** 대기 화면: 행동자 배지 + 생각 중 점 (내 차례면 비움). 재접속 시 hold 재구성 */
export function renderIdle() {
  if (duel && !duel.done) return;
  const s = app.state;
  if (!s || s.status !== 'active') {
    if (!duel) { stageDuel().replaceChildren(); setDueling(false); }
    return;
  }
  if (s.pending) {
    beatHold({ fromId: s.pending.attackerId, targetId: s.pending.targetId, atk: s.pending.atk, redirected: (s.pending.via || []).length > 0 }, s, true);
    return;
  }
  if (duel) return;
  const root = stageDuel();
  setDueling(false);
  const actor = s.actorId;
  if (!actor || actor === app.myId) { root.replaceChildren(); return; }
  const p = s.players[actor];
  if (!p) return;
  if (root.firstElementChild?.dataset?.idle === actor) return;
  root.replaceChildren();
  const ch = charOf(app, p.charId);
  const idle = h('div', 'didle');
  idle.dataset.idle = actor;
  const b = h('span', 'ibadge', ch.mark || '?');
  b.style.setProperty('--char-color', ch.color);
  const dots = h('span', 'think-dots');
  dots.append(h('i'), h('i'), h('i'));
  idle.append(b, h('span', 'didle-name', `${ellip(p.nickname, 8)} 생각 중`), dots);
  root.append(idle);
}

function miniWeapon(ev) {
  const card = h('div', 'mini-card w');
  const count = ev.count || (ev.cardIds?.length) || 1;
  for (let k = 1; k < Math.min(count, 3); k++) card.append(h('i', `mc-layer l${k}`));
  card.append(h('span', 'mc-name', cardName(ev.card)), h('b', 'mc-val', String(ev.atk ?? '')));
  const tags = h('span', 'mc-tags');
  if (count > 1) tags.append(h('em', 'mc-x', `x${count}`));
  if (ev.pierce) tags.append(h('em', '', '관통'));
  if (ev.poison) tags.append(h('em', '', '독'));
  if (ev.drain) tags.append(h('em', '', '흡혈'));
  if (ev.swing) tags.append(h('em', 'hot', '풀스윙'));
  if (ev.sauced) tags.append(h('em', 'hot', '핫소스'));
  card.append(tags);
  return card;
}

function caption(text, cls = '') {
  const cap = duel?.mid?.querySelector('.dcap');
  if (cap) { cap.textContent = text; cap.className = `dcap ${cls}`; pulse(cap, 'cap-pop'); return; }
  floatStage(text, cls);
}

function addTag(text, cls = '') {
  const tags = duel?.mid?.querySelector('.dtags');
  if (tags) tags.append(h('em', cls, text));
}

function setStatic(text) {
  if (!duel) return;
  const st = duel.root.querySelector('.dstatic');
  if (st) st.textContent = text;
}

/* ═══════════════ 비트: 공격 흐름 ═══════════════ */

function beatAttack(ev, r) {
  const d = ensureDuel(ev.fromId, ev.targetId);
  d.done = false;
  d.atk = ev;
  const slot = d.l.querySelector('.dslot');
  slot.replaceChildren();
  d.mid.querySelector('.dial-wrap').replaceChildren();
  d.mid.querySelector('.dtags').replaceChildren();
  const card = miniWeapon(ev);
  slot.append(card);
  const nums = d.mid.querySelector('.dnum.atk');
  nums.textContent = String(ev.atk ?? '');
  d.mid.querySelector('.dnum.def').textContent = '';
  caption(`${nk(ev.fromId)} -> ${nk(ev.targetId)}`);
  if (ev.mods?.revenge) addTag('복수 +2', 'rev');
  if (app.shown?.players?.[ev.targetId]?.wanted) addTag('현상금!', 'gold');
  aimAt(ev.targetId, ev.fromId);
  sound('cardPlay');
  if (!noFly()) {
    const src = ev.fromId === app.myId ? (tileEl(ev.cardIds?.[0]) || panelEl(app, ev.fromId)) : panelEl(app, ev.fromId);
    flyInto(src, card, 260 * r);
    card.animate([{ transform: 'rotateY(90deg)' }, { transform: 'rotateY(0)' }], { duration: 90 * r, delay: 150 * r, fill: 'backwards' });
    nums.animate([{ transform: 'scale(1.6)' }, { transform: 'scale(1)' }], { duration: 120 * r, delay: 240 * r, fill: 'backwards' });
  }
  setStatic(`${cardName(ev.card)}${(ev.count || 1) > 1 ? ` x${ev.count}` : ''} ${ev.atk}`);
  return 0;
}

const ROLL_LABEL = { blind: '실명! 명중', hacked: '해킹! 명중', swing: '풀스윙! 명중', vanta: '반타블랙' };

function beatRoll(ev, r, state) {
  const d = duel || ensureDuel(app.state?.pending?.attackerId || ev.playerId, ev.playerId);
  const wrap = d.mid.querySelector('.dial-wrap');
  wrap.replaceChildren();
  const chance = Math.max(0, Math.min(100, ev.chance ?? 50));
  const dial = h('div', 'dial');
  dial.style.setProperty('--chance', String(chance));
  const needle = h('i', 'needle');
  dial.append(needle, h('span', 'dial-lbl', `${chance}%`));
  wrap.append(dial);
  // 정지 각 (결정적): pos = (turnCount*37 + chance) % 100
  const pos = ((state.turnCount || 0) * 37 + chance) % 100;
  let pct;
  const succ = !!ev.success;
  const close = pos < 25;
  if (close) {
    const k = 0.03 + 0.05 * (pos / 25);
    pct = succ ? chance * (1 - k) : chance + (100 - chance) * k;
  } else {
    const k = 0.08 + 0.84 * (pos / 100);
    pct = succ ? chance * k : chance + (100 - chance) * k;
  }
  const endDeg = pct * 3.6;
  needle.style.setProperty('--end-deg', `${endDeg}deg`);
  const reason = ev.reason || (ev.kind === 'vanta' ? 'vanta' : '');
  caption(`${ROLL_LABEL[reason] || '명중'} ${reason === 'vanta' ? `${chance}%` : `${chance}%`}`);
  const total = 450 * r;
  if (!staticMode()) {
    needle.animate([{ transform: 'rotate(0deg)' }, { transform: `rotate(${720 + endDeg}deg)` }],
      { duration: total * 0.85, easing: 'cubic-bezier(.15,.6,.3,1)', fill: 'forwards' });
  } else {
    needle.style.transform = `rotate(${endDeg}deg)`;
  }
  const ticks = [40, 50, 60, 80, 100, 130, 170];
  const useTicks = app.settings?.speed === 'fast' ? ticks.slice(0, 4) : ticks;
  let t = 0;
  for (const dt of useTicks) { t += dt * r; if (t < total * 0.85) setTimeout(() => sound('rollTick'), t); }
  setTimeout(() => {
    const word = ev.kind === 'vanta' ? (succ ? '회피!' : '실패...') : (succ ? '명중!' : '빗나감!');
    caption(close ? `아슬아슬! ${word}` : word, succ ? 'good' : 'bad');
    sound(succ ? 'rollWin' : 'rollFail');
    dial.classList.add(succ ? 'won' : 'lost');
  }, total * 0.86);
  return 0;
}

function beatHold(ev, state, restore = false) {
  const d = ensureDuel(ev.fromId, ev.targetId);
  d.done = false;
  const slotL = d.l.querySelector('.dslot');
  const pend = state.pending;
  if (!slotL.firstElementChild && pend) {
    slotL.append(miniWeapon({ card: pend.card, count: pend.count, atk: pend.atk, pierce: pend.pierce, poison: pend.poison, drain: pend.drain, swing: pend.swing, sauced: pend.sauced }));
    d.mid.querySelector('.dnum.atk').textContent = String(pend.atk ?? ev.atk ?? '');
  }
  slotL.firstElementChild?.classList.add('wobble');
  if (!restore) d.mid.querySelector('.dial-wrap').replaceChildren();
  const slotR = d.r.querySelector('.dslot');
  slotR.replaceChildren(h('div', 'shield-q', '?'));
  caption(`${nk(ev.targetId)} 방어 고르는 중...`);
  if (pend?.lethal) addTag('위험!', 'danger');
  aimAt(ev.targetId, ev.fromId);
  // 대상 배지 링이 마감까지 줄어듦
  const rb = d.r.querySelector('.dbadge');
  const left = state.turnDeadline ? state.turnDeadline - (Date.now() + (app.clockOffset || 0)) : 0;
  if (left > 0) {
    rb.classList.add('ring-timer');
    rb.style.setProperty('--ring-ms', `${left}ms`);
  }
  if (!restore && ev.targetId === app.myId) {
    ribbon('막아!', 'red', 500);
    sound('defendAlert');
    Haptic.pulse([60, 40, 60]);
    Alert.flag('defend');
  }
  return 0;
}

function beatRedirect(ev, r) {
  const d = duel || ensureDuel(ev.attackerId, ev.fromId);
  d.done = false;
  const newSide = buildSide('r', ev.targetId);
  d.r.replaceWith(newSide);
  d.r = newSide;
  d.targetId = ev.targetId;
  caption(`${nk(ev.fromId)}: 떠넘김!`, 'gold');
  setTicker(`${nk(ev.fromId)} 떠넘김! -> ${nk(ev.targetId)}`);
  aimAt(ev.targetId, ev.attackerId);
  sound('whiff');
  if (!noFly()) {
    const card = d.l.querySelector('.mini-card');
    card?.animate([{ transform: 'translateX(0) rotate(0)' }, { transform: 'translateX(30px) rotate(12deg)' }, { transform: 'translateX(0) rotate(0)' }], { duration: 300 * r });
    newSide.animate([{ opacity: 0, transform: 'translateX(30px)' }, { opacity: 1, transform: 'none' }], { duration: 220 * r, easing: 'ease-out' });
  }
  return 0;
}

const DIRECT_LABEL = { pierce: '관통!', noArmor: '맨몸', blackout: '정전!', sealed: '접착!' };

function beatClash(ev, dmgEv, r, events, idx) {
  const d = ensureDuel(ev.fromId, ev.targetId);
  d.done = false;
  if (!d.l.querySelector('.mini-card')) {
    d.l.querySelector('.dslot').append(miniWeapon(ev));
    d.mid.querySelector('.dnum.atk').textContent = String(ev.atk ?? '');
  }
  d.l.querySelector('.mini-card')?.classList.remove('wobble');
  const slotR = d.r.querySelector('.dslot');
  slotR.replaceChildren();
  d.mid.querySelector('.dial-wrap').replaceChildren();
  d.mid.querySelector('.dtags').replaceChildren();
  caption(ev.timedOut ? '시간 초과!' : ev.directReason ? DIRECT_LABEL[ev.directReason] || '' : `${nk(ev.targetId)} 방어 ${ev.defSum ?? 0}`);
  d.r.querySelector('.dbadge')?.classList.remove('ring-timer');
  const armors = ev.armors || [];
  const shown = armors.slice(0, 3);
  const defNum = d.mid.querySelector('.dnum.def');
  const atkNum = d.mid.querySelector('.dnum.atk');
  const fly = !noFly();
  shown.forEach((id, k) => {
    const def = app.cards?.[id];
    const mc = h('div', 'mini-card a');
    mc.style.setProperty('--k', String(k));
    mc.append(h('b', 'mc-val', def?.evade ? '회피' : def?.face && !(def.def > 0) ? String(def.face) : String(def?.def ?? 0)), h('span', 'mc-name', def?.name || id));
    slotR.append(mc);
    if (fly) mc.animate([{ transform: 'rotateY(90deg) translateY(-12px)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 110 * r, delay: k * 110 * r, fill: 'backwards' });
  });
  if (armors.length > 3) slotR.append(h('span', 'mc-more', `+${armors.length - 3}`));
  if (!armors.length) {
    const lbl = ev.timedOut ? '시간 초과' : DIRECT_LABEL[ev.directReason] || '맨몸';
    slotR.append(h('div', 'bare', lbl));
  }
  // 파란 숫자 카운트업
  const defSum = ev.defSum ?? 0;
  const tUp = 110 * Math.max(1, shown.length) * r;
  if (armors.length && !staticMode()) countUp(defNum, 0, defSum, tUp);
  else defNum.textContent = armors.length ? String(defSum) : '';
  atkNum.textContent = String(ev.atk ?? '');
  const tCollide = 110 * shown.length * r;
  if (fly) {
    atkNum.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(14px) scale(1.15)' }, { transform: 'translateX(0)' }], { duration: 220 * r, delay: tCollide });
    defNum.animate([{ transform: 'translateX(0)' }, { transform: 'translateX(-14px) scale(1.15)' }, { transform: 'translateX(0)' }], { duration: 220 * r, delay: tCollide });
  }
  const tResult = tCollide + 220 * r;
  setStatic(staticLine(ev));
  setTimeout(() => {
    if (ev.result === 'hit' || ev.result === 'partial') {
      atkNum.textContent = String(ev.dmg);
      if (armors.length) {
        defNum.classList.add('shatter');
        sound('block');
      }
      const amount = dmgEv?.amount ?? ev.dmg;
      d.lastHitstop = impact(ev.targetId, amount, 'weapon', dmgEv);
    } else if (ev.result === 'block') {
      atkNum.classList.add('bounce-off');
      defNum.classList.add('ring-burst');
      caption(ev.perfect ? '칼방어!' : '완벽 방어!', ev.perfect ? 'gold' : 'blue');
      sound(ev.perfect ? 'perfect' : 'block');
    } else if (ev.result === 'roll') {
      caption('구르기!', 'blue');
    }
    if (ev.reflected > 0) setTimeout(() => { caption(`-${ev.reflected} 반사`, 'blue'); sound('mirror'); }, 300 * r);
  }, tResult);
  setTicker(clashLine(ev, events, idx));
  scheduleExit((620 + 110 * shown.length + 700) * r);
  // 히트스톱은 결과 시점에서 걸리므로 큐도 같은 ms 를 기다린다
  return hitstopMsFor(ev.result === 'hit' || ev.result === 'partial' ? (dmgEv?.amount ?? ev.dmg) : 0);
}

function staticLine(ev) {
  const atk = `${cardName(ev.card)}${(ev.count || 1) > 1 ? ` x${ev.count}` : ''} ${ev.atk}`;
  if (ev.result === 'roll') return `${atk} -> 구르기 회피`;
  if (ev.result === 'block') return `${atk} vs 방어 ${ev.defSum} -> 전부 막음`;
  if (!ev.armors?.length) return `${atk} -> ${ev.dmg} 피해`;
  return `${atk} vs 방어 ${ev.defSum} -> ${ev.dmg} 피해`;
}

function clashLine(ev, events, idx) {
  const head = `${nk(ev.fromId)} [${cardName(ev.card)}${(ev.count || 1) > 1 ? ` x${ev.count}` : ''} ${ev.atk}] -> ${nk(ev.targetId)}`;
  let body;
  switch (ev.result) {
    case 'hit': body = ` 피해 ${ev.dmg}`; break;
    case 'partial': body = ` 방어 ${ev.defSum} · 피해 ${ev.dmg}`; break;
    case 'block': body = ' 전부 막음!'; break;
    case 'roll': body = ' 구르기 회피!'; break;
    case 'miss': body = ' 빗나감!'; break;
    case 'vanta': body = ' 반타블랙!'; break;
    default: body = '';
  }
  const tail = [];
  // 같은 공격의 후속 이벤트 (다음 attack/turnStart 전까지)
  for (let k = idx + 1; k < events.length; k++) {
    const e = events[k];
    if (e.type === 'attack' || e.type === 'turnStart' || e.type === 'clash') break;
    if (e.type === 'status' && e.status === 'dot' && e.targetId === ev.targetId) tail.push('독!');
    if (e.type === 'heal' && e.targetId === ev.fromId && e.amount > 0) tail.push(`흡혈 +${e.amount}`);
    if (e.type === 'damage' && e.by === 'reflect') tail.push(`반사 ${e.amount}`);
    if (e.type === 'damage' && e.by === 'counter') tail.push(`같이 -${e.amount}`);
    if (e.type === 'perfect') tail.push('칼방어!');
    if (e.type === 'snatch') tail.push('압수!');
    if (e.type === 'death') { tail.push('탈락!'); break; }
  }
  return head + body + tail.map((t) => ` · ${t}`).join('');
}

function beatMiss(ev, r) {
  const d = duel || ensureDuel(ev.fromId, ev.targetId);
  const card = d.l.querySelector('.mini-card');
  if (card && !noFly()) card.animate([{ transform: 'none', opacity: 1 }, { transform: 'translate(60px, 40px) rotate(40deg)', opacity: 0 }], { duration: 360 * r, easing: 'ease-in', fill: 'forwards' });
  caption(ev.swing ? '헛스윙!' : '빗나감!', 'bad');
  sound('whiff');
  setStatic(ev.swing ? '헛스윙!' : '빗나감!');
  scheduleExit(700 * r);
  return 0;
}

function beatDodge(ev, r) {
  if (ev.by === 'vanta') {
    const p = panelEl(app, ev.targetId);
    pulse(p, 'vanta');
    if (duel) caption('반타블랙!', 'blue');
    else floatText(ev.targetId, '반타블랙!', 'blue');
    sound('evade');
    scheduleExit(600 * r);
  } else {
    floatText(ev.targetId, '구르기!', 'blue');
    sound('evade');
    if (!noFly()) {
      const b = badgeEl(app, ev.targetId);
      b?.animate([{ transform: 'none' }, { transform: 'translateX(14px) rotate(20deg)' }, { transform: 'none' }], { duration: 380 * r });
    }
  }
  return 0;
}

/* ═══════════════ 타격감 (6.4.1) ═══════════════ */

const BY_CLS = {
  weapon: 'red', dot: 'green', reflect: 'blue', perfect: 'blue', counter: 'blue', bomb: 'orange', ticker: 'orange',
  collapse: 'purple', quake: 'purple', lightning: 'purple', haunt: 'lavender', whiff: 'gray', selfHurt: 'red',
};

const tierOf = (amt) => (amt >= 12 ? 4 : amt >= 7 ? 3 : amt >= 3 ? 2 : amt >= 1 ? 1 : 0);
const HITSTOP = [0, 0, 60, 90, 140];
const hitstopMsFor = (amt) => (staticMode() ? 0 : HITSTOP[tierOf(amt)]);

/** 착지 숫자 + 흔들림 + 히트스톱 + 섬광 + 소리 + 진동. HP 는 숫자 착지 뒤에 줄어든다 */
function impact(targetId, amount, by, dmgEv) {
  const tier = tierOf(amount);
  landNumber(targetId, amount > 0 ? `-${amount}` : '0', BY_CLS[by] || 'red', tier);
  const st = staticMode();
  sound(tier >= 3 ? 'hitL' : tier === 2 ? 'hitM' : 'hitS');
  if (tier === 4) sound('thump');
  if (targetId === app.myId) {
    if (tier === 2) Haptic.pulse(20);
    else if (tier === 3) Haptic.pulse([40, 30, 40]);
    else if (tier === 4) Haptic.pulse([50, 40, 80]);
  }
  if (!st && tier > 0) {
    const px = [0, 3, 6, 9, 12][tier];
    const ms = [0, 160, 240, 300, 380][tier];
    shake(panelEl(app, targetId), px, ms);
    if (tier >= 3) { shake($('#opponents'), tier === 4 ? 6 : 3, ms); shake($('#stage'), tier === 4 ? 6 : 3, ms); }
    if (tier === 3) pulse(panelEl(app, targetId), 'flash-red');
    if (tier === 4 && Date.now() - lastWhiteFlash > 500) { lastWhiteFlash = Date.now(); screenFlash('white', 0.35, 80); }
    hitstop(HITSTOP[tier]);
  }
  // HP: 숫자 착지(180ms) 뒤 반영
  setTimeout(() => applyHp(targetId, dmgEv, -amount), st ? 0 : 160);
  if (targetId === app.myId && app.awayOn && amount > 0) app.away.push({ kind: 'dmg', by, fromId: dmgEv?.fromId, amount });
  return HITSTOP[tier];
}

function applyHp(id, ev, delta) {
  const p = app.shown?.players?.[id];
  if (!p) return;
  if (ev?.hp != null) p.hp = ev.hp;
  else p.hp = Math.max(0, Math.min(p.maxHp || 99, p.hp + delta));
  hooks.renderBoard();
}

function beatDamage(ev) {
  const extra = impact(ev.targetId, ev.amount || 0, ev.by || 'weapon', ev);
  if (ev.by === 'whiff') floatText(ev.targetId, '삐끗', 'gray');
  if (ev.by === 'lightning') { setTicker(`벼락! ${nk(ev.targetId)} -${ev.amount}`); screenFlash('white', 0.25, 80); }
  if (ev.by === 'collapse') setTicker(`필드 붕괴! ${nk(ev.targetId)} -${ev.amount}`);
  if (ev.by === 'dot') setTicker(`${nk(ev.targetId)} 독 -${ev.amount}`);
  if (ev.by === 'reflect') caption(`-${ev.amount} 반사`, 'blue');
  return staticMode() ? 0 : extra;
}

function beatDamageGroup(group, r) {
  if (group[0].by === 'bomb') {
    shake($('#opponents'), 9, 300); shake($('#stage'), 3, 300);
    screenFlash('orange', 0.3, 160);
  }
  group.forEach((ev, k) => setTimeout(() => impact(ev.targetId, ev.amount || 0, ev.by, ev), k * 70 * r));
  if (group[0].by === 'quake') setTicker(`지진! 모두 -${group[0].amount}`);
  return 0;
}

function beatHeal(ev, r) {
  if (!(ev.amount > 0)) return 0;
  landNumber(ev.targetId, `+${ev.amount}`, 'heal', 1);
  sound('heal');
  setTimeout(() => applyHp(ev.targetId, ev, ev.amount), staticMode() ? 0 : 160 * r);
  if (ev.targetId === app.myId && app.awayOn) app.away.push({ kind: 'heal', amount: ev.amount });
  if (/입털기/.test(ev.cause || '')) floatText(ev.targetId, '입털기!', 'green');
  return 0;
}

function beatStatus(ev, r) {
  const p = app.shown?.players?.[ev.targetId];
  if (p && !p.statuses?.some((s) => s.type === ev.status)) {
    p.statuses = [...(p.statuses || []), { type: ev.status, byId: ev.byId }];
  }
  hooks.renderBoard();
  const panel = panelEl(app, ev.targetId);
  const meta = STATUS_META[ev.status];
  switch (ev.status) {
    case 'blind':
      pulse(panel, 'whiteflash');
      if (ev.targetId === app.myId) whiteout();
      break;
    case 'hacked': pulse(panel, 'scan'); pulse(panel, 'glitch'); break;
    case 'sealed': pulse(panel, 'goo'); floatText(ev.targetId, '접착!', 'sky'); break;
    case 'ticker': floatText(ev.targetId, '째깍', 'orange'); break;
    default: break;
  }
  if (meta && ev.status !== 'sealed' && ev.status !== 'ticker') floatText(ev.targetId, meta.label, 'status');
  sound('status');
  if (ev.targetId === app.myId) {
    if (app.awayOn && meta) app.away.push({ kind: 'status', label: meta.label });
    hooks.tip?.(`status-${ev.status}`);
    if (ev.status === 'ticker') hooks.tip?.('ticker');
  }
  return 0;
}

/* ═══════════════ 아이템 / 능력 시그니처 (6.5) ═══════════════ */

function itemLine(ev, events, i) {
  const def = app.cards?.[ev.card];
  const a = nk(ev.playerId);
  const nm = `[${def?.name || ev.card}]`;
  const b = ev.targetId ? nk(ev.targetId) : '';
  switch (def?.effect) {
    case 'heal': {
      const hv = events.slice(i + 1).find((e) => e.type === 'heal' && e.targetId === ev.playerId);
      return `${a} ${nm} HP +${hv?.amount ?? def.amount}`;
    }
    case 'sleep': return `${a} ${nm} -> ${b} 다음 턴 쉼`;
    case 'bomb': return `${a} ${nm} 전원 -${def.amount ?? 3}`;
    case 'steal': return `${a} ${nm} -> ${b} 한 장 슬쩍`;
    case 'draw': return `${a} ${nm} 카드 +${def.amount ?? 2}`;
    case 'sauce': return `${a} ${nm} 다음 공격 2배!`;
    case 'ticker': return `${a} ${nm} -> ${b} 째깍째깍`;
    default: return b ? `${a} ${nm} -> ${b}` : `${a} ${nm}`;
  }
}

function beatUseItem(ev, r, events, i) {
  const def = app.cards?.[ev.card];
  setTicker(itemLine(ev, events, i));
  const label = floatStage(`[${def?.name || ev.card}]`, 'item-tag');
  if (!noFly() && label) {
    const src = ev.playerId === app.myId ? panelEl(app, app.myId) : panelEl(app, ev.playerId);
    flyInto(src, label, 220 * r);
  }
  sound(ev.card === 'bomb' ? 'bomb' : 'cardPlay');
  const panel = panelEl(app, ev.playerId);
  switch (def?.effect) {
    case 'heal': crossParticles(ev.playerId, (def.amount ?? 4) >= 9 ? 9 : 4); break;
    case 'sauce':
      pulse(panel, 'wave');
      if (app.shown?.players?.[ev.playerId]) app.shown.players[ev.playerId].sauce = true;
      hooks.renderBoard();
      break;
    case 'bomb':
      if (!staticMode()) setTimeout(() => screenFlash('orange', 0.3, 160), 260 * r);
      break;
    case 'blind':
      if (ev.targetId) pulse(panelEl(app, ev.targetId), 'whiteflash');
      break;
    default: break;
  }
  if (ev.continues === false) scheduleExit(0);
  return 0;
}

function beatAbility(ev, r) {
  const isHack = ev.ability === '해킹' || !!ev.targetId;
  if (isHack && ev.targetId) {
    const p = panelEl(app, ev.targetId);
    pulse(p, 'scan'); pulse(p, 'glitch');
    setTicker(`${nk(ev.playerId)} 해킹 -> ${nk(ev.targetId)}`);
    sound('status');
  } else {
    floatText(ev.playerId, '랄 라 라', 'song');
    setTicker(`${nk(ev.playerId)} 노래${ev.amount ? ` +${ev.amount}` : ''}`);
    sound('heal');
  }
  return 0;
}

function beatSteal(ev, r) {
  beatCardsFly(ev.targetId, ev.playerId, 1, '슬쩍!', r);
  sound('steal');
  if (ev.targetId === app.myId && (ev.cards?.length || ev.card)) {
    hooks.toast?.(`[${cardName(ev.cards?.[0] || ev.card)}] 도둑맞음!`);
  }
  return 0;
}

function beatPray(ev) {
  pulse(panelEl(app, ev.playerId), 'pray-glow');
  floatText(ev.playerId, `+${ev.count ?? 2}장`, 'gold');
  setTicker(`${nk(ev.playerId)} 기도 +${ev.count ?? 2}장`);
  sound('draw');
  return 0;
}

function beatSkip(ev) {
  floatText(ev.playerId, 'Z z z', 'status');
  setTicker(`${nk(ev.playerId)} 쿨쿨... 턴 쉼`);
  if (ev.playerId === app.myId) hooks.flashPrompt?.('쿨쿨... 이번 턴은 쉬었어요', '', 2000);
  return 0;
}

function beatTickerPass(ev, r) {
  const sh = app.shown?.players;
  if (sh) {
    const from = sh[ev.fromId];
    const to = sh[ev.targetId];
    const t = from?.statuses?.find((s) => s.type === 'ticker');
    if (from) from.statuses = (from.statuses || []).filter((s) => s.type !== 'ticker');
    if (to) to.statuses = [...(to.statuses || []).filter((s) => s.type !== 'ticker'), { ...(t || {}), type: 'ticker', turnsLeft: ev.turnsLeft, byId: ev.fromId }];
  }
  flyChip(ev.fromId, ev.targetId, String(ev.turnsLeft ?? ''), 'fly-ticker', 330 * r);
  setTimeout(() => { hooks.renderBoard(); floatText(ev.targetId, '넘겼다!', 'orange'); }, 300 * r);
  sound('tick');
  if (ev.targetId === app.myId) hooks.tip?.('ticker');
  return 0;
}

function beatTickerBoom(ev, r) {
  const p = app.shown?.players?.[ev.targetId];
  if (p) p.statuses = (p.statuses || []).filter((s) => s.type !== 'ticker');
  pulse(panelEl(app, ev.targetId), 'boom');
  if (!staticMode()) screenFlash('orange', 0.35, 180);
  sound('boom');
  setTicker(ev.self ? `${nk(ev.targetId)} 도시락 펑! 자업자득!` : `${nk(ev.targetId)} 도시락 펑!`);
  return 0;
}

function beatCardsFly(fromId, toId, count, text, r) {
  const n = Math.min(3, Math.max(1, count || 1));
  for (let k = 0; k < n; k++) setTimeout(() => flyChip(fromId, toId, '', 'fly-card', 300 * r), k * 60 * r);
  setTimeout(() => floatText(toId, text, 'gold'), 260 * r);
  return 0;
}

function beatWanted(ev) {
  const p = app.shown?.players?.[ev.playerId];
  if (p) p.wanted = true;
  hooks.renderBoard();
  pulse(panelEl(app, ev.playerId), 'stamp-wanted');
  floatText(ev.playerId, '현상범', 'gold');
  sound('stamp');
  hooks.tip?.('wanted');
  return 0;
}

function beatPerfect(ev) {
  caption('칼방어!', 'gold');
  pulse(panelEl(app, ev.targetId), 'gold-flash');
  sound('perfect');
  return 0;
}

function beatSnatch(ev, r) {
  floatText(ev.playerId, '압수!', 'blue');
  const card = duel?.l?.querySelector('.mini-card');
  const dst = panelEl(app, ev.playerId);
  if (card && dst && !noFly()) {
    const a = card.getBoundingClientRect();
    const b = dst.getBoundingClientRect();
    card.animate([{ transform: 'none', opacity: 1 }, { transform: `translate(${b.left - a.left}px, ${b.top - a.top}px) scale(.4)`, opacity: 0 }], { duration: 280 * r, fill: 'forwards' });
  }
  sound('steal');
  return 0;
}

/* ═══════════════ 턴 / 탈락 / 결승 / 승리 ═══════════════ */

function beatTurnStart(ev, state) {
  const sh = app.shown;
  if (sh) {
    sh.currentPlayerId = ev.playerId;
    sh.actorId = ev.playerId;
    if (ev.round != null) sh.round = ev.round;
    sh.pending = null;
  }
  hooks.renderBoard();
  if (!duel || duel.done) { if (duel) clearDuel(); }
  // 도시락 째깍
  const holders = Object.values(sh?.players || {}).filter((p) => p.alive && p.statuses?.some((s) => s.type === 'ticker'));
  if (holders.length) {
    const min = Math.min(...holders.map((p) => p.statuses.find((s) => s.type === 'ticker').turnsLeft ?? 9));
    Sound.tick(min);
  }
  if (ev.playerId === app.myId) {
    ribbon('내 차례!', 'gold', 700);
    sound('myTurn');
    Haptic.pulse(40);
    Alert.flag('turn');
    pulse($('#my-panel'), 'glow');
    const sum = awaySummary(state);
    if (sum) setTicker(sum, 'away', 2200);
    app.away = [];
    app.awayOn = false;
    hooks.onMyTurnStart?.();
  } else if (!app.awayOn) {
    app.awayOn = true;
    app.away = [];
  }
  return 0;
}

const BY_WORD = { dot: '독', bomb: '폭탄', ticker: '도시락', quake: '지진', lightning: '벼락', collapse: '붕괴', haunt: '딱밤', whiff: '삐끗', selfHurt: '아픔' };

function awaySummary(state) {
  const list = app.away || [];
  if (!list.length) return '';
  const parts = list.slice(0, 5).map((x) => {
    if (x.kind === 'heal') return `회복 +${x.amount}`;
    if (x.kind === 'status') return x.label;
    const who = x.fromId && (x.by === 'weapon' || x.by === 'reflect' || x.by === 'counter' || x.by === 'perfect') ? nk(x.fromId, 5) : BY_WORD[x.by] || '';
    return `${who} -${x.amount}`.trim();
  });
  if (list.length > 5) parts.push(`외 ${list.length - 5}건`);
  const hp = state.players?.[app.myId]?.hp;
  return `그동안: ${parts.join(' · ')}${hp != null ? ` -> HP ${hp}` : ''}`;
}

const DEATH_CAP = {
  weapon: (t, k, c) => `${k}의 [${c}]에 ${t} 탈락!`,
  reflect: (t) => `${t}, 거울 방패에 자폭 탈락!`,
  counter: (t) => `${t}, 물귀신에 끌려감!`,
  perfect: (t) => `${t}, 칼방어에 탈락!`,
  bomb: (t, k) => `${k}의 폭탄에 ${t} 탈락!`,
  ticker: (t) => `${t}, 도시락이 터졌다!`,
  dot: (t) => `${t}, 독에 쓰러짐...`,
  whiff: (t) => `${t}, 허리 삐끗 탈락...`,
  selfHurt: (t) => `${t}, 가끔 아파서 탈락...`,
  collapse: (t) => `${t}, 무너지는 필드에 탈락`,
  forfeit: (t) => `${t} 도망!`,
};

function beatDeath(ev, r) {
  const p = app.shown?.players?.[ev.targetId];
  if (p) { p.alive = false; p.hp = 0; p.place = ev.place ?? p.place; p.statuses = []; }
  const alive = Object.values(app.shown?.players || {}).filter((x) => x.alive).length;
  if (app.shown) app.shown.aliveCount = alive;
  const panel = panelEl(app, ev.targetId);
  if (!staticMode()) {
    hitstop(220);
    pulse($('#screen-battle'), 'ko-dim');
    pulse(panel, 'ko-anim');
  }
  hooks.renderBoard();
  pulse($('#alive-count'), 'bump');
  const t = nk(ev.targetId);
  const k = ev.killerId ? nk(ev.killerId) : '';
  const fn = DEATH_CAP[ev.cause] || ((tt) => `${tt} 탈락!`);
  const cap = fn(t, k || '누군가', cardName(ev.card) || '무기');
  stamp({ text: '탈락', sub: cap, pri: 90, cls: 'death', ms: 900 });
  setTicker(cap);
  sound('death');
  if (ev.targetId === app.myId) {
    Haptic.pulse(200);
    dropRack();
    setTimeout(() => {
      ribbon(`${ev.place ?? p?.place ?? '?'}등으로 탈락 - 이제 유령!`, 'ghost', 1400);
      app.deathHold = false;
      hooks.renderInput();
      hooks.tip?.('dead');
    }, 420 * r);
  }
  return staticMode() ? 0 : 220;
}

function beatFinalTwo() {
  if (app.shown) app.shown.aliveCount = 2;
  hooks.renderBoard();
  stamp({ text: '마지막 둘!', pri: 80, cls: 'ribbon-gold', ms: 900 });
  sound('finalTwo');
  return 0;
}

function beatHeatUp(ev) {
  if (app.shown) app.shown.heat = ev.heat;
  hooks.renderBoard();
  stamp({ text: ev.reason === 'duel' ? '결승전!' : `과열 +${ev.heat}`, sub: ev.reason === 'duel' ? '과열 +2 - 이제 한 방이다' : '모든 무기 공격이 세진다', pri: 60, cls: 'heat', ms: 800 });
  sound('heat');
  pulse($('#heat-chip'), 'chip-pulse');
  hooks.tip?.('heat');
  return 0;
}

function beatChaosStart(ev) {
  const e = (app.meta?.events || {})[ev.id] || { name: ev.id, text: '' };
  if (app.shown) app.shown.chaos = { ...(app.shown.chaos || {}), id: ev.id, nextId: null };
  hooks.renderBoard();
  stamp({ text: e.name, sub: e.text, pri: 70, cls: `chaos ev-${ev.id}`, ms: 1100 });
  setTicker(`혼돈: ${e.name} · ${e.text}`);
  sound('chaos');
  return 0;
}

function beatGameOver(ev, r, state) {
  clearDuel(true);
  stopHeartbeat();
  const st = staticMode();
  if (!st) { hitstop(350); screenFlash('white', 0.5, 120); }
  const root = stageDuel();
  setDueling(true);
  root.replaceChildren();
  const box = h('div', 'victory');
  const wid = ev.winnerId ?? state.winnerId;
  const wp = state.players?.[wid];
  if (wp) {
    const ch = charOf(app, wp.charId);
    box.style.setProperty('--char-color', ch.color);
    const rays = h('div', 'rays');
    const b = h('span', 'ibadge vbadge', ch.mark || '?');
    b.style.setProperty('--char-color', ch.color);
    box.append(rays, b);
  }
  const title = wid == null ? '전원 탈락 - 무승부' : wid === app.myId ? '승리!' : `${wp ? ellip(wp.nickname, 8) : '???'} 승리!`;
  box.append(h('div', 'vtitle', title));
  root.append(box);
  if (!st) confetti();
  sound(wid === app.myId ? 'win' : 'lose');
  setTicker(title);
  return st ? 0 : 350;
}

/* ═══════════════ 스탬프 우선순위 큐 (6.4.2) ═══════════════ */

const stampQ = [];
let stampCur = null;
let stampTimer = null;

export function stamp(item) {
  const now = Date.now();
  const it = { ms: 900, ...item, at: now };
  if (!stampCur || it.pri >= stampCur.pri) showStamp(it);
  else {
    stampQ.push(it);
    stampQ.sort((a, b) => b.pri - a.pri);
    while (stampQ.length > 2) stampQ.pop();
  }
}

function showStamp(it) {
  const el = $('#stage-stamp');
  stampCur = it;
  el.replaceChildren(h('b', '', it.text));
  if (it.sub) el.append(h('small', '', it.sub));
  el.className = `stage-stamp ${it.cls || ''}`;
  void el.offsetWidth;
  el.classList.add('slam');
  sound('stamp');
  clearTimeout(stampTimer);
  const ms = it.ms * Math.max(0.6, app.settings?.speed === 'fast' ? 0.7 : 1);
  stampTimer = setTimeout(() => {
    el.classList.add('hidden');
    stampCur = null;
    const now = Date.now();
    while (stampQ.length) {
      const nx = stampQ.shift();
      if (now - nx.at <= 1500) { showStamp(nx); break; }
    }
  }, ms);
}

/* ═══════════════ 하트비트 (치명 위기의 방어자 폰에서만) ═══════════════ */

function syncHeartbeat(state) {
  const pend = state.status === 'active' ? state.pending : null;
  const mine = pend && pend.targetId === app.myId && pend.lethal;
  if (!mine) { stopHeartbeat(); return; }
  if (heartbeatTimer) return;
  Haptic.pulse(80);
  const loop = () => {
    const s = app.state;
    const p = s?.pending;
    if (!p || p.targetId !== app.myId || !p.lethal || s.status !== 'active') { stopHeartbeat(); return; }
    sound('heartbeat');
    const total = s.turnTotalMs || 15000;
    const left = Math.max(0, (s.turnDeadline || 0) - (Date.now() + (app.clockOffset || 0)));
    const k = 1 - Math.min(1, left / total);
    const bpm = 70 + 70 * k;
    heartbeatTimer = setTimeout(loop, 60000 / bpm);
  };
  heartbeatTimer = setTimeout(loop, 10);
}

function stopHeartbeat() {
  clearTimeout(heartbeatTimer);
  heartbeatTimer = null;
}

/* ═══════════════ 공용 효과 ═══════════════ */

export function setTicker(text, cls = '', lockMs = 0) {
  const el = $('#stage-ticker');
  const now = Date.now();
  if (!lockMs && el._lock > now) return;
  el._lock = lockMs ? now + lockMs : 0;
  el.textContent = text || '';
  el.className = `stage-ticker ${cls}`.trim();
}

function pulse(el, cls) {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
  clearTimeout(el[`_t_${cls}`]);
  el[`_t_${cls}`] = setTimeout(() => el.classList.remove(cls), 1400);
}

function shake(el, px, ms) {
  if (!el || staticMode()) return;
  el.style.setProperty('--shake-px', `${px}px`);
  el.style.setProperty('--shake-ms', `${ms}ms`);
  pulse(el, 'shake');
}

function hitstop(ms) {
  if (!ms || staticMode()) return;
  const s = $('#screen-battle');
  s.classList.add('hitstop');
  clearTimeout(s._hs);
  s._hs = setTimeout(() => s.classList.remove('hitstop'), ms);
}

function screenFlash(color, opacity, ms) {
  if (staticMode()) return;
  const el = h('div', `screen-flash ${color}`);
  el.style.setProperty('--o', String(opacity));
  $('#fx-layer').append(el);
  el.animate([{ opacity }, { opacity: 0 }], { duration: ms + 160, easing: 'ease-out' }).onfinish = () => el.remove();
}

function whiteout() {
  const el = $('#whiteout');
  if (staticMode()) { pulse(el, 'border-only'); return; }
  el.animate([{ opacity: 0 }, { opacity: 0.7, offset: 0.2 }, { opacity: 0 }], { duration: 620, easing: 'ease-out' });
}

function aimAt(targetId, fromId) {
  clearAim();
  const p = panelEl(app, targetId);
  if (!p) return;
  const ch = charOf(app, (app.shown?.players?.[fromId] || {}).charId);
  p.style.setProperty('--aim-color', ch.color);
  p.classList.add('aimed');
}

function clearAim() {
  document.querySelectorAll('.aimed').forEach((el) => el.classList.remove('aimed'));
}

const landStacks = new Map();

function landNumber(playerId, text, colorCls, tier) {
  const anchor = badgeEl(app, playerId);
  if (!anchor || !anchor.isConnected) return;
  const rect = anchor.getBoundingClientRect();
  if (!rect.width) return;
  const n = landStacks.get(playerId) || 0;
  landStacks.set(playerId, n + 1);
  const el = h('div', `land-num c-${colorCls} t${tier}`, text);
  el.style.left = `${rect.left + rect.width / 2}px`;
  el.style.top = `${rect.top + rect.height / 2 - n * 28}px`;
  $('#fx-layer').append(el);
  const done = () => { el.remove(); landStacks.set(playerId, Math.max(0, (landStacks.get(playerId) || 1) - 1)); };
  if (staticMode()) { el.classList.add('static'); setTimeout(done, 900); return; }
  el.animate([
    { transform: 'translate(-50%,-50%) scale(2.2)', opacity: 0 },
    { transform: 'translate(-50%,-50%) scale(.9)', opacity: 1, offset: 0.19 },
    { transform: 'translate(-50%,-50%) scale(1)', opacity: 1, offset: 0.26 },
    { transform: 'translate(-50%,-50%) scale(1)', opacity: 1, offset: 0.68 },
    { transform: 'translate(-50%,calc(-50% - 24px)) scale(1)', opacity: 0 },
  ], { duration: 930, easing: 'ease-out' }).onfinish = done;
}

export function floatText(playerId, text, cls = '') {
  const anchor = panelEl(app, playerId);
  if (!anchor || !anchor.isConnected) return;
  const rect = anchor.getBoundingClientRect();
  if (!rect.width) return;
  const el = h('div', `float-txt c-${cls}`, text);
  el.style.left = `${rect.left + rect.width / 2}px`;
  el.style.top = `${rect.top + 8}px`;
  $('#fx-layer').append(el);
  el.animate([{ transform: 'translate(-50%,0)', opacity: 0 }, { transform: 'translate(-50%,-6px)', opacity: 1, offset: 0.15 }, { transform: 'translate(-50%,-30px)', opacity: 0 }],
    { duration: staticMode() ? 900 : 1100, easing: 'ease-out' }).onfinish = () => el.remove();
}

function floatStage(text, cls = '') {
  const stage = $('#stage');
  if (!stage) return null;
  const el = h('div', `stage-float ${cls}`, text);
  stage.append(el);
  el.animate([{ opacity: 0, transform: 'translate(-50%,-50%) scale(.8)' }, { opacity: 1, transform: 'translate(-50%,-50%) scale(1)', offset: 0.2 }, { opacity: 1, offset: 0.7 }, { opacity: 0, transform: 'translate(-50%,-60%)' }],
    { duration: 900, easing: 'ease-out' }).onfinish = () => el.remove();
  return el;
}

/** src 요소 위치에서 dst 요소로 날아오는 연출 (dst 자체에 FLIP) */
function flyInto(src, dst, ms) {
  if (!src || !dst || noFly()) return;
  const a = src.getBoundingClientRect();
  const b = dst.getBoundingClientRect();
  if (!a.width || !b.width) return;
  const dx = a.left + a.width / 2 - (b.left + b.width / 2);
  const dy = a.top + a.height / 2 - (b.top + b.height / 2);
  dst.animate([{ translate: `${dx}px ${dy}px`, scale: '0.5', opacity: 0.4 }, { translate: '0 0', scale: '1', opacity: 1 }], { duration: ms, easing: 'cubic-bezier(.2,.8,.2,1)' });
}

/** 패널 A -> 패널 B 로 작은 칩(카드 뒷면/도시락)이 날아감 */
function flyChip(fromId, toId, text, cls, ms) {
  if (noFly()) return;
  const a = panelEl(app, fromId)?.getBoundingClientRect();
  const b = panelEl(app, toId)?.getBoundingClientRect();
  if (!a?.width || !b?.width) return;
  const el = h('div', `fly-chip ${cls}`, text);
  el.style.left = `${a.left + a.width / 2}px`;
  el.style.top = `${a.top + a.height / 2}px`;
  $('#fx-layer').append(el);
  el.animate([{ transform: 'translate(-50%,-50%)' }, { transform: `translate(calc(-50% + ${b.left - a.left + (b.width - a.width) / 2}px), calc(-50% + ${b.top - a.top + (b.height - a.height) / 2}px))` }],
    { duration: ms, easing: 'cubic-bezier(.3,.7,.3,1)' }).onfinish = () => el.remove();
}

function crossParticles(playerId, n) {
  if (staticMode()) return;
  const r = badgeEl(app, playerId)?.getBoundingClientRect();
  if (!r?.width) return;
  for (let k = 0; k < n; k++) {
    const el = h('i', 'cross');
    el.style.left = `${r.left + r.width / 2 + ((k * 37) % 40) - 20}px`;
    el.style.top = `${r.top + r.height / 2}px`;
    $('#fx-layer').append(el);
    el.animate([{ transform: 'translate(-50%,0) scale(.6)', opacity: 1 }, { transform: `translate(-50%,-${36 + (k % 3) * 10}px) scale(1)`, opacity: 0 }],
      { duration: 700, delay: k * 40, easing: 'ease-out' }).onfinish = () => el.remove();
  }
}

function confetti() {
  const layer = $('#fx-layer');
  const colors = Object.values(app.characters || {}).map((c) => c.color);
  const W = window.innerWidth;
  for (let k = 0; k < 36; k++) {
    const el = h('i', 'confetti');
    el.style.left = `${(k * 97) % W}px`;
    el.style.background = colors[k % colors.length] || '#ffd479';
    layer.append(el);
    const dur = 1600 + ((k * 53) % 600);
    el.animate([{ transform: `translateY(-20px) rotate(0deg)` }, { transform: `translateY(${window.innerHeight + 40}px) rotate(${(k % 2 ? 1 : -1) * 540}deg)` }],
      { duration: dur, delay: (k % 6) * 60, easing: 'cubic-bezier(.3,.1,.7,1)' });
  }
  setTimeout(() => layer.querySelectorAll('.confetti').forEach((el) => el.remove()), 2500);
}

function countUp(el, from, to, ms) {
  const t0 = performance.now();
  const step = (t) => {
    const k = Math.min(1, (t - t0) / Math.max(1, ms));
    el.textContent = String(Math.round(from + (to - from) * k));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** 무대 띠 (내 차례 / 막아! / 탈락 리본). 입력 지연 없음 */
export function ribbon(text, cls, ms) {
  const el = $('#stage-ribbon');
  el.textContent = text;
  el.className = `stage-ribbon ${cls}`;
  void el.offsetWidth;
  el.classList.add('sweep');
  el.style.setProperty('--rib-ms', `${ms}ms`);
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), ms + 60);
}

export { josa };
