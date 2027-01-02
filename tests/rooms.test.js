/**
 * RoomManager 단위 테스트 — 감사에서 확정된 네트워크/방 관리 버그의 회귀 방지.
 * 실행: node --test tests/rooms.test.js (npm test 에 포함)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RoomManager, BOT_TURN, BOT_FF, AFK_TURN, AFK_DEFENSE, FIRST_ROUND_BONUS, PACE_EXTEND_MAX,
} from '../server/rooms.js';
import { createSeededRng } from '../server/game/rng.js';
import { paceMs } from '../server/game/pacing.js';
import { actorId as actorOf } from '../server/game/engine.js';

function makeManager(overrides = {}) {
  let fakeNow = 1_000_000;
  const mgr = new RoomManager({
    rng: createSeededRng(7),
    turnTimeMs: 60_000,
    paceFactor: 0,
    onRoomUpdate: () => {},
    onGameUpdate: () => {},
    now: () => fakeNow,
    ...overrides,
  });
  return { mgr, advance: (ms) => { fakeNow += ms; } };
}

function setupPlaying(mgr) {
  const { room, player: p1 } = mgr.createRoom('A');
  const { player: p2 } = mgr.joinRoom(room.code, 'B');
  const { player: p3 } = mgr.joinRoom(room.code, 'C');
  mgr.selectCharacter(room, p1.id, 'KZM');
  mgr.selectCharacter(room, p2.id, 'SETER');
  mgr.selectCharacter(room, p3.id, 'JIPPER');
  mgr.setReady(room, p2.id, true);
  mgr.setReady(room, p3.id, true);
  mgr.startGame(room, p1.id);
  return { room, p1, p2, p3 };
}

test('selectCharacter: 프로토타입 체인 charId 거부 (회귀)', () => {
  const { mgr } = makeManager();
  const { room, player } = mgr.createRoom('A');
  for (const bad of ['constructor', '__proto__', 'hasOwnProperty', 42, null]) {
    assert.throws(() => mgr.selectCharacter(room, player.id, bad), (e) => e.code === 'BAD_CHAR');
  }
});

test('게임 종료 시 오프라인 유령 플레이어 정리 + 방장 승계 (회귀)', () => {
  const { mgr } = makeManager();
  const { room, p1, p2, p3 } = setupPlaying(mgr);
  // 방장(p1, 현재 게임 중)이 연결 끊김 → 오프라인 표시로 자리 유지
  mgr.handleDisconnect(room, p1.id);
  assert.equal(room.players.get(p1.id).connected, false);
  assert.equal(room.players.has(p1.id), true);

  // 게임 강제 종료: p2, p3 빈사 → KZM(p1) 궁극기 대신 p2가 이탈, p3만 남기기
  room.game.players[p2.id].hp = 1;
  room.game.players[p3.id].hp = 30;
  // p2 가 명시적으로 나감 → 탈락. 남은 생존자: p1(오프라인), p3
  mgr.leave(room, p2.id);
  // p1 을 게임에서도 탈락시켜 게임 종료 유도
  mgr.leave(room, p1.id); // 오프라인이지만 자리 제거 + 탈락 → p3 승리로 종료
  assert.equal(room.game.status, 'ended');
  assert.equal(room.status, 'lobby');
  // 유령이 아닌 p3 만 남고, 방장은 p3 로 승계
  assert.equal(room.players.size, 1);
  assert.equal(room.hostId, p3.id);
});

function passTo(mgr, room, pid) {
  for (let i = 0; i < 5 && room.game.order[room.game.currentIdx] !== pid; i++) {
    mgr.handleAction(room, room.game.order[room.game.currentIdx], { type: 'pass' });
  }
  assert.equal(room.game.order[room.game.currentIdx], pid);
}

test('게임 종료 시 유령(연결 끊긴 채 종료) 자동 제거 (회귀)', () => {
  const { mgr } = makeManager();
  const { room, p1, p2, p3 } = setupPlaying(mgr);
  // p3 연결 끊김 (게임 중 → 자리 유지)
  mgr.handleDisconnect(room, p3.id);
  // p2, p3 빈사 상태에서 폭탄으로 게임 종료
  room.game.players[p2.id].hp = 2;
  room.game.players[p3.id].hp = 2;
  passTo(mgr, room, p1.id);
  room.game.players[p1.id].hand = [{ uid: 'bomb1', id: 'bomb' }];
  mgr.handleAction(room, p1.id, { type: 'use', cardId: 'bomb1' });
  assert.equal(room.game.status, 'ended');
  // 로비 복귀 시 오프라인이던 p3 는 제거되어야 함
  assert.equal(room.status, 'lobby');
  assert.equal(room.players.has(p3.id), false);
  assert.equal(room.players.has(p1.id), true);
  assert.equal(room.players.has(p2.id), true);
});

test('턴이 이어지는 행동(에너지 드링크, SETER 해킹)은 턴 타이머를 재장전하지 않음 (회귀)', () => {
  const { mgr } = makeManager();
  const { room, p1, p2, p3 } = setupPlaying(mgr);
  passTo(mgr, room, p1.id);
  const deadlineBefore = room.deadline;
  const seqBefore = room.timerSeq;
  room.game.players[p1.id].hand = [{ uid: 'e1', id: 'energy' }];
  mgr.handleAction(room, p1.id, { type: 'use', cardId: 'e1' });
  assert.equal(room.deadline, deadlineBefore);
  assert.equal(room.timerSeq, seqBefore);
  mgr.handleAction(room, p1.id, { type: 'pass' });
  assert.notEqual(room.timerSeq, seqBefore);

  passTo(mgr, room, p2.id); // SETER
  const seq2 = room.timerSeq;
  mgr.handleAction(room, p2.id, { type: 'ability', targetId: p3.id });
  assert.equal(room.timerSeq, seq2);
  mgr.destroyRoom(room);
});

test('방어 대기: 방어 타이머로 재장전, 시간 초과면 방어 없이 맞고 공격자 턴 종료', async () => {
  const { mgr, advance } = makeManager({ defenseTimeMs: 5, turnTimeMs: 60_000 });
  const { room, p1, p2 } = setupPlaying(mgr);
  passTo(mgr, room, p1.id);
  const g = room.game;
  g.players[p1.id].hand = [{ uid: 'w1', id: 'sword' }];
  g.players[p2.id].hand = [{ uid: 'a1', id: 'shield' }];
  mgr.handleAction(room, p1.id, { type: 'attack', cardId: 'w1', targetId: p2.id });
  assert.equal(g.pending.targetId, p2.id);
  assert.equal(room.deadline, 1_000_000 + 5);
  advance(5);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(g.pending, null);
  assert.equal(g.players[p2.id].hp, g.players[p2.id].maxHp - 8);
  assert.equal(g.players[p2.id].hand[0].id, 'shield');
  assert.notEqual(g.order[g.currentIdx], p1.id);
  mgr.destroyRoom(room);
});

test('오프라인 사람이 공격받으면 자동으로 방어한다 (게임이 멈추지 않음)', async () => {
  const { mgr } = makeManager({ botDelayMs: 1 });
  const { room, p1, p2 } = setupPlaying(mgr);
  passTo(mgr, room, p1.id);
  const g = room.game;
  mgr.handleDisconnect(room, p2.id);
  g.players[p1.id].hand = [{ uid: 'w1', id: 'sword' }];
  g.players[p2.id].hand = [{ uid: 'a1', id: 'shield' }];
  mgr.handleAction(room, p1.id, { type: 'attack', cardId: 'w1', targetId: p2.id });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(g.pending, null);
  assert.equal(g.players[p2.id].hp, g.players[p2.id].maxHp - (8 - 6)); // 방패로 막음
  mgr.destroyRoom(room);
});

test('전원 퇴장 시 방 즉시 삭제, 토큰 정리', () => {
  const { mgr } = makeManager();
  const { room, player } = mgr.createRoom('A');
  const code = room.code;
  mgr.leave(room, player.id);
  assert.equal(mgr.rooms.has(code), false);
  assert.equal(mgr.tokens.size, 0);
});

/* ═══════════════════════ V3 방 관리 (FUN_SPEC 5.4) ═══════════════════════ */


