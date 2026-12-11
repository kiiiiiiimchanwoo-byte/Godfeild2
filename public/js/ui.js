/**
 * 렌더링 계층 (게임 로직 없음).
 *  - renderInput(app): app.state 기준 즉시 (랙, 프롬프트, 버튼, 대상 펄스, 유령 패널, 타이머)
 *  - renderBoard(app): app.shown 기준 (상대 줄, 내 바 HP/상태, 헤더 칩) - 비트 큐가 호출
 * 모든 사용자 텍스트는 textContent 로만 삽입한다 (XSS 방지).
 */
import { $, $$, h, ellip, josa, badge, charOf, nick, modsText, STATUS_META, statusCount, DEFAULT_EVENTS, DEFAULT_PHRASES, reducedMotion } from './util.js';
import { ctxOf, abilityInfo, targetsFor, myDecision, statusSentence, hasStatus, statusOf } from './input.js';
import { renderRack } from './rack.js';

/* ═══════════════ 공통 ═══════════════ */

export function showScreen(name) {
  for (const key of ['main', 'lobby', 'battle']) $(`#screen-${key}`).classList.toggle('hidden', key !== name);
}

export function toast(msg, ms = 2200) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add('hidden'), ms);
}

export function setError(id, msg) {
  const el = $(id);
  if (el) el.textContent = msg || '';
}

const eventsOf = (app) => app.meta?.events || DEFAULT_EVENTS;
export const phrasesOf = (app) => app.meta?.phrases?.length ? app.meta.phrases : DEFAULT_PHRASES;

/* ═══════════════ 로비 ═══════════════ */

export function renderLobby(app) {
  const { room, myId, characters } = app;
  if (!room) return;
  $('#lobby-code').textContent = room.code;
  $('#lobby-count').textContent = `${room.players.length}/${room.maxPlayers}`;
  const games = room.series?.games || 0;
  $('#lobby-series').textContent = games > 0 ? `오늘 ${games + 1}판째` : '';
  const winsOf = (id) => room.series?.wins?.find((w) => w.id === id)?.n || 0;

  const list = $('#lobby-players');
  list.replaceChildren();
  for (const p of room.players) {
    const li = h('li');
    li.dataset.playerId = p.id;
    const em = h('span', 'p-emoji');
    if (p.charId && characters[p.charId]) { em.textContent = characters[p.charId].mark; em.style.setProperty('--char-color', characters[p.charId].color); }
    else { em.textContent = '?'; em.classList.add('none'); }
    const nameWrap = h('div', 'p-name');
    nameWrap.append(h('div', 'p-name-text', p.nickname + (p.id === myId ? ' (나)' : '')),
      h('div', 'p-char', p.charId ? characters[p.charId]?.name : '고르는 중...'));
    const badges = h('span', 'p-badges');
    const w = winsOf(p.id);
    if (w > 0) badges.append(makeBadge(`${w}승`, 'badge-win'));
    if (p.isBot) badges.append(makeBadge('봇', 'badge-bot'));
    if (p.id === room.hostId) badges.append(makeBadge('방장', 'badge-host'));
    if (!p.connected) badges.append(makeBadge('오프라인', 'badge-off'));
    else if (p.ready) badges.append(makeBadge('준비됨', 'badge-ready'));
    else if (p.id !== room.hostId) badges.append(makeBadge('대기', 'badge-wait'));
    li.append(em, nameWrap, badges);
    if (p.isBot && room.hostId === myId) {
      const kick = h('button', 'p-kick', 'x');
      kick.dataset.botId = p.id;
      kick.setAttribute('aria-label', `${p.nickname} 빼기`);
      li.append(kick);
    }
    list.append(li);
  }

  renderRoomOptions(app);

  const me = room.players.find((p) => p.id === myId);
  const grid = $('#char-grid');
  grid.replaceChildren();
  for (const char of Object.values(characters)) {
    const tile = h('button', 'char-tile');
    tile.dataset.charId = char.id;
    const takenBy = room.players.find((p) => p.charId === char.id && p.id !== myId);
    if (takenBy && !takenBy.isBot) tile.classList.add('taken');
    if (me?.charId === char.id) tile.classList.add('selected');
    const em = h('div', 'c-emoji', char.mark);
    em.style.setProperty('--char-color', char.color);
    tile.append(em, h('div', 'c-name', char.name), h('div', 'c-pos', char.position.split(' / ')[0]));
    if (takenBy) tile.append(h('div', 'c-taken-by', ellip(takenBy.nickname, 5)));
    grid.append(tile);
  }
  renderCharDetail(app, me?.charId || app.previewCharId);

  const isHost = room.hostId === myId;
  const readyBtn = $('#btn-ready');
  readyBtn.textContent = me?.ready ? '준비 해제' : '준비 완료';
  readyBtn.disabled = !me?.charId || isHost;
  readyBtn.classList.toggle('hidden', isHost);
  const startBtn = $('#btn-start-game');
  startBtn.classList.toggle('hidden', !isHost);
  const everyoneSet = room.players.length >= room.minPlayers
    && room.players.every((p) => p.charId && (p.ready || p.id === room.hostId));
  startBtn.disabled = !everyoneSet;
  $('#btn-add-bot').classList.toggle('hidden', !isHost || room.players.length >= room.maxPlayers);
  startBtn.textContent = room.players.length < room.minPlayers ? `시작 (${room.players.length}/${room.minPlayers}명)` : '게임 시작';
}

function renderRoomOptions(app) {
  const { room, myId } = app;
  const box = $('#room-options');
  box.replaceChildren();
  const opts = room.options || { chaosEvents: true, ghostMeddle: true };
  const isHost = room.hostId === myId;
  box.append(h('div', 'ro-title', '방 옵션'));
  for (const [key, label, hint] of [['chaosEvents', '혼돈 이벤트', '짝수 라운드마다 필드 규칙 변경'], ['ghostMeddle', '유령 참견', '탈락자가 딱밤/떡고물로 참견']]) {
    const on = opts[key] !== false;
    const row = h(isHost ? 'button' : 'div', `ro-row${on ? ' on' : ''}`);
    row.dataset.opt = key;
    const txt = h('span', 'ro-text');
    txt.append(h('b', '', label), h('small', '', hint));
    row.append(txt, h('span', 'ro-state', isHost ? (on ? '켜짐' : '꺼짐') : `${label} ${on ? '켜짐' : '꺼짐'}`));
    if (isHost) { row.type = 'button'; row.setAttribute('aria-pressed', String(on)); row.classList.add('ro-toggle'); }
    box.append(row);
  }
}

