/**
 * CHAOS FIELD 클라이언트 진입점 — 화면 전환, 이벤트 와이어링, 상태 캐시.
 * 모든 전투 판정은 서버가 수행하며, 클라이언트는 요청/표시만 담당한다.
 */
import { Net } from './net.js';
import { Sound } from './sound.js';
import * as UI from './ui.js';

const net = new Net();

const app = {
  characters: null,   // /api/characters
  screen: 'main',
  myId: null,
  token: localStorage.getItem('cf_token') || null,
  room: null,         // 로비 상태
  state: null,        // 게임 상태
  targeting: null,    // {kind:'attack'|'use'|'ability', cardId?} 대상 선택 중인 행동
  cards: null,        // /api/cards — 카드 정의
  defenseSel: [],     // 방어할 때 고른 방어구 uid 목록
  acting: false,      // 행동 요청 전송 중 (중복 방지)
  previewCharId: null,
  settings: {
    sound: localStorage.getItem('cf_sound') !== '0',
    shake: localStorage.getItem('cf_shake') !== '0',
  },
};

const $ = (sel) => document.querySelector(sel);
const playSound = (name) => Sound.play(name);
Sound.enabled = app.settings.sound;

/* ═══════════════ 초기화 ═══════════════ */

async function init() {
  const [chars, cards] = await Promise.all([
    fetch('/api/characters').then((r) => r.json()),
    fetch('/api/cards').then((r) => r.json()),
  ]);
  app.characters = chars;
  app.cards = cards.cards;
  app.handMax = cards.handMax;
  UI.renderHelp(app.characters, app.cards);

  $('#nickname').value = localStorage.getItem('cf_nick') || '';
  $('#setting-sound').checked = app.settings.sound;
  $('#setting-shake').checked = app.settings.shake;

  wireMainScreen();
  wireLobby();
  wireBattle();
  wireModals();
  wireSocket();

  // 초기 접속 레이스 가드: 소켓이 핸들러 등록 전에 이미 연결됐다면
  // 'connect' 이벤트를 놓친 것이므로 즉시 세션 복구를 시도한다.
  if (net.connected) tryResume();

  // 초대 링크(?room=CODE)로 들어온 경우: 방 코드를 채우고 참가 패널을 연다
  const invited = new URLSearchParams(location.search).get('room');
  if (invited && /^[A-Za-z0-9]{4,8}$/.test(invited)) {
    $('#join-code').value = invited.toUpperCase();
    $('#start-panel').classList.remove('hidden');
    history.replaceState(null, '', location.pathname);
    UI.toast(`초대받은 방 ${invited.toUpperCase()} — 닉네임을 쓰고 [방 참가]를 누르세요`, 4000);
    if (!$('#nickname').value) $('#nickname').focus();
  }

  setInterval(() => UI.renderTimer(app.state), 500);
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

/** 친구가 접속할 기본 주소: localhost 로 열었다면 서버가 알려준 와이파이 주소를 사용 */
let serverInfo = null;
async function shareBase() {
  const local = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
  if (!local) return location.origin;
  try {
    serverInfo ??= await (await fetch('/api/server-info')).json();
  } catch { /* 무시 */ }
  return serverInfo?.lanUrls?.[0] || location.origin;
}

/** 클립보드 복사 (http 로 연 와이파이 주소에서는 clipboard API 가 막혀 있어 대체 방식 사용) */
async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* 대체 방식으로 */ }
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
    Sound.unlock();
    playSound('click');
    $('#start-panel').classList.toggle('hidden');
  });

  $('#btn-create').addEventListener('click', async () => {
    Sound.unlock();
    const nick = nickname();
    if (!nick) return;
    const res = await net.request('room:create', { nickname: nick });
    if (!res.ok) return UI.setError('#main-error', res.error.message);
    UI.setError('#main-error', '');
    saveSession(res);
    app.room = res.room;
    goLobby();
  });

  // 봇전: 방을 만들고 봇 2명을 바로 채운다 (최소 인원 3명). 로비에서 봇을 더 넣거나 뺄 수 있다.
  $('#btn-botmatch').addEventListener('click', async () => {
    Sound.unlock();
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
    Sound.unlock();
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
    UI.toast(await copyText(code) ? '방 코드가 복사되었습니다!' : `방 코드: ${code}`);
  });

  // 초대 링크: 같은 와이파이 기기에서 열 수 있는 주소 + 방 코드
  $('#btn-invite').addEventListener('click', async () => {
    playSound('click');
    const url = `${await shareBase()}/?room=${app.room?.code || ''}`;
    UI.toast(await copyText(url) ? `초대 링크 복사됨: ${url}` : `초대 링크: ${url}`, 5000);
  });

  $('#char-grid').addEventListener('click', async (e) => {
    const tile = e.target.closest('.char-tile');
    if (!tile) return;
    playSound('click');
    const charId = tile.dataset.charId;
    app.previewCharId = charId;
    if (tile.classList.contains('taken')) {
      UI.renderCharDetail(app, charId);
      return;
    }
    const res = await net.request('room:selectChar', { charId });
    if (!res.ok) UI.setError('#lobby-error', res.error.message);
    else UI.setError('#lobby-error', '');
  });

  $('#btn-add-bot').addEventListener('click', async () => {
    playSound('click');
    const res = await net.request('room:addBot', {});
    if (!res.ok) UI.setError('#lobby-error', res.error.message);
    else UI.setError('#lobby-error', '');
  });

  $('#lobby-players').addEventListener('click', async (e) => {
    const kick = e.target.closest('.p-kick');
    if (!kick) return;
    playSound('click');
    const res = await net.request('room:removeBot', { botId: kick.dataset.botId });
    if (!res.ok) UI.setError('#lobby-error', res.error.message);
  });

  $('#btn-ready').addEventListener('click', async () => {
    playSound('click');
    const me = app.room?.players.find((p) => p.id === app.myId);
    const res = await net.request('room:ready', { ready: !me?.ready });
    if (!res.ok) UI.setError('#lobby-error', res.error.message);
  });

  $('#btn-start-game').addEventListener('click', async () => {
    playSound('click');
    const res = await net.request('room:start', {});
    if (!res.ok) UI.setError('#lobby-error', res.error.message);
  });

  $('#btn-leave').addEventListener('click', async () => {
    await net.request('room:leave', {});
    clearSession();
    goMain();
  });
}

