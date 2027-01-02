/**
 * CHAOS FIELD 클라이언트 진입점 - 상태 캐시, 소켓, 탭 흐름(입력 상태 app.sel), 설정.
 * 모든 판정은 서버. 렌더는 ui.js, 연출은 stage.js 호출만.
 */
import { Net } from './net.js';
import { Sound, Haptic, Alert } from './sound.js';
import * as UI from './ui.js';
import * as Stage from './stage.js';
import * as Social from './social.js';
import * as Tips from './tips.js';
import { resetRack } from './rack.js';
import { $, $$, clone, DEFAULT_BEAT_MS, DEFAULT_EVENTS, DEFAULT_PHRASES, DEFAULT_TIMERS } from './util.js';
import { ctxOf, cardAvail, abilityInfo, targetsFor, suggestDefense, myDecision, isReact, hasStatus } from './input.js';

const net = new Net();

const app = {
  characters: null,
  cards: null,         // 카드 정의 맵
  meta: null,          // {beatMs, constants, events, phrases, timers}
  screen: 'main',
  myId: null,
  token: localStorage.getItem('cf_token') || null,
  room: null,
  state: null,         // 최신 게임 상태 (입력 기준)
  shown: null,         // 보드에 그려진 상태 (비트 큐가 따라잡음)
  lastEnded: null,     // 결과 카드용 종료 상태
  sel: null,           // 입력 선택 (6.2.4)
  focus: null,         // 읽기 전용 포커스 {uid, until}
  info: null,          // 플레이어 정보 카드 {playerId, until}
  promptFlash: null,
  acting: false,
  clockOffset: 0,
  roomOffset: 0,
  newUids: new Set(),
  stolenUids: new Set(),
  away: [],
  awayOn: false,
  deathHold: false,
  previewCharId: null,
  countedGame: null,
  settings: {
    sound: localStorage.getItem('cf_sound') !== '0',
    shake: localStorage.getItem('cf_shake') !== '0',
    vibe: localStorage.getItem('cf_vibe') !== '0',
    bubble: localStorage.getItem('cf_bubble') !== '0',
    speed: localStorage.getItem('cf_speed') === 'fast' ? 'fast' : 'normal',
  },
  sound: (n) => Sound.play(n),
};

const play = (n) => Sound.play(n);
Sound.enabled = app.settings.sound;
Haptic.enabled = app.settings.vibe;

/* ═══════════════ 초기화 ═══════════════ */

async function init() {
  const [chars, cards] = await Promise.all([
    fetch('/api/characters').then((r) => r.json()),
    fetch('/api/cards').then((r) => r.json()),
  ]);
  app.characters = chars;
  app.cards = cards.cards;
  app.meta = {
    beatMs: { ...DEFAULT_BEAT_MS, ...(cards.beatMs || {}) },
    constants: cards.constants || {},
    events: cards.events || DEFAULT_EVENTS,
    phrases: Array.isArray(cards.phrases) && cards.phrases.length ? cards.phrases : DEFAULT_PHRASES,
    timers: { ...DEFAULT_TIMERS, ...(cards.timers || {}) },
    handMax: cards.handMax || 9,
  };
  UI.renderHelp(app);
  UI.renderTalkTray(app);

  $('#nickname').value = localStorage.getItem('cf_nick') || '';
  syncSettingsUI();

  Stage.init(app, {
    renderBoard: () => UI.renderBoard(app),
    renderInput: () => UI.renderInput(app),
    onGameOver: (state, immediate) => onGameOverShown(state, immediate),
    onBatchDone: (state, events) => onBatchDone(state, events),
    onMyTurnStart: () => myTurnTips(),
    flashPrompt: (text, sub, ms) => flashPrompt(text, sub, ms),
    toast: (m) => UI.toast(m),
    tip: (id) => Tips.tip(id),
  });
  Tips.initTips(app);

  wireMainScreen();
  wireLobby();
  wireBattle();
  wireTalk();
  wireModals();
  wireSocket();

  document.addEventListener('pointerdown', () => Sound.unlock(), { once: false, passive: true });

  if (net.connected) tryResume();

  const invited = new URLSearchParams(location.search).get('room');
  if (invited && /^[A-Za-z0-9]{4,8}$/.test(invited)) {
    $('#join-code').value = invited.toUpperCase();
    $('#start-panel').classList.remove('hidden');
    history.replaceState(null, '', location.pathname);
    UI.toast(`초대받은 방 ${invited.toUpperCase()} - 닉네임 쓰고 [방 참가]!`, 4000);
    if (!$('#nickname').value) $('#nickname').focus();
  }

  setInterval(tick, 250);
}