const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** 현재 차례인 사람이 행동 (방어 중이면 무방어) */
function step(mgr, room) {
  const g = room.game;
  const a = actorOf(g);
  mgr.handleAction(room, a, g.pending ? { type: 'defend', cardIds: [] } : { type: 'pass' });
}
/** 지정한 사람을 빼고 전원 HP 1 로 만든 뒤 그 사람 폭탄으로 게임 종료 */
function finishWith(mgr, room, winnerId) {
  const g = room.game;
  passTo(mgr, room, winnerId);
  for (const p of Object.values(g.players)) if (p.id !== winnerId) p.hp = 1;
  g.players[winnerId].hand = [{ uid: 'bombX', id: 'bomb' }];
  g.players[winnerId].itemUsedTurn = false;
  mgr.handleAction(room, winnerId, { type: 'use', cardId: 'bombX' });
  assert.equal(g.status, 'ended');
}

test('V3 rooms: 아이템(반창고)은 타이머 재장전 안 함, 유령 찜은 deadline/phaseSeq 불변', () => {
  const { mgr } = makeManager();
  const { room, p1, p2, p3 } = setupPlaying(mgr);
  passTo(mgr, room, p1.id);
  const g = room.game;
  g.players[p1.id].hp = 10;
  g.players[p1.id].hand = [{ uid: 'b1', id: 'bandage' }, { uid: 's1', id: 'stick' }];
  const dl = room.deadline;
  const seq = room.timerSeq;
  mgr.handleAction(room, p1.id, { type: 'use', cardId: 'b1' });
  assert.equal(room.deadline, dl);
  assert.equal(room.timerSeq, seq);
  // p2 를 죽여 유령으로
  g.players[p2.id].hp = 1;
  g.players[p2.id].hand = [];
  mgr.handleAction(room, p1.id, { type: 'attack', cardId: 's1', targetId: p2.id });
  assert.equal(g.players[p2.id].alive, false);
  const dl2 = room.deadline;
  const seq2 = room.timerSeq;
  const phase = g.phaseSeq;
  mgr.handleAction(room, p2.id, { type: 'haunt', targetId: p3.id });
  assert.equal(room.deadline, dl2);
  assert.equal(room.timerSeq, seq2);
  assert.equal(g.phaseSeq, phase);
  mgr.destroyRoom(room);
});

