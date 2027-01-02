/**
 * 첫 판 꿀팁 (F21). 상황별 한 줄 팁은 처음 1회만, 한 번에 1개, 대기 최대 2.
 * localStorage: cf_tips(본 id 배열), cf_games(끝난 판 수), cf_tips_on(기본 '1').
 */
import { $ } from './util.js';

export const TIPS = {
  turn: '무기를 누르고, 때릴 상대를 누르면 공격!',
  item: '아이템은 한 턴에 1장. 쓰고 나서 공격도 돼요',
  stack: '같은 무기는 겹쳐 낼 수 있어요. 두 장 = 두 배!',
  swing: '풀스윙: 2배로 세게, 대신 반은 빗나가요',
  defend: '방어구를 골라 [막기]. 숫자만큼 덜 아파요',
  react: '책임 전가로 남에게 떠넘길 수 있어요',
  noarmor: '방어구가 없으면 그대로 맞아요',
  pray: '무기가 없으면 [기도]로 카드 2장!',
  heat: '필드 과열! 이제 모든 무기가 더 아파요',
  chaos: '다음 라운드에 필드 규칙이 바뀌어요. 위 칩을 눌러 보세요',
  ticker: '도시락은 무기로 피해를 주면 넘어가요. 서둘러요!',
  grudge: '나를 때린 사람에게 되갚으면 +2!',
  wanted: '현상범을 때리면 카드 1장 보너스',
  'status-blind': '실명: 내 공격이 절반은 빗나가요',
  'status-hacked': '해킹: 내 공격 명중률 60%',
  'status-dot': '독: 내 턴마다 HP -2. 해독제로 풀어요',
  'status-exhaust': '수면: 다음 내 턴을 쉬어요',
  'status-sealed': '접착: 다음 공격은 못 막아요',
  dead: '탈락해도 끝이 아니에요! 유산을 남기고 유령으로 참견해요',
};

let app = null;
const waiting = [];
let current = null;
let hideTimer = null;

function seen() {
  try { return new Set(JSON.parse(localStorage.getItem('cf_tips') || '[]')); } catch { return new Set(); }
}
function markSeen(id) {
  const s = seen();
  s.add(id);
  localStorage.setItem('cf_tips', JSON.stringify([...s]));
}
export const tipsOn = () => localStorage.getItem('cf_tips_on') !== '0';
export const gamesPlayed = () => parseInt(localStorage.getItem('cf_games') || '0', 10) || 0;

export function initTips(theApp) {
  app = theApp;
  $('#tip-bubble button').addEventListener('click', () => hideTip(true));
}

export function resetTips() {
  localStorage.removeItem('cf_tips');
}

export function hasSeen(id) {
  return seen().has(id);
}

/** 팁 요청 (처음 1회) */
export function tip(id) {
  if (!tipsOn() || !TIPS[id] || seen().has(id)) return;
  if (current === id || waiting.includes(id)) return;
  if (current) {
    waiting.push(id);
    while (waiting.length > 2) waiting.shift();
    return;
  }
  show(id);
}

function blocked() {
  // 첫 판 브리핑 카드가 떠 있는 동안에도 보류 (같은 자리에 겹침)
  const brief = !$('#brief-card').classList.contains('hidden');
  return !!(brief || app?.state?.fastForward || (app?.info && app.info.until > Date.now()));
}

function show(id) {
  if (blocked()) {
    // 빨리 감기/정보 카드 중엔 보류
    waiting.unshift(id);
    while (waiting.length > 2) waiting.pop();
    setTimeout(next, 1500);
    return;
  }
  current = id;
  markSeen(id);
  const el = $('#tip-bubble');
  el.querySelector('span').textContent = TIPS[id];
  el.classList.remove('hidden');
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => hideTip(false), 6000);
}

function hideTip() {
  $('#tip-bubble').classList.add('hidden');
  current = null;
  clearTimeout(hideTimer);
  setTimeout(next, 300);
}

function next() {
  if (current || !waiting.length) return;
  const id = waiting.shift();
  if (seen().has(id) && !TIPS[id]) return;
  show(id);
}

/** 첫 판 브리핑 (비차단 5초) */
export function briefing() {
  if (gamesPlayed() > 0 || !tipsOn() || seen().has('brief')) return;
  markSeen('brief');
  const el = $('#brief-card');
  el.replaceChildren();
  const lines = ['1 무기로 때린다', '2 방어구로 막는다', '3 끝까지 살아남는다'];
  const title = document.createElement('b');
  title.textContent = '첫 판 꿀팁';
  el.append(title);
  for (const t of lines) {
    const d = document.createElement('div');
    d.textContent = t;
    el.append(d);
  }
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 5000);
}

export function countGame() {
  localStorage.setItem('cf_games', String(gamesPlayed() + 1));
}