function makeBadge(text, cls) {
  return h('span', `badge ${cls}`, text);
}

export function renderCharDetail(app, charId) {
  const box = $('#char-detail');
  box.replaceChildren();
  if (!charId || !app.characters[charId]) {
    box.append(h('p', 'hint', '캐릭터를 고르면 설명이 나와요.'));
    return;
  }
  const char = app.characters[charId];
  box.append(h('h4', '', char.name), h('div', 'cd-pos', char.position));
  for (const pas of char.passives) box.append(skillLine(passiveLabel(pas), pas.name, pas.desc, 'pas'));
  box.append(h('p', 'hint', '공격은 모두 공용 덱 카드로! 캐릭터는 패시브만 달라요.'));
}

function passiveLabel(pas) {
  if (!pas.ability) return '패시브';
  return pas.ability.free ? '패시브 · 직접 사용 (턴 안 씀)' : '패시브 · 직접 사용';
}

function skillLine(label, name, desc, cls) {
  const div = h('div', `cd-skill ${cls}`);
  div.append(h('b', '', `[${label}] ${name}`), h('span', '', ` - ${desc}`));
  return div;
}

/* ═══════════════ 도움말 ═══════════════ */

export function renderHelp(app) {
  const { characters, cards } = app;
  const evBox = $('#help-events');
  evBox.replaceChildren();
  for (const ev of Object.values(eventsOf(app))) {
    const d = h('div', 'help-char help-event');
    d.append(h('h4', '', ev.name), h('p', '', ev.text));
    evBox.append(d);
  }
  const wrap = $('#help-chars');
  wrap.replaceChildren();
  for (const char of Object.values(characters || {})) {
    const div = h('div', 'help-char');
    div.append(h('h4', '', char.name), h('div', 'hc-pos', char.position));
    for (const pas of char.passives) {
      const p = h('p');
      p.append(h('b', '', `[${passiveLabel(pas)}] ${pas.name}`), document.createTextNode(` - ${pas.desc}`));
      div.append(p);
    }
    wrap.append(div);
  }
  const list = $('#help-cards');
  list.replaceChildren();
  if (!cards) return;
  for (const [type, label] of [['weapon', '무기'], ['armor', '방어구 / 받아치기'], ['item', '아이템']]) {
    const div = h('div', `help-char help-cardtype ${type}`);
    div.append(h('h4', '', label));
    for (const c of Object.values(cards).filter((x) => x.type === type)) {
      const p = h('p');
      p.append(h('b', '', `${c.name} x${c.count}`), document.createTextNode(` - ${c.desc}`));
      div.append(p);
    }
    list.append(div);
  }
}

/* ═══════════════ 보드 (app.shown 기준) ═══════════════ */

const panelMap = new Map(); // playerId -> .pp

export function panelEl(app, id) {
  if (id === app.myId) return $('#my-panel');
  return panelMap.get(id) || null;
}

/** 배지(착지 숫자 기준점) */
export function badgeEl(app, id) {
  const p = panelEl(app, id);
  return p?.querySelector('.ibadge') || p;
}

export function resetBoard() {
  panelMap.clear();
  $('#opponents').replaceChildren();
  const mp = $('#my-panel');
  mp.replaceChildren();
  mp._built = false;
  mp._hp = null;
  $('#turn-ribbon').replaceChildren();
}

/** 사람 사이 거리: current 부터 order 를 돌며 나까지 남은 생존자 수 */
function untilMe(s, myId) {
  const order = s.order;
  const ci = order.indexOf(s.currentPlayerId);
  if (ci < 0 || s.currentPlayerId === myId) return -1;
  let n = 0;
  for (let k = 1; k < order.length; k++) {
    const id = order[(ci + k) % order.length];
    if (id === myId) return n;
    if (s.players[id]?.alive) n++;
  }
  return -1;
}

export function renderBoard(app) {
  const s = app.shown || app.state;
  if (!s) return;
  const screen = $('#screen-battle');
  screen.dataset.heat = String(Math.max(0, Math.min(5, s.heat || 0)));
  screen.classList.toggle('blackout', s.chaos?.id === 'blackout');
  screen.classList.toggle('static-fx', !!(reducedMotion() || app.settings?.shake === false));
  const me = s.players[app.myId];
  screen.classList.toggle('me-blind', !!(me?.alive && hasStatus(me, 'blind')));

  // 헤더
  $('#round-chip').textContent = `R${s.round ?? 1}`;
  const heat = $('#heat-chip');
  heat.classList.toggle('hidden', !(s.heat > 0));
  heat.textContent = (s.heatParts?.duel > 0) ? `결승 +${s.heat}` : `과열 +${s.heat || 0}`;
  const alive = $('#alive-count');
  alive.replaceChildren(document.createTextNode(`생존 ${s.aliveCount ?? 0}`), h('span', 'deck-n', ` · 덱 ${s.deckCount ?? 0}`));
  $('#ff-chip').classList.toggle('hidden', !s.fastForward);

  const ti = $('#turn-indicator');
  if (s.status === 'ended') ti.textContent = '게임 끝!';
  else if (s.currentPlayerId === app.myId) { ti.textContent = '나의 턴!'; }
  else if (s.currentPlayerId) {
    const n = untilMe(s, app.myId);
    ti.textContent = `${nick(app, s.currentPlayerId)} 차례${me?.alive && n >= 0 ? ` · 나까지 ${n}명` : ''}`;
  }

  renderTurnRibbon(app, s);
  renderChaosChip(app, s);

  // 상대 줄
  const opp = $('#opponents');
  const others = s.order.filter((id) => id !== app.myId);
  opp.style.setProperty('--opp-n', String(Math.max(1, others.length)));
  for (const id of [...panelMap.keys()]) if (!others.includes(id)) { panelMap.get(id).remove(); panelMap.delete(id); }
  others.forEach((id, i) => {
    let el = panelMap.get(id);
    if (!el) { el = buildPanel(); panelMap.set(id, el); }
    if (opp.children[i] !== el) opp.insertBefore(el, opp.children[i] || null);
    updatePanel(app, s, el, s.players[id]);
  });
  renderMyPanel(app, s);
  applyTargetable(app);
}

