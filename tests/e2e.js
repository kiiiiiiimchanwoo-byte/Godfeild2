/**
 * E2E 테스트: 실제 Socket.IO 클라이언트 봇으로 멀티플레이 전체 흐름 검증.
 *  1) 3/4/5인전 게임 완주 (봇이 무작위 합법 행동)
 *  2) 로비 예외: 잘못된 코드, 중복 캐릭터, 인원 부족 시작, 6번째 참가
 *  3) 중복 행동(actionId) 방지
 *  4) 재접속(session:resume) 후 게임 계속
 *  5) 턴 타임아웃 자동 패스
 * 실행: npm run test:e2e
 */
import assert from 'node:assert/strict';
import { io as ioc } from 'socket.io-client';
import { createApp } from '../server/index.js';
import { CARDS } from '../server/game/cards.js';

const CHAR_IDS = ['JIPPER', 'SETER', 'GAMJA', 'DULI', 'KZM'];

let PORT;
let httpServer;

function connect() {
  return ioc(`http://localhost:${PORT}`, { forceNew: true, transports: ['websocket'] });
}

function request(socket, event, payload = {}) {
  return new Promise((resolve) => {
    socket.timeout(5000).emit(event, payload, (err, res) => {
      resolve(err ? { ok: false, error: { code: 'TIMEOUT' } } : res);
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 무작위 합법(에 가까운) 행동 선택 (서버가 재검증하므로 클라이언트 추정만). V3 규칙 반영 */
function chooseAction(state, myId) {
  const me = state.players[myId];
  const hand = state.hand.map((c) => ({ ...c, def: CARDS[c.id] }));
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const ev = state.chaos?.id;
  if (state.pending) {
    const pend = state.pending;
    if (ev === 'blackout') return { type: 'defend', cardIds: [] };
    const blame = hand.find((c) => c.def.redirect);
    if (blame && pend.canRedirect && Math.random() < 0.5) {
      return pend.redirectTargets.length
        ? { type: 'defend', cardIds: [blame.uid], targetId: pick(pend.redirectTargets) }
        : { type: 'defend', cardIds: [blame.uid] };
    }
    const armors = hand.filter((c) => c.def.type === 'armor' && !c.def.redirect);
    return { type: 'defend', cardIds: armors.length && Math.random() < 0.7 ? [pick(armors).uid] : [] };
  }
  const enemies = state.order.map((id) => state.players[id]).filter((p) => p.alive && p.id !== myId);
  if (!enemies.length) return { type: 'pass' };
  const options = [{ type: 'pray' }];
  const weaponGroups = {};
  for (const c of hand) {
    if (c.def.type === 'weapon') {
      (weaponGroups[c.id] ||= []).push(c.uid);
      // 공격 비중 높게 (게임 수렴)
      for (let i = 0; i < 4; i++) {
        const a = { type: 'attack', cardId: c.uid, targetId: pick(enemies).id };
        if (state.rules?.swing && !me.sauce && Math.random() < 0.2) a.swing = true;
        options.push(a);
      }
    } else if (c.def.type === 'item' && !(state.rules?.itemFree && me.itemUsedTurn)) {
      if (c.def.effect === 'heal' && (me.hp >= me.maxHp || ev === 'closed')) continue;
      let targets = enemies;
      if (c.def.effect === 'steal') targets = enemies.filter((e) => e.handCount > 0);
      if (c.def.effect === 'ticker') targets = enemies.filter((e) => !e.statuses.some((st) => st.type === 'ticker'));
      if (c.def.needsTarget && !targets.length) continue;
      const a = c.def.needsTarget ? { type: 'use', cardId: c.uid, targetId: pick(targets).id } : { type: 'use', cardId: c.uid };
      options.push(a, a); // 아이템은 턴을 안 끝내므로 자주 써도 된다
    }
  }
  if (state.rules?.stack) {
    for (const uids of Object.values(weaponGroups)) {
      if (uids.length >= 2) options.push({ type: 'attack', cardIds: uids.slice(0, me.sauce ? 2 : Math.min(3, uids.length)), targetId: pick(enemies).id });
    }
  }
  if (me.charId === 'SETER' && !me.hackUsedTurn) {
    const hackable = enemies.filter((e) => e.id !== me.lastHackTargetId);
    if (hackable.length) options.push({ type: 'ability', targetId: pick(hackable).id });
  } else if (me.charId === 'DULI' && me.hp < me.maxHp && ev !== 'closed') {
    options.push({ type: 'ability' });
  }
  return pick(options);
}

/** 유령 행동: 유언장 → 우승 픽 → 찜 */
function chooseGhostAction(state, myId) {
  const me = state.players[myId];
  if (!me || me.alive || !me.ghost || state.status !== 'active') return null;
  const alive = state.order.map((id) => state.players[id]).filter((p) => p.alive);
  const will = state.wills.find((w) => w.fromId === myId);
  if (will) return { type: 'will', targetId: will.eligibleIds.find((id) => state.players[id].alive) };
  if (!me.ghost.pick) return { type: 'pick', targetId: alive[0].id };
  if (state.rules.ghost && me.ghost.charge === 1) {
    const t = alive.find((p) => !p.hauntBy);
    if (t) return { type: 'haunt', targetId: t.id };
  }
  return null;
}

/** 봇: game:update 마다 자기 턴이면 행동 (죽었으면 유령 행동) */
function attachBot(socket, getPlayerId) {
  let ghostBusy = false;
  socket.on('game:update', async ({ state }) => {
    if (!state || state.status !== 'active') return;
    const myId = getPlayerId();
    const ga = chooseGhostAction(state, myId);
    if (ga && !ghostBusy) {
      ghostBusy = true;
      await sleep(5);
      await request(socket, 'game:action', { ...ga, actionId: crypto.randomUUID() });
      ghostBusy = false;
      return;
    }
    if (state.actorId !== myId) return;
    await sleep(5 + Math.random() * 15);
    const action = chooseAction(state, myId);
    await request(socket, 'game:action', { ...action, actionId: crypto.randomUUID() });
    // 오류(예: 레이스로 턴이 지남)는 무시 — 다음 update 또는 타임아웃/자동 조종이 회복
  });
}

/** N인 게임 세팅: 방 생성 + 참가 + 캐릭터 선택 + 준비 + 시작 */
async function setupGame(n, { autoBot = true } = {}) {
  const bots = [];
  for (let i = 0; i < n; i++) {
    const socket = connect();
    const bot = { socket, playerId: null, token: null, nickname: `BOT${i}`, lastState: null, ended: null };
    bot.endedPromise = new Promise((resolve) => { bot.resolveEnded = resolve; });
    socket.on('game:update', ({ state, events }) => {
      bot.lastState = state;
      // 숨은 카드 정보는 reveal 필드로 오지 않는다 (eventsFor 로 걸러짐)
      assert.ok((events || []).every((e) => !('reveal' in e)), 'reveal 필드 노출');
      for (const e of events || []) {
        if (e.type === 'steal' && e.playerId !== bot.playerId && e.targetId !== bot.playerId) assert.equal(e.cards, undefined, '제3자에게 훔친 카드 노출');
        if (e.type === 'loot' && e.playerId !== bot.playerId) assert.equal(e.cards, undefined, '제3자에게 전리품 노출');
        if (e.type === 'willDone' && e.fromId !== bot.playerId && e.heirId !== bot.playerId) assert.equal(e.cards, undefined, '제3자에게 유산 노출');
      }
      // 손패는 본인 것만 받는다
      if (state && bot.playerId && state.players[bot.playerId]) {
        assert.equal(state.hand.length, state.players[bot.playerId].handCount, '내 손패 장수 불일치');
        assert.ok(Object.values(state.players).every((p) => p.hand === undefined), '다른 사람 손패 노출');
      }
      if (state && state.status === 'ended') bot.resolveEnded(state);
    });
    if (autoBot) attachBot(socket, () => bot.playerId);
    bots.push(bot);
  }

  const host = bots[0];
  const created = await request(host.socket, 'room:create', { nickname: host.nickname });
  assert.ok(created.ok, 'room:create 실패');
  host.playerId = created.playerId;
  host.token = created.token;
  const code = created.code;

  for (let i = 1; i < n; i++) {
    const res = await request(bots[i].socket, 'room:join', { code, nickname: bots[i].nickname });
    assert.ok(res.ok, `room:join 실패: ${JSON.stringify(res)}`);
    bots[i].playerId = res.playerId;
    bots[i].token = res.token;
  }

  for (let i = 0; i < n; i++) {
    const res = await request(bots[i].socket, 'room:selectChar', { charId: CHAR_IDS[i] });
    assert.ok(res.ok, 'selectChar 실패');
  }
  for (let i = 1; i < n; i++) {
    const res = await request(bots[i].socket, 'room:ready', { ready: true });
    assert.ok(res.ok, 'ready 실패');
  }
  return { bots, code };
}

async function scenarioFullGame(n) {
  const { bots } = await setupGame(n);
  const start = await request(bots[0].socket, 'room:start', {});
  assert.ok(start.ok, `room:start 실패: ${JSON.stringify(start)}`);

  const final = await Promise.race([
    bots[0].endedPromise,
    sleep(90_000).then(() => null),
  ]);
  assert.ok(final, `${n}인전이 90초 안에 끝나지 않음`);
  const alive = Object.values(final.players).filter((p) => p.alive);
  assert.ok(alive.length <= 1, '생존자가 2명 이상인데 게임 종료');
  if (final.winnerId) {
    assert.equal(final.players[final.winnerId].alive, true, '승자가 사망 상태');
  }
  assert.ok(final.log.length > 0, '전투 로그 없음');
  assert.equal(final.rules.id, 'v3');
  assert.ok(final.recap && final.recap.ranking.length === n, 'recap 없음');
  assert.equal(final.recap.ranking[0].id, final.winnerId);
  assert.equal(typeof final.serverNow, 'number');
  bots.forEach((b) => b.socket.disconnect());
  console.log(`  ✔ ${n}인전 완주 — 승자: ${final.winnerId ? final.players[final.winnerId].nickname : '무승부'}, 총 턴 ${final.turnCount}`);
}

async function scenarioLobbyErrors() {
  // 잘못된 방 코드
  const s1 = connect();
  const bad = await request(s1, 'room:join', { code: 'XXXXXX', nickname: 'ghost' });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'NO_ROOM');

  // 방 생성 후: 인원 부족 시작 거부
  const created = await request(s1, 'room:create', { nickname: 'host' });
  assert.ok(created.ok);
  await request(s1, 'room:selectChar', { charId: 'JIPPER' });
  const early = await request(s1, 'room:start', {});
  assert.equal(early.ok, false);
  assert.equal(early.error.code, 'NOT_ENOUGH');

  // 중복 캐릭터 선택 거부
  const s2 = connect();
  const joined = await request(s2, 'room:join', { code: created.code, nickname: 'p2' });
  assert.ok(joined.ok);
  const dupChar = await request(s2, 'room:selectChar', { charId: 'JIPPER' });
  assert.equal(dupChar.ok, false);
  assert.equal(dupChar.error.code, 'CHAR_TAKEN');

  // 6번째 참가 거부
  const extras = [];
  for (let i = 0; i < 3; i++) {
    const s = connect();
    const r = await request(s, 'room:join', { code: created.code, nickname: `p${i + 3}` });
    assert.ok(r.ok);
    extras.push(s);
  }
  const s6 = connect();
  const full = await request(s6, 'room:join', { code: created.code, nickname: 'p6' });
  assert.equal(full.ok, false);
  assert.equal(full.error.code, 'ROOM_FULL');

  // 방장 아닌 사람 시작 거부
  const notHost = await request(s2, 'room:start', {});
  assert.equal(notHost.ok, false);
  assert.ok(['NOT_HOST', 'NO_CHAR', 'NOT_READY'].includes(notHost.error.code));

  [s1, s2, s6, ...extras].forEach((s) => s.disconnect());
  console.log('  ✔ 로비 예외 처리 (잘못된 코드/중복 캐릭터/인원 초과/권한)');
}

async function scenarioDuplicateAction() {
  const { bots } = await setupGame(3, { autoBot: false });
  await request(bots[0].socket, 'room:start', {});
  await sleep(200);

  // 현재 턴 봇 찾기
  const state = bots[0].lastState;
  assert.ok(state, '게임 상태 미수신');
  const curBot = bots.find((b) => b.playerId === state.currentPlayerId);
  const turnBefore = state.turnCount;

  const action = { actionId: 'e2e-dup-1', type: 'pray' };
  const r1 = await request(curBot.socket, 'game:action', action);
  assert.ok(r1.ok, `행동 실패: ${JSON.stringify(r1)}`);
  const r2 = await request(curBot.socket, 'game:action', action); // 같은 actionId 재전송
  assert.ok(r2.ok);
  assert.equal(r2.duplicate, true, '중복 행동이 감지되지 않음');
  await sleep(150);
  const after = bots[0].lastState;
  assert.equal(after.turnCount, turnBefore + 1, '중복 행동으로 턴이 두 번 넘어감');
  assert.equal(after.players[curBot.playerId].handCount, state.players[curBot.playerId].handCount + 2, '기도가 두 번 적용됨');

  bots.forEach((b) => b.socket.disconnect());
  console.log('  ✔ 중복 actionId 무시 (기도 1회만 적용)');
}

async function scenarioReconnect() {
  const { bots } = await setupGame(3, { autoBot: false });
  await request(bots[0].socket, 'room:start', {});
  await sleep(200);

  const dropBot = bots[2];
  dropBot.socket.disconnect();
  await sleep(300);

  // 남은 봇 화면에서 dropBot 이 오프라인으로 표시되는지
  const stateAfterDrop = bots[0].lastState;
  // (연출상 connected 플래그 확인 — 브로드캐스트가 왔다면)
  // 재접속
  const s = connect();
  const resumed = await request(s, 'session:resume', { token: dropBot.token });
  assert.ok(resumed.ok, `재접속 실패: ${JSON.stringify(resumed)}`);
  assert.equal(resumed.playerId, dropBot.playerId);
  assert.ok(resumed.game, '재접속 시 게임 상태 미제공');
  assert.equal(resumed.game.status, 'active');
  assert.equal(resumed.game.players[dropBot.playerId].connected, true);
  assert.equal(resumed.game.hand.length, resumed.game.players[dropBot.playerId].handCount, '재접속 시 내 손패 미제공');
  assert.ok(resumed.game.hand.length > 0);

  // 재접속한 소켓으로 자기 턴에 행동 가능 확인 (타임아웃까지 기다리지 않도록 패스만 반복)
  let acted = false;
  for (let i = 0; i < 20 && !acted; i++) {
    const st = resumed.game.status === 'active' ? (await request(s, 'game:action', {
      actionId: crypto.randomUUID(), type: 'pass',
    })) : null;
    // (방어 대기 중이면 pass 가 거부될 수 있으므로 그 경우 아래에서 다른 봇이 처리)
    if (st?.ok) { acted = true; break; }
    // 자기 턴이 아니면 다른 봇이 턴을 소진하게 pass
    const cur = bots.find((b) => b.lastState?.currentPlayerId === b.playerId);
    if (cur) await request(cur.socket, 'game:action', { actionId: crypto.randomUUID(), type: 'pass' });
    await sleep(100);
  }
  assert.ok(acted, '재접속 후 행동 불가');

  bots.forEach((b) => b.socket.disconnect());
  s.disconnect();
  console.log('  ✔ 재접속(session:resume) 후 게임 계속 진행 가능');
}

async function scenarioTurnTimeout() {
  // 이 시나리오 전용으로 서버의 턴 시간이 짧아야 함 → 별도 서버 기동
  const { createApp: ca } = await import('../server/index.js');
  const { httpServer: hs } = ca({ turnTimeMs: 600, paceFactor: 0, firstRoundBonusMs: 0 });
  await new Promise((r) => hs.listen(0, r));
  const port = hs.address().port;
  const conn = () => ioc(`http://localhost:${port}`, { forceNew: true, transports: ['websocket'] });

  const sockets = [conn(), conn(), conn()];
  const states = { last: null };
  sockets[0].on('game:update', ({ state }) => { states.last = state; });

  const created = await request(sockets[0], 'room:create', { nickname: 'A' });
  const j2 = await request(sockets[1], 'room:join', { code: created.code, nickname: 'B' });
  const j3 = await request(sockets[2], 'room:join', { code: created.code, nickname: 'C' });
  assert.ok(created.ok && j2.ok && j3.ok);
  await request(sockets[0], 'room:selectChar', { charId: 'JIPPER' });
  await request(sockets[1], 'room:selectChar', { charId: 'SETER' });
  await request(sockets[2], 'room:selectChar', { charId: 'KZM' });
  await request(sockets[1], 'room:ready', { ready: true });
  await request(sockets[2], 'room:ready', { ready: true });
  await request(sockets[0], 'room:start', {});
  await sleep(300);
  const t1 = states.last?.turnCount;
  assert.ok(t1 >= 1, '게임 시작 안 됨');
  await sleep(2000); // 아무도 행동하지 않음 → 타임아웃 자동 패스 발생해야 함
  const t2 = states.last?.turnCount;
  assert.ok(t2 > t1, `턴 타임아웃 자동 패스 미작동 (turnCount ${t1} → ${t2})`);
  assert.ok(states.last.log.some((l) => l.text.includes('시간 초과')), '시간 초과 로그 없음');

  sockets.forEach((s) => s.disconnect());
  hs.close();
  console.log(`  ✔ 턴 타임아웃 자동 패스 (turnCount ${t1} → ${t2})`);
}


async function scenarioAutopilot() {
  const { bots } = await setupGame(3);
  const start = await request(bots[0].socket, 'room:start', {});
  assert.ok(start.ok);
  await sleep(300);
  bots[2].socket.disconnect(); // 끊긴 사람은 자동 조종으로 진행
  const final = await Promise.race([bots[0].endedPromise, sleep(60_000).then(() => null)]);
  assert.ok(final, '끊긴 사람이 있는 판이 자동 조종으로 끝나지 않음');
  bots.forEach((b) => b.socket.disconnect());
  console.log(`  ✔ 끊긴 사람 자동 조종으로 완주 (총 턴 ${final.turnCount})`);
}

async function scenarioSocial() {
  const res = await fetch(`http://localhost:${PORT}/api/cards`).then((r) => r.json());
  for (const k of ['cards', 'handMax', 'beatMs', 'constants', 'events', 'phrases', 'timers']) assert.ok(k in res, `/api/cards.${k}`);
  assert.equal(Object.keys(res.cards).length, 30);
  assert.equal(res.phrases.length, 13);
  assert.deepEqual(Object.keys(res.events), ['blackout', 'friday', 'frog', 'lightning', 'closed', 'quake']);
  assert.equal(res.constants.STACK_MAX, 3);

  const { bots } = await setupGame(3, { autoBot: false });
  const updates = [];
  bots[0].socket.on('room:update', (r) => updates.push(r));
  const said = [];
  bots[0].socket.on('room:said', (m) => said.push(m));
  const notHost = await request(bots[1].socket, 'room:options', { chaosEvents: false });
  assert.equal(notHost.error.code, 'NOT_HOST');
  const opt = await request(bots[0].socket, 'room:options', { chaosEvents: false, ghostMeddle: 'x' });
  assert.ok(opt.ok);
  await sleep(50);
  assert.deepEqual(updates.at(-1).options, { chaosEvents: false, ghostMeddle: true });
  assert.ok(updates.at(-1).series && 'rematch' in updates.at(-1));
  for (let i = 0; i < 3; i++) assert.ok((await request(bots[1].socket, 'room:say', { phraseId: i })).ok);
  const slow = await request(bots[1].socket, 'room:say', { phraseId: 4 });
  assert.equal(slow.error.code, 'SLOW_DOWN');
  assert.equal((await request(bots[2].socket, 'room:say', { phraseId: 12 })).error.code, 'BAD_PHRASE');
  await sleep(50);
  assert.deepEqual(said[0], { playerId: bots[1].playerId, phraseId: 0 });
  assert.equal((await request(bots[2].socket, 'room:poke', {})).error.code, 'NO_GAME');
  assert.equal((await request(bots[2].socket, 'room:rematch', { yes: true })).error.code, 'NO_REMATCH');
  assert.equal((await request(bots[2].socket, 'game:wake', {})).error.code, 'NO_GAME');
  await request(bots[0].socket, 'room:start', {});
  await sleep(150);
  assert.equal(bots[0].lastState.rules.events, false);
  bots.forEach((b) => b.socket.disconnect());
  console.log('  ✔ /api/cards, 방 옵션, 한마디 레이트 리밋, 소켓 에러 코드');
}

/* ───────────── 실행 ───────────── */

async function main() {
  const app = createApp({ turnTimeMs: 1500, paceFactor: 0, botDelayMs: 40 }); // 봇 레이스 시 안전망
  httpServer = app.httpServer;
  await new Promise((r) => httpServer.listen(0, r));
  PORT = httpServer.address().port;
  console.log(`E2E 테스트 시작 (port ${PORT})`);

  try {
    console.log('[1] 로비 예외 처리');
    await scenarioLobbyErrors();
    console.log('[2] 중복 행동 방지');
    await scenarioDuplicateAction();
    console.log('[3] 재접속');
    await scenarioReconnect();
    console.log('[4] 턴 타임아웃');
    await scenarioTurnTimeout();
    console.log('[5] 소셜/옵션/API');
    await scenarioSocial();
    console.log('[6] 자동 조종');
    await scenarioAutopilot();
    console.log('[7] 게임 완주 (3/4/5인전)');
    for (const n of [3, 4, 5]) {
      await scenarioFullGame(n);
    }
    console.log('\n✅ E2E 전체 통과');
    process.exit(0);
  } catch (err) {
    console.error('\n❌ E2E 실패:', err);
    process.exit(1);
  }
}

main();
