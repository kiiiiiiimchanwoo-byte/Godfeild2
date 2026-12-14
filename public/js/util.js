/**
 * 공용 헬퍼와 기본값 테이블 (렌더링 보조만, 게임 판정 없음).
 * 서버가 /api/cards 로 주는 값이 있으면 그걸 쓰고, 없을 때만 아래 기본값을 쓴다.
 */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

/** 요소 생성. text 는 항상 textContent 로 (XSS 방지) */
export function h(tag, cls, text) {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  if (text != null) el.textContent = String(text);
  return el;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

/** 닉네임 말줄임 (기본 6자) */
export function ellip(s, n = 6) {
  const str = String(s ?? '');
  return [...str].length > n ? [...str].slice(0, n).join('') + '…' : str;
}

/** 한국어 조사: pair = '이/가' | '을/를' | '은/는' | '와/과' | '으로/로' */
export function josa(word, pair) {
  const str = String(word ?? '');
  const [a, b] = pair.split('/');
  const last = str.charCodeAt(str.length - 1);
  if (last >= 0xac00 && last <= 0xd7a3) {
    const jong = (last - 0xac00) % 28;
    if (pair === '으로/로') return str + (jong === 0 || jong === 8 ? b : a);
    return str + (jong ? a : b);
  }
  return `${str}${a}(${b})`;
}

export const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/* ───────── 기본값 (서버 /api/cards 가 없거나 구버전일 때) ───────── */

export const DEFAULT_BEAT_MS = {
  attack: 300, roll: 450, miss: 380, dodge: 420, defendStart: 0,
  clash: 620, clashPerArmor: 110, clashArmorMax: 3, reflect: 300,
  damage: 260, heal: 240, status: 260, useItem: 420, bombItem: 700, useAbility: 350,
  steal: 300, pray: 300, pass: 150, exhaustSkip: 450, death: 700, gameOver: 1600,
  redirect: 450, counter: 350, perfect: 350, snatch: 300, tickerPass: 350, tickerBoom: 600,
  loot: 350, wanted: 300, finalTwo: 900, heatUp: 800, chaosStart: 1100, hauntResult: 400,
  willDone: 450,
  turnStart: 0, draw: 0, roundStart: 0, chaosForecast: 0, chaosEnd: 0, ghostCharge: 0,
  haunt: 0, ghostPick: 0, willOpen: 0, bountyDraw: 0, siege: 0, block: 0,
};

export const DEFAULT_PHRASES = [
  'ㅋㅋㅋㅋㅋ', '아 왜 나만 때려', '두고 보자', '살려줘...', '어림없지', '동맹 구함',
  '1등부터 잡자', '나이스', '손이 미끄러졌어', '한 대만 맞아줘', '기도나 해야지', '잘 가', '빨리빨리',
];

export const DEFAULT_EVENTS = {
  blackout: { id: 'blackout', name: '정전', text: '방어구를 쓸 수 없다' },
  friday: { id: 'friday', name: '불금', text: '모든 무기 공격 +3' },
  frog: { id: 'frog', name: '청개구리의 날', text: '무기 공격력이 뒤집힌다 (13 - 공격력)' },
  lightning: { id: 'lightning', name: '벼락 주의보', text: '라운드가 끝날 때 HP 1등이 7 피해' },
  closed: { id: 'closed', name: '병원 휴진', text: '회복 불가' },
  quake: { id: 'quake', name: '지진', text: '모두 3 피해' },
};

export const DEFAULT_TIMERS = { turnMs: 45000, defenseMs: 15000, firstRoundBonusMs: 15000 };

/** 상태 메타: dot = 패널 점 한 글자, label = 내 바 칩 */
export const STATUS_META = {
  blind: { dot: '실', label: '실명', cls: 'st-blind', text: (s) => `실명: 다음 턴까지 명중률 반토막${s.turnsLeft ? ` (${s.turnsLeft}턴)` : ''}` },
  hacked: { dot: '해', label: '해킹', cls: 'st-hacked', text: (s) => `해킹: 명중률이 떨어짐${s.turnsLeft ? ` (${s.turnsLeft}턴 남음)` : ''}` },
  dot: { dot: '독', label: '독', cls: 'st-dot', text: (s) => `독: 턴마다 HP -2${s.remaining ? ` (${s.remaining}번 남음)` : ''}` },
  exhaust: { dot: '잠', label: '잠', cls: 'st-exhaust', text: () => '수면: 다음 자기 턴을 쉰다' },
  sealed: { dot: '접', label: '접착', cls: 'st-sealed', text: () => '접착: 다음 무기 공격을 못 막는다' },
  ticker: { dot: '도', label: '도시락', cls: 'st-ticker', text: (s) => `수상한 도시락: ${s.turnsLeft ?? '?'}턴 뒤 펑` },
};

export function statusCount(s) {
  if (s.type === 'ticker') return s.turnsLeft ?? null;
  if (s.type === 'dot') return s.remaining ?? null;
  return s.turnsLeft ?? null;
}

/** 공격력 내역 문구: '4x2 +과열2' (mods 는 서버가 준 값 그대로) */
export function modsText(m, chaosId) {
  if (!m) return '';
  let s = (chaosId === 'frog' ? '뒤집힌 ' : '') + String(m.base ?? m.atk ?? '');
  if ((m.count ?? 1) > 1) s += `x${m.count}`;
  if ((m.mult ?? 1) > 1) s += ` x${m.mult}${m.multBy === 'swing' ? '(풀스윙)' : m.multBy === 'sauce' ? '(핫소스)' : ''}`;
  if (m.friday) s += ` +불금${m.friday}`;
  if (m.heat) s += ` +과열${m.heat}`;
  if (m.revenge) s += ` +복수${m.revenge}`;
  if (m.capped) s += ' (최대 20)';
  return s;
}

/** 캐릭터 색/이니셜 */
export function charOf(app, charId) {
  return app.characters?.[charId] || { name: '?', mark: '?', color: '#8b7bff', passives: [] };
}

/** 플레이어 이니셜 배지 */
export function badge(app, p, cls = '') {
  const ch = charOf(app, p?.charId);
  const b = h('span', `ibadge ${cls}`.trim(), ch.mark || '?');
  b.style.setProperty('--char-color', ch.color);
  return b;
}

export function nick(app, id, n = 6) {
  const p = app.state?.players?.[id] || app.shown?.players?.[id];
  if (!p) return '???';
  return ellip(p.nickname, n);
}

/** 깊은 복사 (상태 스냅샷용, JSON 안전 데이터만) */
export const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
