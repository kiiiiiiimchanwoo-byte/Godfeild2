/**
 * 봇 AI + 봇전(RoomManager) 테스트.
 * 실행: node --test tests/bot.test.js (npm test 에 포함)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGame, applyAction, currentPlayer } from '../server/game/engine.js';
import { chooseBotAction } from '../server/game/bot.js';
import { createSeededRng } from '../server/game/rng.js';
import { CHARACTER_IDS } from '../server/game/characters.js';
import { RoomManager } from '../server/rooms.js';

const NOW = () => 1_700_000_000_000;

test('봇 AI: 전원 봇인 게임 2,000판 — 잘못된 행동 0건, 전부 정상 종료', () => {
  const rng = createSeededRng(99);
  for (let g = 0; g < 2000; g++) {
    const n = 3 + (g % 3);
    const roster = rng.shuffle(CHARACTER_IDS).slice(0, n).map((c, i) => ({ id: `B${i}`, nickname: `B${i}`, charId: c, isBot: true }));
    const state = createGame(roster, rng, NOW);
    let guard = 0;
    while (state.status === 'active') {
      assert.ok(++guard < 1000, '게임이 끝나지 않음');
      const me = currentPlayer(state);
      const action = chooseBotAction(state, me.id, rng);
      applyAction(state, me.id, action, rng, NOW); // 봇이 규칙 위반 행동을 고르면 여기서 throw
    }
    assert.equal(state.status, 'ended');
  }
});

test('봇 AI: 기본 공격 막타가 가능하면 그 적을 노린다', () => {
  const rng = createSeededRng(1);
  const state = createGame([
    { id: 'A', nickname: 'A', charId: 'SETER' },
    { id: 'B', nickname: 'B', charId: 'KZM' },
    { id: 'C', nickname: 'C', charId: 'DULI' },
  ], { ...rng, shuffle: (a) => a.slice() }, NOW);
  state.players.C.hp = 3;
  const action = chooseBotAction(state, 'A', rng);
  assert.deepEqual(action, { type: 'basic', targetId: 'C' });
});

/* ───────────── RoomManager 봇전 ───────────── */

function makeManager(opts = {}) {
  const updates = [];
  const mgr = new RoomManager({
    rng: createSeededRng(5),
    botDelayMs: 1,
    turnTimeMs: 60_000,
    onRoomUpdate: () => {},
    onGameUpdate: (room) => updates.push(room.game?.turnCount),
    ...opts,
  });
  return { mgr, updates };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('봇 추가/제거: 방장만, 로비에서만, 최대 5명, 고유 캐릭터 자동 배정 + 준비 완료', () => {
  const { mgr } = makeManager();
  const { room, player: host } = mgr.createRoom('A');
  const { player: guest } = mgr.joinRoom(room.code, 'B');
  assert.throws(() => mgr.addBot(room, guest.id), (e) => e.code === 'NOT_HOST');
  const bots = [mgr.addBot(room, host.id), mgr.addBot(room, host.id), mgr.addBot(room, host.id)];
  assert.throws(() => mgr.addBot(room, host.id), (e) => e.code === 'ROOM_FULL');
  const chars = bots.map((b) => b.charId);
  assert.equal(new Set(chars).size, 3);
  assert.ok(bots.every((b) => b.isBot && b.ready));
  assert.throws(() => mgr.removeBot(room, guest.id, bots[0].id), (e) => e.code === 'NOT_HOST');
  assert.throws(() => mgr.removeBot(room, host.id, guest.id), (e) => e.code === 'NO_BOT');
  mgr.removeBot(room, host.id, bots[0].id);
  assert.equal(room.players.size, 4);
  assert.ok(mgr.roomView(room).players.some((p) => p.isBot));
});

test('사람이 봇의 캐릭터를 고르면 봇이 다른 캐릭터로 양보한다', () => {
  const { mgr } = makeManager();
  const { room, player: host } = mgr.createRoom('A');
  const bot = mgr.addBot(room, host.id);
  const botChar = bot.charId;
  mgr.selectCharacter(room, host.id, botChar);
  assert.equal(room.players.get(host.id).charId, botChar);
  assert.ok(bot.charId && bot.charId !== botChar);
});

test('봇전 완주: 사람 1 + 봇 2, 봇 턴은 서버가 자동 진행, 종료 후 로비 복귀 시 봇 유지·준비 상태', async () => {
  const { mgr } = makeManager();
  const { room, player: host } = mgr.createRoom('A');
  mgr.addBot(room, host.id);
  mgr.addBot(room, host.id);
  mgr.selectCharacter(room, host.id, [...['KZM', 'DULI', 'SETER', 'GAMJA', 'JIPPER']].find(
    (c) => ![...room.players.values()].some((p) => p.charId === c)));
  mgr.startGame(room, host.id);
  for (let i = 0; i < 2000 && room.status === 'playing'; i++) {
    const g = room.game;
    if (g.status === 'active' && currentPlayer(g).id === host.id) {
      mgr.handleAction(room, host.id, { type: 'pass' }); // 사람은 계속 패스 → 봇끼리 결판
    }
    await sleep(2);
  }
  assert.equal(room.status, 'lobby');
  assert.equal(room.game.status, 'ended');
  assert.equal(room.players.size, 3);
  assert.ok([...room.players.values()].filter((p) => p.isBot).every((p) => p.ready));
  assert.equal(room.hostId, host.id);
  mgr.destroyRoom(room);
});

test('봇만 남으면 방 삭제 (로비 퇴장 / 게임 중 퇴장 / 로비 연결 끊김)', () => {
  const { mgr } = makeManager();
  const a = mgr.createRoom('A');
  mgr.addBot(a.room, a.player.id);
  mgr.leave(a.room, a.player.id);
  assert.equal(mgr.rooms.has(a.room.code), false);

  const b = mgr.createRoom('B');
  mgr.addBot(b.room, b.player.id);
  mgr.addBot(b.room, b.player.id);
  mgr.selectCharacter(b.room, b.player.id, CHARACTER_IDS.find((c) => ![...b.room.players.values()].some((p) => p.charId === c)));
  mgr.startGame(b.room, b.player.id);
  mgr.leave(b.room, b.player.id);
  assert.equal(mgr.rooms.has(b.room.code), false);
  assert.equal(b.room.botTimer === null || b.room.botTimer === undefined || b.room.botSeq > 0, true);

  const c = mgr.createRoom('C');
  mgr.addBot(c.room, c.player.id);
  mgr.handleDisconnect(c.room, c.player.id);
  assert.equal(mgr.rooms.has(c.room.code), false);
});

test('방장이 나가면 방장은 봇이 아닌 사람에게 승계', () => {
  const { mgr } = makeManager();
  const { room, player: host } = mgr.createRoom('A');
  mgr.addBot(room, host.id);
  const { player: guest } = mgr.joinRoom(room.code, 'B');
  mgr.leave(room, host.id);
  assert.equal(room.hostId, guest.id);
});