/* 250ms 틱: 타이머 숫자, 도화선 tick, 재촉 버튼, 만료된 포커스/정보/플래시 */
let lastSec = null;
let timeUpDone = null;
function tick() {
  if (app.screen === 'battle' && app.state) {
    const sec = UI.tickTimer(app);
    if (sec != null && myDecision(app)) {
      if (sec <= 5 && sec > 0 && sec !== lastSec) {
        play('tick');
        const me = $('#my-panel');
        me.classList.remove('nudge'); void me.offsetWidth; me.classList.add('nudge');
      }
      const key = `${app.state.turnDeadline}`;
      if (sec === 0 && timeUpDone !== key) { timeUpDone = key; play('timeUp'); }
    }
    lastSec = sec;
    UI.renderPoke(app);
    const now = Date.now();
    let dirty = false;
    if (app.focus && app.focus.until <= now) { app.focus = null; dirty = true; }
    if (app.info && app.info.until <= now) { app.info = null; dirty = true; }
    if (app.promptFlash && app.promptFlash.until <= now) { app.promptFlash = null; dirty = true; }
    if (dirty) UI.renderInput(app);
    if (app.room?.rematch?.startAt && UI.resultOpen()) UI.renderRematch(app);
  }
}

function nickname() {
  const nick = $('#nickname').value.trim();
  if (!nick) {
    UI.setError('#main-error', '닉네임을 입력하세요.');
    $('#nickname').focus();
    return null;
  }
  localStorage.setItem('cf_nick', nick);
  return nick;
}

function saveSession(res) {
  app.myId = res.playerId;
  app.token = res.token;
  localStorage.setItem('cf_token', res.token);
}

function clearSession() {
  app.myId = null;
  app.token = null;
  app.room = null;
  app.state = null;
  localStorage.removeItem('cf_token');
}

let serverInfo = null;
async function shareBase() {
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
  if (!local) return location.origin;
  try { serverInfo ??= await (await fetch('/api/server-info')).json(); } catch { /* 무시 */ }
  return serverInfo?.lanUrls?.[0] || location.origin;
}

async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 대체 방식 */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch {
    return false;
  }
}

/* ═══════════════ 메인 화면 ═══════════════ */