test('V3 rooms: 첫 라운드 보너스 +15초, 이후 45초 기본 / 방어 15초', () => {
  let t = 5_000_000;
  const mgr = new RoomManager({ rng: createSeededRng(7), paceFactor: 0, onRoomUpdate() {}, onGameUpdate() {}, now: () => t });
  const { room } = setupPlaying(mgr);
  assert.equal(room.turnTotalMs, 45_000 + FIRST_ROUND_BONUS);
  assert.equal(room.deadline, t + 45_000 + FIRST_ROUND_BONUS);
  assert.equal(room.phaseStartedAt, t);
  for (let i = 0; i < 3; i++) step(mgr, room);
  assert.equal(room.game.turnCount, 4);
  assert.equal(room.turnTotalMs, 45_000);
  const v = mgr.gameView(room, null);
  assert.equal(v.serverNow, t);
  assert.equal(v.turnTotalMs, 45_000);
  assert.equal(v.fastForward, false);
  const g = room.game;
  const a = actorOf(g);
  const target = g.order.find((id) => id !== a);
  g.players[a].hand = [{ uid: 'w', id: 'sword' }];
  g.players[target].hand = [{ uid: 'l', id: 'lid' }];
  mgr.handleAction(room, a, { type: 'attack', cardId: 'w', targetId: target });
  assert.equal(room.turnTotalMs, 15_000);
  mgr.destroyRoom(room);
});

test('V3 rooms: AFK 사다리 - 시간 초과마다 +1 → 짧은 제한, 2회면 자동 조종(auto), 행동하면 0', async () => {
  const { mgr } = makeManager({ turnTimeMs: 5, firstRoundBonusMs: 0, botDelayMs: 1 });
  const { room } = setupPlaying(mgr);
  const g = room.game;
  const first = actorOf(g);
  await wait(60); // 세 사람 모두 한 번씩 시간 초과 → 다시 첫 사람 (AFK 제한 15초)
  for (const pl of room.players.values()) assert.equal(pl.afk, 1);
  assert.equal(actorOf(g), first);
  assert.equal(room.turnTotalMs, AFK_TURN);
  assert.equal(mgr.gameView(room, null).players[first].auto, false);
  // 두 번째 시간 초과 (15초 대기 대신 직접 설정) → 자동 조종
  room.players.get(first).afk = 2;
  assert.equal(mgr.gameView(room, null).players[first].auto, true);
  const turn = g.turnCount;
  const other = [...room.players.keys()].find((id) => id !== first);
  mgr.handleDisconnect(room, other); // 아무 상태 변화 → 자동 조종 예약
  await wait(30);
  assert.ok(g.turnCount > turn, '자동 조종이 턴을 진행하지 않음');
  // 사람이 직접 행동하면 afk 0
  const a = actorOf(g);
  const apl = room.players.get(a);
  if (apl.connected && apl.afk < 2) {
    mgr.handleAction(room, a, g.pending ? { type: 'defend', cardIds: [] } : { type: 'pass' });
    assert.equal(apl.afk, 0);
  }
  mgr.destroyRoom(room);
});