/* ═══════════════ 전투 ═══════════════ */

function wireBattle() {
  $('#hand').addEventListener('click', async (e) => {
    const el = e.target.closest('.card');
    if (!el || el.disabled) return;
    const state = app.state;
    const me = state?.players[app.myId];
    if (!me) return;
    const kind = el.dataset.kind;
    const uid = el.dataset.uid;
    playSound('click');

    // 방어 차례: 방어구 카드 고르기/빼기
    if (state.pending?.targetId === app.myId) {
      if (kind !== 'armor') return;
      app.defenseSel = app.defenseSel.includes(uid)
        ? app.defenseSel.filter((x) => x !== uid)
        : [...app.defenseSel, uid];
      UI.renderHand(app);
      UI.renderPending(app);
      return;
    }

    const def = uid ? app.cards[state.hand.find((c) => c.uid === uid)?.id] : null;
    let next = null;
    if (kind === 'weapon') next = { kind: 'attack', cardId: uid };
    else if (kind === 'item' && def?.needsTarget) next = { kind: 'use', cardId: uid };
    else if (kind === 'ability' && el.dataset.needsTarget === '1') next = { kind: 'ability' };

    if (next) {
      // 대상 선택 모드 토글
      const same = app.targeting && app.targeting.kind === next.kind && app.targeting.cardId === next.cardId;
      app.targeting = same ? null : next;
      UI.renderHand(app);
      UI.updateTargeting(app);
      return;
    }
    app.targeting = null;
    if (kind === 'item') await sendAction({ type: 'use', cardId: uid });
    else if (kind === 'ability') await sendAction({ type: 'ability' });
    else if (kind === 'pray') await sendAction({ type: 'pray' });
  });

  $('#opponents').addEventListener('click', async (e) => {
    const panel = e.target.closest('.pp.targetable');
    if (!panel || !app.targeting) return;
    const targetId = panel.dataset.playerId;
    const { kind, cardId } = app.targeting;
    app.targeting = null;
    UI.updateTargeting(app);
    await sendAction(cardId ? { type: kind, cardId, targetId } : { type: kind, targetId });
  });

  $('#btn-cancel-target').addEventListener('click', () => {
    app.targeting = null;
    UI.renderHand(app);
    UI.updateTargeting(app);
  });

  $('#btn-defend').addEventListener('click', async () => {
    playSound('click');
    const cardIds = app.defenseSel;
    app.defenseSel = [];
    await sendAction({ type: 'defend', cardIds });
  });

  $('#btn-take-hit').addEventListener('click', async () => {
    playSound('click');
    app.defenseSel = [];
    await sendAction({ type: 'defend', cardIds: [] });
  });

  $('#btn-back-lobby').addEventListener('click', () => {
    UI.hideGameOver();
    if (app.room) goLobby();
    else { clearSession(); goMain(); }
  });
}