function wireMainScreen() {
  $('#btn-start').addEventListener('click', () => {
    play('click');
    $('#start-panel').classList.toggle('hidden');
  });

  $('#btn-create').addEventListener('click', async () => {
    const nick = nickname();
    if (!nick) return;
    const res = await net.request('room:create', { nickname: nick });
    if (!res.ok) return UI.setError('#main-error', res.error.message);
    UI.setError('#main-error', '');
    saveSession(res);
    app.room = res.room;
    goLobby();
  });

  $('#btn-botmatch').addEventListener('click', async () => {
    const nick = nickname();
    if (!nick) return;
    const res = await net.request('room:create', { nickname: nick });
    if (!res.ok) return UI.setError('#main-error', res.error.message);
    UI.setError('#main-error', '');
    saveSession(res);
    app.room = res.room;
    goLobby();
    for (let i = 0; i < 2; i++) {
      const r = await net.request('room:addBot', {});
      if (!r.ok) { UI.setError('#lobby-error', r.error.message); break; }
    }
  });

  $('#btn-join').addEventListener('click', joinRoom);
  $('#join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom(); });

  async function joinRoom() {
    const nick = nickname();
    if (!nick) return;
    const code = $('#join-code').value.trim().toUpperCase();
    if (!code) return UI.setError('#main-error', '방 코드를 입력하세요.');
    const res = await net.request('room:join', { code, nickname: nick });
    if (!res.ok) return UI.setError('#main-error', res.error.message);
    UI.setError('#main-error', '');
    saveSession(res);
    app.room = res.room;
    goLobby();
  }
}

/* ═══════════════ 로비 ═══════════════ */

function wireLobby() {
  $('#room-code-chip').addEventListener('click', async () => {
    const code = app.room?.code || '';
    UI.toast(await copyText(code) ? '방 코드 복사 완료!' : `방 코드: ${code}`);
  });

  $('#btn-invite').addEventListener('click', async () => {
    play('click');
    const url = `${await shareBase()}/?room=${app.room?.code || ''}`;
    UI.toast(await copyText(url) ? `초대 링크 복사됨: ${url}` : `초대 링크: ${url}`, 5000);
  });

  $('#char-grid').addEventListener('click', async (e) => {
    const tile = e.target.closest('.char-tile');
    if (!tile) return;
    play('click');
    const charId = tile.dataset.charId;
    app.previewCharId = charId;
    if (tile.classList.contains('taken')) { UI.renderCharDetail(app, charId); return; }
    const res = await net.request('room:selectChar', { charId });
    UI.setError('#lobby-error', res.ok ? '' : res.error.message);
  });

  $('#room-options').addEventListener('click', async (e) => {
    const row = e.target.closest('.ro-toggle');
    if (!row) return;
    play('click');
    const key = row.dataset.opt;
    const on = row.classList.contains('on');
    const res = await net.request('room:options', { [key]: !on });
    if (!res.ok) UI.setError('#lobby-error', res.error.message);
  });

  $('#btn-add-bot').addEventListener('click', async () => {
    play('click');
    const res = await net.request('room:addBot', {});
    UI.setError('#lobby-error', res.ok ? '' : res.error.message);
  });

  $('#lobby-players').addEventListener('click', async (e) => {
    const kick = e.target.closest('.p-kick');
    if (!kick) return;
    play('click');
    const res = await net.request('room:removeBot', { botId: kick.dataset.botId });
    if (!res.ok) UI.setError('#lobby-error', res.error.message);
  });

  $('#btn-ready').addEventListener('click', async () => {
    play('click');
    const me = app.room?.players.find((p) => p.id === app.myId);
    const res = await net.request('room:ready', { ready: !me?.ready });
    if (!res.ok) UI.setError('#lobby-error', res.error.message);
  });

  $('#btn-start-game').addEventListener('click', async () => {
    play('click');
    const res = await net.request('room:start', {});
    if (!res.ok) UI.setError('#lobby-error', res.error.message);
  });

  $('#btn-leave').addEventListener('click', async () => {
    await net.request('room:leave', {});
    clearSession();
    goMain();
  });
}

/* ═══════════════ 전투: 탭 흐름 ═══════════════ */

function refresh() {
  UI.renderInput(app);
}

function setSel(sel) {
  app.sel = sel;
  refresh();
}

function cardOf(uid) {
  const c = (app.state?.hand || []).find((x) => x.uid === uid);
  return c ? { c, def: app.cards[c.id] } : null;
}

function onTileTap(key) {
  if (app.acting || !app.state) return;
  closeOverlays();
  const x = ctxOf(app);
  const sel = app.sel;
  app.info = null;
  if (key === 'pray') {
    if (!x.myTurn || x.auto) { readFocus('pray'); return; }
    play('cardLift');
    if (sel?.kind === 'card' && sel.uid === 'pray') { send({ type: 'pray' }); return; }
    setSel({ kind: 'card', uid: 'pray' });
    return;
  }
  const found = cardOf(key);
  if (!found) return;
  const { c, def } = found;
  const av = cardAvail(app, c, def);

  if (x.defending) {
    if (!av.enabled) { readFocus(key); return; }
    play('cardLift');
    if (av.mode === 'redirect') {
      if (sel?.kind === 'redirect' && sel.uid === key) { setSel({ kind: 'defend', cardIds: [] }); return; }
      setSel({ kind: 'redirect', uid: key });
      if (!(x.pend.redirectTargets || []).length) UI.toast('남은 사람이 없어서 공격자에게 돌아가요');
      return;
    }
    const cur = sel?.kind === 'defend' ? sel.cardIds : [];
    const next = cur.includes(key) ? cur.filter((u) => u !== key) : [...cur, key];
    setSel({ kind: 'defend', cardIds: next });
    return;
  }

  if (!av.enabled) {
    // 미리 고르기: 차례 전에도 들어 올려 읽을 수 있다
    if (!x.myTurn && x.alive) {
      play('cardLift');
      if (sel?.kind === 'card' && sel.uid === key) setSel(null);
      else { app.focus = null; setSel({ kind: 'card', uid: key }); }
      return;
    }
    readFocus(key);
    return;
  }

  play('cardLift');
  if (av.mode === 'attack') {
    if (sel?.kind === 'attack') {
      const curId = cardOf(sel.cardIds[0])?.c.id;
      if (curId === c.id) {
        let ids = sel.cardIds.includes(key) ? sel.cardIds.filter((u) => u !== key) : [...sel.cardIds, key];
        if (!x.rules.stack) ids = ids.slice(-1);
        if (ids.length > 3) { UI.toast(app.meta?.constants?.STACK_MAX ? '겹쳐 치기는 같은 무기 3장까지!' : '겹쳐 치기는 같은 무기 3장까지!'); return; }
        if (!ids.length) { setSel(null); return; }
        const swing = sel.swing && ids.length < 3;
        setSel({ kind: 'attack', cardIds: ids, swing });
        return;
      }
    }
    setSel({ kind: 'attack', cardIds: [key], swing: false });
    if (x.rules.swing) Tips.tip('swing');
    return;
  }
  if (av.mode === 'useTarget') {
    if (sel?.kind === 'use' && sel.uid === key) { setSel(null); return; }
    setSel({ kind: 'use', uid: key });
    return;
  }
  if (av.mode === 'useNow') {
    if (sel?.kind === 'card' && sel.uid === key) { send({ type: 'use', cardId: key }); return; }
    setSel({ kind: 'card', uid: key });
  }
}

/** 쓸 수 없는 타일: 읽기 전용 포커스 (선택은 그대로) */
function readFocus(uid) {
  app.focus = { uid, until: Date.now() + 4000 };
  refresh();
}

function onAbilityTap() {
  if (app.acting) return;
  const ab = abilityInfo(app);
  if (!ab) return;
  closeOverlays();
  if (!ab.enabled) { UI.toast(ab.reason || '지금은 못 써요'); return; }
  play('cardLift');
  if (ab.key === 'hack' || ab.needsTarget) {
    setSel(app.sel?.kind === 'ability' ? null : { kind: 'ability' });
    return;
  }
  if (app.sel?.kind === 'card' && app.sel.uid === 'song') { send({ type: 'ability' }); return; }
  setSel({ kind: 'card', uid: 'song' });
}

function onPanelTap(playerId) {
  if (!app.state) return;
  const sel = app.sel;
  const targets = targetsFor(app, sel);
  if (sel && targets.includes(playerId) && !app.acting) {
    play('click');
    if (sel.kind === 'attack') {
      const n = sel.cardIds.length;
      const payload = n > 1 ? { type: 'attack', cardIds: sel.cardIds, targetId: playerId } : { type: 'attack', cardId: sel.cardIds[0], targetId: playerId };
      if (sel.swing) payload.swing = true;
      send(payload);
    } else if (sel.kind === 'use') send({ type: 'use', cardId: sel.uid, targetId: playerId });
    else if (sel.kind === 'ability') send({ type: 'ability', targetId: playerId });
    else if (sel.kind === 'redirect') send({ type: 'defend', cardIds: [sel.uid], targetId: playerId });
    else if (sel.kind === 'haunt') send({ type: 'haunt', targetId: playerId });
    return;
  }
  // 대상 지정 중이 아니면 정보 카드 (4초 또는 다음 탭까지)
  if (app.info?.playerId === playerId) app.info = null;
  else app.info = { playerId, until: Date.now() + 4000 };
  app.focus = null;
  refresh();
}

/** 행동 요청: actionId 로 중복 방지, 서버가 재검증 */
async function send(action) {
  if (app.acting) return;
  app.acting = true;
  app.newUids.clear();
  app.stolenUids.clear();
  refresh();
  const actionId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random();
  const res = await net.request('game:action', { ...action, actionId });
  app.acting = false;
  if (!res.ok) {
    UI.toast(res.error?.message || '안 돼요');
    play('rollFail');
  } else {
    play('cardPlay');
    // 성공한 행동이면 선택 해제 (턴이 이어지는 아이템/해킹도 포함)
    if (['use', 'ability', 'attack', 'pray', 'pass', 'defend', 'haunt', 'pick', 'will'].includes(action.type)) app.sel = null;
  }
  if (app.state) refresh();
}

function closeOverlays() {
  Social.closeTray();
}

function wireBattle() {
  $('#hand').addEventListener('click', (e) => {
    const el = e.target.closest('.tile');
    if (!el) return;
    onTileTap(el.dataset.key);
  });
  $('#opponents').addEventListener('click', (e) => {
    const panel = e.target.closest('.pp');
    if (panel) onPanelTap(panel.dataset.playerId);
  });
  $('#my-panel').addEventListener('click', () => {
    if (!app.state) return;
    if (app.info?.playerId === app.myId) app.info = null;
    else app.info = { playerId: app.myId, until: Date.now() + 4000 };
    refresh();
  });
  $('#btn-ability').addEventListener('click', onAbilityTap);

  $('#btn-swing').addEventListener('click', () => {
    if (app.sel?.kind !== 'attack') return;
    play('click');
    setSel({ ...app.sel, swing: !app.sel.swing });
  });
  $('#btn-confirm-card').addEventListener('click', () => {
    const sel = app.sel;
    if (sel?.kind !== 'card') return;
    if (sel.uid === 'pray') send({ type: 'pray' });
    else if (sel.uid === 'song') send({ type: 'ability' });
    else send({ type: 'use', cardId: sel.uid });
  });
  $('#btn-suggest').addEventListener('click', () => {
    const x = ctxOf(app);
    if (!x.defending) return;
    play('click');
    const ids = suggestDefense(app.state.hand, app.cards, x.pend.atk, !!x.rules.perfect);
    if (!ids.length) UI.toast('막을 방어구가 없어요');
    setSel({ kind: 'defend', cardIds: ids });
  });
  $('#btn-defend').addEventListener('click', () => {
    const ids = app.sel?.kind === 'defend' ? app.sel.cardIds : [];
    if (!ids.length) return;
    send({ type: 'defend', cardIds: ids });
  });
  $('#btn-take-hit').addEventListener('click', () => send({ type: 'defend', cardIds: [] }));
  $('#btn-bounce').addEventListener('click', () => {
    if (app.sel?.kind !== 'redirect') return;
    send({ type: 'defend', cardIds: [app.sel.uid] });
  });
  $('#btn-cancel-target').addEventListener('click', () => {
    play('click');
    const x = ctxOf(app);
    setSel(x.defending ? { kind: 'defend', cardIds: [] } : null);
  });
  $('#btn-wake').addEventListener('click', async () => {
    play('click');
    const res = await net.request('game:wake', {});
    if (!res.ok) UI.toast(res.error?.message || '잠시 후 다시');
  });
  $('#btn-poke').addEventListener('click', async () => {
    play('poke');
    const res = await net.request('room:poke', {});
    if (!res.ok) UI.toast(res.error?.message || '재촉 실패');
  });

  // 유령 패널
  $('#ghost-panel').addEventListener('click', (e) => {
    const will = e.target.closest('[data-will]');
    if (will && !will.disabled) { play('click'); send({ type: 'will', targetId: will.dataset.will }); return; }
    const pick = e.target.closest('[data-pick]');
    if (pick && !pick.disabled) { play('click'); send({ type: 'pick', targetId: pick.dataset.pick }); return; }
    const haunt = e.target.closest('#btn-haunt');
    if (haunt && !haunt.disabled) {
      play('ghost');
      setSel(app.sel?.kind === 'haunt' ? null : { kind: 'haunt' });
    }
  });

  // 헤더 칩
  $('#heat-chip').addEventListener('click', () => {
    const s = app.state;
    const next = s?.heatNextRound ? `다음 단계: ${s.heatNextRound}라운드` : '최대 과열!';
    UI.toast(`2바퀴마다 모든 무기 +1 (최대 +3), 둘 남으면 +2. ${next}`, 3500);
  });
  $('#chaos-chip').addEventListener('click', (e) => UI.toast(e.currentTarget.dataset.full || '', 3500));

  // 기록 / 메뉴 시트
  $('#stage-ticker').addEventListener('click', () => openSheet('#log-sheet'));
  $('#btn-menu').addEventListener('click', () => { play('click'); openSheet('#menu-sheet'); });
  $$('.sheet').forEach((sheet) => {
    sheet.addEventListener('click', (e) => {
      if (e.target === sheet || e.target.closest('.sheet-close')) sheet.classList.add('hidden');
    });
  });
  $('#menu-log').addEventListener('click', () => { $('#menu-sheet').classList.add('hidden'); openSheet('#log-sheet'); });
  $('#menu-settings').addEventListener('click', () => { $('#menu-sheet').classList.add('hidden'); $('#modal-settings').classList.remove('hidden'); });
  $('#menu-help').addEventListener('click', () => { $('#menu-sheet').classList.add('hidden'); $('#modal-help').classList.remove('hidden'); });
  const leave = $('#menu-leave');
  leave.addEventListener('click', async () => {
    if (!leave.dataset.armed) {
      leave.dataset.armed = '1';
      leave.textContent = '정말 나갈래요? 한 번 더!';
      setTimeout(() => { delete leave.dataset.armed; leave.textContent = '나가기 (기권)'; }, 3000);
      return;
    }
    delete leave.dataset.armed;
    leave.textContent = '나가기 (기권)';
    $('#menu-sheet').classList.add('hidden');
    await net.request('room:leave', {});
    Stage.reset();
    clearSession();
    goMain();
  });

  // 결과 카드
  $('#btn-rematch').addEventListener('click', async () => {
    play('click');
    const voted = !!app.room?.rematch?.votes?.includes(app.myId);
    const res = await net.request('room:rematch', { yes: !voted });
    if (!res.ok) UI.toast(res.error?.message || '지금은 못 해요');
  });
  $('#btn-go-talk').addEventListener('click', () => toggleTray());
  $('#btn-back-lobby').addEventListener('click', async () => {
    if (app.room?.rematch) net.request('room:rematch', { yes: false });
    UI.hideGameOver();
    if (app.room) goLobby();
    else { clearSession(); goMain(); }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && app.screen === 'battle' && app.sel) {
      const x = ctxOf(app);
      setSel(x.defending ? { kind: 'defend', cardIds: [] } : null);
    }
  });
}

