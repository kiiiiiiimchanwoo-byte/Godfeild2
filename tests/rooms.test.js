/**
 * RoomManager 단위 테스트 — 감사에서 확정된 네트워크/방 관리 버그의 회귀 방지.
 * 실행: node --test tests/rooms.test.js (npm test 에 포함)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BALANCE, SPEC_BASELINE } from '../server/game/characters.js';

// 규칙 테스트는 명세 원본 수치 기준으로 고정 (밸런스 패치 수치와 독립)
Object.assign(BALANCE, SPEC_BASELINE);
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

test('게임 종료 시 유령(연결 끊긴 채 종료) 자동 제거 (회귀)', () => {
  const { mgr } = makeManager();
  const { room, p1, p2, p3 } = setupPlaying(mgr);
  // p3 연결 끊김 (게임 중 → 자리 유지)
  mgr.handleDisconnect(room, p3.id);
  // p3, p2 빈사 상태에서 KZM 궁극기로 게임 종료
  room.game.players[p2.id].hp = 2;
  room.game.players[p3.id].hp = 2;
  const ids = [p1.id, p2.id, p3.id];
  for (let i = 0; i < 5 && room.game.order[room.game.currentIdx] !== p1.id; i++) {
    mgr.handleAction(room, room.game.order[room.game.currentIdx], { type: 'pass' });
  }
  mgr.handleAction(room, p1.id, { type: 'ultimate' });
  assert.equal(room.game.status, 'ended');
  // 로비 복귀 시 오프라인이던 p3 는 제거되어야 함
  assert.equal(room.status, 'lobby');
  assert.equal(room.players.has(p3.id), false);
  assert.equal(room.players.has(p1.id), true);
  assert.equal(room.players.has(p2.id), true);
});

test('KZM 무료 행동(헌금 회복)은 턴 타이머를 재장전하지 않음 (회귀)', () => {
  const { mgr } = makeManager();
  const { room, p1, p2, p3 } = setupPlaying(mgr);
  // KZM 턴으로 돌리고 궁극기 → 헌금 확보
  for (let i = 0; i < 5 && room.game.order[room.game.currentIdx] !== p1.id; i++) {
    mgr.handleAction(room, room.game.order[room.game.currentIdx], { type: 'pass' });
  }
  mgr.handleAction(room, p1.id, { type: 'ultimate' }); // 전원 -3, 턴 종료
  // 다시 KZM 턴으로
  for (let i = 0; i < 5 && room.game.order[room.game.currentIdx] !== p1.id; i++) {
    mgr.handleAction(room, room.game.order[room.game.currentIdx], { type: 'pass' });
  }
  const deadlineBefore = room.deadline;
  const seqBefore = room.timerSeq;
  // 무료 행동: 턴 유지 → 타이머/데드라인 불변이어야 함
  mgr.handleAction(room, p1.id, { type: 'skill' });
  assert.equal(room.deadline, deadlineBefore);
  assert.equal(room.timerSeq, seqBefore);
  // 메인 행동(턴 종료) → 타이머 재장전
  mgr.handleAction(room, p1.id, { type: 'pass' });
  assert.notEqual(room.timerSeq, seqBefore);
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
