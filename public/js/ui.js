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
  box.append(skillLine('기본 공격', char.basic.name, char.basic.desc, ''));
  for (const pas of char.passives) {
    box.append(skillLine('패시브', pas.name, pas.desc, 'pas'));
  }
  if (char.ultimate) {
    box.append(skillLine('궁극기', char.ultimate.name, char.ultimate.desc, 'ult'));
  } else {
    box.append(skillLine('궁극기', '미정', '향후 별도 설계 예정.', 'ult'));
  }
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

export function renderHelp(characters) {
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
    const add = (label, name, desc) => {
      const p = document.createElement('p');
      const b = document.createElement('b');
      b.textContent = `[${label}] ${name}`;
      p.append(b, document.createTextNode(` — ${desc}`));
      div.append(p);
    };
    add('기본 공격', char.basic.name, char.basic.desc);
    for (const pas of char.passives) add('패시브', pas.name, pas.desc);
    if (char.ultimate) add('궁극기', char.ultimate.name, char.ultimate.desc);
    else add('궁극기', '미정', '향후 별도 설계 예정.');
    wrap.append(div);
  }
}

/* ═══════════════ 전투 화면 ═══════════════ */

const STATUS_META = {
  blind: { label: '실명', cls: 'blind', title: '명중률 50% (다음 턴까지)' },
  hacked: { label: '해킹', cls: 'hacked', title: '스킬 성공 확률 70% 제한' },
  exhaust: { label: '탈진', cls: 'exhaust', title: '다음 턴을 쉰다' },
  dot: { label: '감자', cls: 'dot', title: '매 턴 3 데미지' },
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
  $('#alive-count').textContent = `생존 ${state.aliveCount}`;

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
  if (p.ultUsed) {
    const icon = document.createElement('span');
    icon.className = 'status-icon ult-used';
    icon.textContent = '궁극기 사용됨';
    row.append(icon);
  }
  if (p.charId === 'KZM' && p.offering > 0) {
    const icon = document.createElement('span');
    icon.className = 'status-icon offering';
    icon.textContent = `헌금 ${p.offering}`;
    row.append(icon);
  }
  if (p.charId === 'GAMJA' && !p.vantaUsed && p.alive) {
    const icon = document.createElement('span');
    icon.className = 'status-icon';
    icon.textContent = '반타블랙';
    icon.title = '게임당 1회, 공격을 받을 때 60% 확률로 회피';
    row.append(icon);
  }
  return row;
}

/* ─────────── 카드 핸드 ─────────── */