test('V3 rooms: AFK 방어 제한 8초', () => {
  const { mgr } = makeManager();
  const { room } = setupPlaying(mgr);
  const g = room.game;
  const a = actorOf(g);
  const t = g.order.find((id) => id !== a);
  room.players.get(t).afk = 1;
  g.players[a].hand = [{ uid: 'w', id: 'sword' }];
  g.players[t].hand = [{ uid: 'l', id: 'lid' }];
  mgr.handleAction(room, a, { type: 'attack', cardId: 'w', targetId: t });
  assert.equal(room.turnTotalMs, AFK_DEFENSE);
  mgr.destroyRoom(room);
});

test('V3 rooms: 오프라인 사람 자기 턴은 자동 진행, 재접속하면 복귀', async () => {
  const { mgr } = makeManager({ botDelayMs: 5 });
  const { room } = setupPlaying(mgr);
  const g = room.game;
  const a = actorOf(g);
  const turn = g.turnCount;
  mgr.handleDisconnect(room, a);
  assert.equal(mgr.gameView(room, null).players[a].auto, true);
  await wait(40);
  assert.ok(g.turnCount > turn);
  mgr.resume([...mgr.tokens].find(([, r]) => r.playerId === a)[0]);
  assert.equal(room.players.get(a).connected, true);
  assert.equal(room.players.get(a).afk, 0);
  mgr.destroyRoom(room);
});

test('V3 rooms: game:wake - 자동 조종 예약 취소 + 15초 새 타이머', () => {
  let t = 1_000;
  const mgr = new RoomManager({ rng: createSeededRng(7), paceFactor: 0, botDelayMs: 60_000, onRoomUpdate() {}, onGameUpdate() {}, now: () => t });
  const { room } = setupPlaying(mgr);
  const g = room.game;
  const a = actorOf(g);
  const pl = room.players.get(a);
  pl.afk = 2;
  mgr.handleDisconnect(room, g.order.find((id) => id !== a)); // 상태 변화 → 예약
  assert.ok(room.botTimer);
  assert.equal(room.botActor, a);
  t += 100;
  mgr.wake(room, a);
  assert.equal(pl.afk, 0);
  assert.equal(room.botTimer, null);
  assert.equal(room.turnTotalMs, AFK_TURN);
  assert.equal(room.deadline, t + AFK_TURN);
  assert.equal(mgr.gameView(room, null).players[a].auto, false);
  mgr.destroyRoom(room);
});

test('V3 rooms: 빨리 감기 - 살아서 접속 중인 사람이 없으면 220ms, fastForward 표시', () => {
  const mgr = new RoomManager({ rng: createSeededRng(7), paceFactor: 0, onRoomUpdate() {}, onGameUpdate() {} });
  const { room, player: host } = mgr.createRoom('A');
  mgr.addBot(room, host.id);
  mgr.addBot(room, host.id);
  mgr.selectCharacter(room, host.id, ['KZM', 'DULI', 'SETER', 'GAMJA', 'JIPPER'].find((c) => ![...room.players.values()].some((p) => p.charId === c)));
  mgr.startGame(room, host.id);
  const g = room.game;
  if (actorOf(g) !== host.id) assert.equal(room.botDelay, BOT_TURN);
  mgr.handleDisconnect(room, host.id);
  assert.equal(mgr.gameView(room, null).fastForward, true);
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  mgr.handleDisconnect(room, host.id); // 재예약
  assert.equal(room.botDelay, BOT_FF);
  mgr.destroyRoom(room);
});