function renderTurnRibbon(app, s) {
  const box = $('#turn-ribbon');
  const want = s.order.length;
  while (box.children.length > want) box.lastChild.remove();
  s.order.forEach((id, i) => {
    let c = box.children[i];
    if (!c) { c = h('span', 'rb'); box.append(c); }
    const p = s.players[id];
    const ch = charOf(app, p?.charId);
    c.textContent = ch.mark || '?';
    c.style.setProperty('--char-color', ch.color);
    c.className = 'rb' + (id === s.currentPlayerId ? ' cur' : '') + (id === app.myId ? ' me' : '') + (p?.alive ? '' : ' dead');
  });
}

function renderChaosChip(app, s) {
  const chip = $('#chaos-chip');
  const evs = eventsOf(app);
  const c = s.chaos || {};
  if (c.id && evs[c.id]) {
    chip.textContent = `혼돈: ${evs[c.id].name} · ${evs[c.id].text}`;
    chip.className = `chaos-chip on ev-${c.id}`;
    chip.dataset.full = `지금 혼돈: ${evs[c.id].name} - ${evs[c.id].text}`;
  } else if (c.nextId && evs[c.nextId]) {
    chip.textContent = `다음 라운드: ${evs[c.nextId].name}`;
    chip.className = 'chaos-chip next';
    chip.dataset.full = `다음 라운드(R${c.nextRound ?? '?'}): ${evs[c.nextId].name} - ${evs[c.nextId].text}`;
  } else {
    chip.className = 'chaos-chip hidden';
  }
}

function buildPanel() {
  const el = h('div', 'pp');
  el.setAttribute('role', 'button');
  el.tabIndex = 0;
  const top = h('div', 'pp-row1');
  top.append(h('span', 'pp-name'), h('span', 'pp-tag'));
  const mid = h('div', 'pp-row2');
  const hp = h('div', 'hpbar');
  hp.append(h('div', 'hp-ghost'), h('div', 'hp-fill'), h('div', 'hp-num'));
  mid.append(h('span', 'ibadge'), hp);
  const low = h('div', 'pp-row3');
  low.append(h('span', 'pp-hand'), h('span', 'sdots'), h('span', 'marks'));
  el.append(top, mid, low, h('span', 'ticker-badge hidden'), h('span', 'pp-think'), h('div', 'pp-ko'), h('div', 'pp-extra'), h('span', 'pp-aim'));
  el.querySelector('.pp-think').append(h('i'), h('i'), h('i'));
  return el;
}

function panelClasses(app, s, p, base) {
  const cls = [base];
  if (s.currentPlayerId === p.id) cls.push('current');
  if (s.status === 'active' && s.actorId === p.id && p.alive) cls.push('actor');
  if (s.pending?.targetId === p.id) cls.push('defending');
  if (!p.alive) cls.push('dead');
  if (!p.connected && p.alive && !p.isBot) cls.push('offline');
  if (p.auto) cls.push('auto');
  if (p.alive) {
    if (hasStatus(p, 'exhaust')) cls.push('asleep');
    if (hasStatus(p, 'dot')) cls.push('poisoned');
    if (hasStatus(p, 'sealed')) cls.push('sealed');
    const t = statusOf(p, 'ticker');
    if (t) { cls.push('has-ticker'); if ((t.turnsLeft ?? 9) <= 2) cls.push('ticker-hot'); }
    if (p.wanted) cls.push('wanted');
    if (s.aliveCount === 2 && s.status === 'active') cls.push('finalist');
    if (p.hp <= p.maxHp * 0.3) cls.push('hp-low');
  }
  if (s.status === 'ended' && s.winnerId === p.id) cls.push('winner');
  return cls;
}

function updatePanel(app, s, el, p) {
  if (!p) return;
  el.dataset.playerId = p.id;
  const ch = charOf(app, p.charId);
  el.style.setProperty('--char-color', ch.color);
  const keep = ['targetable', 'shake', 'ko-anim', 'flash-red', 'scan', 'glitch', 'whiteflash', 'vanta', 'wave', 'goo', 'poked'].filter((c) => el.classList.contains(c));
  el.className = [...panelClasses(app, s, p, 'pp'), ...keep].join(' ');
  const name = el.querySelector('.pp-name');
  name.textContent = p.nickname;
  el.querySelector('.pp-tag').textContent = p.isBot ? '봇' : p.auto ? '자동' : (!p.connected ? '끊김' : '');
  const bd = el.querySelector('.ibadge');
  bd.textContent = ch.mark || '?';
  setHp(el, p);
  el.querySelector('.pp-hand').textContent = p.alive ? `패 ${p.handCount ?? 0}` : (p.place ? `${p.place}등` : '탈락');
  // 상태 점 최대 2 + 넘침
  const dots = el.querySelector('.sdots');
  dots.replaceChildren();
  const sts = p.alive ? (p.statuses || []).filter((x) => STATUS_META[x.type]) : [];
  sts.slice(0, 2).forEach((st) => {
    const meta = STATUS_META[st.type];
    const d = h('span', `sdot ${meta.cls}`, meta.dot + (st.type === 'ticker' && st.turnsLeft != null ? st.turnsLeft : ''));
    dots.append(d);
  });
  if (sts.length > 2) dots.append(h('span', 'sdot more', `+${sts.length - 2}`));
  const marks = el.querySelector('.marks');
  marks.replaceChildren();
  if (p.alive) {
    if (p.wanted) marks.append(h('span', 'mk mk-wanted', '현'));
    if (p.revengeFor) marks.append(h('span', 'mk mk-rev', '복'));
    if (p.grudgeId && p.grudgeId === app.myId) marks.append(h('span', 'mk mk-aim', '노'));
    if (p.hauntBy) marks.append(h('span', 'mk mk-haunt', '찜'));
  }
  const tk = statusOf(p, 'ticker');
  const tb = el.querySelector('.ticker-badge');
  tb.classList.toggle('hidden', !(p.alive && tk));
  tb.textContent = tk ? String(tk.turnsLeft ?? '') : '';
  const ko = el.querySelector('.pp-ko');
  ko.textContent = p.alive ? '' : '탈락';
  const extra = el.querySelector('.pp-extra');
  let extraText = '';
  if (!p.alive) {
    if ((s.wills || []).some((w) => w.fromId === p.id)) extraText = '유언장 쓰는 중...';
    else if (p.ghost?.pick) extraText = `픽: ${nick(app, p.ghost.pick, 5)}`;
  }
  extra.textContent = extraText;
  extra.classList.toggle('hidden', !extraText);
  el.setAttribute('aria-label', `${p.nickname} HP ${p.hp}/${p.maxHp}`);
}