export function renderHand(app) {
  const { state, myId, characters, targeting, acting } = app;
  const hand = $('#hand');
  hand.replaceChildren();
  const me = state?.players[myId];
  if (!me) return;
  const char = characters[me.charId];
  const isMyTurn = state.status === 'active' && state.currentPlayerId === myId && me.alive && !acting;
  const enemies = state.order.map((id) => state.players[id]).filter((p) => p.id !== myId && p.alive);

  const cards = [];

  // 기본 공격
  cards.push({
    key: 'basic', type: '기본 공격', meta: char.basic,
    enabled: isMyTurn && enemies.length > 0,
    needsTarget: true, cls: '',
  });

  // 스킬
  if (char.skill) {
    let enabled = isMyTurn;
    if (me.charId === 'SETER') {
      enabled = enabled && enemies.some((e) => e.id !== me.lastHackTargetId);
    } else if (me.charId === 'DULI') {
      enabled = enabled && me.hp < me.maxHp;
    } else if (me.charId === 'KZM') {
      enabled = enabled && me.offering > 0 && !me.offeringHealUsed && me.hp < me.maxHp;
    }
    cards.push({
      key: 'skill', type: char.skill.free ? '무료 행동' : '스킬', meta: char.skill,
      enabled, needsTarget: !!char.skill.needsTarget, cls: char.skill.free ? 'free' : '',
    });
  }

  // 궁극기
  if (char.ultimate) {
    cards.push({
      key: 'ultimate', type: '궁극기', meta: char.ultimate,
      enabled: isMyTurn && !me.ultUsed && (!char.ultimate.needsTarget || enemies.length > 0),
      needsTarget: !!char.ultimate.needsTarget,
      cls: 'ult' + (me.ultUsed ? ' used' : ''), stamp: '사용 완료',
    });
  } else {
    cards.push({
      key: 'ult-undef', type: '궁극기', meta: { name: '???', desc: '궁극기 미정 — 향후 별도 설계 예정.', damageText: '-', chanceText: '-' },
      enabled: false, needsTarget: false, cls: 'ult undef-ult', stamp: '미정',
    });
  }

  // 턴 넘기기
  cards.push({
    key: 'pass', type: '행동', meta: { name: '턴 넘기기', desc: '아무 행동도 하지 않고 턴을 넘긴다.', damageText: '-', chanceText: '-' },
    enabled: isMyTurn, needsTarget: false, cls: '',
  });

  for (const c of cards) {
    const btn = document.createElement('button');
    btn.className = `card ${c.cls}`.trim();
    btn.dataset.key = c.key;
    btn.title = c.meta.desc;
    btn.disabled = !c.enabled;
    if (c.stamp) btn.dataset.stamp = c.stamp;
    if (targeting?.key === c.key) btn.classList.add('selected');
    if (c.key !== 'ult-undef') {
      const color = app.characters[me.charId].color;
      btn.style.setProperty('--card-color', c.cls.includes('ult') ? 'var(--accent)' : color);
    }
    const type = document.createElement('div');
    type.className = 'card-type';
    type.textContent = c.type;
    const name = document.createElement('div');
    name.className = 'card-name';
    name.textContent = c.meta.name;
    const desc = document.createElement('div');
    desc.className = 'card-desc';
    desc.textContent = c.meta.desc;
    const stats = document.createElement('div');
    stats.className = 'card-stats';
    const s1 = document.createElement('span');
    s1.className = 'card-stat';
    s1.textContent = `피해 ${c.meta.damageText ?? '-'}`;
    const s2 = document.createElement('span');
    s2.className = 'card-stat';
    s2.textContent = `확률 ${c.meta.chanceText ?? '-'}`;
    stats.append(s1, s2);
    btn.append(type, name, desc, stats);
    hand.append(btn);
  }
}

/** 대상 선택 모드 표시 갱신 */
export function updateTargeting(app) {
  const { state, myId, targeting } = app;
  $('#targeting-banner').classList.toggle('hidden', !targeting);
  const panels = document.querySelectorAll('#opponents .pp');
  for (const panel of panels) {
    const p = state?.players[panel.dataset.playerId];
    let targetable = false;
    if (targeting && p && p.alive) {
      targetable = true;
      if (targeting.key === 'skill' && state.players[myId]?.charId === 'SETER'
        && p.id === state.players[myId].lastHackTargetId) {
        targetable = false; // 동일 대상 연속 해킹 불가
      }
    }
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
    else if (/궁극기|승리|반타블랙|이펙트 지옥|헌금|실명/.test(entry.text)) line.classList.add('important');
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
    const step = ['damage', 'heal', 'miss', 'dodge', 'instakill'].includes(ev.type) ? 240 : 120;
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
    case 'death':
      soundFn('death');
      break;
    case 'status':
      soundFn('status');
      break;
    case 'ultimate': {
      const flash = document.createElement('div');
      flash.className = 'ult-flash';
      document.body.append(flash);
      setTimeout(() => flash.remove(), 750);
      soundFn('ult');
      break;
    }
    case 'useSkill':
      soundFn('attack');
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
  el.textContent = `${remain}초`;
  el.classList.toggle('urgent', remain <= 10);
}

function shorten(text, n) {
  return text.length > n ? text.slice(0, n - 1) + '…' : text;
}
