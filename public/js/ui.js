/**
 * 렌더링 계층 (게임 로직 없음 — SPEC 8.8 핵심 로직과 UI 분리).
 * 모든 사용자 텍스트는 textContent 로만 삽입한다 (XSS 방지).
 */

const $ = (sel) => document.querySelector(sel);

export const els = {
  screens: {
    main: () => $('#screen-main'),
    lobby: () => $('#screen-lobby'),
    battle: () => $('#screen-battle'),
  },
};

export function showScreen(name) {
  for (const key of ['main', 'lobby', 'battle']) {
    els.screens[key]().classList.toggle('hidden', key !== name);
  }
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

/* ═══════════════ 로비 ═══════════════ */

export function renderLobby(app) {
  const { room, myId, characters } = app;
  if (!room) return;
  $('#lobby-code').textContent = room.code;
  $('#lobby-count').textContent = `${room.players.length}/${room.maxPlayers}`;

  // 플레이어 목록
  const list = $('#lobby-players');
  list.replaceChildren();
  for (const p of room.players) {
    const li = document.createElement('li');
    const emoji = document.createElement('span');
    emoji.className = 'p-emoji';
    if (p.charId) { emoji.textContent = characters[p.charId].mark; emoji.style.setProperty('--char-color', characters[p.charId].color); }
    else { emoji.textContent = '?'; emoji.classList.add('none'); }
    // 닉네임 + (아래 줄) 캐릭터명: 가로 폭을 배지/버튼에 양보
    const nameWrap = document.createElement('div');
    nameWrap.className = 'p-name';
    const nameText = document.createElement('div');
    nameText.className = 'p-name-text';
    nameText.textContent = p.nickname + (p.id === myId ? ' (나)' : '');
    const charLabel = document.createElement('div');
    charLabel.className = 'p-char';
    charLabel.textContent = p.charId ? characters[p.charId].name : '선택 중…';
    nameWrap.append(nameText, charLabel);
    const badges = document.createElement('span');
    badges.className = 'p-badges';
    if (p.isBot) badges.append(makeBadge('봇', 'badge-bot'));
    if (p.id === room.hostId) badges.append(makeBadge('방장', 'badge-host'));
    if (!p.connected) badges.append(makeBadge('오프라인', 'badge-off'));
    else if (p.ready) badges.append(makeBadge('준비됨', 'badge-ready'));
    else if (p.id !== room.hostId) badges.append(makeBadge('대기', 'badge-wait'));
    li.append(emoji, nameWrap, badges);
    if (p.isBot && room.hostId === myId) {
      const kick = document.createElement('button');
      kick.className = 'p-kick';
      kick.dataset.botId = p.id;
      kick.title = '봇 빼기';
      kick.setAttribute('aria-label', `${p.nickname} 빼기`);
      kick.textContent = '×';
      li.append(kick);
    }
    list.append(li);
  }

  // 캐릭터 그리드
  const me = room.players.find((p) => p.id === myId);
  const grid = $('#char-grid');
  grid.replaceChildren();
  for (const char of Object.values(characters)) {
    const tile = document.createElement('button');
    tile.className = 'char-tile';
    tile.dataset.charId = char.id;
    const takenBy = room.players.find((p) => p.charId === char.id && p.id !== myId);
    if (takenBy && !takenBy.isBot) tile.classList.add('taken'); // 봇이 가진 캐릭터는 골라도 봇이 양보
    if (me?.charId === char.id) tile.classList.add('selected');
    const em = document.createElement('div');
    em.className = 'c-emoji';
    em.textContent = char.mark;
    em.style.setProperty('--char-color', char.color);
    const nm = document.createElement('div');
    nm.className = 'c-name';
    nm.textContent = char.name;
    const pos = document.createElement('div');
    pos.className = 'c-pos';
    pos.textContent = char.position.split(' / ')[0];
    tile.append(em, nm, pos);
    if (takenBy) {
      const t = document.createElement('div');
      t.className = 'c-taken-by';
      t.textContent = takenBy.nickname;
      tile.append(t);
    }
    grid.append(tile);
  }

  renderCharDetail(app, me?.charId || app.previewCharId);

  // 하단 버튼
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
  startBtn.textContent = room.players.length < room.minPlayers
    ? `게임 시작 (${room.players.length}/${room.minPlayers}명)`
    : '게임 시작';
}

function makeBadge(text, cls) {
  const b = document.createElement('span');
  b.className = `badge ${cls}`;
  b.textContent = text;
  return b;
}

export function renderCharDetail(app, charId) {
  const box = $('#char-detail');
  if (!charId || !app.characters[charId]) {
    box.replaceChildren();
    const p = document.createElement('p');
    p.className = 'hint';
    p.textContent = '캐릭터를 선택하면 상세 정보가 표시됩니다.';
    box.append(p);
    return;
  }
  const char = app.characters[charId];
  box.replaceChildren();
  const h = document.createElement('h4');
  h.textContent = char.name;
  const pos = document.createElement('div');
  pos.className = 'cd-pos';
  pos.textContent = char.position;
  box.append(h, pos);
  for (const pas of char.passives) {
    box.append(skillLine(passiveLabel(pas), pas.name, pas.desc, 'pas'));
  }
  const note = document.createElement('p');
  note.className = 'hint';
  note.textContent = '공격은 모든 캐릭터가 공용 덱의 무기/방어구/아이템 카드로 한다.';
  box.append(note);
}

function passiveLabel(pas) {
  if (!pas.ability) return '패시브';
  return pas.ability.free ? '패시브 · 직접 사용 (턴 안 씀)' : '패시브 · 직접 사용';
}

function skillLine(label, name, desc, cls) {
  const div = document.createElement('div');
  div.className = `cd-skill ${cls}`;
  const b = document.createElement('b');
  b.textContent = `[${label}] ${name}`;
  const span = document.createElement('span');
  span.textContent = ` — ${desc}`;
  div.append(b, span);
  return div;
}

/* ═══════════════ 게임 설명 모달 ═══════════════ */

export function renderHelp(characters, cards) {
  const wrap = $('#help-chars');
  wrap.replaceChildren();
  for (const char of Object.values(characters)) {
    const div = document.createElement('div');
    div.className = 'help-char';
    const h = document.createElement('h4');
    h.textContent = char.name;
    const pos = document.createElement('div');
    pos.className = 'hc-pos';
    pos.textContent = char.position;
    div.append(h, pos);
    for (const pas of char.passives) {
      const p = document.createElement('p');
      const b = document.createElement('b');
      b.textContent = `[${passiveLabel(pas)}] ${pas.name}`;
      p.append(b, document.createTextNode(` — ${pas.desc}`));
      div.append(p);
    }
    wrap.append(div);
  }

  const list = $('#help-cards');
  if (!list || !cards) return;
  list.replaceChildren();
  for (const [type, label] of [['weapon', '무기'], ['armor', '방어구'], ['item', '아이템']]) {
    const div = document.createElement('div');
    div.className = `help-char help-cardtype ${type}`;
    const h = document.createElement('h4');
    h.textContent = label;
    div.append(h);
    for (const c of Object.values(cards).filter((x) => x.type === type)) {
      const p = document.createElement('p');
      const b = document.createElement('b');
      b.textContent = `${c.name} ×${c.count}`;
      p.append(b, document.createTextNode(` — ${c.desc}`));
      div.append(p);
    }
    list.append(div);
  }
}

/* ═══════════════ 전투 화면 ═══════════════ */

const STATUS_META = {
  blind: { label: '실명', cls: 'blind', title: '명중률 50% (다음 턴까지)' },
  hacked: { label: '해킹', cls: 'hacked', title: '공격 명중률 60%' },
  exhaust: { label: '수면', cls: 'exhaust', title: '다음 턴을 쉰다' },
  dot: { label: '독', cls: 'dot', title: '매 턴 2 피해' },
};

export function renderBattle(app) {
  const { state, myId, characters } = app;
  if (!state) return;

  // 헤더
  const cur = state.currentPlayerId ? state.players[state.currentPlayerId] : null;
  const ti = $('#turn-indicator');
  ti.replaceChildren();
  if (state.status === 'ended') {
    ti.textContent = '게임 종료';
  } else if (cur) {
    const prefix = document.createTextNode('');
    const who = document.createElement('span');
    who.className = 'who';
    who.textContent = cur.id === myId ? '나의 턴!' : `${cur.nickname}의 턴`;
    ti.append(prefix, who);
  }
  $('#alive-count').textContent = `생존 ${state.aliveCount} · 덱 ${state.deckCount}`;

  // 상대 패널
  const opp = $('#opponents');
  opp.replaceChildren();
  for (const id of state.order) {
    if (id === myId) continue;
    opp.append(playerPanel(app, state.players[id], false));
  }

  // 내 패널
  const myPanel = $('#my-panel');
  myPanel.replaceChildren();
  const me = state.players[myId];
  if (me) {
    myPanel.className = 'my-panel' + (state.currentPlayerId === myId ? ' current' : '');
    const char = characters[me.charId];
    myPanel.style.setProperty('--char-color', char.color);
    const em = document.createElement('div');
    em.className = 'pp-emoji';
    em.textContent = me.alive ? char.mark : '×';
    const info = document.createElement('div');
    info.className = 'my-info';
    const nameRow = document.createElement('div');
    nameRow.className = 'my-name-row';
    const nm = document.createElement('span');
    nm.className = 'pp-name';
    nm.textContent = `${me.nickname} (나)`;
    const ch = document.createElement('span');
    ch.className = 'pp-char';
    ch.textContent = `${char.name} · ${char.position}`;
    nameRow.append(nm, ch);
    const hpWrap = document.createElement('div');
    hpWrap.className = 'my-hp-wrap';
    hpWrap.append(hpBar(me));
    const statuses = statusRow(me);
    const passives = document.createElement('div');
    passives.className = 'my-passives';
    for (const pas of char.passives) {
      const b = document.createElement('b');
      b.textContent = `[${pas.name}] `;
      passives.append(b, document.createTextNode(shorten(pas.desc, 60) + '  '));
    }
    info.append(nameRow, hpWrap, statuses, passives);
    myPanel.append(em, info);
  }

  renderHand(app);
  renderPending(app);
  renderLog(state.log);
  updateTargeting(app);
}

function playerPanel(app, p, isMe) {
  const { state, characters } = app;
  const char = characters[p.charId];
  const div = document.createElement('div');
  div.className = 'pp';
  div.dataset.playerId = p.id;
  div.style.setProperty('--char-color', char.color);
  if (state.currentPlayerId === p.id) div.classList.add('current');
  if (state.pending?.targetId === p.id) div.classList.add('defending');
  if (!p.alive) div.classList.add('dead');
  if (!p.connected && p.alive) div.classList.add('offline');

  const top = document.createElement('div');
  top.className = 'pp-top';
  const em = document.createElement('span');
  em.className = 'pp-emoji';
  em.textContent = char.mark;
  const nameWrap = document.createElement('div');
  nameWrap.style.minWidth = '0';
  nameWrap.style.flex = '1';
  const nm = document.createElement('div');
  nm.className = 'pp-name';
  nm.textContent = p.nickname;
  const ch = document.createElement('div');
  ch.className = 'pp-char';
  ch.textContent = p.isBot ? `${char.name} · 봇` : char.name;
  nameWrap.append(nm, ch);
  top.append(em, nameWrap);
  div.append(top, hpBar(p), statusRow(p));

  if (!p.alive) {
    const skull = document.createElement('div');
    skull.className = 'pp-skull';
    skull.textContent = '탈락';
    div.append(skull);
  }
  return div;
}

function hpBar(p) {
  const bar = document.createElement('div');
  bar.className = 'hpbar';
  const fill = document.createElement('div');
  fill.className = 'hpbar-fill' + (p.hp <= p.maxHp * 0.3 ? ' low' : '');
  fill.style.width = `${(p.hp / p.maxHp) * 100}%`;
  const num = document.createElement('div');
  num.className = 'hpbar-num';
  num.textContent = `${p.hp}/${p.maxHp}`;
  bar.append(fill, num);
  return bar;
}

function statusRow(p) {
  const row = document.createElement('div');
  row.className = 'pp-statuses';
  if (p.alive) {
    const hc = document.createElement('span');
    hc.className = 'status-icon hand-count';
    hc.textContent = `패 ${p.handCount}`;
    hc.title = '손패 장수';
    row.append(hc);
  }
  for (const st of p.statuses) {
    const meta = STATUS_META[st.type];
    if (!meta) continue;
    const icon = document.createElement('span');
    icon.className = `status-icon ${meta.cls}`;
    const turns = st.turnsLeft ?? st.remaining;
    icon.textContent = meta.label + (turns ? ` ${turns}` : '');
    icon.title = meta.title;
    row.append(icon);
  }
  if (p.charId === 'JIPPER' && p.alive) {
    const icon = document.createElement('span');
    icon.className = 'status-icon passive-chip';
    icon.textContent = '이펙트 지옥';
    icon.title = '패시브: 무기 공격을 받을 때 30% 확률로 공격자를 실명 (다음 턴까지 명중률 50%)';
    row.append(icon);
  }
  if (p.charId === 'GAMJA' && !p.vantaUsed && p.alive) {
    const icon = document.createElement('span');
    icon.className = 'status-icon passive-chip';
    icon.textContent = '반타블랙';
    icon.title = '게임당 1회, 무기 공격을 받을 때 50% 확률로 회피';
    row.append(icon);
  }
  return row;
}

/* ─────────── 카드 핸드 ─────────── */

const TYPE_LABEL = { weapon: '무기', armor: '방어구', item: '아이템' };
const TYPE_COLOR = { weapon: '#ff7a7a', armor: '#5cc8ff', item: '#ffd479' };

function cardStat(def) {
  if (def.type === 'weapon') return `공격 ${def.atk}`;
  if (def.type === 'armor') return def.evade ? '완전 회피' : `방어 ${def.def}`;
  if (def.effect === 'heal') return `회복 ${def.amount}`;
  if (def.effect === 'draw') return `드로우 ${def.amount}`;
  if (def.effect === 'bomb') return `전체 ${def.amount}`;
  return def.needsTarget ? '대상 지정' : '즉시';
}

export function renderHand(app) {
  const { state, myId, characters, targeting, acting, cards: CARD_DEFS } = app;
  const hand = $('#hand');
  hand.replaceChildren();
  const me = state?.players[myId];
  if (!me || !CARD_DEFS) return;
  const char = characters[me.charId];
  const defending = state.status === 'active' && state.pending?.targetId === myId && me.alive && !acting;
  const isMyTurn = state.status === 'active' && !state.pending && state.currentPlayerId === myId && me.alive && !acting;
  const enemies = state.order.map((id) => state.players[id]).filter((p) => p.id !== myId && p.alive);

  const cards = [];

  // 기도
  cards.push({
    kind: 'pray', type: '행동', name: '기도', desc: '카드 2장을 받고 턴을 끝낸다.', stat: '드로우 2',
    enabled: isMyTurn, cls: 'action', color: 'var(--primary2)',
  });

  // 직접 쓰는 패시브
  const abPas = char.passives.find((x) => x.ability);
  if (abPas) {
    const ab = abPas.ability;
    let enabled = isMyTurn;
    if (ab.key === 'hack') enabled = enabled && !me.hackUsedTurn && enemies.some((e) => e.id !== me.lastHackTargetId);
    if (ab.key === 'song') enabled = enabled && me.hp < me.maxHp;
    cards.push({
      kind: 'ability', type: ab.free ? '패시브 · 턴 안 씀' : '패시브 · 직접 사용', name: abPas.name, desc: abPas.desc,
      stat: ab.effectText, enabled, needsTarget: ab.needsTarget, cls: 'ability' + (ab.free ? ' free' : ''), color: char.color,
    });
  }

  // 손패
  for (const c of state.hand || []) {
    const def = CARD_DEFS[c.id];
    if (!def) continue;
    let enabled = false;
    if (defending) {
      enabled = def.type === 'armor' && !(state.pending.pierce);
    } else if (isMyTurn) {
      if (def.type === 'weapon') enabled = enemies.length > 0;
      else if (def.type === 'item') {
        enabled = true;
        if (def.effect === 'heal') enabled = me.hp < me.maxHp;
        if (def.effect === 'steal') enabled = enemies.some((e) => e.handCount > 0);
        if (def.needsTarget) enabled = enabled && enemies.length > 0;
      }
    }
    const picked = defending && app.defenseSel.includes(c.uid);
    const aiming = targeting?.cardId === c.uid;
    cards.push({
      kind: def.type, uid: c.uid, type: TYPE_LABEL[def.type], name: def.name, desc: def.desc,
      stat: cardStat(def), power: def.type === 'weapon' ? def.atk : def.type === 'armor' && !def.evade ? def.def : null,
      enabled, cls: `deck ${def.type}` + (picked || aiming ? ' selected' : ''), color: TYPE_COLOR[def.type],
    });
  }

  // 자동 패시브 (안내용)
  for (const pas of char.passives.filter((x) => x.auto)) {
    const spent = me.charId === 'GAMJA' && pas.name === '반타블랙' && me.vantaUsed;
    cards.push({
      kind: 'passive', type: '패시브 · 자동 발동', name: pas.name, desc: pas.desc,
      stat: `${pas.effectText} · ${pas.chanceText}`, enabled: false, cls: 'passive' + (spent ? ' used' : ''),
      stamp: '사용 완료', color: 'var(--hp)',
    });
  }

  for (const c of cards) {
    const btn = document.createElement('button');
    btn.className = `card ${c.cls}`.trim();
    btn.dataset.kind = c.kind;
    if (c.uid) btn.dataset.uid = c.uid;
    if (c.needsTarget) btn.dataset.needsTarget = '1';
    btn.title = c.desc;
    btn.disabled = !c.enabled;
    if (c.stamp) btn.dataset.stamp = c.stamp;
    if (c.kind === 'ability' && targeting?.kind === 'ability') btn.classList.add('selected');
    btn.style.setProperty('--card-color', c.color);
    const type = document.createElement('div');
    type.className = 'card-type';
    type.textContent = c.type;
    const name = document.createElement('div');
    name.className = 'card-name';
    name.textContent = c.name;
    const desc = document.createElement('div');
    desc.className = 'card-desc';
    desc.textContent = c.desc;
    const stats = document.createElement('div');
    stats.className = 'card-stats';
    const s1 = document.createElement('span');
    s1.className = 'card-stat';
    s1.textContent = c.stat;
    stats.append(s1);
    btn.append(type, name, desc, stats);
    if (c.power != null) {
      const pw = document.createElement('div');
      pw.className = 'card-power';
      pw.textContent = c.power;
      btn.append(pw);
    }
    hand.append(btn);
  }
}

/** 방어 대기 바: 내가 공격받으면 방어 선택, 아니면 진행 상황 표시 */
export function renderPending(app) {
  const { state, myId, cards: CARD_DEFS } = app;
  const bar = $('#defense-bar');
  const pend = state?.status === 'active' ? state.pending : null;
  bar.classList.toggle('hidden', !pend);
  if (!pend) return;
  const attacker = state.players[pend.attackerId];
  const target = state.players[pend.targetId];
  const weapon = CARD_DEFS[pend.card];
  const mine = pend.targetId === myId;
  bar.classList.toggle('mine', mine);
  const text = $('#defense-text');
  const btns = $('#defense-btns');
  btns.classList.toggle('hidden', !mine);
  if (!mine) {
    text.textContent = `${attacker.nickname} → ${target.nickname} [${weapon.name}] 공격 ${pend.atk} · ${target.nickname}이(가) 방어구를 고르는 중`;
    return;
  }
  const picked = app.defenseSel.map((u) => CARD_DEFS[(state.hand.find((c) => c.uid === u) || {}).id]).filter(Boolean);
  const evade = picked.some((d) => d.evade);
  const defSum = picked.reduce((s, d) => s + (d.def || 0), 0);
  const dmg = evade ? 0 : Math.max(0, pend.atk - defSum);
  text.textContent = `${attacker.nickname}의 [${weapon.name}] 공격 ${pend.atk}! 막을 방어구를 고르세요` +
    (picked.length ? ` — 방어 ${evade ? '완전 회피' : defSum}, 받을 피해 ${dmg}` : '');
  $('#btn-defend').disabled = picked.length === 0 || !!app.acting;
  $('#btn-take-hit').disabled = !!app.acting;
}

export function updateTargeting(app) {
  const { state, myId, targeting } = app;
  $('#targeting-banner').classList.toggle('hidden', !targeting);
  const me = state?.players[myId];
  const def = targeting?.cardId ? app.cards[(state.hand || []).find((c) => c.uid === targeting.cardId)?.id] : null;
  const panels = document.querySelectorAll('#opponents .pp');
  for (const panel of panels) {
    const p = state?.players[panel.dataset.playerId];
    let targetable = !!(targeting && p && p.alive);
    if (targetable && targeting.kind === 'ability' && me?.charId === 'SETER' && p.id === me.lastHackTargetId) {
      targetable = false; // 같은 대상 연속 해킹 불가
    }
    if (targetable && def?.effect === 'steal' && p.handCount === 0) targetable = false;
    panel.classList.toggle('targetable', targetable);
  }
}

/* ─────────── 전투 로그 ─────────── */

export function renderLog(log) {
  const box = $('#battle-log');
  box.replaceChildren();
  for (const entry of log) {
    const line = document.createElement('div');
    line.className = 'log-line';
    if (entry.text.startsWith('—')) line.classList.add('turn');
    else if (/사망|탈락|즉사|무승부/.test(entry.text)) line.classList.add('death');
    else if (/승리|반타블랙|이펙트 지옥|실명|해킹|막아냈다|피했다|훔쳤다|폭발|필드가 무너진다/.test(entry.text)) line.classList.add('important');
    const ts = document.createElement('span');
    ts.className = 'log-ts';
    ts.textContent = formatTime(entry.ts);
    line.append(ts, document.createTextNode(entry.text));
    box.append(line);
  }
  box.scrollTop = box.scrollHeight;
}

function formatTime(ts) {
  const d = new Date(ts);
  return `[${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}]`;
}

/* ─────────── 연출 (이벤트 애니메이션) ─────────── */

export function playEvents(app, events, soundFn, shakeEnabled) {
  let delay = 0;
  for (const ev of events) {
    const step = ['damage', 'heal', 'miss', 'dodge', 'block'].includes(ev.type) ? 240 : 120;
    setTimeout(() => animateEvent(app, ev, soundFn, shakeEnabled), delay);
    delay += step;
  }
  return delay;
}

function animateEvent(app, ev, soundFn, shakeEnabled) {
  switch (ev.type) {
    case 'damage':
      floatOver(app, ev.targetId, `-${ev.amount}`, 'dmg');
      shakePanel(app, ev.targetId, shakeEnabled);
      soundFn('hit');
      break;
    case 'instakill':
      floatOver(app, ev.targetId, '즉사!', 'insta');
      shakePanel(app, ev.targetId, shakeEnabled);
      soundFn('death');
      break;
    case 'heal':
      floatOver(app, ev.targetId, `+${ev.amount}`, 'heal');
      soundFn('heal');
      break;
    case 'miss':
      floatOver(app, ev.targetId, 'MISS', 'miss');
      soundFn('miss');
      break;
    case 'dodge':
      floatOver(app, ev.targetId, '회피!', 'dodge');
      soundFn('dodge');
      break;
    case 'block':
      floatOver(app, ev.targetId, '방어!', 'dodge');
      soundFn('dodge');
      break;
    case 'attack':
      soundFn('attack');
      break;
    case 'defendStart':
      if (ev.targetId === app.myId) soundFn('myturn');
      break;
    case 'useItem':
    case 'useAbility':
      soundFn('status');
      break;
    case 'death':
      soundFn('death');
      break;
    case 'status':
      soundFn('status');
      break;
    case 'turnStart':
      if (ev.playerId === app.myId) soundFn('myturn');
      break;
    default:
      break;
  }
}

function panelOf(app, playerId) {
  if (playerId === app.myId) return document.querySelector('#my-panel');
  return document.querySelector(`#opponents .pp[data-player-id="${playerId}"]`);
}

function floatOver(app, playerId, text, cls) {
  const panel = panelOf(app, playerId);
  if (!panel) return;
  const rect = panel.getBoundingClientRect();
  const el = document.createElement('div');
  el.className = `float-num ${cls}`;
  el.textContent = text;
  el.style.left = `${rect.left + rect.width / 2 - 20 + (Math.random() * 30 - 15)}px`;
  el.style.top = `${rect.top + rect.height / 3}px`;
  document.body.append(el);
  setTimeout(() => el.remove(), 1200);
}

function shakePanel(app, playerId, enabled) {
  if (!enabled) return;
  const panel = panelOf(app, playerId);
  if (!panel) return;
  panel.classList.remove('shake');
  void panel.offsetWidth; // 애니메이션 재시작
  panel.classList.add('shake');
}

/* ─────────── 게임 오버 ─────────── */

export function showGameOver(app, soundFn) {
  const { state, myId } = app;
  const overlay = $('#gameover-overlay');
  const title = $('#gameover-title');
  const sub = $('#gameover-sub');
  title.className = 'gameover-title';
  if (state.winnerId == null) {
    title.textContent = '무승부';
    title.classList.add('draw');
    sub.textContent = '모든 플레이어가 쓰러졌습니다…';
    soundFn('lose');
  } else if (state.winnerId === myId) {
    title.textContent = '승리!';
    title.classList.add('win');
    sub.textContent = '최후의 생존자가 되었습니다!';
    soundFn('win');
  } else {
    const winner = state.players[state.winnerId];
    title.textContent = '패배';
    title.classList.add('lose');
    sub.textContent = `${winner ? winner.nickname : '???'}이(가) 최후의 생존자가 되었습니다.`;
    soundFn('lose');
  }
  overlay.classList.remove('hidden');
}

export function hideGameOver() {
  $('#gameover-overlay').classList.add('hidden');
}

/* ─────────── 턴 타이머 ─────────── */

export function renderTimer(state) {
  const el = $('#turn-timer');
  if (!state || state.status !== 'active' || !state.turnDeadline) {
    el.textContent = '—';
    el.classList.remove('urgent');
    return;
  }
  const remain = Math.max(0, Math.ceil((state.turnDeadline - Date.now()) / 1000));
  el.textContent = state.pending ? `방어 ${remain}초` : `${remain}초`;
  el.classList.toggle('urgent', remain <= 10);
}

function shorten(text, n) {
  return text.length > n ? text.slice(0, n - 1) + '…' : text;
}