/** HP 바: 채움 80ms 즉시, 잔상 220ms 머문 뒤 450ms 감소, 숫자 300ms 카운트 */
function setHp(el, p) {
  const fill = el.querySelector('.hp-fill');
  const ghost = el.querySelector('.hp-ghost');
  const num = el.querySelector('.hp-num');
  const maxHp = p.maxHp || 30;
  const hp = Math.max(0, p.alive ? p.hp : 0);
  const pct = `${Math.max(0, Math.min(100, (hp / maxHp) * 100))}%`;
  const prev = el._hp;
  el._hp = hp;
  fill.classList.toggle('low', hp <= maxHp * 0.3);
  if (prev == null || prev === hp) {
    fill.style.width = pct; ghost.style.width = pct;
    num.textContent = `${hp}/${maxHp}`;
    return;
  }
  if (hp < prev) {
    fill.style.transition = 'width .08s linear';
    ghost.style.transition = 'width .45s ease .22s';
    fill.style.width = pct; ghost.style.width = pct;
  } else {
    ghost.style.transition = 'none';
    ghost.style.width = pct;
    fill.style.transition = 'width .35s ease-out';
    fill.style.width = pct;
    el.classList.remove('hp-sparkle'); void el.offsetWidth; el.classList.add('hp-sparkle');
  }
  const t0 = performance.now();
  cancelAnimationFrame(el._hpRaf);
  const step = (t) => {
    const k = Math.min(1, (t - t0) / 300);
    num.textContent = `${Math.round(prev + (hp - prev) * k)}/${maxHp}`;
    if (k < 1) el._hpRaf = requestAnimationFrame(step);
  };
  el._hpRaf = requestAnimationFrame(step);
}

function renderMyPanel(app, s) {
  const el = $('#my-panel');
  const me = s.players[app.myId];
  if (!me) { el.replaceChildren(); return; }
  if (!el._built) {
    el._built = true;
    el.replaceChildren();
    const info = h('div', 'my-info');
    const r1 = h('div', 'my-r1');
    r1.append(h('span', 'pp-name'), h('span', 'my-chips'), h('span', 'pas-dots'));
    const hp = h('div', 'hpbar');
    hp.append(h('div', 'hp-ghost'), h('div', 'hp-fill'), h('div', 'hp-num'));
    info.append(r1, hp);
    el.append(h('span', 'ibadge'), info, h('span', 'ticker-badge hidden'));
  }
  const ch = charOf(app, me.charId);
  el.style.setProperty('--char-color', ch.color);
  const keep = ['shake', 'glow', 'nudge', 'flash-red', 'scan', 'whiteflash', 'wave', 'goo', 'poked', 'hp-sparkle'].filter((c) => el.classList.contains(c));
  el.className = [...panelClasses(app, s, me, 'my-panel'), ...keep].join(' ');
  el.dataset.playerId = me.id;
  el.querySelector('.ibadge').textContent = me.alive ? (ch.mark || '?') : 'X';
  el.querySelector('.pp-name').textContent = me.nickname;
  setHp(el, me);
  const chips = el.querySelector('.my-chips');
  chips.replaceChildren();
  if (me.alive && me.hp <= 5) chips.append(h('span', 'mchip danger', '빈사'));
  if (!me.alive) chips.append(h('span', 'mchip ghost', me.place ? `${me.place}등 · 유령` : '유령'));
  for (const st of me.alive ? me.statuses || [] : []) {
    const meta = STATUS_META[st.type];
    if (!meta) continue;
    const n = statusCount(st);
    chips.append(h('span', `mchip ${meta.cls}`, `${meta.label}${n != null ? ` ${n}` : ''}`));
  }
  if (me.alive && me.sauce) chips.append(h('span', 'mchip sauce', '핫소스 장전'));
  if (me.alive && me.wanted) chips.append(h('span', 'mchip wanted', '현상범'));
  if (me.auto) chips.append(h('span', 'mchip auto', '자동'));
  const pd = el.querySelector('.pas-dots');
  pd.replaceChildren();
  for (const pas of ch.passives || []) {
    const b = h('button', 'pas-dot', pas.name.slice(0, 1));
    b.type = 'button';
    b.dataset.info = 'me';
    b.setAttribute('aria-label', `패시브 ${pas.name}`);
    pd.append(b);
  }
  const tk = statusOf(me, 'ticker');
  const tb = el.querySelector('.ticker-badge');
  tb.classList.toggle('hidden', !(me.alive && tk));
  tb.textContent = tk ? String(tk.turnsLeft ?? '') : '';
}

/** 대상 펄스는 입력 상태(app.state) 기준 */
export function applyTargetable(app) {
  const ids = new Set(targetsFor(app, app.sel));
  const s = app.state;
  for (const [id, el] of panelMap) {
    const on = ids.has(id);
    el.classList.toggle('targetable', on);
    const showRev = on && app.sel?.kind === 'attack' && s?.players?.[id]?.revengeFor;
    el.classList.toggle('rev-target', !!showRev);
  }
}

/* ═══════════════ 입력 (app.state 기준) ═══════════════ */

function show(id, on) { $(id).classList.toggle('hidden', !on); }

export function renderInput(app) {
  const s = app.state;
  if (!s) return;
  const x = ctxOf(app);
  const screen = $('#screen-battle');
  screen.classList.toggle('ghost-mode', !!(x.me && !x.alive && x.active && !app.deathHold));
  screen.classList.toggle('my-turn', x.myTurn);
  screen.classList.toggle('my-defense', x.defending);

  if (x.me && !x.alive && x.active && !app.deathHold) {
    $('#hand').classList.add('hidden');
    show('#ghost-panel', true);
    renderGhostPanel(app);
  } else {
    $('#hand').classList.remove('hidden');
    show('#ghost-panel', false);
    renderRack(app);
  }
  renderAbility(app, x);
  renderPrompt(app, x);
  renderFocus(app);
  applyTargetable(app);
  renderPoke(app);
}