test('V3 rooms: 페이싱 - 지연 = max(템포, paceMs+250), 마감 연장은 최대 2500', () => {
  let t = 10_000;
  const seen = [];
  const mgr = new RoomManager({
    rng: createSeededRng(7), onRoomUpdate() {}, onGameUpdate: (_r, ev) => seen.push(ev), now: () => t,
  });
  const { room, player: host } = mgr.createRoom('A');
  mgr.addBot(room, host.id);
  mgr.addBot(room, host.id);
  mgr.selectCharacter(room, host.id, ['KZM', 'DULI', 'SETER', 'GAMJA', 'JIPPER'].find((c) => ![...room.players.values()].some((p) => p.charId === c)));
  mgr.startGame(room, host.id);
  const g = room.game;
  // 사람 차례로 맞춘다 (봇 타이머는 끄고 직접 진행)
  for (let i = 0; i < 6 && actorOf(g) !== host.id; i++) {
    if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
    const a = actorOf(g);
    mgr.handleAction(room, a, g.pending ? { type: 'defend', cardIds: [] } : { type: 'pass' });
  }
  assert.equal(actorOf(g), host.id);
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  const victim = g.order.find((id) => id !== host.id);
  g.players[host.id].hand = [{ uid: 'h1', id: 'hammer' }, { uid: 'h2', id: 'hammer' }];
  g.players[victim].hand = [];
  g.players[host.id].itemUsedTurn = false;
  seen.length = 0;
  mgr.handleAction(room, host.id, { type: 'attack', cardIds: ['h1', 'h2'], targetId: victim });
  const pm = paceMs(seen[0]);
  assert.ok(pm > 0);
  assert.equal(room.paceMs, pm);
  assert.equal(room.deadline, t + room.turnTotalMs + Math.min(pm, PACE_EXTEND_MAX));
  assert.equal(room.botDelay, Math.max(BOT_TURN, pm + 250));
  mgr.destroyRoom(room);
});

test('V3 rooms: 한마디 - 토큰 3개, 4번째 SLOW_DOWN, 4초마다 1개 충전, 문구 0~11', () => {
  const said = [];
  let t = 0;
  const mgr = new RoomManager({ rng: createSeededRng(7), onRoomUpdate() {}, onGameUpdate() {}, onSay: (_r, m) => said.push(m), now: () => t });
  const { room, player } = mgr.createRoom('A');
  for (const bad of [12, -1, 1.5, '3', null]) assert.throws(() => mgr.say(room, player.id, bad), (e) => e.code === 'BAD_PHRASE');
  mgr.say(room, player.id, 0);
  mgr.say(room, player.id, 1);
  mgr.say(room, player.id, 11);
  assert.throws(() => mgr.say(room, player.id, 2), (e) => e.code === 'SLOW_DOWN' && e.message === '잠깐, 숨 좀 돌리고');
  t += 4000;
  mgr.say(room, player.id, 2);
  assert.throws(() => mgr.say(room, player.id, 2), (e) => e.code === 'SLOW_DOWN');
  assert.deepEqual(said.map((m) => m.phraseId), [0, 1, 11, 2]);
  assert.deepEqual(said[0], { playerId: player.id, phraseId: 0 });
});

test('V3 rooms: 재촉 - 10초 전 POKE_EARLY, 쿨다운 6초, 봇/자기 자신 대상 거부', () => {
  const said = [];
  let t = 0;
  const mgr = new RoomManager({ rng: createSeededRng(7), paceFactor: 0, onRoomUpdate() {}, onGameUpdate() {}, onSay: (_r, m) => said.push(m), now: () => t });
  const { room, p1, p2, p3 } = setupPlaying(mgr);
  const g = room.game;
  const a = actorOf(g);
  const other = [p1, p2, p3].find((p) => p.id !== a);
  const third = [p1, p2, p3].find((p) => p.id !== a && p.id !== other.id);
  assert.throws(() => mgr.poke(room, a), (e) => e.code === 'POKE_TARGET' && e.message === '재촉할 사람이 없어요');
  assert.throws(() => mgr.poke(room, other.id), (e) => e.code === 'POKE_EARLY' && e.message === '조금만 기다려 줘요');
  t += 10_000;
  mgr.poke(room, other.id);
  assert.deepEqual(said.pop(), { playerId: other.id, phraseId: 12, targetId: a, poke: true });
  t += 1000;
  assert.throws(() => mgr.poke(room, third.id), (e) => e.code === 'POKE_COOLDOWN' && e.message === '방금 재촉했어요');
  t += 6000;
  mgr.poke(room, third.id);
  room.players.get(a).isBot = true; // 봇(또는 자동 조종) 대상 거부
  t += 7000;
  assert.throws(() => mgr.poke(room, other.id), (e) => e.code === 'POKE_TARGET');
  mgr.destroyRoom(room);
  const m2 = new RoomManager({ rng: createSeededRng(7), onRoomUpdate() {}, onGameUpdate() {} });
  const r2 = m2.createRoom('A');
  assert.throws(() => m2.poke(r2.room, r2.player.id), (e) => e.code === 'NO_GAME');
});

