/**
 * 봇 AI + 봇전(RoomManager) 테스트.
 * 실행: node --test tests/bot.test.js (npm test 에 포함)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createGame, applyAction, actorId, RULES_CLASSIC, RULES_V3, GameError, resolveWillDefault, drainEvents,
} from '../server/game/engine.js';
import { chooseBotAction, chooseBotGhostAction } from '../server/game/bot.js';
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
      assert.ok(++guard < 3000, '게임이 끝나지 않음');
      const actor = actorId(state);
      const action = chooseBotAction(state, actor, rng);
      applyAction(state, actor, action, rng, NOW); // 봇이 규칙 위반 행동을 고르면 여기서 throw
    }
    assert.equal(state.status, 'ended');
  }
});

function fixedGame(chars) {
  const rng = createSeededRng(1);
  const roster = chars.map((c, i) => ({ id: 'ABC'[i], nickname: 'ABC'[i], charId: c }));
  return createGame(roster, { ...rng, shuffle: (a) => a.slice() }, NOW, { rules: RULES_CLASSIC });
}

test('봇 AI: 무기로 막타가 가능하면 그 적을 노린다', () => {
  const rng = createSeededRng(1);
  const state = fixedGame(['JIPPER', 'KZM', 'DULI']);
  state.players.A.hand = [{ uid: 'w', id: 'sword' }];
  state.players.C.hp = 3;
  state.players.C.hand = [];
  const action = chooseBotAction(state, 'A', rng);
  assert.deepEqual(action, { type: 'attack', cardId: 'w', targetId: 'C' });
});

test('봇 AI: 방어는 공격을 다 막는 가장 작은 방어구를 고르고, 관통이면 아무것도 안 쓴다', () => {
  const rng = createSeededRng(1);
  const state = fixedGame(['JIPPER', 'KZM', 'DULI']);
  state.players.A.hand = [{ uid: 'w', id: 'keyboard' }];       // 5
  state.players.B.hand = [
    { uid: 'a1', id: 'lid' }, { uid: 'a2', id: 'shield' }, { uid: 'a3', id: 'cardboard' }, { uid: 'x', id: 'stick' },
  ];
  applyAction(state, 'A', { type: 'attack', cardId: 'w', targetId: 'B' }, rng, NOW);
  assert.deepEqual(chooseBotAction(state, 'B', rng), { type: 'defend', cardIds: ['a2'] }); // 6 ≥ 5
  state.pending.atk = 9;
  assert.deepEqual(chooseBotAction(state, 'B', rng), { type: 'defend', cardIds: ['a2', 'a3'] }); // 6+3
  state.pending.pierce = true;
  assert.deepEqual(chooseBotAction(state, 'B', rng), { type: 'defend', cardIds: [] });
});

test('봇 AI: 무기가 없고 할 게 없으면 기도한다', () => {
  const rng = createSeededRng(1);
  const state = fixedGame(['JIPPER', 'KZM', 'DULI']);
  state.players.A.hand = [{ uid: 'a', id: 'lid' }];
  assert.deepEqual(chooseBotAction(state, 'A', rng), { type: 'pray' });
});

/* ───────────── RoomManager 봇전 ───────────── */

