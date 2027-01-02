/**
 * 한마디 말풍선 / 재촉 / 반응 칩 (F18). 고정 문구만, 자유 채팅 없음.
 */
import { $, $$, h } from './util.js';
import { phrasesOf } from './ui.js';
import { Sound, Haptic } from './sound.js';

const bubbles = new Map(); // playerId -> el

/** 화자 위치: 전투 패널 / 결과 행 / 로비 목록 (보이는 것 우선) */
function anchorFor(app, playerId) {
  const sel = CSS.escape(playerId);
  const cands = [];
  if (!$('#gameover-overlay').classList.contains('hidden')) cands.push(`.recap-row[data-player-id="${sel}"]`);
  if (app.screen === 'battle') {
    cands.push(playerId === app.myId ? '#my-panel' : `#opponents .pp[data-player-id="${sel}"]`);
  }
  if (app.screen === 'lobby') cands.push(`#lobby-players li[data-player-id="${sel}"]`);
  for (const c of cands) {
    const el = document.querySelector(c);
    if (el && el.getClientRects().length) return el;
  }
  return null;
}

export function showBubble(app, msg) {
  const isMine = msg.playerId === app.myId;
  if (!isMine && app.settings.bubble === false) return;
  const text = msg.poke ? (phrasesOf(app)[12] || '빨리빨리') : phrasesOf(app)[msg.phraseId];
  if (text == null) return;
  const anchor = anchorFor(app, msg.playerId);
  if (!anchor) return;
  bubbles.get(msg.playerId)?.remove();
  const el = h('div', `bubble${msg.poke ? ' poke' : ''}`, text);
  $('#bubble-layer').append(el);
  const r = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const left = Math.max(6 + w / 2, Math.min(window.innerWidth - 6 - w / 2, r.left + r.width / 2));
  let top = r.top - 8;
  el.style.left = `${left}px`;
  if (top - el.offsetHeight < 4) { top = r.bottom + 8 + el.offsetHeight; el.classList.add('below'); }
  el.style.top = `${top}px`;
  el.style.setProperty('--tail-x', `${Math.max(12, Math.min(w - 12, r.left + r.width / 2 - (left - w / 2)))}px`);
  bubbles.set(msg.playerId, el);
  setTimeout(() => { if (bubbles.get(msg.playerId) === el) bubbles.delete(msg.playerId); el.remove(); }, 2400);
}

/** room:said 수신 */
export function onSaid(app, msg) {
  if (msg.poke && msg.targetId === app.myId) {
    // 재촉을 받은 사람: 진동 + 소리 + 내 바 흔들림 (말풍선 끔이어도 본인 알림은 유지하지 않는다: 설정 존중)
    if (app.settings.bubble !== false) {
      Haptic.pulse([60, 40, 60]);
      Sound.play('poke');
      const me = $('#my-panel');
      me.classList.remove('poked'); void me.offsetWidth; me.classList.add('poked');
    }
  }
  showBubble(app, msg);
}

/* ───────── 반응 칩 (이벤트 직후 4초, 최대 2개) ───────── */

let chipTimer = null;

export function reactChips(app, events) {
  const me = app.myId;
  let ids = null;
  for (const ev of events) {
    if (ev.type === 'death' && ev.killerId === me && ev.targetId !== me) ids = [11];
    else if (!ids && ev.type === 'damage' && ev.by === 'weapon' && ev.targetId === me) ids = [2, 1];
    else if (!ids && ev.type === 'block' && ev.targetId === me) ids = [4];
    else if (!ids && ev.type === 'miss' && ev.fromId === me) ids = [8];
  }
  if (!ids || !app.state?.players?.[me]) return;
  const box = $('#react-chips');
  box.replaceChildren();
  const phrases = phrasesOf(app);
  for (const id of ids.slice(0, 2)) {
    const b = h('button', 'react-chip', phrases[id]);
    b.type = 'button';
    b.dataset.phrase = String(id);
    box.append(b);
  }
  box.classList.add('on');
  clearTimeout(chipTimer);
  chipTimer = setTimeout(() => { box.classList.remove('on'); box.replaceChildren(); }, 4000);
}

export function clearChips() {
  clearTimeout(chipTimer);
  const box = $('#react-chips');
  box.classList.remove('on');
  box.replaceChildren();
}

export function closeTray() {
  $('#talk-tray').classList.add('hidden');
}

export function trayOpen() {
  return !$('#talk-tray').classList.contains('hidden');
}

export { $$ };