function openSheet(id) {
  UI.renderLog(app.state?.log);
  $(id).classList.remove('hidden');
  if (id === '#log-sheet') { const b = $('#battle-log'); b.scrollTop = b.scrollHeight; }
}

/* ═══════════════ 말 / 재촉 ═══════════════ */

function toggleTray() {
  play('click');
  $('#talk-tray').classList.toggle('hidden');
}

function wireTalk() {
  $('#btn-talk').addEventListener('click', (e) => { e.stopPropagation(); toggleTray(); });
  $('#btn-lobby-talk').addEventListener('click', (e) => { e.stopPropagation(); toggleTray(); });
  $('#btn-go-talk').addEventListener('click', (e) => e.stopPropagation());
  const say = async (id) => {
    Social.closeTray();
    const res = await net.request('room:say', { phraseId: id });
    if (!res.ok) UI.toast(res.error?.message || '잠깐, 숨 좀 돌리고');
  };
  $('#talk-tray').addEventListener('click', (e) => {
    const b = e.target.closest('[data-phrase]');
    if (b) say(parseInt(b.dataset.phrase, 10));
  });
  $('#react-chips').addEventListener('click', (e) => {
    const b = e.target.closest('[data-phrase]');
    if (!b) return;
    Social.clearChips();
    say(parseInt(b.dataset.phrase, 10));
  });
  // 바깥 탭 시 트레이 닫힘 (랙 탭은 통과: 트레이 닫고 그대로 처리)
  document.addEventListener('pointerdown', (e) => {
    if (!Social.trayOpen()) return;
    if (e.target.closest('#talk-tray, #btn-talk, #btn-lobby-talk, #btn-go-talk')) return;
    Social.closeTray();
  }, true);
}