function makeManager(opts = {}) {
  const updates = [];
  const mgr = new RoomManager({
    rng: createSeededRng(5),
    botDelayMs: 1,
    paceFactor: 0,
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
    if (g.status === 'active' && actorId(g) === host.id) {
      // 사람은 계속 패스/무방어 → 봇끼리 결판
      mgr.handleAction(room, host.id, g.pending ? { type: 'defend', cardIds: [] } : { type: 'pass' });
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

/* ═══════════════════════ V3 봇 (FUN_SPEC 5.3) ═══════════════════════ */

function fixedV3(chars, rules = {}) {
  const rng = createSeededRng(1);
  const roster = chars.map((c, i) => ({ id: 'ABCDE'[i], nickname: 'ABCDE'[i], charId: c, isBot: true }));
  return createGame(roster, { ...rng, shuffle: (a) => a.slice() }, NOW, { rules: { ...RULES_V3, events: false, ...rules } });
}
const hand = (state, id, cards) => { state.players[id].hand = cards.map((c, i) => ({ uid: `${id}${i}`, id: c })); };

test('V3 봇: PREP(아이템 1장) → MAIN(같은 턴 공격)', () => {
  const rng = createSeededRng(3);
  const s = fixedV3(['DULI', 'KZM', 'JIPPER']);
  s.players.A.hp = 15;
  hand(s, 'A', ['bandage', 'sword']);
  const a1 = chooseBotAction(s, 'A', rng);
  assert.deepEqual(a1, { type: 'use', cardId: 'A0' });
  applyAction(s, 'A', a1, rng, NOW);
  assert.equal(s.order[s.currentIdx], 'A');
  const a2 = chooseBotAction(s, 'A', rng);
  assert.equal(a2.type, 'attack');
  assert.equal(a2.cardId, 'A1');
  applyAction(s, 'A', a2, rng, NOW);
});

test('V3 봇: 묶음 막타는 죽이는 가장 작은 장수', () => {
  const rng = createSeededRng(3);
  const s = fixedV3(['DULI', 'KZM', 'JIPPER']);
  hand(s, 'A', ['pipe', 'pipe', 'pipe']);
  s.players.C.hp = 8;
  hand(s, 'C', []);
  assert.deepEqual(chooseBotAction(s, 'A', rng), { type: 'attack', cardIds: ['A0', 'A1'], targetId: 'C' });
  s.players.C.hp = 4;
  assert.deepEqual(chooseBotAction(s, 'A', rng), { type: 'attack', cardId: 'A0', targetId: 'C' });
});

test('V3 봇: 정전이면 손패 많은 적도 막타 공격 / 휴진이면 회복 카드 안 씀', () => {
  const rng = createSeededRng(3);
  const s = fixedV3(['DULI', 'KZM', 'JIPPER']);
  hand(s, 'A', ['sword']);
  s.players.B.hp = 8;
  hand(s, 'B', ['lid', 'lid', 'lid', 'lid', 'lid']);
  s.chaos.id = 'blackout';
  assert.deepEqual(chooseBotAction(s, 'A', rng), { type: 'attack', cardId: 'A0', targetId: 'B' });

  const c = fixedV3(['KZM', 'DULI', 'JIPPER']);
  c.players.A.hp = 8;
  hand(c, 'A', ['bandage', 'firstaid']);
  c.chaos.id = 'closed';
  assert.deepEqual(chooseBotAction(c, 'A', rng), { type: 'pray' });
});

test('V3 봇 방어: 책임 전가는 HP 최고에게 / 칼방어 부분집합 / 2인이면 되돌림', () => {
  const rng = createSeededRng(3);
  const s = fixedV3(['DULI', 'KZM', 'JIPPER', 'SETER']);
  hand(s, 'A', ['sword']);
  hand(s, 'B', ['blame', 'shield']);
  s.players.C.hp = 20;
  applyAction(s, 'A', { type: 'attack', cardId: 'A0', targetId: 'B' }, rng, NOW);
  assert.deepEqual(chooseBotAction(s, 'B', rng), { type: 'defend', cardIds: ['B0'], targetId: 'D' });

  const p = fixedV3(['DULI', 'KZM', 'JIPPER']);
  hand(p, 'A', ['keyboard']);
  hand(p, 'B', ['vest', 'cardboard', 'lid', 'shield']);
  applyAction(p, 'A', { type: 'attack', cardId: 'A0', targetId: 'B' }, rng, NOW);
  assert.deepEqual(chooseBotAction(p, 'B', rng), { type: 'defend', cardIds: ['B1', 'B2'] }); // 3+2 = 5 칼방어

  const t = fixedV3(['DULI', 'KZM', 'JIPPER']);
  t.players.C.alive = false; t.players.C.hp = 0;
  hand(t, 'A', ['sword']);
  hand(t, 'B', ['blame']);
  applyAction(t, 'A', { type: 'attack', cardId: 'A0', targetId: 'B' }, rng, NOW);
  assert.deepEqual(chooseBotAction(t, 'B', rng), { type: 'defend', cardIds: ['B0'] });
});

test('V3 유령 봇: 우승 픽(HP 최고) → 충전되면 찜', () => {
  const rng = createSeededRng(3);
  const s = fixedV3(['DULI', 'KZM', 'JIPPER', 'SETER']);
  hand(s, 'A', ['stick']);
  hand(s, 'B', []);
  s.players.B.hp = 1;
  s.players.D.hp = 30;
  applyAction(s, 'A', { type: 'attack', cardId: 'A0', targetId: 'B' }, rng, NOW);
  assert.equal(chooseBotGhostAction(s, 'A', rng), null); // 살아 있으면 없음
  const pick = chooseBotGhostAction(s, 'B', rng);
  assert.equal(pick.type, 'pick');
  applyAction(s, 'B', pick, rng, NOW);
  // 죽은 그 턴(chargedTurn == turnCount)에는 찜하지 않는다
  s.players.B.ghost.chargedTurn = s.turnCount;
  assert.equal(chooseBotGhostAction(s, 'B', rng), null);
  applyAction(s, 'C', { type: 'pass' }, rng, NOW);
  const h = chooseBotGhostAction(s, 'B', rng);
  assert.equal(h.type, 'haunt');
  applyAction(s, 'B', h, rng, NOW);
  assert.equal(s.players.B.ghost.charge, 0);
});

test('V3 봇 합법성 퍼즈: 이벤트+유령 켠 300판(3/4/5인) - fallback 0, 미종료 0', () => {
  const rng = createSeededRng(2026);
  let fallbacks = 0;
  for (let g = 0; g < 300; g++) {
    const n = 3 + (g % 3);
    const roster = rng.shuffle(CHARACTER_IDS).slice(0, n).map((c, i) => ({ id: `B${i}`, nickname: `B${i}`, charId: c, isBot: true }));
    const state = createGame(roster, rng, NOW, { rules: RULES_V3 });
    let guard = 0;
    while (state.status === 'active') {
      assert.ok(++guard < 3000, '게임이 끝나지 않음');
      for (const id of state.order) {
        for (let k = 0; k < 2; k++) {
          const ga = chooseBotGhostAction(state, id, rng);
          if (!ga) break;
          try { applyAction(state, id, ga, rng, NOW); } catch (e) { if (!(e instanceof GameError)) throw e; fallbacks++; break; }
        }
      }
      while (state.wills.length) resolveWillDefault(state, state.wills[0].fromId, rng, NOW);
      if (state.status !== 'active') break;
      const actor = actorId(state);
      try { applyAction(state, actor, chooseBotAction(state, actor, rng), rng, NOW); } catch (e) {
        if (!(e instanceof GameError)) throw e;
        fallbacks++;
        applyAction(state, actor, state.pending ? { type: 'defend', cardIds: [] } : { type: 'pass' }, rng, NOW);
      }
      drainEvents(state);
    }
    assert.equal(state.status, 'ended');
    assert.ok(state.winnerId, '무승부 없음');
  }
  assert.equal(fallbacks, 0);
});