test('V3 rooms: 방 옵션 - 방장만/로비에서만, 게임 rules 로 전달', () => {
  const { mgr } = makeManager();
  const { room, player: host } = mgr.createRoom('A');
  const { player: g2 } = mgr.joinRoom(room.code, 'B');
  const { player: g3 } = mgr.joinRoom(room.code, 'C');
  assert.deepEqual(mgr.roomView(room).options, { chaosEvents: true, ghostMeddle: true });
  assert.throws(() => mgr.setOptions(room, g2.id, { chaosEvents: false }), (e) => e.code === 'NOT_HOST');
  mgr.setOptions(room, host.id, { chaosEvents: false, ghostMeddle: 'nope' });
  assert.deepEqual(room.options, { chaosEvents: false, ghostMeddle: true });
  mgr.setOptions(room, host.id, { ghostMeddle: false });
  mgr.selectCharacter(room, host.id, 'KZM');
  mgr.selectCharacter(room, g2.id, 'DULI');
  mgr.selectCharacter(room, g3.id, 'GAMJA');
  mgr.setReady(room, g2.id, true);
  mgr.setReady(room, g3.id, true);
  mgr.startGame(room, host.id);
  assert.equal(room.game.rules.events, false);
  assert.equal(room.game.rules.ghost, false);
  assert.equal(room.game.rules.will, true);
  assert.equal(room.game.rules.id, 'v3');
  assert.throws(() => mgr.setOptions(room, host.id, { chaosEvents: true }), (e) => e.code === 'IN_GAME');
  mgr.destroyRoom(room);
});

test('V3 rooms: 유언장 타이머 (4인) - 사람 주인은 willMs 뒤 기본 해결', async () => {
  const { mgr } = makeManager({ willMs: 20 });
  const { room, player: p1 } = mgr.createRoom('A');
  const others = ['B', 'C', 'D'].map((n) => mgr.joinRoom(room.code, n).player);
  const chars = ['KZM', 'DULI', 'GAMJA', 'JIPPER'];
  [p1, ...others].forEach((p, i) => mgr.selectCharacter(room, p.id, chars[i]));
  others.forEach((p) => mgr.setReady(room, p.id, true));
  mgr.startGame(room, p1.id);
  const g = room.game;
  const a = actorOf(g);
  const victim = g.order.find((id) => id !== a);
  g.players[a].hand = [{ uid: 'k', id: 'stick' }];
  g.players[victim].hp = 1;
  g.players[victim].hand = [{ uid: 'x1', id: 'pipe' }, { uid: 'x2', id: 'pipe' }, { uid: 'x3', id: 'guitar' }];
  mgr.handleAction(room, a, { type: 'attack', cardId: 'k', targetId: victim });
  assert.equal(g.wills.length, 1);
  assert.ok(room.willTimers.has(victim));
  await wait(50);
  assert.equal(g.wills.length, 0);
  assert.equal(room.willTimers.size, 0);
  // 오프라인 주인의 유언장은 즉시 기본 해결
  const a2 = actorOf(g);
  const v2 = g.order.find((id) => id !== a2 && g.players[id].alive);
  g.players[a2].hand = [{ uid: 'k2', id: 'stick' }];
  g.players[a2].itemUsedTurn = false;
  g.players[v2].hp = 1;
  g.players[v2].hand = [{ uid: 'y1', id: 'pipe' }, { uid: 'y2', id: 'pipe' }, { uid: 'y3', id: 'guitar' }];
  room.players.get(v2).connected = false;
  if (g.pending) mgr.handleAction(room, actorOf(g), { type: 'defend', cardIds: [] });
  if (actorOf(g) === a2 && g.players[v2].alive) {
    mgr.handleAction(room, a2, { type: 'attack', cardId: 'k2', targetId: v2 });
    assert.equal(g.wills.length, 0);
    assert.equal(room.willTimers.size, 0);
  }
  mgr.destroyRoom(room);
});