/* ═══════════════ 모달 / 설정 ═══════════════ */

function syncSettingsUI() {
  $('#setting-sound').checked = app.settings.sound;
  $('#setting-shake').checked = app.settings.shake;
  $('#setting-vibe').checked = app.settings.vibe;
  $('#setting-bubble').checked = app.settings.bubble;
  $('#setting-tips').checked = Tips.tipsOn();
  $$('#setting-speed .seg-btn').forEach((b) => b.classList.toggle('on', b.dataset.speed === app.settings.speed));
}

function wireModals() {
  $('#btn-help').addEventListener('click', () => { play('click'); $('#modal-help').classList.remove('hidden'); });
  $('#btn-settings').addEventListener('click', () => { play('click'); $('#modal-settings').classList.remove('hidden'); });
  $$('.modal-close').forEach((btn) => btn.addEventListener('click', () => btn.closest('.overlay').classList.add('hidden')));
  $$('#modal-help, #modal-settings').forEach((overlay) => {
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.classList.add('hidden'); });
  });
  const bind = (id, key, store, after) => {
    $(id).addEventListener('change', (e) => {
      app.settings[key] = e.target.checked;
      localStorage.setItem(store, e.target.checked ? '1' : '0');
      after?.(e.target.checked);
    });
  };
  bind('#setting-sound', 'sound', 'cf_sound', (v) => { Sound.enabled = v; });
  bind('#setting-shake', 'shake', 'cf_shake');
  bind('#setting-vibe', 'vibe', 'cf_vibe', (v) => { Haptic.enabled = v; if (v) Haptic.pulse(30); });
  bind('#setting-bubble', 'bubble', 'cf_bubble');
  $('#setting-tips').addEventListener('change', (e) => localStorage.setItem('cf_tips_on', e.target.checked ? '1' : '0'));
  $('#setting-speed').addEventListener('click', (e) => {
    const b = e.target.closest('.seg-btn');
    if (!b) return;
    app.settings.speed = b.dataset.speed === 'fast' ? 'fast' : 'normal';
    localStorage.setItem('cf_speed', app.settings.speed);
    syncSettingsUI();
  });
  $('#btn-tips-reset').addEventListener('click', () => { Tips.resetTips(); UI.toast('도움말을 다시 보여 줄게요'); });
}