function renderAbility(app, x) {
  const btn = $('#btn-ability');
  const ab = x.alive ? abilityInfo(app) : null;
  if (!ab) { btn.classList.add('hidden'); return; }
  btn.classList.remove('hidden');
  btn.textContent = ab.label;
  btn.classList.toggle('ready', ab.enabled && !x.acting);
  btn.classList.toggle('off', !ab.enabled || x.acting);
  btn.classList.toggle('sel', app.sel?.kind === 'ability' || (app.sel?.kind === 'card' && app.sel.uid === 'song'));
  btn.classList.toggle('closed', x.chaosId === 'closed' && ab.key === 'song');
  btn.setAttribute('aria-disabled', String(!ab.enabled));
}

function setBtns(map) {
  for (const id of ['#btn-swing', '#btn-confirm-card', '#btn-suggest', '#btn-defend', '#btn-take-hit', '#btn-bounce', '#btn-wake', '#btn-cancel-target']) {
    const v = map[id];
    const b = $(id);
    b.classList.toggle('hidden', !v);
    if (v && typeof v === 'object') {
      if (v.text != null) b.textContent = v.text;
      b.disabled = !!v.disabled;
      b.classList.toggle('on', !!v.on);
    } else if (v) b.disabled = false;
  }
}

function weaponName(app, id) { return app.cards?.[id]?.name || id || '무기'; }

function renderPrompt(app, x) {
  const s = x.s;
  const pt = $('#prompt-text');
  const ps = $('#prompt-sub');
  const box = $('#stage-prompt');
  const sel = app.sel;
  let text = ''; let sub = ''; let cls = '';
  const btns = {};
  const flash = app.promptFlash && app.promptFlash.until > Date.now() ? app.promptFlash : null;

  if (s.status === 'ended') {
    text = '게임 끝!';
  } else if (!x.me) {
    text = '관전 중';
  } else if (x.ghost) {
    if (sel?.kind === 'haunt') {
      text = '찜할 사람을 누르세요';
      sub = '그 사람 턴 시작에 딱밤 55% / 떡고물 45%';
      btns['#btn-cancel-target'] = true;
    } else {
      text = othersText(app, s);
      sub = '유령 모드 · 아래에서 참견해요';
    }
  } else if (x.auto) {
    text = '자동 조종 중';
    sub = '봇이 대신 두고 있어요';
    btns['#btn-wake'] = true;
  } else if (x.defending) {
    const pend = x.pend;
    const atkName = `[${weaponName(app, pend.card)}${(pend.count || 1) > 1 ? ` x${pend.count}` : ''}]`;
    if (sel?.kind === 'redirect') {
      const targets = pend.redirectTargets || [];
      if (targets.length) { text = '떠넘길 사람을 누르세요'; sub = `${atkName} ${pend.atk} 그대로 넘어가요`; }
      else { text = '되돌려 보내기!'; sub = '남은 사람이 없어서 공격자에게 돌아가요'; btns['#btn-bounce'] = true; }
      btns['#btn-cancel-target'] = true;
    } else {
      text = `${nick(app, pend.attackerId)}의 ${atkName} ${pend.atk}!`;
      const picked = (sel?.kind === 'defend' ? sel.cardIds : []).map((u) => app.cards[s.hand.find((c) => c.uid === u)?.id]).filter(Boolean);
      const evade = picked.some((d) => d.evade);
      const defSum = picked.reduce((a, d) => a + (d.def || 0), 0);
      const dmg = evade ? 0 : Math.max(0, pend.atk - defSum);
      const drag = picked.some((d) => d.counter || d.id === 'drag');
      if (!picked.length) {
        sub = pend.pierce ? '관통! 막을 수 없어요' : '방어구를 골라 [막기]';
        if (pend.lethal) { sub = '못 막으면 탈락!'; cls = 'lethal'; }
      } else if (evade) {
        sub = '구르기로 피해 보자!';
      } else if (dmg === 0) {
        const perfect = x.rules.perfect && defSum === pend.atk && picked.some((d) => (d.def || 0) > 0);
        sub = perfect ? `딱 맞음! 칼방어 -> 반격 ${app.meta?.constants?.PERFECT_DMG ?? 2}` : '완전 방어';
        if (perfect) cls = 'perfect';
      } else {
        sub = drag ? `받을 피해 ${dmg} · 공격자도 ${dmg}` : `${pend.atk} - ${defSum} = ${dmg} 피해`;
        if (pend.lethal && dmg >= (x.me.hp || 0)) { sub += ' · 못 막으면 탈락!'; cls = 'lethal'; }
      }
      if (pend.lethal && !picked.length) cls = 'lethal';
      btns['#btn-suggest'] = { text: '추천', disabled: x.acting };
      btns['#btn-defend'] = { text: '막기', disabled: x.acting || !picked.length };
      btns['#btn-take-hit'] = { text: '그냥 맞기', disabled: x.acting };
    }
  } else if (x.myTurn) {
    if (sel?.kind === 'attack') {
      const first = s.hand.find((c) => c.uid === sel.cardIds[0]);
      const id = first?.id;
      const n = sel.cardIds.length;
      const a = s.me?.atk?.[id];
      const def = app.cards[id];
      const plain = a?.plain?.[n - 1] ?? (def?.atk || 0) * n;
      const swingVal = a?.swing?.[n - 1] ?? null;
      const canSwing = !!x.rules.swing && n < 3 && !x.me.sauce && swingVal != null;
      if (sel.swing && canSwing) {
        text = `풀스윙! 공격 ${swingVal} · 명중 ${a?.swingChance ?? Math.floor((a?.hitChance ?? 100) / 2)}% · 빗나가면 내가 -${app.meta?.constants?.SWING?.whiff ?? 2}`;
        sub = modsText(a?.mods?.[n - 1] && { ...a.mods[n - 1], mult: 2, multBy: 'swing' }, x.chaosId);
        cls = 'swing';
      } else {
        text = n > 1 ? `${def?.name} x${n} · 공격 ${plain} - 누구에게?` : `${def?.name} ${plain} - 누구에게?`;
        const m = modsText(a?.mods?.[n - 1], x.chaosId);
        const hit = a?.hitChance ?? 100;
        sub = [m && m !== String(plain) ? m : '', hit < 100 ? `명중 ${hit}%` : ''].filter(Boolean).join(' · ');
      }
      if (x.enemies.some((e) => e.revengeFor)) sub = [sub, '복수 대상엔 +2'].filter(Boolean).join(' · ');
      if (canSwing) btns['#btn-swing'] = { text: sel.swing ? '풀스윙 ON' : '풀스윙', on: sel.swing, disabled: x.acting };
      btns['#btn-cancel-target'] = true;
    } else if (sel?.kind === 'use' || sel?.kind === 'ability') {
      const name = sel.kind === 'ability' ? '해킹' : app.cards[s.hand.find((c) => c.uid === sel.uid)?.id]?.name;
      text = `${name} - 누구에게?`;
      btns['#btn-cancel-target'] = true;
    } else if (sel?.kind === 'card') {
      const fin = focusInfo(app, sel.uid);
      if (fin?.enabled) {
        text = fin.name;
        sub = fin.desc;
        btns['#btn-confirm-card'] = { text: sel.uid === 'pray' ? '기도하기' : sel.uid === 'song' ? '노래하기' : '쓰기', disabled: x.acting };
        btns['#btn-cancel-target'] = true;
      } else {
        text = x.itemLocked ? '아이템 끝! 이제 무기 아니면 기도' : '내 차례! 아이템 1장 쓰고, 무기로 한 방';
        sub = fin?.reason || '';
      }
    } else {
      const hasWeapon = s.hand.some((c) => app.cards[c.id]?.type === 'weapon');
      if (x.rules.itemFree) text = x.itemLocked ? '아이템 끝! 이제 무기 아니면 기도' : '내 차례! 아이템 1장 쓰고, 무기로 한 방';
      else text = '내 차례! 무기, 아이템, 기도 중 하나';
      sub = hasWeapon ? '' : '무기가 없으면 [기도]로 카드 2장!';
    }
  } else if (x.pend) {
    text = `${josa(nick(app, x.pend.attackerId), '이/가')} ${josa(nick(app, x.pend.targetId), '을/를')} 공격! ${josa(nick(app, x.pend.targetId), '이/가')} 막는 중...`;
  } else {
    text = othersText(app, s);
    if (sel?.kind === 'card') {
      const fin = focusInfo(app, sel.uid);
      if (fin) sub = `미리 보기: ${fin.name}`;
    }
  }
  if (flash) { text = flash.text; sub = flash.sub || ''; cls = flash.cls || cls; }
  if (pt.textContent !== text) pt.textContent = text;
  if (ps.textContent !== sub) ps.textContent = sub;
  box.className = `stage-prompt ${cls}`.trim();
  setBtns(btns);
}