test('V3 rooms: 게임 종료 → 전적/한 판 더 (봇 자동 찬성, 만장일치 후 지연 시작, 참가 시 취소)', async () => {
  const { mgr } = makeManager({ rematchDelayMs: 20 });
  const { room, player: host } = mgr.createRoom('A');
  const { player: g2 } = mgr.joinRoom(room.code, 'B');
  const bot = mgr.addBot(room, host.id);
  mgr.selectCharacter(room, host.id, ['KZM', 'DULI', 'SETER', 'GAMJA', 'JIPPER'].find((c) => ![...room.players.values()].some((p) => p.charId === c)));
  mgr.selectCharacter(room, g2.id, ['KZM', 'DULI', 'SETER', 'GAMJA', 'JIPPER'].find((c) => ![...room.players.values()].some((p) => p.charId === c)));
  mgr.setReady(room, g2.id, true);
  assert.throws(() => mgr.voteRematch(room, host.id, true), (e) => e.code === 'NO_REMATCH');
  mgr.startGame(room, host.id);
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  room.botSeq++;
  finishWith(mgr, room, host.id);
  assert.equal(room.status, 'lobby');
  let v = mgr.roomView(room);
  assert.equal(v.series.games, 1);
  assert.deepEqual(v.series.wins, [{ id: host.id, n: 1 }]);
  assert.equal(v.series.streak, null);
  assert.equal(v.lastWinnerId, host.id);
  assert.deepEqual(v.rematch, { votes: [bot.id], startAt: null });
  assert.equal(typeof v.serverNow, 'number');
  mgr.voteRematch(room, host.id, true);
  assert.equal(room.rematch.startAt, null);
  mgr.voteRematch(room, g2.id, true);
  assert.ok(room.rematch.startAt);
  // 카운트다운 중 새 사람 참가 → 취소
  const { player: late } = mgr.joinRoom(room.code, 'Z');
  assert.equal(room.rematch.startAt, null);
  mgr.leave(room, late.id);
  assert.ok(room.rematch.startAt); // 다시 만장일치
  mgr.voteRematch(room, g2.id, false);
  assert.equal(room.rematch.startAt, null);
  mgr.voteRematch(room, g2.id, true);
  await wait(50);
  assert.equal(room.status, 'playing');
  assert.equal(room.rematch, null);
  assert.equal(room.game.status, 'active');
  if (room.botTimer) { clearTimeout(room.botTimer); room.botTimer = null; }
  room.botSeq++;
  finishWith(mgr, room, host.id);
  v = mgr.roomView(room);
  assert.equal(v.series.games, 2);
  assert.deepEqual(v.series.streak, { id: host.id, n: 2 });
  mgr.destroyRoom(room);
});

test('V3 rooms: 광탈 보상 - 4인 이상이면 직전 판 첫 탈락자가 선공', () => {
  for (const n of [3, 4]) {
    const base = createSeededRng(9);
    const mgr = new RoomManager({ rng: { ...base, shuffle: (a) => a.slice() }, paceFactor: 0, onRoomUpdate() {}, onGameUpdate() {} });
    const { room, player: host } = mgr.createRoom('A');
    const others = [];
    for (let i = 1; i < n; i++) others.push(mgr.joinRoom(room.code, `P${i}`).player);
    const chars = ['KZM', 'DULI', 'GAMJA', 'JIPPER'];
    [host, ...others].forEach((p, i) => mgr.selectCharacter(room, p.id, chars[i]));
    others.forEach((p) => mgr.setReady(room, p.id, true));
    const last = others[others.length - 1];
    room.lastResult = { winnerId: host.id, firstOutId: last.id };
    mgr.startGame(room, host.id);
    assert.equal(room.game.order[0], n >= 4 ? last.id : host.id, `${n}인`);
    mgr.destroyRoom(room);
  }
});