/* ═══════════════ 소켓 ═══════════════ */

async function tryResume() {
  if (!app.token) return;
  const res = await net.request('session:resume', { token: app.token });
  if (res.ok) {
    app.myId = res.playerId;
    app.room = res.room;
    if (res.room?.serverNow) app.roomOffset = res.room.serverNow - Date.now();
    if (res.game && res.game.status === 'active') {
      // 재접속: 연출 없이 최신 상태로 (hold 는 pending 으로 재구성)
      startFreshGame();
      acceptState(res.game, []);
      Stage.flush();
    } else if (res.room.status === 'lobby') {
      goLobby();
    }
  } else if (res.error.code === 'EXPIRED') {
    clearSession();
    if (app.screen !== 'main') goMain();
  }
}

function wireSocket() {
  net.on('connect', () => {
    $('#reconnect-banner').classList.add('hidden');
    tryResume();
  });
  net.on('disconnect', () => {
    if (app.screen !== 'main') $('#reconnect-banner').classList.remove('hidden');
  });
  net.on('room:update', (room) => {
    app.room = room;
    if (room?.serverNow) app.roomOffset = room.serverNow - Date.now();
    if (app.screen === 'lobby') UI.renderLobby(app);
    if (UI.resultOpen()) UI.renderRematch(app);
  });
  net.on('room:said', (msg) => {
    if (!msg || typeof msg.playerId !== 'string') return;
    Social.onSaid(app, msg);
  });
  net.on('game:update', ({ state, events }) => {
    if (!state) return;
    const prev = app.state;
    const newGame = state.status === 'active' && (!prev || prev.status === 'ended' || app.screen !== 'battle'
      || (prev.turnCount ?? 0) > (state.turnCount ?? 0) || app.lastEnded);
    if (newGame) startFreshGame();
    acceptState(state, events || []);
    Stage.enqueue({ state, events: events || [] });
  });
}