/** 행동 요청: actionId 로 중복 전송 방지, 서버가 재검증 */
async function sendAction(action) {
  if (app.acting) return;
  app.acting = true;
  UI.renderHand(app);
  const actionId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random();
  const res = await net.request('game:action', { ...action, actionId });
  app.acting = false;
  if (!res.ok) UI.toast(res.error.message);
  // 응답보다 game:update 가 먼저 와서 '행동 중'(전부 비활성)으로 그려졌을 수 있으므로 항상 다시 그린다.
  // (해킹·에너지 드링크처럼 턴이 이어지는 행동은 다음 업데이트가 없어 손패가 잠긴 채 남는 문제 방지)
  if (app.state) {
    UI.renderHand(app);
    UI.renderPending(app);
  }
  // 성공 시 서버의 game:update 브로드캐스트가 화면을 갱신한다.
}

/* ═══════════════ 모달 / 설정 ═══════════════ */

function wireModals() {
  $('#btn-help').addEventListener('click', () => { playSound('click'); $('#modal-help').classList.remove('hidden'); });
  $('#btn-settings').addEventListener('click', () => { playSound('click'); $('#modal-settings').classList.remove('hidden'); });
  document.querySelectorAll('.modal-close').forEach((btn) => {
    btn.addEventListener('click', () => btn.closest('.overlay').classList.add('hidden'));
  });
  document.querySelectorAll('#modal-help, #modal-settings').forEach((overlay) => {
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.classList.add('hidden'); });
  });

  $('#setting-sound').addEventListener('change', (e) => {
    app.settings.sound = e.target.checked;
    Sound.enabled = e.target.checked;
    localStorage.setItem('cf_sound', e.target.checked ? '1' : '0');
  });
  $('#setting-shake').addEventListener('change', (e) => {
    app.settings.shake = e.target.checked;
    localStorage.setItem('cf_shake', e.target.checked ? '1' : '0');
  });
}

/* ═══════════════ 소켓 이벤트 ═══════════════ */

/** 저장된 토큰으로 세션 복구 (SPEC 6. 재접속 기능) */
async function tryResume() {
  if (!app.token) return;
  const res = await net.request('session:resume', { token: app.token });
  if (res.ok) {
    app.myId = res.playerId;
    app.room = res.room;
    if (res.game && res.game.status === 'active') {
      app.state = res.game;
      goBattle();
      UI.renderBattle(app);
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
    if (app.screen === 'lobby') UI.renderLobby(app);
    // 전투 중 게임 종료로 방이 로비로 돌아간 경우: 오버레이의 "로비로" 버튼으로 전환
  });

  net.on('game:update', ({ state, events }) => {
    const prev = app.state;
    app.state = state;
    if (app.screen !== 'battle' && state.status === 'active') {
      goBattle();
    }
    // 턴이 바뀌거나 방어 대기가 시작/끝나면 선택 해제
    if (prev?.currentPlayerId !== state.currentPlayerId || !!prev?.pending !== !!state.pending) {
      app.targeting = null;
      app.defenseSel = [];
    }
    // 손패에서 사라진 카드는 선택에서도 뺀다
    const uids = new Set((state.hand || []).map((c) => c.uid));
    if (app.targeting?.cardId && !uids.has(app.targeting.cardId)) app.targeting = null;
    app.defenseSel = app.defenseSel.filter((u) => uids.has(u));

    UI.renderBattle(app);
    const animMs = UI.playEvents(app, events || [], playSound, app.settings.shake);

    if (state.status === 'ended') {
      setTimeout(() => UI.showGameOver(app, playSound), Math.min(animMs + 500, 3000));
    }
  });
}

/* ═══════════════ 화면 전환 ═══════════════ */

function goMain() {
  app.screen = 'main';
  UI.showScreen('main');
}

function goLobby() {
  app.screen = 'lobby';
  UI.hideGameOver();
  app.state = null;
  app.targeting = null;
  app.defenseSel = [];
  UI.showScreen('lobby');
  UI.renderLobby(app);
}

function goBattle() {
  app.screen = 'battle';
  UI.hideGameOver();
  UI.showScreen('battle');
}

init();