function othersText(app, s) {
  if (!s.currentPlayerId) return '';
  const n = untilMe(s, app.myId);
  const me = s.players[app.myId];
  const base = `${nick(app, s.currentPlayerId)} 차례`;
  if (!me?.alive || n < 0) return base;
  return n === 0 ? `${base} · 다음이 나!` : `${base} · 나까지 ${n}명`;
}

/** 포커스 카드 정보 (uid | 'pray' | 'song') */
export function focusInfo(app, uid) {
  const s = app.state;
  if (!s) return null;
  if (uid === 'pray') {
    const x = ctxOf(app);
    return { name: '기도', value: '+2장', desc: '카드 2장을 받고 턴을 끝낸다.', type: 'pray', enabled: x.myTurn && !x.auto, reason: x.myTurn ? '' : '내 차례가 아니에요' };
  }
  if (uid === 'song') {
    const ab = abilityInfo(app);
    return ab ? { name: ab.name, value: ab.label, desc: ab.desc, type: 'ability', enabled: ab.enabled, reason: ab.reason } : null;
  }
  const c = (s.hand || []).find((x) => x.uid === uid);
  const def = c && app.cards[c.id];
  if (!def) return null;
  const tile = document.querySelector(`#hand .tile[data-key="${CSS.escape(uid)}"]`);
  const value = tile?.querySelector('.tv')?.textContent || '';
  const off = tile ? tile.getAttribute('aria-disabled') === 'true' : true;
  const reason = tile?.dataset.reason || '';
  return { name: def.name, value, desc: def.desc, type: def.type, enabled: !off, reason };
}

/** 무대 포커스 카드 / 정보 카드 */
export function renderFocus(app) {
  const box = $('#stage-focus');
  const now = Date.now();
  const info = app.info && app.info.until > now ? app.info : null;
  const sel = app.sel;
  let uid = null;
  if (app.focus && app.focus.until > now) uid = app.focus.uid;
  else if (sel?.kind === 'card') uid = sel.uid;
  else if (sel?.kind === 'use') uid = sel.uid;
  else if (sel?.kind === 'attack') uid = sel.cardIds[0];
  box.replaceChildren();
  if (info) {
    box.className = 'stage-focus info-card';
    buildInfoCard(app, box, info.playerId);
    return;
  }
  const fin = uid ? focusInfo(app, uid) : null;
  if (!fin) { box.className = 'stage-focus hidden'; return; }
  box.className = `stage-focus card-focus f-${fin.type}`;
  const big = h('div', 'fc-val', fin.value);
  const body = h('div', 'fc-body');
  body.append(h('div', 'fc-name', fin.name), h('div', 'fc-desc', fin.desc));
  if (!fin.enabled && fin.reason) body.append(h('div', 'fc-reason', fin.reason));
  box.append(big, body);
}

function buildInfoCard(app, box, playerId) {
  const s = app.state;
  const p = s?.players?.[playerId];
  if (!p) return;
  const ch = charOf(app, p.charId);
  const head = h('div', 'ic-head');
  head.append(badge(app, p), h('b', '', p.nickname), h('span', 'ic-char', `${ch.name} · HP ${p.hp}/${p.maxHp}`));
  box.append(head);
  for (const pas of ch.passives || []) {
    const line = h('div', 'ic-line');
    line.append(h('b', '', `[${pas.name}] `), document.createTextNode(pas.desc));
    box.append(line);
  }
  for (const st of p.statuses || []) {
    const meta = STATUS_META[st.type];
    if (meta) box.append(h('div', 'ic-line st', statusSentence(meta, st)));
  }
  const extra = [];
  if (p.wanted) extra.push('현상범: 때리면 카드 1장 보너스');
  if (p.revengeFor) extra.push('내 원한 대상: 때리면 +2');
  if (p.grudgeId) extra.push(`원한: ${nick(app, p.grudgeId)}`);
  if (p.hauntBy) extra.push(`${nick(app, p.hauntBy)}의 찜`);
  if (p.ghost?.pick) extra.push(`우승 픽: ${nick(app, p.ghost.pick)}`);
  if (!p.alive && p.killerId) extra.push(`막타: ${nick(app, p.killerId)}`);
  if (extra.length) box.append(h('div', 'ic-line ic-extra', extra.join(' · ')));
}