/** 새 게임: 결과 카드 닫고 선택/큐 초기화 (F20 버그 수정) */
function startFreshGame() {
  UI.hideGameOver();
  Social.clearChips();
  Stage.reset();
  resetRack();
  UI.resetBoard();
  app.sel = null;
  app.focus = null;
  app.info = null;
  app.state = null;
  app.lastEnded = null;
  app.newUids.clear();
  app.stolenUids.clear();
  app.deathHold = false;
  goBattle();
  Tips.briefing();
}

/** 입력 상태 갱신 (즉시) */
function acceptState(state, events) {
  const prev = app.state;
  if (state.serverNow) app.clockOffset = state.serverNow - Date.now();

  // 새로 들어온 카드 (.new) - 직전 업데이트 대비
  if (prev?.hand && state.hand) {
    const had = new Set(prev.hand.map((c) => c.uid));
    for (const c of state.hand) if (!had.has(c.uid)) app.newUids.add(c.uid);
  }
  const uids = new Set((state.hand || []).map((c) => c.uid));
  for (const u of [...app.newUids]) if (!uids.has(u)) app.newUids.delete(u);
  // 소매치기한 카드: 내 손패에 '훔침!'
  for (const ev of events) {
    if (ev.type === 'steal' && ev.playerId === app.myId) {
      const cid = ev.cards?.[0] || ev.card;
      const fresh = (state.hand || []).find((c) => c.id === cid && !prev?.hand?.some((p) => p.uid === c.uid));
      if (fresh) app.stolenUids.add(fresh.uid);
    }
  }

  // 선택 유지 규칙 (6.2.4)
  const meBefore = prev?.players?.[app.myId];
  const turnChanged = !prev || prev.currentPlayerId !== state.currentPlayerId || prev.actorId !== state.actorId
    || prev.turnCount !== state.turnCount || JSON.stringify(prev.pending || null) !== JSON.stringify(state.pending || null);
  const sel = app.sel;
  if (sel) {
    if (turnChanged && ['attack', 'use', 'ability', 'defend', 'redirect'].includes(sel.kind)) app.sel = null;
    else if (sel.kind === 'card' && sel.uid !== 'pray' && sel.uid !== 'song' && !uids.has(sel.uid)) app.sel = null;
    else if (sel.cardIds) {
      const left = sel.cardIds.filter((u) => uids.has(u));
      app.sel = left.length || sel.kind === 'defend' ? { ...sel, cardIds: left } : null;
    } else if (sel.uid && sel.uid !== 'pray' && sel.uid !== 'song' && !uids.has(sel.uid)) app.sel = null;
    if (app.sel?.kind === 'haunt' && !state.players?.[app.myId]?.ghost?.charge) app.sel = null;
  }
  // 내가 방어자가 되면 방어 선택 모드로
  if (state.pending?.targetId === app.myId && state.players?.[app.myId]?.alive && !app.sel) app.sel = { kind: 'defend', cardIds: [] };

  // 내 탈락: 랙이 떨어지는 비트까지 유령 패널 보류
  const meNow = state.players?.[app.myId];
  if (meBefore?.alive && meNow && !meNow.alive && events.some((e) => e.type === 'death' && e.targetId === app.myId)) {
    app.deathHold = true;
    app.heldHand = prev?.hand || [];
  }

  app.state = state;
  if (state.status === 'ended') app.lastEnded = state;
  if (state.status === 'active') {
    stateTips(prev, state);
    if (!document.hidden) Alert.clear();
  }
  UI.renderInput(app);
  UI.updateFuse(app);
  UI.tickTimer(app);
  if (!$('#log-sheet').classList.contains('hidden') || window.innerWidth > 760) UI.renderLog(state.log);
}

