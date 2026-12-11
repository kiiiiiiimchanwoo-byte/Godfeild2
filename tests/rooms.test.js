/**
 * RoomManager 단위 테스트 — 감사에서 확정된 네트워크/방 관리 버그의 회귀 방지.
 * 실행: node --test tests/rooms.test.js (npm test 에 포함)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RoomManager } from '../server/rooms.js';
import { createSeededRng } from '../server/game/rng.js';

function makeManager(overrides = {}) {
  let fakeNow = 1_000_000;
  const mgr = new RoomManager({
    rng: createSeededRng(7),
    turnTimeMs: 60_000,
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
  assert.equal(g.players[p2.id].hp, 30 - 8);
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
  assert.equal(g.players[p2.id].hp, 30 - (8 - 6)); // 방패로 막음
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