/* ═══════════════ 유령 패널 ═══════════════ */

export function renderGhostPanel(app) {
  const box = $('#ghost-panel');
  const x = ctxOf(app);
  const s = x.s;
  const me = x.me;
  box.replaceChildren();
  const will = x.myWill;
  if (will) {
    box.className = 'ghost-panel will';
    box.append(h('div', 'gp-title', `유언장 - 남은 손패 ${will.count}장을 누구에게?`));
    const bar = h('div', 'gp-time');
    const fill = h('i');
    bar.append(fill);
    box.append(bar);
    const left = Math.max(0, will.deadline - (Date.now() + (app.clockOffset || 0)));
    const total = app.meta?.constants?.WILL_MS || 12000;
    fill.style.width = `${(left / total) * 100}%`;
    requestAnimationFrame(() => { fill.style.transition = `width ${left}ms linear`; fill.style.width = '0%'; });
    const list = h('div', 'gp-heirs');
    const ids = s.order.filter((id) => id !== app.myId && (s.players[id]?.alive || id === me.killerId));
    for (const id of ids) {
      const p = s.players[id];
      const ok = will.eligibleIds.includes(id) && p.alive;
      const b = h('button', 'gp-heir');
      b.type = 'button';
      b.dataset.will = id;
      b.disabled = !ok || x.acting;
      b.append(badge(app, p), h('span', 'gh-name', p.nickname), h('span', 'gh-hp', id === me.killerId ? '범인' : `HP ${p.hp}`));
      list.append(b);
    }
    box.append(list);
    return;
  }
  box.className = 'ghost-panel';
  const g = me.ghost;
  const head = h('div', 'gp-head');
  head.append(h('div', 'gp-title', '유령 모드'));
  if (g && x.rules.ghost !== false && x.rules.ghost) head.append(h('span', `gp-charge${g.charge ? ' on' : ''}`, g.charge ? '혼 충전됨' : '혼 충전 중 - 내 자리 차례가 지나가면 충전'));
  box.append(head);
  if (!g) {
    box.append(h('div', 'gp-note', '관전 중이에요. 다음 판을 기다려요!'));
    return;
  }
  if (x.rules.ghost) {
    const anyTarget = s.order.some((id) => s.players[id]?.alive && !s.players[id].hauntBy);
    const b = h('button', `btn gp-haunt${app.sel?.kind === 'haunt' ? ' on' : ''}${g.charge ? ' charged' : ''}`, '참견하기 · 딱밤 55% / 떡고물 45%');
    b.id = 'btn-haunt';
    b.type = 'button';
    b.disabled = !g.charge || !anyTarget || x.acting;
    box.append(b);
  }
  const pickRow = h('div', 'gp-pick');
  if (g.pick) {
    pickRow.append(h('span', 'gp-picked', `픽: ${nick(app, g.pick, 8)} (변경 불가)`));
  } else {
    pickRow.append(h('span', 'gp-label', '우승 픽'));
    for (const id of s.order) {
      const p = s.players[id];
      if (!p?.alive) continue;
      const pb = h('button', 'gp-pickbtn');
      pb.type = 'button';
      pb.dataset.pick = id;
      pb.disabled = x.acting;
      pb.append(badge(app, p), h('span', '', ellip(p.nickname, 4)));
      pickRow.append(pb);
    }
  }
  box.append(pickRow);
}

/* ═══════════════ 재촉 / 타이머 / 도화선 ═══════════════ */

export function renderPoke(app) {
  const s = app.state;
  const btn = $('#btn-poke');
  if (!s || s.status !== 'active' || !s.actorId || s.actorId === app.myId) { btn.classList.add('hidden'); return; }
  const a = s.players[s.actorId];
  const now = Date.now() + (app.clockOffset || 0);
  const ok = a && !a.isBot && a.connected && !a.auto && s.phaseStartedAt && now - s.phaseStartedAt >= 10000;
  btn.classList.toggle('hidden', !ok);
}

export function remainingMs(app) {
  const s = app.state;
  if (!s?.turnDeadline || s.status !== 'active') return null;
  return s.turnDeadline - (Date.now() + (app.clockOffset || 0));
}

/** 새 turnDeadline 마다 도화선 1회 설정 */
export function updateFuse(app) {
  const s = app.state;
  const fuse = $('#fuse');
  const bar = fuse.firstElementChild;
  const key = s?.status === 'active' ? `${s.turnDeadline}` : 'none';
  if (fuse._key === key) return;
  fuse._key = key;
  const rem = remainingMs(app);
  if (rem == null) { bar.style.transition = 'none'; bar.style.width = '0%'; return; }
  const total = s.turnTotalMs || (s.pending ? app.meta?.timers?.defenseMs || 15000 : app.meta?.timers?.turnMs || 45000);
  bar.style.transition = 'none';
  bar.style.width = `${Math.max(0, Math.min(100, (rem / total) * 100))}%`;
  void bar.offsetWidth;
  bar.style.transition = `width ${Math.max(0, rem)}ms linear`;
  bar.style.width = '0%';
}

/** 250ms 마다: 타이머 숫자(내 결정일 때만), 도화선 색 */
export function tickTimer(app) {
  const el = $('#turn-timer');
  const rem = remainingMs(app);
  const mine = myDecision(app);
  const fuse = $('#fuse');
  fuse.classList.toggle('hot', rem != null && rem <= 10000);
  if (rem == null || !mine) {
    el.textContent = '';
    el.classList.add('hidden');
    el.classList.remove('urgent');
    return null;
  }
  el.classList.remove('hidden');
  const sec = Math.max(0, Math.ceil(rem / 1000));
  el.textContent = `${sec}초`;
  el.classList.toggle('urgent', sec <= 10);
  return sec;
}

/* ═══════════════ 기록 ═══════════════ */

export function renderLog(log) {
  const box = $('#battle-log');
  if (!log) return;
  const key = `${log.length}:${log[log.length - 1]?.ts}`;
  if (box._key === key) return;
  box._key = key;
  box.replaceChildren();
  for (const entry of log.slice(-150)) {
    const line = h('div', 'log-line');
    const t = entry.text || '';
    if (t.startsWith('—') || t.startsWith('-- ') || /^\s*[-=]{2}/.test(t)) line.classList.add('turn');
    else if (/사망|탈락|무승부/.test(t)) line.classList.add('death');
    else if (/승리|반타블랙|이펙트 지옥|실명|해킹|막아냈다|피했다|훔쳤다|폭발|무너진다|과열|혼돈|칼방어|복수|현상/.test(t)) line.classList.add('important');
    const d = new Date(entry.ts);
    line.append(h('span', 'log-ts', `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`), document.createTextNode(t));
    box.append(line);
  }
  box.scrollTop = box.scrollHeight;
}