/* 비트 묶음 끝: 반응 칩, 피격 팁 */
function onBatchDone(state, events) {
  if (state.status === 'active') Social.reactChips(app, events);
  if (events.some((e) => e.type === 'clash' && e.targetId === app.myId && e.directReason === 'noArmor' && e.dmg > 0)) Tips.tip('noarmor');
  const last = state.log?.[state.log.length - 1];
  const ticker = $('#stage-ticker');
  if (!ticker.textContent && last) Stage.setTicker(last.text);
}

/* 결과 카드: gameOver 비트(1600ms) 뒤 */
function onGameOverShown(state, immediate) {
  app.lastEnded = state;
  const key = `${state.turnCount}:${state.winnerId}:${state.order?.join(',')}`;
  if (app.countedGame !== key) { app.countedGame = key; Tips.countGame(); }
  Social.clearChips();
  UI.showResult(app);
  if (immediate) return;
}

function flashPrompt(text, sub, ms) {
  app.promptFlash = { text, sub, until: Date.now() + ms };
  refresh();
}

/* ═══════════════ 꿀팁 트리거 ═══════════════ */

function myTurnTips() {
  const s = app.state;
  if (!s) return;
  Tips.tip('turn');
  const defs = app.cards;
  const hand = s.hand || [];
  if (!Tips.hasSeen('turn')) return;
  if (hand.some((c) => defs[c.id]?.type === 'item')) Tips.tip('item');
  const counts = {};
  for (const c of hand) if (defs[c.id]?.type === 'weapon') counts[c.id] = (counts[c.id] || 0) + 1;
  if (s.rules?.stack && Object.values(counts).some((n) => n >= 2)) Tips.tip('stack');
  if (!hand.some((c) => defs[c.id]?.type === 'weapon')) Tips.tip('pray');
}

function stateTips(prev, s) {
  if (s.pending?.targetId === app.myId && prev?.pending?.targetId !== app.myId) {
    Tips.tip('defend');
    if ((s.hand || []).some((c) => isReact(app.cards[c.id]))) Tips.tip('react');
  }
  if (Object.values(s.players || {}).some((p) => p.revengeFor) && !Object.values(prev?.players || {}).some((p) => p.revengeFor)) Tips.tip('grudge');
  const me = s.players?.[app.myId];
  if (me && hasStatus(me, 'ticker') && !hasStatus(prev?.players?.[app.myId], 'ticker')) Tips.tip('ticker');
}

/* ═══════════════ 화면 전환 ═══════════════ */

function goMain() {
  app.screen = 'main';
  UI.showScreen('main');
}

function goLobby() {
  app.screen = 'lobby';
  UI.hideGameOver();
  Stage.reset();
  resetRack();
  UI.resetBoard();
  app.state = null;
  app.sel = null;
  UI.showScreen('lobby');
  UI.renderLobby(app);
}

function goBattle() {
  if (app.screen === 'battle') return;
  app.screen = 'battle';
  UI.showScreen('battle');
}

export { app, clone };

init();