/* ═══════════════ 말 트레이 ═══════════════ */

export function renderTalkTray(app) {
  const tray = $('#talk-tray');
  if (tray.childElementCount) return;
  const phrases = phrasesOf(app);
  for (let i = 0; i <= 11 && i < phrases.length; i++) {
    const b = h('button', 'talk-opt', phrases[i]);
    b.type = 'button';
    b.dataset.phrase = String(i);
    tray.append(b);
  }
}

/* ═══════════════ 결과 카드 ═══════════════ */

export function renderResult(app, animate = false) {
  const s = app.lastEnded || app.state;
  if (!s) return;
  const title = $('#gameover-title');
  const sub = $('#gameover-sub');
  title.className = 'gameover-title';
  if (s.winnerId == null) { title.textContent = '전원 탈락 - 무승부'; title.classList.add('draw'); }
  else if (s.winnerId === app.myId) { title.textContent = '승리!'; title.classList.add('win'); }
  else { title.textContent = `${s.players[s.winnerId]?.nickname ?? '???'} 승리!`; title.classList.add('lose'); }
  const recap = s.recap;
  sub.textContent = recap?.summary || (s.winnerId === app.myId ? '최후의 생존자!' : '다음 판엔 내가 1등');

  const box = $('#recap');
  if (!box._for || box._for !== s || animate) {
    box._for = s;
    box.replaceChildren();
    const ranking = recap?.ranking || fallbackRanking(s);
    const rows = [];
    for (const r of ranking) {
      const p = s.players[r.id];
      if (!p) continue;
      const row = h('div', `recap-row${r.id === app.myId ? ' me' : ''}${r.place === 1 ? ' first' : ''}`);
      row.dataset.playerId = r.id;
      const info = h('div', 'rr-info');
      const nameLine = h('div', 'rr-name');
      nameLine.append(h('span', 'rr-nick', p.nickname));
      if (r.title) nameLine.append(h('span', 'recap-title', r.title));
      const stats = [];
      if (r.detail) stats.push(r.detail);
      if (r.dealt != null) stats.push(`딜 ${r.dealt}`);
      if (r.blocked) stats.push(`막음 ${r.blocked}`);
      if (r.kills) stats.push(`${r.kills}킬`);
      if (r.killerId) stats.push(`막타: ${nick(app, r.killerId)}`);
      info.append(nameLine, h('div', 'rr-stats', stats.join(' · ')));
      row.append(h('span', 'rr-place', `${r.place ?? '-'}위`), badge(app, p), info);
      rows.push(row);
      box.append(row);
    }
    if (animate && !reducedMotion()) {
      // 꼴찌부터 우승자 순으로 180ms 간격 등장
      rows.slice().reverse().forEach((row, i) => {
        row.classList.add('pre');
        setTimeout(() => { row.classList.remove('pre'); row.classList.add('in'); app.sound?.('award'); }, 120 + i * 180);
      });
    }
    const hl = $('#recap-hl');
    hl.replaceChildren();
    for (const x of (recap?.highlights || []).slice(0, 3)) hl.append(h('div', `hl hl-${x.kind || 'x'}`, x.text));
    for (const pk of recap?.picks || []) {
      if (pk.correct) hl.append(h('div', 'hl hl-pick', `족집게 유령: ${nick(app, pk.ghostId)} -> ${nick(app, pk.pickId)} 적중!`));
    }
  }
  renderRematch(app);
}

function fallbackRanking(s) {
  return s.order.map((id) => s.players[id]).filter(Boolean)
    .map((p) => ({ id: p.id, place: p.id === s.winnerId ? 1 : p.place ?? null }))
    .sort((a, b) => (a.place ?? 99) - (b.place ?? 99));
}

export function renderRematch(app) {
  const room = app.room;
  const row = $('#rematch-row');
  row.replaceChildren();
  const btn = $('#btn-rematch');
  const rm = room?.rematch;
  const voted = !!rm?.votes?.includes(app.myId);
  btn.textContent = voted ? '취소' : '한 판 더';
  btn.disabled = !rm;
  if (rm && room) {
    const people = room.players.filter((p) => p.connected || p.isBot);
    let yes = 0;
    for (const p of room.players) {
      const on = p.isBot || rm.votes.includes(p.id);
      if (on && (p.connected || p.isBot)) yes++;
      const b = badge(app, p, on ? 'voted' : '');
      b.title = p.nickname;
      row.append(b);
    }
    row.append(h('span', 'rm-count', `한 판 더 ${yes}/${people.length}`));
    if (rm.startAt) {
      const left = Math.max(0, Math.ceil((rm.startAt - (Date.now() + (app.roomOffset || 0))) / 1000));
      row.append(h('span', 'rm-start', `${left}초 뒤 시작!`));
    }
  } else if (room && room.status !== 'lobby') {
    row.append(h('span', 'rm-count', '잠시만요...'));
  }
  const line = $('#series-line');
  const sr = room?.series;
  if (sr && sr.games > 0) {
    const parts = [`오늘의 전적 · ${sr.games}판`];
    for (const w of [...(sr.wins || [])].sort((a, b) => b.n - a.n)) {
      const p = room.players.find((x) => x.id === w.id);
      if (p && w.n > 0) parts.push(`${ellip(p.nickname, 6)} ${w.n}승`);
    }
    if (sr.streak && sr.streak.n >= 2) {
      const p = room.players.find((x) => x.id === sr.streak.id);
      if (p) parts.push(`${ellip(p.nickname, 6)} ${sr.streak.n}연승 중`);
    }
    line.textContent = parts.join(' · ');
  } else line.textContent = '';
}

export function showResult(app) {
  $('#gameover-overlay').classList.remove('hidden');
  renderResult(app, true);
}

export function hideGameOver() {
  $('#gameover-overlay').classList.add('hidden');
}

export function resultOpen() {
  return !$('#gameover-overlay').classList.contains('hidden');
}

export { $$ };
