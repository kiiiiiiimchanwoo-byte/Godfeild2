/**
 * CHAOS FIELD 엔진 유닛 테스트 — 카드 전투 규칙과 캐릭터 패시브를 결정적으로 검증.
 * 실행: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BALANCE as B } from '../server/game/characters.js';
import { START_HAND, HAND_MAX, PRAY_DRAW, POISON, buildDeck, CARDS } from '../server/game/cards.js';
import {
  createGame, applyAction, forfeit, publicState, currentPlayer, actorId, COLLAPSE_TURN, RULES_CLASSIC,
  RULES_V3, weaponAtk, eventsFor, resolveWillDefault, drainEvents,
} from '../server/game/engine.js';
import { drawEvent } from '../server/game/chaos.js';
import { buildRecap } from '../server/game/recap.js';
import { paceMs } from '../server/game/pacing.js';
import { HEAT, GHOST, TICKER_DMG, PERFECT_DMG, SWING, GRUDGE, WILL_MS } from '../server/game/cards.js';
import { chooseBotAction, chooseBotGhostAction } from '../server/game/bot.js';
import { createSeededRng } from '../server/game/rng.js';

/**
 * 스크립트 RNG: 확률값(pct)별 결과 큐를 미리 지정한다.
 * - chance(100) → 항상 true, chance(0) → 항상 false (큐 소비 없음)
 * - 그 외 pct: queues.chance[pct] 큐에서 pop, 비면 기본 false
 * - shuffle: 순서 유지 (턴 순서 = roster 순서)
 * - pick: queues.pickIndex 큐에서 pop한 인덱스, 비면 0
 */
function scriptedRng(script = {}) {
  const chanceQ = {};
  for (const [pct, arr] of Object.entries(script.chance || {})) chanceQ[pct] = [...arr];
  const pickQ = [...(script.pickIndex || [])];
  return {
    calls: { chance: [] },
    chance(pct) {
      if (pct >= 100) return true;
      if (pct <= 0) return false;
      this.calls.chance.push(pct);
      const q = chanceQ[pct];
      return q && q.length ? q.shift() : false;
    },
    int(min) { return min; },
    pick(arr) {
      const idx = pickQ.length ? pickQ.shift() : 0;
      return arr[idx % arr.length];
    },
    shuffle(arr) { return arr.slice(); },
  };
}

const NOW = () => 1700000000000;
let seq = 0;

/** 덱은 기본적으로 냄비 뚜껑만 (드로우 결과 예측용) */
function makeGame(chars, { rng = scriptedRng(), deck = Array(200).fill('lid'), rules = RULES_CLASSIC } = {}) {
  const roster = chars.map((c, i) => ({ id: `P${i}`, nickname: `P${i}`, charId: c }));
  return createGame(roster, rng, NOW, { deck, rules });
}

/** 손패를 지정한 카드로 교체. uid 는 `${pid}:${index}` */
function setHand(state, pid, ids) {
  state.players[pid].hand = ids.map((id, i) => ({ uid: `${pid}:${i}`, id }));
}

function act(state, pid, action, rng = scriptedRng()) {
  return applyAction(state, pid, { actionId: `a${++seq}`, ...action }, rng, NOW);
}

/** 현재 턴 플레이어가 pid 가 될 때까지 패스 */
function passUntil(state, pid) {
  for (let i = 0; i < 20 && currentPlayer(state).id !== pid; i++) act(state, currentPlayer(state).id, { type: 'pass' });
  assert.equal(currentPlayer(state).id, pid);
}

const errCode = (code) => (e) => e.code === code;

/* ═══════════ 기본 규칙 ═══════════ */

test('게임 생성: HP 30, 시작 손패 6장 + 첫 턴 드로우 1장, 3~5인, 턴 순서', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  assert.deepEqual(g.order, ['P0', 'P1', 'P2']);
  for (const p of Object.values(g.players)) assert.equal(p.hp, 30);
  assert.equal(g.players.P0.hand.length, START_HAND + 1);
  assert.equal(g.players.P1.hand.length, START_HAND);
  assert.equal(g.deck.length, 200 - START_HAND * 3 - 1);
  assert.throws(() => makeGame(['JIPPER', 'SETER']), errCode('BAD_PLAYER_COUNT'));
  assert.throws(() => makeGame(['JIPPER', 'SETER', 'GAMJA', 'DULI', 'KZM', 'KZM']), errCode('BAD_PLAYER_COUNT'));
});

test('기본 덱: 카드 정의의 장수 합만큼 들어 있고 무기/방어구/아이템이 모두 있다', () => {
  const deck = buildDeck();
  const total = Object.values(CARDS).reduce((s, c) => s + c.count, 0);
  assert.equal(deck.length, total);
  for (const type of ['weapon', 'armor', 'item']) {
    assert.ok(deck.some((id) => CARDS[id].type === type), type);
  }
});

test('손패는 본인에게만 보이고, 다른 사람은 장수만 보인다', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  const v0 = publicState(g, null, 'P0');
  const v1 = publicState(g, null, 'P1');
  assert.equal(v0.hand.length, g.players.P0.hand.length);
  assert.deepEqual(v1.hand, g.players.P1.hand);
  assert.equal(v1.players.P0.handCount, g.players.P0.hand.length);
  assert.equal(v1.players.P0.hand, undefined);
  assert.deepEqual(publicState(g).hand, []);
});

test('자신의 턴이 아니면 행동 불가 / 자기 자신 공격 불가 / 손패에 없는 카드 불가', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', ['sword']);
  assert.throws(() => act(g, 'P1', { type: 'attack', cardId: 'P1:0', targetId: 'P0' }), errCode('NOT_YOUR_TURN'));
  assert.throws(() => act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P0' }), errCode('SELF_TARGET'));
  assert.throws(() => act(g, 'P0', { type: 'attack', cardId: 'P0:0' }), errCode('NO_TARGET'));
  assert.throws(() => act(g, 'P0', { type: 'attack', cardId: 'P1:0', targetId: 'P1' }), errCode('NO_CARD'));
  assert.throws(() => act(g, 'P0', { type: 'attack', cardId: 'nope', targetId: 'P1' }), errCode('NO_CARD'));
  assert.throws(() => act(g, 'P0', { type: 'fly' }), errCode('BAD_ACTION'));
});

test('무기가 아닌 카드로는 공격 불가, 아이템이 아닌 카드는 사용 불가', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['lid', 'bandage', 'sword']);
  assert.throws(() => act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' }), errCode('NOT_WEAPON'));
  assert.throws(() => act(g, 'P0', { type: 'attack', cardId: 'P0:1', targetId: 'P1' }), errCode('NOT_WEAPON'));
  assert.throws(() => act(g, 'P0', { type: 'use', cardId: 'P0:2' }), errCode('NOT_ITEM'));
});

test('중복 actionId 는 무시된다 / 실패한 행동의 actionId 는 기록되지 않는다', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  const rng = scriptedRng();
  applyAction(g, 'P0', { actionId: 'x', type: 'pass' }, rng, NOW);
  assert.equal(currentPlayer(g).id, 'P1');
  assert.deepEqual(applyAction(g, 'P0', { actionId: 'x', type: 'pass' }, rng, NOW), { duplicate: true });
  assert.equal(currentPlayer(g).id, 'P1');

  setHand(g, 'P1', ['sword']);
  setHand(g, 'P2', []);
  assert.throws(() => applyAction(g, 'P1', { actionId: 'y', type: 'attack', cardId: 'P1:0' }, rng, NOW), errCode('NO_TARGET'));
  applyAction(g, 'P1', { actionId: 'y', type: 'attack', cardId: 'P1:0', targetId: 'P2' }, rng, NOW);
  assert.equal(g.players.P2.hp < 30, true);
});

/* ═══════════ 공격 / 방어 ═══════════ */

test('무기 공격: 상대에게 방어구가 있으면 방어 대기 → 피해 = 공격력 - 방어력', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['sword']);           // 공격 8
  setHand(g, 'P1', ['vest', 'stick']);   // 방어 4
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(g.pending.targetId, 'P1');
  assert.equal(actorId(g), 'P1');
  assert.equal(currentPlayer(g).id, 'P0');      // 아직 공격자의 턴
  assert.equal(g.players.P0.hand.length, 0);    // 무기는 이미 사용
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'] });
  assert.equal(g.players.P1.hp, 30 - (CARDS.sword.atk - CARDS.vest.def));
  // 남은 stick + P1 턴 시작 드로우 1장
  assert.deepEqual(g.players.P1.hand.map((c) => c.id), ['stick', 'lid']);
  assert.equal(g.pending, null);
  assert.equal(currentPlayer(g).id, 'P1');      // 공격자 턴 종료
  assert.ok(g.discard.includes('sword') && g.discard.includes('vest'));
});

test('방어구 여러 장은 합산, 공격력 이상이면 피해 0 (block)', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['guitar']);                 // 6
  setHand(g, 'P1', ['lid', 'cardboard', 'lid']); // 2 + 3 + 2
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0', 'P1:1', 'P1:2'] });
  assert.equal(g.players.P1.hp, 30);
  assert.equal(g.players.P1.hand.length, 1); // 턴 시작 드로우만
});

test('방어구가 없으면 방어 대기 없이 바로 맞는다 / 방어 안 함(빈 선택)도 가능', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['keyboard']);
  setHand(g, 'P1', ['stick', 'bandage']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(g.pending, null);
  assert.equal(g.players.P1.hp, 30 - CARDS.keyboard.atk);

  setHand(g, 'P1', ['pipe']);
  setHand(g, 'P2', ['lid']);
  act(g, 'P1', { type: 'attack', cardId: 'P1:0', targetId: 'P2' });
  act(g, 'P2', { type: 'defend', cardIds: [] });
  assert.equal(g.players.P2.hp, 30 - CARDS.pipe.atk);
  assert.deepEqual(g.players.P2.hand.map((c) => c.id).slice(0, 1), ['lid']);
});

test('방어 대기 중: 다른 행동 불가, 공격받은 사람만 방어, 방어구만, 같은 카드 중복 불가', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['sword', 'stick']);
  setHand(g, 'P1', ['lid', 'stick']);
  setHand(g, 'P2', ['lid']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.throws(() => act(g, 'P0', { type: 'pass' }), errCode('WAIT_DEFENSE'));
  assert.throws(() => act(g, 'P2', { type: 'defend', cardIds: ['P2:0'] }), errCode('NOT_DEFENDING'));
  assert.throws(() => act(g, 'P1', { type: 'defend', cardIds: ['P1:1'] }), errCode('NOT_ARMOR'));
  assert.throws(() => act(g, 'P1', { type: 'defend', cardIds: ['P1:0', 'P1:0'] }), errCode('DUP_CARD'));
  assert.throws(() => act(g, 'P1', { type: 'pass' }), errCode('WAIT_DEFENSE'));
  assert.equal(g.players.P1.hand.length, 2); // 실패한 방어는 카드를 소모하지 않음
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'] });
  assert.equal(g.players.P1.hp, 30 - (CARDS.sword.atk - CARDS.lid.def));
});

test('관통 무기(레이저 포인터): 방어 대기 없이 그대로 피해', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['laser']);
  setHand(g, 'P1', ['shield']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(g.pending, null);
  assert.equal(g.players.P1.hp, 30 - CARDS.laser.atk);
  assert.equal(g.players.P1.hand[0].id, 'shield'); // 방패는 그대로
});

test('구르기: 공격을 완전히 피한다', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['hammer']);
  setHand(g, 'P1', ['roll']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'] });
  assert.equal(g.players.P1.hp, 30);
});

test('거울 방패: 막아낸 만큼 공격자에게 되돌린다', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['keyboard']); // 5
  setHand(g, 'P1', ['mirror']);   // 2 + 반사
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'] });
  assert.equal(g.players.P1.hp, 30 - (CARDS.keyboard.atk - CARDS.mirror.def));
  assert.equal(g.players.P0.hp, 30 - CARDS.mirror.def);
});

test('독 바른 단검: 피해를 주면 독 (매 턴 2, 3턴), 다 막으면 독 없음', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['dagger', 'dagger']);
  setHand(g, 'P1', []);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  // P1 턴이 바로 시작되면서 독 피해 1회
  assert.equal(g.players.P1.hp, 30 - CARDS.dagger.atk - POISON.damage);
  assert.ok(g.players.P1.statuses.some((s) => s.type === 'dot'));

  passUntil(g, 'P0');
  setHand(g, 'P2', ['lid', 'lid']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:1', targetId: 'P2' });
  act(g, 'P2', { type: 'defend', cardIds: ['P2:0', 'P2:1'] });
  assert.equal(g.players.P2.hp, 30);
  assert.equal(g.players.P2.statuses.some((s) => s.type === 'dot'), false);
});

test('독: 자기 턴 시작마다 2 피해, 3턴 후 해제', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['milk']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P2' });
  for (let i = 0; i < 3; i++) {
    passUntil(g, 'P2');
    assert.equal(g.players.P2.hp, 30 - POISON.damage * (i + 1));
    act(g, 'P2', { type: 'pass' });
  }
  assert.equal(g.players.P2.statuses.some((s) => s.type === 'dot'), false);
  passUntil(g, 'P2');
  assert.equal(g.players.P2.hp, 30 - POISON.damage * POISON.turns);
});

test('흡혈 낫: 준 피해만큼 회복 (최대 30)', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  g.players.P0.hp = 20;
  setHand(g, 'P0', ['scythe']);
  setHand(g, 'P1', ['lid']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'] });
  const dealt = CARDS.scythe.atk - CARDS.lid.def;
  assert.equal(g.players.P1.hp, 30 - dealt);
  assert.equal(g.players.P0.hp, 20 + dealt);
});

/* ═══════════ 드로우 / 기도 / 덱 ═══════════ */

test('기도: 카드 2장 받고 턴 종료, 손패는 최대 9장', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', []);
  act(g, 'P0', { type: 'pray' });
  assert.equal(g.players.P0.hand.length, PRAY_DRAW);
  assert.equal(currentPlayer(g).id, 'P1');

  setHand(g, 'P1', Array(HAND_MAX - 1).fill('stick'));
  act(g, 'P1', { type: 'pray' });
  assert.equal(g.players.P1.hand.length, HAND_MAX);
  passUntil(g, 'P1'); // 턴 시작 드로우도 꽉 차면 안 받음
  assert.equal(g.players.P1.hand.length, HAND_MAX);
});

test('덱이 비면 버린 카드를 섞어 다시 덱으로 쓴다', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA'], { deck: Array(19).fill('lid') }); // 6×3 + 1 = 19
  assert.equal(g.deck.length, 0);
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', []);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' }); // sword → 버린 더미
  // P1 턴 시작 드로우: 덱이 비어 버린 더미(sword)를 섞어 뽑는다
  assert.deepEqual(g.players.P1.hand.map((c) => c.id), ['sword']);
  assert.equal(g.discard.length, 0);
});

test('턴 시작 시 카드 1장 드로우', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  const before = g.players.P1.hand.length;
  act(g, 'P0', { type: 'pass' });
  assert.equal(g.players.P1.hand.length, before + 1);
});

/* ═══════════ 아이템 ═══════════ */

test('반창고/구급상자: 회복 (최대 30), HP가 가득이면 사용 불가', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['bandage', 'firstaid']);
  assert.throws(() => act(g, 'P0', { type: 'use', cardId: 'P0:0' }), errCode('FULL_HP'));
  g.players.P0.hp = 28;
  act(g, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.equal(g.players.P0.hp, 30);
  assert.equal(currentPlayer(g).id, 'P1');
});

test('에너지 드링크: 2장 뽑고 턴이 이어진다', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['energy']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.equal(g.players.P0.hand.length, 2);
  assert.equal(currentPlayer(g).id, 'P0');
});

test('섬광탄: 대상 실명 → 대상의 다음 턴 명중률 50%, 그 턴이 끝나면 해제', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['flash']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P1' });
  assert.ok(g.players.P1.statuses.some((s) => s.type === 'blind'));
  setHand(g, 'P1', ['sword']);
  setHand(g, 'P2', []);
  const rng = scriptedRng({ chance: { 50: [false] } });
  act(g, 'P1', { type: 'attack', cardId: 'P1:0', targetId: 'P2' }, rng);
  assert.deepEqual(rng.calls.chance, [50]);
  assert.equal(g.players.P2.hp, 30); // 빗나감
  assert.equal(g.players.P1.statuses.some((s) => s.type === 'blind'), false);
});

test('수면제: 대상이 다음 자기 턴을 쉰다 (드로우도 없음)', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['pill']);
  const hand1 = g.players.P1.hand.length;
  act(g, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(currentPlayer(g).id, 'P2');
  assert.equal(g.players.P1.hand.length, hand1);
  assert.equal(g.players.P1.statuses.some((s) => s.type === 'exhaust'), false);
});

test('소매치기: 상대 손패 1장을 무작위로 가져온다, 빈 손이면 불가', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  setHand(g, 'P0', ['pickpocket', 'pickpocket']);
  setHand(g, 'P1', ['stick', 'hammer']);
  setHand(g, 'P2', []);
  assert.throws(() => act(g, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P2' }), errCode('EMPTY_HAND'));
  act(g, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P1' }, scriptedRng({ pickIndex: [1] }));
  assert.deepEqual(g.players.P1.hand.map((c) => c.id), ['stick', 'lid']); // + 턴 시작 드로우
  assert.deepEqual(g.players.P0.hand.map((c) => c.id), ['pickpocket', 'hammer']);
});

test('폭탄: 나를 뺀 모두에게 3 피해 (방어 불가, 패시브 무관)', () => {
  const g = makeGame(['KZM', 'JIPPER', 'GAMJA']);
  setHand(g, 'P0', ['bomb']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0' }, scriptedRng({ chance: { [B.jipperBlindChance]: [true], [B.gamjaDodge]: [true] } }));
  assert.equal(g.players.P0.hp, 30);
  assert.equal(g.players.P1.hp, 30 - CARDS.bomb.amount);
  assert.equal(g.players.P2.hp, 30 - CARDS.bomb.amount);
  assert.equal(g.players.P2.vantaUsed, false);
  assert.equal(g.players.P0.statuses.length, 0);
});

test('해독제: 내 상태이상을 전부 풀고 HP 2 회복', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  g.players.P0.hp = 20;
  g.players.P0.statuses = [{ type: 'blind', turnsLeft: 1 }, { type: 'dot', damage: 2, remaining: 2 }];
  setHand(g, 'P0', ['antidote']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.equal(g.players.P0.statuses.length, 0);
  assert.equal(g.players.P0.hp, 22);
});

/* ═══════════ 캐릭터 패시브 ═══════════ */

test('Jipper 이펙트 지옥: 무기 공격을 받으면 확률로 공격자 실명 → 다음 턴 명중 50% 후 해제', () => {
  const g = makeGame(['SETER', 'JIPPER', 'GAMJA']);
  setHand(g, 'P0', ['stick', 'stick']);
  setHand(g, 'P1', []);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' }, scriptedRng({ chance: { [B.jipperBlindChance]: [true] } }));
  const blind = g.players.P0.statuses.find((s) => s.type === 'blind');
  assert.ok(blind);
  assert.equal(blind.turnsLeft, 1); // 이번 턴 종료로 1 감소
  passUntil(g, 'P0');
  setHand(g, 'P0', ['stick']);
  setHand(g, 'P2', []);
  const rng = scriptedRng({ chance: { 50: [true] } });
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P2' }, rng);
  assert.ok(rng.calls.chance.includes(50));
  assert.equal(g.players.P0.statuses.some((s) => s.type === 'blind'), false);
});

test('Jipper 이펙트 지옥: 확률 실패면 실명 없음, 아이템 효과로는 발동하지 않음', () => {
  const g = makeGame(['SETER', 'JIPPER', 'GAMJA']);
  setHand(g, 'P0', ['stick']);
  setHand(g, 'P1', []);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(g.players.P0.statuses.some((s) => s.type === 'blind'), false);
  passUntil(g, 'P0');
  setHand(g, 'P0', ['milk']);
  const rng = scriptedRng({ chance: { [B.jipperBlindChance]: [true] } });
  act(g, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P1' }, rng);
  assert.equal(rng.calls.chance.includes(B.jipperBlindChance), false);
});

test('SETER 가끔 아픔: 턴 시작 시 확률로 HP 2 감소, 사망 가능', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  act(g, 'P0', { type: 'pass' }, scriptedRng({ chance: { [B.seterSelfHurtChance]: [true] } }));
  assert.equal(g.players.P1.hp, 30 - B.seterSelfHurt);
  passUntil(g, 'P0');
  g.players.P1.hp = B.seterSelfHurt;
  act(g, 'P0', { type: 'pass' }, scriptedRng({ chance: { [B.seterSelfHurtChance]: [true] } }));
  assert.equal(g.players.P1.alive, false);
  assert.equal(currentPlayer(g).id, 'P2'); // 죽은 SETER 를 건너뜀
});

test('SETER 해킹: 턴을 쓰지 않음, 턴당 1회, 같은 대상 연속 불가, 대상 명중률 제한 2턴', () => {
  const g = makeGame(['SETER', 'JIPPER', 'GAMJA']);
  assert.throws(() => act(g, 'P0', { type: 'ability' }), errCode('NO_TARGET'));
  act(g, 'P0', { type: 'ability', targetId: 'P1' });
  assert.equal(currentPlayer(g).id, 'P0'); // 턴 유지
  assert.throws(() => act(g, 'P0', { type: 'ability', targetId: 'P2' }), errCode('HACK_USED'));
  act(g, 'P0', { type: 'pass' });

  // P1(해킹됨) 공격: 명중률 = hackHitChance
  setHand(g, 'P1', ['stick']);
  setHand(g, 'P2', []);
  const rng = scriptedRng({ chance: { [B.hackHitChance]: [false] } });
  act(g, 'P1', { type: 'attack', cardId: 'P1:0', targetId: 'P2' }, rng);
  assert.ok(rng.calls.chance.includes(B.hackHitChance));
  assert.equal(g.players.P2.hp, 30);

  passUntil(g, 'P0');
  assert.throws(() => act(g, 'P0', { type: 'ability', targetId: 'P1' }), errCode('HACK_REPEAT'));
  act(g, 'P0', { type: 'ability', targetId: 'P2' });
  act(g, 'P0', { type: 'pass' });
  act(g, 'P1', { type: 'pass' }); // 해킹 2턴째 종료
  assert.equal(g.players.P1.statuses.some((s) => s.type === 'hacked'), false);
});

test('해킹 + 실명 동시: 낮은 쪽(50%) 적용', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  g.players.P0.statuses = [{ type: 'hacked', turnsLeft: 2 }, { type: 'blind', turnsLeft: 1 }];
  setHand(g, 'P0', ['stick']);
  setHand(g, 'P1', []);
  const rng = scriptedRng({ chance: { 50: [true] } });
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' }, rng);
  assert.deepEqual(rng.calls.chance.filter((c) => c === 50 || c === B.hackHitChance), [50]);
});

test('GAMJA 반타블랙: 게임당 1번만 회피 판정 (성공하면 방어 없이 피해 0)', () => {
  const g = makeGame(['JIPPER', 'GAMJA', 'SETER']);
  setHand(g, 'P0', ['sword', 'sword']);
  setHand(g, 'P1', ['lid']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' }, scriptedRng({ chance: { [B.gamjaDodge]: [true] } }));
  assert.equal(g.players.P1.hp, 30);
  assert.equal(g.pending, null);
  assert.equal(g.players.P1.vantaUsed, true);
  passUntil(g, 'P0');
  setHand(g, 'P1', []);
  const rng = scriptedRng({ chance: { [B.gamjaDodge]: [true] } });
  act(g, 'P0', { type: 'attack', cardId: 'P0:1', targetId: 'P1' }, rng);
  assert.equal(rng.calls.chance.includes(B.gamjaDodge), false); // 이미 소모
  assert.equal(g.players.P1.hp, 30 - CARDS.sword.atk);
});

test('GAMJA 반타블랙: 판정 실패해도 소모, 이후 방어구로 막을 수 있다', () => {
  const g = makeGame(['JIPPER', 'GAMJA', 'SETER']);
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', ['vest']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(g.players.P1.vantaUsed, true);
  assert.equal(g.pending.targetId, 'P1');
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'] });
  assert.equal(g.players.P1.hp, 30 - (CARDS.sword.atk - CARDS.vest.def));
});

test('DuLi 이동둘리주: HP 회복 + 턴 종료, 가득 차면 불가, 다른 캐릭터는 능력 없음', () => {
  const g = makeGame(['DULI', 'JIPPER', 'GAMJA']);
  assert.throws(() => act(g, 'P0', { type: 'ability' }), errCode('FULL_HP'));
  g.players.P0.hp = 20;
  act(g, 'P0', { type: 'ability' });
  assert.equal(g.players.P0.hp, 20 + B.duliHeal);
  assert.equal(currentPlayer(g).id, 'P1');
  assert.throws(() => act(g, 'P1', { type: 'ability' }), errCode('NO_ABILITY'));
});

test('KZM 입털기: 무기로 피해를 주면 확률로 HP 회복, 다 막히면 없음', () => {
  const g = makeGame(['KZM', 'SETER', 'GAMJA']);
  g.players.P0.hp = 20;
  setHand(g, 'P0', ['stick', 'stick']);
  setHand(g, 'P1', []);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' }, scriptedRng({ chance: { [B.kzmLeechChance]: [true] } }));
  assert.equal(g.players.P0.hp, 20 + B.kzmLeech);
  passUntil(g, 'P0');
  setHand(g, 'P1', ['shield']);
  const hp = g.players.P0.hp;
  act(g, 'P0', { type: 'attack', cardId: 'P0:1', targetId: 'P1' });
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'] }, scriptedRng({ chance: { [B.kzmLeechChance]: [true] } }));
  assert.equal(g.players.P0.hp, hp);
});

/* ═══════════ 턴 / 사망 / 승리 ═══════════ */

test('턴 순서: 행동 후 다음 생존자에게, 사망자는 건너뛴다', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA', 'KZM']);
  g.players.P1.hp = 1;
  setHand(g, 'P0', ['stick']);
  setHand(g, 'P1', []);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(g.players.P1.alive, false);
  assert.equal(currentPlayer(g).id, 'P2');
  assert.throws(() => act(g, 'P2', { type: 'use', cardId: 'x', targetId: 'P1' }), errCode('NO_CARD'));
  setHand(g, 'P2', ['stick']);
  assert.throws(() => act(g, 'P2', { type: 'attack', cardId: 'P2:0', targetId: 'P1' }), errCode('BAD_TARGET'));
});

test('사망하면 손패는 버린 더미로, 최후 생존자 승리', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  g.players.P1.hp = 1;
  g.players.P2.hp = 1;
  setHand(g, 'P0', ['bomb']);
  setHand(g, 'P1', ['hammer', 'lid']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.equal(g.status, 'ended');
  assert.equal(g.winnerId, 'P0');
  assert.equal(g.players.P1.hand.length, 0);
  assert.ok(g.discard.includes('hammer'));
  assert.throws(() => act(g, 'P0', { type: 'pass' }), errCode('GAME_OVER'));
});

test('거울 반사로 공격자가 죽을 수 있다', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  g.players.P0.hp = 2;
  setHand(g, 'P0', ['keyboard']);
  setHand(g, 'P1', ['mirror']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'] });
  assert.equal(g.players.P0.alive, false);
  assert.equal(currentPlayer(g).id, 'P1');
});

test('필드 붕괴: 정해진 턴 수가 지나면 턴 시작마다 HP 감소', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  g.turnCount = COLLAPSE_TURN;
  act(g, 'P0', { type: 'pass' });
  assert.equal(g.players.P1.hp, 29);
});

test('이탈(forfeit): 현재 턴이면 다음으로, 방어 중이던 사람이 나가면 공격자 턴 종료', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA', 'KZM']);
  forfeit(g, 'P0', scriptedRng(), NOW);
  assert.equal(g.players.P0.alive, false);
  assert.equal(currentPlayer(g).id, 'P1');

  setHand(g, 'P1', ['sword']);
  setHand(g, 'P2', ['lid']);
  act(g, 'P1', { type: 'attack', cardId: 'P1:0', targetId: 'P2' });
  assert.equal(g.pending.targetId, 'P2');
  forfeit(g, 'P2', scriptedRng(), NOW);
  assert.equal(g.pending, null);
  assert.equal(currentPlayer(g).id, 'P3');

  setHand(g, 'P3', ['sword']);
  setHand(g, 'P1', ['lid']);
  act(g, 'P3', { type: 'attack', cardId: 'P3:0', targetId: 'P1' });
  forfeit(g, 'P3', scriptedRng(), NOW); // 공격자가 나감 → 1명 남아 종료
  assert.equal(g.status, 'ended');
  assert.equal(g.winnerId, 'P1');
  assert.equal(g.pending, null);
});

test('charId 프로토타입 체인 키는 거부된다 (회귀)', () => {
  for (const bad of ['constructor', '__proto__', 'toString']) {
    assert.throws(() => makeGame(['JIPPER', 'SETER', bad]), errCode('BAD_CHAR'));
  }
});

test('5인 게임 정상 생성 및 전원 고유 캐릭터', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA', 'DULI', 'KZM']);
  assert.equal(Object.keys(g.players).length, 5);
  assert.equal(new Set(Object.values(g.players).map((p) => p.charId)).size, 5);
});

/* ═══════════════════════════ V3 규칙 (FUN_SPEC 5.7) ═══════════════════════════ */

const T3 = ['DULI', 'KZM', 'JIPPER'];         // P0 DULI, P1 KZM, P2 JIPPER (기본 판정에 영향 없는 조합)
const T4 = [...T3, 'SETER'];
const T5 = [...T4, 'GAMJA'];

/** V3 규칙 게임 (혼돈 이벤트는 기본 끔, 필요한 테스트에서 켠다) */
function makeV3(chars, { rng = scriptedRng(), deck = Array(300).fill('lid'), rules = {} } = {}) {
  const roster = chars.map((c, i) => ({ id: `P${i}`, nickname: `P${i}`, charId: c }));
  return createGame(roster, rng, NOW, { deck, rules: { ...RULES_V3, events: false, ...rules } });
}
const MAX = (g) => g.maxHp;
/** 테스트 편의: 엔진을 거치지 않고 자리만 비운다 (과열/유령 없음) */
function bury(g, pid) {
  const p = g.players[pid];
  p.alive = false;
  p.hp = 0;
  p.hand = [];
  p.statuses = [];
}
const evOf = (list, type) => list.filter((e) => e.type === type);

/* ───────────── F1 아이템은 덤 ───────────── */

test('V3 F1: 아이템 1장 쓰고 같은 턴에 무기 공격 (턴 유지, useItem.continues)', () => {
  const g = makeV3(T3);
  g.players.P0.hp = 20;
  setHand(g, 'P0', ['bandage', 'sword']);
  setHand(g, 'P1', []);
  drainEvents(g);
  act(g, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.equal(g.players.P0.hp, 24);
  assert.equal(currentPlayer(g).id, 'P0');
  assert.equal(g.players.P0.itemUsedTurn, true);
  assert.equal(evOf(drainEvents(g), 'useItem')[0].continues, true);
  act(g, 'P0', { type: 'attack', cardId: 'P0:1', targetId: 'P1' });
  assert.equal(g.players.P1.hp, MAX(g) - 8);
  assert.equal(currentPlayer(g).id, 'P1');
  assert.equal(g.players.P1.itemUsedTurn, false);
});

test('V3 F1: 두 번째 아이템은 ITEM_USED (카드 유지), 에너지 드링크도 1장 취급', () => {
  const g = makeV3(T3);
  g.players.P0.hp = 20;
  setHand(g, 'P0', ['bandage', 'bandage']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.throws(() => act(g, 'P0', { type: 'use', cardId: 'P0:1' }), (e) => e.code === 'ITEM_USED' && e.message === '아이템은 한 턴에 1장만!');
  assert.equal(g.players.P0.hand.length, 1);

  const g2 = makeV3(T3);
  g2.players.P0.hp = 20;
  setHand(g2, 'P0', ['energy', 'bandage']);
  act(g2, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.equal(currentPlayer(g2).id, 'P0');
  assert.equal(g2.players.P0.hand.length, 3);
  assert.throws(() => act(g2, 'P0', { type: 'use', cardId: 'P0:1' }), errCode('ITEM_USED'));
});

test('V3 F1: 아이템 후 시간 초과 패스 - 효과는 유지, 턴 종료', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['flash']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P1' });
  drainEvents(g);
  act(g, 'P0', { type: 'pass', timeout: true });
  assert.equal(currentPlayer(g).id, 'P1');
  assert.ok(g.players.P1.statuses.some((s) => s.type === 'blind'));
  assert.equal(evOf(drainEvents(g), 'pass')[0].timeout, true);
});

test('V3 F1: 폭탄으로 한 명 죽여도 턴 유지 후 공격 가능 / 폭탄으로 게임 종료', () => {
  const g = makeV3(T4);
  g.players.P1.hp = 2;
  setHand(g, 'P0', ['bomb', 'stick']);
  setHand(g, 'P2', []);
  act(g, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.equal(g.players.P1.alive, false);
  assert.equal(g.status, 'active');
  assert.equal(currentPlayer(g).id, 'P0');
  act(g, 'P0', { type: 'attack', cardId: 'P0:1', targetId: 'P2' });
  assert.equal(g.players.P2.hp, MAX(g) - 3 - 3);

  const g2 = makeV3(T3);
  g2.players.P1.hp = 2;
  g2.players.P2.hp = 2;
  setHand(g2, 'P0', ['bomb']);
  act(g2, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.equal(g2.status, 'ended');
  assert.equal(g2.winnerId, 'P0');
  assert.deepEqual([g2.players.P0.place, g2.players.P1.place, g2.players.P2.place], [1, 3, 2]);
});

/* ───────────── F2 과열 ───────────── */

test('V3 F2: 과열 스케줄 (라운드 3/5/7 에 +1, 죽은 0번 자리에서도 라운드가 넘어감)', () => {
  const g = makeV3(T4);
  act(g, 'P0', { type: 'pass' });
  setHand(g, 'P1', ['stick']);
  setHand(g, 'P0', []);
  g.players.P0.hp = 1;
  act(g, 'P1', { type: 'attack', cardId: 'P1:0', targetId: 'P0' });
  assert.equal(g.players.P0.alive, false);
  const expectHeat = (r) => (r < HEAT.startRound ? 0 : Math.min(HEAT.max, Math.floor((r - HEAT.startRound) / HEAT.every) + 1));
  const seen = new Set();
  drainEvents(g);
  for (let i = 0; i < 30; i++) {
    assert.equal(g.heat, expectHeat(g.round), `round ${g.round}`);
    const nx = publicState(g).heatNextRound;
    const h = expectHeat(g.round);
    assert.equal(nx, h >= HEAT.max ? null : HEAT.startRound + h * HEAT.every);
    seen.add(g.round);
    act(g, currentPlayer(g).id, { type: 'pass' });
  }
  assert.ok(seen.has(2) && seen.has(9), [...seen].join(','));
  const ups = evOf(drainEvents(g), 'heatUp');
  assert.deepEqual(ups.map((e) => e.reason), Array(HEAT.max).fill('round'));
});

test('V3 F2: 결승전 - 둘만 남으면 과열 +2, 한 번만 / finalTwo 이벤트', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['stick']);
  setHand(g, 'P1', []);
  g.players.P1.hp = 1;
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  const ev = drainEvents(g);
  assert.equal(evOf(ev, 'finalTwo').length, 1);
  assert.deepEqual(evOf(ev, 'finalTwo')[0].ids, ['P0', 'P2']);
  assert.deepEqual(evOf(ev, 'heatUp').map((e) => [e.heat, e.reason]), [[HEAT.duel, 'duel']]);
  assert.equal(g.heat, HEAT.duel);
  assert.ok(g.finalTwoDone);
  // 이후 아무리 진행해도 다시 나오지 않음
  for (let i = 0; i < 4; i++) act(g, currentPlayer(g).id, { type: 'pass' });
  assert.equal(evOf(drainEvents(g), 'finalTwo').length, 0);
});

test('V3 F2: DuLi 노래 = 5 + 과열, 휴진 중엔 NO_HEAL', () => {
  const g = makeV3(['DULI', 'SETER', 'KZM']);
  g.players.P0.hp = 10;
  g.roundHeat = 2;
  g.heat = 2;
  drainEvents(g);
  act(g, 'P0', { type: 'ability' });
  assert.equal(g.players.P0.hp, 10 + B.duliHeal + 2);
  assert.equal(evOf(drainEvents(g), 'useAbility')[0].amount, B.duliHeal + 2);

  const g2 = makeV3(['DULI', 'SETER', 'KZM']);
  g2.players.P0.hp = 10;
  g2.chaos.id = 'closed';
  assert.throws(() => act(g2, 'P0', { type: 'ability' }), (e) => e.code === 'NO_HEAL' && e.message === '병원 휴진 중엔 회복 못 해요');
});

test('V3: 턴 수 제한이 없다 (필드 붕괴 없음)', () => {
  const g = makeV3(T3);
  g.turnCount = 500;
  act(g, 'P0', { type: 'pass' });
  assert.equal(g.players.P1.hp, MAX(g));
});

/* ───────────── F3 겹쳐 치기 ───────────── */

test('V3 F3: 같은 무기 겹쳐 치기 - 합산, 검증 순서 (NO_CARD/DUP_CARD/STACK_MAX/NOT_WEAPON/MIXED_STACK)', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['pipe', 'pipe', 'pipe', 'pipe', 'stick', 'lid']);
  setHand(g, 'P1', []);
  assert.throws(() => act(g, 'P0', { type: 'attack', cardIds: [], targetId: 'P1' }), errCode('NO_CARD'));
  assert.throws(() => act(g, 'P0', { type: 'attack', cardIds: ['P0:0', 'P0:0'], targetId: 'P1' }), errCode('DUP_CARD'));
  assert.throws(() => act(g, 'P0', { type: 'attack', cardIds: ['P0:0', 'P0:1', 'P0:2', 'P0:3'], targetId: 'P1' }), errCode('STACK_MAX'));
  assert.throws(() => act(g, 'P0', { type: 'attack', cardIds: ['P0:0', 'P0:5'], targetId: 'P1' }), errCode('NOT_WEAPON'));
  assert.throws(() => act(g, 'P0', { type: 'attack', cardIds: ['P0:0', 'P0:4'], targetId: 'P1' }), (e) => e.code === 'MIXED_STACK' && e.message === '같은 이름 무기만 겹쳐 낼 수 있어요');
  assert.throws(() => act(g, 'P0', { type: 'attack', cardIds: ['P0:0', 'P0:x'], targetId: 'P1' }), errCode('NO_CARD'));
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardIds: ['P0:0', 'P0:1'], targetId: 'P1' });
  assert.equal(g.players.P1.hp, MAX(g) - 8);
  const atkEv = evOf(drainEvents(g), 'attack')[0];
  assert.equal(atkEv.count, 2);
  assert.deepEqual(atkEv.cardIds, ['P0:0', 'P0:1']);
  assert.equal(atkEv.mods.base, 4);
  assert.equal(g.discard.filter((c) => c === 'pipe').length, 2);
  assert.ok(g.log.some((l) => l.text.includes('[쇠파이프 x2]')));
});

test('V3 F3: 묶음의 무기 특성(독)은 한 번만 / CLASSIC 은 STACK_OFF', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['dagger', 'dagger']);
  setHand(g, 'P1', []);
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardIds: ['P0:0', 'P0:1'], targetId: 'P1' });
  const ev = drainEvents(g);
  assert.equal(evOf(ev, 'status').filter((e) => e.status === 'dot').length, 1);
  assert.equal(g.players.P1.hp, MAX(g) - 6 - POISON.damage); // P1 턴 시작 독 1회
  assert.equal(g.players.P1.statuses.find((s) => s.type === 'dot').byId, 'P0');

  const c = makeGame(T3);
  setHand(c, 'P0', ['pipe', 'pipe']);
  assert.throws(() => act(c, 'P0', { type: 'attack', cardIds: ['P0:0', 'P0:1'], targetId: 'P1' }), (e) => e.code === 'STACK_OFF' && e.message === '겹쳐 치기는 같은 무기 3장까지!');
});

test('V3 weaponAtk: 배수 → 불금/과열/복수 가산 → 상한 20, 청개구리 반전', () => {
  const g = makeV3(T3);
  const sword = CARDS.sword;
  assert.deepEqual(weaponAtk(g, sword), { atk: 8, base: 8, count: 1, mult: 1, multBy: null, friday: 0, heat: 0, revenge: 0, capped: false });
  g.heat = 2;
  g.chaos.id = 'friday';
  const m = weaponAtk(g, CARDS.pipe, { count: 2, swing: true, revenge: true });
  assert.equal(m.atk, Math.min(20, 4 * 2 * 2 + 3 + 2 + GRUDGE.revengeBonus));
  assert.equal(m.multBy, 'swing');
  assert.equal(weaponAtk(g, CARDS.hammer, { count: 2 }).capped, true);
  assert.equal(weaponAtk(g, CARDS.hammer, { count: 2 }).atk, 20);
  g.heat = 0;
  g.chaos.id = 'frog';
  assert.equal(weaponAtk(g, CARDS.stick).atk, 10);
  assert.equal(weaponAtk(g, CARDS.hammer).atk, 3);
  assert.equal(weaponAtk(g, CARDS.stick, { count: 2 }).atk, 20);
  // CLASSIC 에선 카드 공격력 그대로
  const c = makeGame(T3);
  for (const d of Object.values(CARDS).filter((x) => x.type === 'weapon')) assert.equal(weaponAtk(c, d).atk, d.atk);
});

/* ───────────── F4 풀스윙 ───────────── */

test('V3 F4: 풀스윙 - 공격 2배, 명중 50% / 실명 25% / 해킹 30%, roll 이벤트', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', []);
  drainEvents(g);
  const rng = scriptedRng({ chance: { 50: [true] } });
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1', swing: true }, rng);
  assert.deepEqual(rng.calls.chance, [50]);
  assert.equal(g.players.P1.hp, MAX(g) - 16);
  const roll = evOf(drainEvents(g), 'roll')[0];
  assert.deepEqual(roll, { type: 'roll', kind: 'hit', playerId: 'P0', chance: 50, success: true, reason: 'swing' });

  for (const [st, pct] of [['blind', 25], ['hacked', Math.floor(B.hackHitChance / 2)]]) {
    const h = makeV3(T3);
    h.players.P0.statuses = [{ type: st, turnsLeft: 2 }];
    setHand(h, 'P0', ['sword']);
    setHand(h, 'P1', []);
    const r = scriptedRng({ chance: { [pct]: [true] } });
    act(h, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1', swing: true }, r);
    assert.deepEqual(r.calls.chance, [pct], st);
    assert.equal(h.players.P1.hp, MAX(h) - 16);
  }
});

test('V3 F4: 헛스윙은 내가 -2, 마지막 둘이면 자멸 = 상대 승리', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', []);
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1', swing: true });
  assert.equal(g.players.P0.hp, MAX(g) - SWING.whiff);
  assert.equal(g.players.P1.hp, MAX(g));
  const ev = drainEvents(g);
  assert.deepEqual(ev.filter((e) => ['attack', 'roll', 'miss', 'clash', 'damage'].includes(e.type)).map((e) => e.type), ['attack', 'roll', 'miss', 'clash', 'damage']);
  assert.equal(evOf(ev, 'clash')[0].result, 'miss');
  assert.equal(evOf(ev, 'damage')[0].by, 'whiff');
  assert.equal(g.players.P0.stats.whiffs, 1);

  const g2 = makeV3(T3);
  bury(g2, 'P2');
  g2.players.P0.hp = 2;
  setHand(g2, 'P0', ['sword']);
  act(g2, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1', swing: true });
  assert.equal(g2.status, 'ended');
  assert.equal(g2.winnerId, 'P1');
  assert.equal(g2.players.P0.killerId, null);
});

test('V3 F4: 풀스윙 금지 - SWING_STACK / SWING_SAUCE / SAUCE_STACK / SWING_OFF', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['pipe', 'pipe', 'pipe']);
  setHand(g, 'P1', []);
  assert.throws(() => act(g, 'P0', { type: 'attack', cardIds: ['P0:0', 'P0:1', 'P0:2'], targetId: 'P1', swing: true }), (e) => e.code === 'SWING_STACK' && e.message === '세 장 묶음은 풀스윙 불가');
  g.players.P0.sauce = true;
  assert.throws(() => act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1', swing: true }), (e) => e.code === 'SWING_SAUCE' && e.message === '핫소스랑 풀스윙은 같이 못 써요');
  assert.throws(() => act(g, 'P0', { type: 'attack', cardIds: ['P0:0', 'P0:1', 'P0:2'], targetId: 'P1' }), (e) => e.code === 'SAUCE_STACK' && e.message === '핫소스는 세 장 묶음에 못 뿌려요');
  assert.equal(g.players.P0.hand.length, 3);
  const c = makeGame(T3);
  setHand(c, 'P0', ['pipe']);
  assert.throws(() => act(c, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1', swing: true }), (e) => e.code === 'SWING_OFF' && e.message === '풀스윙을 쓸 수 없는 판이에요');
});

/* ───────────── F5 받아치기 ───────────── */

test('V3 F5 책임 전가: 다른 사람에게 재지정, 검증 (REDIRECT_ALONE/NO_TARGET/BAD_TARGET/REDIRECT_MAX)', () => {
  const g = makeV3(T4);
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', ['blame', 'lid']);
  setHand(g, 'P2', ['lid']);
  setHand(g, 'P3', ['blame']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.deepEqual(publicState(g).pending.redirectTargets, ['P2', 'P3']);
  assert.equal(publicState(g).pending.canRedirect, true);
  assert.throws(() => act(g, 'P1', { type: 'defend', cardIds: ['P1:0', 'P1:1'], targetId: 'P2' }), (e) => e.code === 'REDIRECT_ALONE' && e.message === '책임 전가는 혼자만 낼 수 있어요');
  assert.throws(() => act(g, 'P1', { type: 'defend', cardIds: ['P1:0'] }), errCode('NO_TARGET'));
  assert.throws(() => act(g, 'P1', { type: 'defend', cardIds: ['P1:0'], targetId: 'P0' }), errCode('BAD_TARGET'));
  assert.throws(() => act(g, 'P1', { type: 'defend', cardIds: ['P1:0'], targetId: 'P1' }), errCode('BAD_TARGET'));
  const seq = g.phaseSeq;
  drainEvents(g);
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'], targetId: 'P3' });
  assert.equal(g.pending.targetId, 'P3');
  assert.ok(g.phaseSeq > seq); // 새 방어 창
  assert.deepEqual(g.pending.via, ['P1']);
  const ev = drainEvents(g);
  assert.deepEqual(ev.map((e) => e.type), ['redirect', 'defendStart']);
  assert.deepEqual(ev[0], { type: 'redirect', fromId: 'P1', targetId: 'P3', attackerId: 'P0', card: 'sword', n: 1 });
  assert.equal(ev[1].redirected, true);
  act(g, 'P3', { type: 'defend', cardIds: ['P3:0'], targetId: 'P2' });
  assert.equal(g.pending.targetId, 'P2');
  assert.equal(publicState(g).pending.canRedirect, false);
  setHand(g, 'P2', ['blame', 'lid']);
  assert.throws(() => act(g, 'P2', { type: 'defend', cardIds: ['P2:0'], targetId: 'P1' }), (e) => e.code === 'REDIRECT_MAX' && e.message === '이 공격은 더 못 떠넘겨요');
  act(g, 'P2', { type: 'defend', cardIds: ['P2:1'] });
  assert.equal(g.players.P2.hp, MAX(g) - 6);
  assert.equal(g.players.P1.hp, MAX(g));
  assert.equal(g.players.P2.grudgeId, 'P0');
  assert.equal(g.players.P1.stats.redirects, 1);
});

test('V3 F5 책임 전가: 둘만 남으면 공격자에게 되돌림 (REDIRECT_SELF), selfHit 은 흡혈/원한 없음', () => {
  const g = makeV3(T3);
  bury(g, 'P2');
  g.players.P0.hp = 20;
  setHand(g, 'P0', ['scythe', 'blame']);
  setHand(g, 'P1', ['blame']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.deepEqual(publicState(g).pending.redirectTargets, []);
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'], targetId: 'P2' }); // 후보가 없으면 targetId 무시
  assert.equal(g.pending.targetId, 'P0');
  assert.equal(publicState(g).pending.canRedirect, false);
  assert.throws(() => act(g, 'P0', { type: 'defend', cardIds: ['P0:1'] }), (e) => e.code === 'REDIRECT_SELF' && e.message === '내 공격은 못 떠넘겨요');
  drainEvents(g);
  act(g, 'P0', { type: 'defend', cardIds: [] });
  assert.equal(g.players.P0.hp, 20 - 5); // 흡혈 없음
  assert.equal(g.players.P0.grudgeId, null);
  assert.equal(g.players.P1.grudgeId, null);
  const ev = drainEvents(g);
  assert.equal(evOf(ev, 'clash')[0].selfHit, true);
  assert.equal(evOf(ev, 'damage')[0].fromId, 'P1'); // 막타 귀속 = 떠넘긴 사람
});

test('V3 F5 책임 전가: 되돌아온 공격에 공격자가 죽으면 떠넘긴 사람이 막타, 승리', () => {
  const g = makeV3(T3);
  bury(g, 'P2');
  g.players.P0.hp = 3;
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', ['blame']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'] });
  assert.equal(g.status, 'ended');
  assert.equal(g.winnerId, 'P1');
  assert.equal(g.players.P0.killerId, 'P1');
  assert.equal(g.players.P1.kills, 1);
});

test('V3 F5 물귀신 작전: 받은 피해만큼 공격자도 (순차), 2인에서 대상이 죽으면 공격자 승리', () => {
  const g = makeV3(T3);
  g.players.P1.hp = 20;
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', ['drag', 'lid']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  drainEvents(g);
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0', 'P1:1'] });
  assert.equal(g.players.P1.hp, 20 - 6);
  assert.equal(g.players.P0.hp, MAX(g) - 6);
  const ev = drainEvents(g);
  const i = ev.findIndex((e) => e.type === 'counter');
  assert.deepEqual(ev[i], { type: 'counter', fromId: 'P1', targetId: 'P0', amount: 6 });
  assert.equal(ev[i + 1].type, 'damage');
  assert.equal(ev[i + 1].by, 'counter');
  assert.equal(evOf(ev, 'clash')[0].counter, true);

  const g2 = makeV3(T3);
  bury(g2, 'P2');
  g2.players.P1.hp = 5;
  setHand(g2, 'P0', ['sword']);
  setHand(g2, 'P1', ['drag']);
  act(g2, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  act(g2, 'P1', { type: 'defend', cardIds: ['P1:0'] });
  assert.equal(g2.status, 'ended');
  assert.equal(g2.winnerId, 'P0');
  assert.equal(g2.players.P0.hp, MAX(g2)); // 반격 무효, 무승부 없음

  const g3 = makeV3(T3);
  setHand(g3, 'P0', ['pipe']);
  setHand(g3, 'P1', ['drag', 'shield']);
  act(g3, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  act(g3, 'P1', { type: 'defend', cardIds: ['P1:0', 'P1:1'] });
  assert.equal(g3.players.P0.hp, MAX(g3)); // 피해 0 이면 그냥 소모
});

test('V3 F5 고무장갑: 방어 3 + 맞은 무기 압수, 손패가 꽉 차면 없음', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', ['gloves']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  drainEvents(g);
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0'] });
  assert.equal(g.players.P1.hp, MAX(g) - 5);
  assert.ok(g.players.P1.hand.some((c) => c.id === 'sword'));
  assert.equal(g.discard.includes('sword'), false);
  const ev = drainEvents(g);
  assert.deepEqual(evOf(ev, 'snatch')[0], { type: 'snatch', playerId: 'P1', fromId: 'P0', card: 'sword' });
  assert.equal(evOf(ev, 'clash')[0].snatch, true);

  const g2 = makeV3(T3);
  setHand(g2, 'P0', ['sword']);
  setHand(g2, 'P1', ['gloves', ...Array(9).fill('stick')]);
  act(g2, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  act(g2, 'P1', { type: 'defend', cardIds: ['P1:0'] });
  assert.equal(g2.players.P1.hand.some((c) => c.id === 'sword'), false);
  assert.ok(g2.discard.includes('sword'));
});

/* ───────────── F6 세팅 카드 ───────────── */

test('V3 F6 핫소스: 다음 무기 2배, 빗나가도 소모, 턴 끝나면 사라짐', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['sauce', 'sword']);
  setHand(g, 'P1', []);
  act(g, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.equal(g.players.P0.sauce, true);
  assert.equal(publicState(g, null, 'P0').me.atk.sword.plain[0], 16);
  assert.deepEqual(publicState(g, null, 'P0').me.atk.sword.swing, [null]);
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardId: 'P0:1', targetId: 'P1' });
  assert.equal(g.players.P1.hp, MAX(g) - 16);
  const a = evOf(drainEvents(g), 'attack')[0];
  assert.equal(a.sauced, true);
  assert.equal(a.mods.multBy, 'sauce');

  const g2 = makeV3(T3);
  g2.players.P0.statuses = [{ type: 'blind', turnsLeft: 2 }];
  setHand(g2, 'P0', ['sauce', 'sword']);
  act(g2, 'P0', { type: 'use', cardId: 'P0:0' });
  act(g2, 'P0', { type: 'attack', cardId: 'P0:1', targetId: 'P1' }); // 50% 실패
  assert.equal(g2.players.P0.sauce, false);

  const g3 = makeV3(T3);
  setHand(g3, 'P0', ['sauce']);
  act(g3, 'P0', { type: 'use', cardId: 'P0:0' });
  act(g3, 'P0', { type: 'pass' });
  assert.equal(g3.players.P0.sauce, false);
});

test('V3 F6 순간접착제: 다음 무기 공격 1회 방어 생략, 본인 턴 시작에 해제, 해독제로 해제', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['glue', 'sword']);
  setHand(g, 'P1', ['shield']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P1' });
  assert.deepEqual(g.players.P1.statuses, [{ type: 'sealed', byId: 'P0' }]);
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardId: 'P0:1', targetId: 'P1' });
  assert.equal(g.players.P1.hp, MAX(g) - 8);
  assert.equal(g.players.P1.hand[0].id, 'shield');
  assert.equal(g.players.P1.statuses.some((s) => s.type === 'sealed'), false);
  const clash = evOf(drainEvents(g), 'clash')[0];
  assert.equal(clash.direct, true);
  assert.equal(clash.directReason, 'sealed');

  const g2 = makeV3(T3);
  setHand(g2, 'P0', ['glue']);
  act(g2, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P1' });
  act(g2, 'P0', { type: 'pass' });
  assert.equal(g2.players.P1.statuses.some((s) => s.type === 'sealed'), false);

  const g3 = makeV3(T3);
  g3.players.P0.statuses = [{ type: 'sealed', byId: 'P1' }, { type: 'ticker', turnsLeft: 2, byId: 'P1', originId: 'P1' }];
  setHand(g3, 'P0', ['antidote']);
  act(g3, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.deepEqual(g3.players.P0.statuses.map((s) => s.type), ['ticker']); // 도시락은 해독제로 못 푼다
});

/* ───────────── F7 칼방어 ───────────── */

test('V3 F7 칼방어: 방어 합 = 공격력이면 공격자 -2 / 초과·미만이면 없음', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['keyboard']);
  setHand(g, 'P1', ['cardboard', 'lid']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  drainEvents(g);
  act(g, 'P1', { type: 'defend', cardIds: ['P1:0', 'P1:1'] });
  assert.equal(g.players.P1.hp, MAX(g));
  assert.equal(g.players.P0.hp, MAX(g) - PERFECT_DMG);
  const ev = drainEvents(g);
  assert.deepEqual(ev.filter((e) => ['clash', 'block', 'perfect', 'damage'].includes(e.type)).map((e) => e.type), ['clash', 'block', 'perfect', 'damage']);
  assert.deepEqual(evOf(ev, 'perfect')[0], { type: 'perfect', targetId: 'P1', fromId: 'P0' });
  assert.equal(evOf(ev, 'damage')[0].by, 'perfect');
  assert.equal(g.players.P1.stats.perfects, 1);

  for (const [armor, p1hp] of [['shield', 0], ['vest', 1]]) {
    const h = makeV3(T3);
    setHand(h, 'P0', ['keyboard']);
    setHand(h, 'P1', [armor]);
    act(h, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
    act(h, 'P1', { type: 'defend', cardIds: ['P1:0'] });
    assert.equal(h.players.P0.hp, MAX(h), armor);
    assert.equal(h.players.P1.hp, MAX(h) - p1hp, armor);
  }
});

/* ───────────── F8 수상한 도시락 ───────────── */

test('V3 F8 도시락: 생존자 수만큼 째깍 (잠든 턴 포함), 0 이면 8 피해, HAS_TICKER', () => {
  const g = makeV3(T3);
  g.players.P1.statuses = [{ type: 'exhaust' }];
  setHand(g, 'P0', ['lunchbox', 'lunchbox']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P1' });
  assert.deepEqual(g.players.P1.statuses.find((s) => s.type === 'ticker'), { type: 'ticker', turnsLeft: 3, byId: 'P0', originId: 'P0' });
  g.players.P0.itemUsedTurn = false;
  assert.throws(() => act(g, 'P0', { type: 'use', cardId: 'P0:1', targetId: 'P1' }), (e) => e.code === 'HAS_TICKER' && e.message === '이미 도시락이 있어요');
  act(g, 'P0', { type: 'pass' }); // P1 잠듦(째깍) → P2 턴(째깍)
  assert.equal(currentPlayer(g).id, 'P2');
  assert.equal(g.players.P1.statuses.find((s) => s.type === 'ticker').turnsLeft, 1);
  drainEvents(g);
  act(g, 'P2', { type: 'pass' }); // P0 턴 시작: 폭발
  assert.equal(g.players.P1.hp, MAX(g) - TICKER_DMG);
  assert.equal(g.players.P1.statuses.some((s) => s.type === 'ticker'), false);
  const ev = drainEvents(g);
  const i = ev.findIndex((e) => e.type === 'tickerBoom');
  assert.deepEqual(ev[i], { type: 'tickerBoom', targetId: 'P1', fromId: 'P0', self: false });
  assert.equal(ev[i + 1].by, 'ticker');
});

test('V3 F8 도시락: 무기 피해를 주면 맞은 사람에게 전달, 완전 방어면 미전달, 자업자득, 사망 시 소멸', () => {
  const g = makeV3(T3);
  act(g, 'P0', { type: 'pass' });
  g.players.P1.statuses = [{ type: 'ticker', turnsLeft: 2, byId: 'P0', originId: 'P0' }];
  setHand(g, 'P1', ['pipe', 'sword']);
  setHand(g, 'P2', ['shield']);
  act(g, 'P1', { type: 'attack', cardId: 'P1:0', targetId: 'P2' });
  act(g, 'P2', { type: 'defend', cardIds: ['P2:0'] }); // 완전 방어 → 안 넘어감
  assert.ok(g.players.P1.statuses.some((s) => s.type === 'ticker'));
  assert.equal(g.players.P2.statuses.some((s) => s.type === 'ticker'), false);

  const h = makeV3(T3);
  act(h, 'P0', { type: 'pass' });
  h.players.P1.statuses = [{ type: 'ticker', turnsLeft: 2, byId: 'P0', originId: 'P0' }];
  setHand(h, 'P1', ['sword']);
  setHand(h, 'P2', []);
  drainEvents(h);
  act(h, 'P1', { type: 'attack', cardId: 'P1:0', targetId: 'P2' });
  // P2 턴 시작에 째깍 -1
  assert.deepEqual(h.players.P2.statuses.find((s) => s.type === 'ticker'), { type: 'ticker', turnsLeft: 1, byId: 'P1', originId: 'P0' });
  assert.equal(h.players.P1.statuses.length, 0);
  assert.deepEqual(evOf(drainEvents(h), 'tickerPass')[0], { type: 'tickerPass', fromId: 'P1', targetId: 'P2', turnsLeft: 2 });
  assert.equal(h.players.P1.stats.tickerPasses, 1);

  // 자업자득: 만든 사람에게 돌아와 터짐, 막타 귀속 = 마지막으로 넘긴 사람
  const s = makeV3(T3);
  s.players.P1.hp = 5;
  s.players.P1.statuses = [{ type: 'ticker', turnsLeft: 1, byId: 'P2', originId: 'P1' }];
  drainEvents(s);
  act(s, 'P0', { type: 'pass' });
  const ev = drainEvents(s);
  assert.equal(evOf(ev, 'tickerBoom')[0].self, true);
  assert.equal(s.players.P1.alive, false);
  assert.equal(s.players.P1.killerId, 'P2');

  // 든 사람이 죽으면 사라진다
  const d = makeV3(T3);
  d.players.P1.statuses = [{ type: 'ticker', turnsLeft: 2, byId: 'P0', originId: 'P0' }];
  d.players.P1.hp = 1;
  setHand(d, 'P0', ['stick']);
  setHand(d, 'P1', []);
  act(d, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(d.players.P1.statuses.length, 0);
  assert.ok(Object.values(d.players).every((p) => !p.statuses.some((x) => x.type === 'ticker')));
});

/* ───────────── F9 혼돈 이벤트 ───────────── */

test('V3 F9 정전: 방어 단계 없이 판정, 방어구 제출은 BLACKOUT', () => {
  const g = makeV3(T3);
  g.chaos.id = 'blackout';
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', ['shield']);
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(g.players.P1.hp, MAX(g) - 8);
  assert.equal(evOf(drainEvents(g), 'clash')[0].directReason, 'blackout');

  const h = makeV3(T3);
  setHand(h, 'P0', ['sword']);
  setHand(h, 'P1', ['shield']);
  act(h, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  h.chaos.id = 'blackout';
  assert.throws(() => act(h, 'P1', { type: 'defend', cardIds: ['P1:0'] }), (e) => e.code === 'BLACKOUT' && e.message === '정전이라 방어구를 못 써요');
  act(h, 'P1', { type: 'defend', cardIds: [] });
  assert.equal(h.players.P1.hp, MAX(h) - 8);
});

test('V3 F9 불금 +3 / 청개구리 13-공격력 / 휴진 회복 불가(흡혈 0, 해독제 정화는 됨)', () => {
  const g = makeV3(T3);
  g.chaos.id = 'friday';
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', []);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(g.players.P1.hp, MAX(g) - 11);

  const f = makeV3(T3);
  f.chaos.id = 'frog';
  setHand(f, 'P0', ['hammer']);
  setHand(f, 'P1', []);
  act(f, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(f.players.P1.hp, MAX(f) - 3);

  const c = makeV3(T3);
  c.chaos.id = 'closed';
  c.players.P0.hp = 20;
  c.players.P0.statuses = [{ type: 'dot', damage: 2, remaining: 2, byId: 'P1' }];
  setHand(c, 'P0', ['bandage', 'antidote', 'scythe']);
  setHand(c, 'P1', []);
  assert.throws(() => act(c, 'P0', { type: 'use', cardId: 'P0:0' }), errCode('NO_HEAL'));
  assert.equal(c.players.P0.hand.length, 3);
  act(c, 'P0', { type: 'use', cardId: 'P0:1' });
  assert.equal(c.players.P0.statuses.length, 0);
  assert.equal(c.players.P0.hp, 20);
  act(c, 'P0', { type: 'attack', cardId: 'P0:2', targetId: 'P1' });
  assert.equal(c.players.P0.hp, 20); // 흡혈 0
});

test('V3 F9 지진: 라운드 시작 즉시 전원 3 (치명 불가) / 벼락: 라운드 끝에 HP 1등 7 (치명 불가)', () => {
  const g = makeV3(T3, { rules: { events: true } });
  g.round = 3;
  g.chaos.nextId = 'quake';
  g.players.P2.hp = 2;
  drainEvents(g);
  for (let i = 0; i < 3; i++) act(g, currentPlayer(g).id, { type: 'pass' });
  assert.equal(g.round, 4);
  assert.equal(g.chaos.id, 'quake');
  assert.equal(g.players.P0.hp, MAX(g) - 3);
  assert.equal(g.players.P1.hp, MAX(g) - 3);
  assert.equal(g.players.P2.hp, 1);
  const ev = drainEvents(g);
  assert.deepEqual(evOf(ev, 'damage').map((e) => e.by), ['quake', 'quake', 'quake']);
  assert.ok(ev.findIndex((e) => e.type === 'chaosStart') < ev.findIndex((e) => e.type === 'damage'));

  const l = makeV3(T3, { rules: { events: true } });
  l.round = 4;
  l.chaos.id = 'lightning';
  l.players.P0.hp = 20;
  l.players.P2.hp = 20;
  drainEvents(l);
  for (let i = 0; i < 3; i++) act(l, currentPlayer(l).id, { type: 'pass' });
  assert.equal(l.players.P1.hp, MAX(l) - 7);
  assert.equal(l.players.P0.hp, 20);
  const lev = drainEvents(l);
  const order = lev.filter((e) => ['damage', 'chaosEnd', 'roundStart'].includes(e.type)).map((e) => e.type);
  assert.deepEqual(order, ['damage', 'chaosEnd', 'roundStart']);
  assert.equal(l.chaos.id, null);

  const n = makeV3(T3, { rules: { events: true } });
  n.chaos.id = 'lightning';
  n.players.P0.hp = 3; n.players.P1.hp = 3; n.players.P2.hp = 2;
  for (let i = 0; i < 3; i++) act(n, currentPlayer(n).id, { type: 'pass' });
  assert.equal(n.players.P0.hp, 1);
  assert.equal(n.players.P1.hp, 1); // 동점 전원
  assert.equal(n.players.P2.hp, 2);
});

test('V3 F9: 홀수 라운드에 예고 → 짝수 라운드 시작, 이벤트 순서와 가방 재충전 중복 방지', () => {
  const g = makeV3(T3, { rules: { events: true } });
  drainEvents(g);
  const seen = [];
  while (g.round < 7) {
    act(g, currentPlayer(g).id, { type: 'pass' });
    for (const e of drainEvents(g)) {
      if (['roundStart', 'heatUp', 'chaosStart', 'chaosEnd', 'chaosForecast'].includes(e.type)) seen.push(e.type === 'roundStart' ? `R${e.round}` : `${e.type}:${e.id ?? e.heat}`);
    }
  }
  assert.deepEqual(seen, [
    'R2', 'R3', 'heatUp:1', 'chaosForecast:blackout', 'R4', 'chaosStart:blackout',
    'chaosEnd:blackout', 'R5', 'heatUp:2', 'chaosForecast:friday', 'R6', 'chaosStart:friday',
    'chaosEnd:friday', 'R7', 'heatUp:3', 'chaosForecast:frog',
  ]);
  assert.deepEqual(publicState(g).chaos, { id: null, nextId: 'frog', nextRound: 8 });

  const st = { chaos: { bag: [], lastId: 'blackout' } };
  assert.equal(drawEvent(st, scriptedRng()), 'friday');
  assert.equal(st.chaos.bag[st.chaos.bag.length - 1], 'blackout');
});

/* ───────────── F10 원한 / 복수 / 전리품 / 현상범 ───────────── */

test('V3 F10: 원한 설정 → 복수 +2 (원한 소멸, 상대 원한은 나로), 빗나가면 원한 유지', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['sword']);
  setHand(g, 'P1', []);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(g.players.P1.grudgeId, 'P0');
  assert.equal(publicState(g, null, 'P1').players.P0.revengeFor, true);
  assert.equal(publicState(g, null, 'P2').players.P0.revengeFor, false);
  setHand(g, 'P1', ['sword']);
  setHand(g, 'P0', []);
  drainEvents(g);
  act(g, 'P1', { type: 'attack', cardId: 'P1:0', targetId: 'P0' });
  assert.equal(g.players.P0.hp, MAX(g) - 8 - GRUDGE.revengeBonus);
  assert.equal(evOf(drainEvents(g), 'attack')[0].mods.revenge, GRUDGE.revengeBonus);
  assert.equal(g.players.P1.grudgeId, null);
  assert.equal(g.players.P0.grudgeId, 'P1');

  passUntil(g, 'P0');
  g.players.P0.statuses = [{ type: 'blind', turnsLeft: 2 }];
  setHand(g, 'P0', ['sword']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' }); // 빗나감
  assert.equal(g.players.P0.grudgeId, 'P1');
});

test('V3 F10: 막타 = 전리품(최대 2장, HAND_MAX 준수, 킬러에게만 공개) + 현상범', () => {
  const g = makeV3(T4);
  g.players.P1.hp = 1;
  setHand(g, 'P1', ['hammer', 'sword', 'stick']);
  setHand(g, 'P0', ['stick', ...Array(8).fill('lid')]);
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  const ev = drainEvents(g);
  const loot = evOf(ev, 'loot')[0];
  assert.equal(loot.count, 1); // 9-1 = 8장 → 1장만
  assert.deepEqual(loot.reveal, { to: ['P0'], cards: ['hammer'] });
  assert.equal(g.players.P0.hand.length, 9);
  assert.equal(g.players.P0.wanted, true);
  assert.deepEqual(ev.filter((e) => ['death', 'loot', 'wanted', 'willOpen'].includes(e.type)).map((e) => e.type), ['death', 'loot', 'wanted', 'willOpen']);
  assert.equal(evOf(ev, 'death')[0].place, 4);
});

test('V3 F10: 독 막타 귀속 = 독을 건 사람 / 현상범을 때리면 카드 1장', () => {
  const g = makeV3(T4);
  g.players.P1.hp = 2;
  setHand(g, 'P0', ['milk']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P1' });
  act(g, 'P0', { type: 'pass' });
  assert.equal(g.players.P1.alive, false);
  assert.equal(g.players.P1.killerId, 'P0');
  assert.equal(g.players.P1.deathCause, 'dot');
  assert.equal(g.players.P0.kills, 1);
  assert.equal(g.players.P0.wanted, true);

  const b = makeV3(T3);
  b.players.P1.wanted = true;
  setHand(b, 'P0', ['sword']);
  setHand(b, 'P1', []);
  drainEvents(b);
  act(b, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  const ev = drainEvents(b);
  assert.deepEqual(evOf(ev, 'bountyDraw')[0], { type: 'bountyDraw', playerId: 'P0', targetId: 'P1' });
  assert.equal(evOf(ev, 'draw').find((e) => e.playerId === 'P0').reason, 'bounty');
  assert.equal(b.players.P0.hand.length, 1);
});

/* ───────────── F11 유령 / 우승 픽 / 유언장 ───────────── */

function killP1(g) {
  setHand(g, 'P0', ['stick']);
  setHand(g, 'P1', []);
  g.players.P1.hp = 1;
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(g.players.P1.alive, false);
}

test('V3 F11 유령 찜: 충전 1, phaseSeq 불변, NO_CHARGE / ALREADY_HAUNTED, 자리 지나가면 충전(비축 불가)', () => {
  const g = makeV3(T4);
  killP1(g);
  assert.deepEqual(publicState(g).players.P1.ghost, { charge: 1, pick: null, sent: 0 });
  assert.throws(() => act(g, 'P2', { type: 'haunt', targetId: 'P3' }), (e) => e.code === 'NOT_GHOST' && e.message === '유령만 할 수 있어요');
  assert.throws(() => act(g, 'P1', { type: 'haunt', targetId: 'P1' }), errCode('BAD_TARGET'));
  const seq = g.phaseSeq;
  drainEvents(g);
  act(g, 'P1', { type: 'haunt', targetId: 'P2' });
  assert.equal(g.phaseSeq, seq);
  assert.deepEqual(g.players.P2.haunt, { byId: 'P1' });
  assert.equal(publicState(g).players.P2.hauntBy, 'P1');
  assert.deepEqual(drainEvents(g), [{ type: 'haunt', fromId: 'P1', targetId: 'P2' }]);
  assert.throws(() => act(g, 'P1', { type: 'haunt', targetId: 'P3' }), (e) => e.code === 'NO_CHARGE' && e.message === '혼이 아직 충전 중이에요');
  g.players.P1.ghost.charge = 1;
  assert.throws(() => act(g, 'P1', { type: 'haunt', targetId: 'P2' }), (e) => e.code === 'ALREADY_HAUNTED' && e.message === '이미 누가 찜했어요');
  assert.equal(g.players.P1.ghost.charge, 1);
  g.players.P1.ghost.charge = 0;
  // P2 → P3 → P0 → (P1 자리 지나감: 충전) → P2 턴 시작에 찜 해결 (떡고물)
  act(g, 'P2', { type: 'pass' });
  act(g, 'P3', { type: 'pass' });
  drainEvents(g);
  const handBefore = g.players.P2.hand.length;
  act(g, 'P0', { type: 'pass' });
  const ev = drainEvents(g);
  assert.deepEqual(evOf(ev, 'ghostCharge'), [{ type: 'ghostCharge', playerId: 'P1' }]);
  assert.equal(g.players.P1.ghost.charge, 1);
  assert.deepEqual(evOf(ev, 'hauntResult')[0], { type: 'hauntResult', fromId: 'P1', targetId: 'P2', result: 'boon', amount: 1 });
  assert.equal(g.players.P2.hand.length, handBefore + 1 + 1); // 떡고물 + 턴 드로우
  assert.equal(g.players.P2.haunt, null);
  // 비축 불가: 한 바퀴 더 돌아도 1
  for (let i = 0; i < 3; i++) act(g, currentPlayer(g).id, { type: 'pass' });
  assert.equal(g.players.P1.ghost.charge, 1);
});

test('V3 F11 딱밤: 55% 로 HP -1 (HP 1 이면 빗나감), 아니면 떡고물', () => {
  const g = makeV3(T4);
  killP1(g);
  act(g, 'P1', { type: 'haunt', targetId: 'P2' });
  setHand(g, 'P2', []);
  act(g, 'P2', { type: 'pass' });
  act(g, 'P3', { type: 'pass' });
  drainEvents(g);
  act(g, 'P0', { type: 'pass' }, scriptedRng({ chance: { [GHOST.hexChance]: [true] } }));
  const ev = drainEvents(g);
  assert.deepEqual(evOf(ev, 'hauntResult')[0], { type: 'hauntResult', fromId: 'P1', targetId: 'P2', result: 'hex', amount: 1 });
  assert.equal(evOf(ev, 'damage')[0].by, 'haunt');
  assert.equal(g.players.P2.hp, MAX(g) - 1);

  const h = makeV3(T4);
  killP1(h);
  act(h, 'P1', { type: 'haunt', targetId: 'P2' });
  h.players.P2.hp = 1;
  act(h, 'P2', { type: 'pass' });
  act(h, 'P3', { type: 'pass' });
  drainEvents(h);
  act(h, 'P0', { type: 'pass' }, scriptedRng({ chance: { [GHOST.hexChance]: [true] } }));
  const hev = drainEvents(h);
  assert.equal(evOf(hev, 'hauntResult')[0].amount, 0);
  assert.equal(evOf(hev, 'damage').length, 0);
  assert.equal(h.players.P2.hp, 1);
});

test('V3 F11: forfeit 은 유령 없음, ghost 끈 방은 GHOST_OFF (픽은 가능), 우승 픽 1회', () => {
  const g = makeV3(T4);
  forfeit(g, 'P3', scriptedRng(), NOW);
  assert.equal(g.players.P3.ghost, null);
  assert.equal(g.players.P3.left, true);
  assert.equal(g.players.P3.deathCause, 'forfeit');
  assert.throws(() => act(g, 'P3', { type: 'pick', targetId: 'P0' }), errCode('NOT_GHOST'));

  const o = makeV3(T4, { rules: { ghost: false } });
  killP1(o);
  assert.ok(o.players.P1.ghost);
  assert.throws(() => act(o, 'P1', { type: 'haunt', targetId: 'P2' }), (e) => e.code === 'GHOST_OFF' && e.message === '이 방은 유령 참견이 꺼져 있어요');
  assert.throws(() => act(o, 'P1', { type: 'pick', targetId: 'P1' }), errCode('BAD_TARGET'));
  drainEvents(o);
  act(o, 'P1', { type: 'pick', targetId: 'P2' });
  assert.deepEqual(drainEvents(o), [{ type: 'ghostPick', playerId: 'P1', targetId: 'P2' }]);
  assert.equal(o.players.P1.ghost.pickAlive, 3);
  assert.throws(() => act(o, 'P1', { type: 'pick', targetId: 'P3' }), (e) => e.code === 'PICKED' && e.message === '우승 픽은 한 번만!');

  const c = makeGame(T4);
  setHand(c, 'P0', ['stick']);
  setHand(c, 'P1', []);
  c.players.P1.hp = 1;
  act(c, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  assert.equal(c.players.P1.ghost, null); // CLASSIC 은 유령 없음
});

test('V3 F11 유언장: 범인 제외 eligible, BAD_HEIR/NO_WILL, 상속(넘치면 버림), 카드는 당사자에게만', () => {
  const g = makeV3(T4);
  g.players.P1.hp = 1;
  setHand(g, 'P0', ['stick']);
  setHand(g, 'P1', ['hammer', 'sword', 'pipe', 'guitar', 'stick']);
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' }); // 전리품 2장(hammer, sword) → 남은 3장 유언장
  const ev = drainEvents(g);
  const open = evOf(ev, 'willOpen')[0];
  assert.deepEqual(open, { type: 'willOpen', fromId: 'P1', count: 3, eligibleIds: ['P2', 'P3'], deadline: NOW() + WILL_MS });
  assert.deepEqual(publicState(g).wills, [{ fromId: 'P1', count: 3, eligibleIds: ['P2', 'P3'], deadline: NOW() + WILL_MS }]);
  assert.equal(JSON.stringify(publicState(g, null, 'P2').wills).includes('guitar'), false);
  assert.throws(() => act(g, 'P2', { type: 'will', targetId: 'P3' }), errCode('NOT_GHOST'));
  assert.throws(() => act(g, 'P1', { type: 'will', targetId: 'P0' }), (e) => e.code === 'BAD_HEIR' && e.message === '그 사람에게는 못 남겨요');
  setHand(g, 'P3', Array(7).fill('stick'));
  drainEvents(g);
  act(g, 'P1', { type: 'will', targetId: 'P3' });
  const done = drainEvents(g)[0];
  assert.deepEqual(done, { type: 'willDone', fromId: 'P1', heirId: 'P3', count: 2, auto: false, reveal: { to: ['P1', 'P3'], cards: ['pipe', 'guitar'] } });
  assert.equal(g.players.P3.hand.length, 9);
  assert.ok(g.discard.includes('stick'));
  assert.throws(() => act(g, 'P1', { type: 'will', targetId: 'P3' }), (e) => e.code === 'NO_WILL' && e.message === '남길 유언장이 없어요');
});

test('V3 F11 유언장 기본값: eligible 중 HP 최저(동점은 순서 앞), 그 사람이 먼저 죽으면 재계산, 1명이면 즉시 자동', () => {
  const g = makeV3(T5);
  g.players.P1.hp = 1;
  setHand(g, 'P0', ['stick']);
  setHand(g, 'P1', ['stick', 'stick', 'stick', 'pipe']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  g.players.P2.hp = 10; g.players.P3.hp = 10; g.players.P4.hp = 20;
  g.players.P2.alive = false; // 기본 후보가 먼저 죽은 경우
  drainEvents(g);
  assert.equal(resolveWillDefault(g, 'P1', scriptedRng(), NOW), true);
  const done = drainEvents(g)[0];
  assert.equal(done.heirId, 'P3');
  assert.equal(done.auto, true);
  g.players.P2.alive = true;

  const one = makeV3(T3);
  one.players.P1.hp = 1;
  setHand(one, 'P0', ['stick']);
  setHand(one, 'P1', ['stick', 'stick', 'pipe']);
  drainEvents(one);
  act(one, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
  const ev = drainEvents(one);
  assert.equal(evOf(ev, 'willOpen').length, 0);
  const wd = evOf(ev, 'willDone')[0];
  assert.equal(wd.heirId, 'P2');
  assert.equal(wd.auto, true);
  assert.equal(one.wills.length, 0);
});

test('V3 F11 유언장: 게임이 끝나면 미해결 유언장 카드는 버린 더미로', () => {
  const g = makeV3(T4);
  g.players.P1.hp = 1;
  setHand(g, 'P0', ['stick', 'bomb']);
  setHand(g, 'P1', ['lid', 'lid', 'guitar', 'guitar', 'guitar']);
  act(g, 'P0', { type: 'use', cardId: 'P0:1' }); // 폭탄: P1 사망 (HP 1)
  assert.equal(g.wills.length, 1);
  g.players.P2.hp = 1; g.players.P3.hp = 1;
  setHand(g, 'P2', []);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P2' });
  forfeit(g, 'P3', scriptedRng(), NOW);
  assert.equal(g.status, 'ended');
  assert.equal(g.wills.length, 0);
  assert.equal(g.discard.filter((c) => c === 'guitar').length >= 1, true);
  assert.deepEqual(publicState(g).wills, []);
});

/* ───────────── 순위 / 시상식 ───────────── */

test('V3 place: 단독 탈락 / 폭탄 2킬은 order 순 / forfeit / 우승자 1', () => {
  const g = makeV3(T5);
  g.players.P1.hp = 2;
  g.players.P2.hp = 2;
  setHand(g, 'P0', ['bomb']);
  act(g, 'P0', { type: 'use', cardId: 'P0:0' });
  assert.equal(g.players.P1.place, 5);
  assert.equal(g.players.P2.place, 4);
  forfeit(g, 'P4', scriptedRng(), NOW);
  assert.equal(g.players.P4.place, 3);
  g.players.P3.hp = 1;
  setHand(g, 'P0', ['stick']);
  setHand(g, 'P3', []);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P3' });
  assert.equal(g.status, 'ended');
  assert.equal(g.players.P3.place, 2);
  assert.equal(g.players.P0.place, 1);
  const recap = publicState(g).recap;
  assert.deepEqual(recap.ranking.map((r) => [r.id, r.place]), [['P0', 1], ['P3', 2], ['P4', 3], ['P2', 4], ['P1', 5]]);
});

test('V3 recap: 1인 1칭호, 특수 칭호 중복 없음, 명장면 최대 3, 우승 픽 결과', () => {
  const rng = createSeededRng(77);
  for (let n = 0; n < 40; n++) {
    const roster = T5.map((c, i) => ({ id: `P${i}`, nickname: `P${i}`, charId: c, isBot: true }));
    const g = createGame(roster, rng, NOW, { rules: RULES_V3 });
    for (let guard = 0; g.status === 'active' && guard < 3000; guard++) {
      for (const id of g.order) { const ga = chooseBotGhostAction(g, id, rng); if (ga) act(g, id, ga, rng); }
      while (g.wills.length) resolveWillDefault(g, g.wills[0].fromId, rng, NOW);
      const a = actorId(g);
      if (a) act(g, a, chooseBotAction(g, a, rng), rng);
    }
    assert.equal(g.status, 'ended');
    const r = publicState(g).recap;
    assert.equal(r.ranking.length, 5);
    assert.equal(r.ranking[0].id, g.winnerId);
    assert.equal(r.ranking[0].place, 1);
    const titles = r.ranking.map((x) => x.title);
    const special = titles.filter((t) => t !== '무난한 시민');
    assert.equal(new Set(special).size, special.length, titles.join(','));
    assert.ok(r.highlights.length <= 3);
    assert.ok(typeof r.summary === 'string' && r.summary.length > 0);
    for (const p of r.picks) assert.equal(p.correct, p.pickId === g.winnerId);
    assert.deepEqual(buildRecap(g), r);
  }
});

/* ───────────── 연출 이벤트 (clash / roll / eventsFor / pacing) ───────────── */

test('V3 clash 페이로드: 맨몸 직접 / 관통 / 여러 장 / 거울 / 구르기 / 시간 초과 / 떠넘김, clash 가 damage 보다 먼저', () => {
  const run = (atkCard, armorHand, defend, opts = {}) => {
    const g = makeV3(opts.chars || T3);
    setHand(g, 'P0', [atkCard]);
    setHand(g, 'P1', armorHand);
    if (opts.p2) setHand(g, 'P2', opts.p2);
    drainEvents(g);
    act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' });
    if (defend) act(g, defend.who || 'P1', defend.action);
    const ev = drainEvents(g);
    const ci = ev.findIndex((e) => e.type === 'clash');
    const di = ev.findIndex((e) => e.type === 'damage' && e.by === 'weapon');
    if (di >= 0) assert.ok(ci < di);
    return ev[ci];
  };
  let c = run('sword', []);
  assert.equal(c.direct, true); assert.equal(c.directReason, 'noArmor'); assert.equal(c.result, 'hit'); assert.equal(c.dmg, 8);
  c = run('laser', ['shield']);
  assert.equal(c.directReason, 'pierce');
  c = run('sword', ['lid', 'cardboard'], { action: { type: 'defend', cardIds: ['P1:0', 'P1:1'] } });
  assert.deepEqual([c.result, c.armors, c.defSum, c.blocked, c.dmg, c.direct], ['partial', ['lid', 'cardboard'], 5, 5, 3, false]);
  c = run('keyboard', ['mirror'], { action: { type: 'defend', cardIds: ['P1:0'] } });
  assert.equal(c.reflected, 2);
  assert.equal(paceMs([c]), 620 + 110 + 300);
  c = run('hammer', ['roll'], { action: { type: 'defend', cardIds: ['P1:0'] } });
  assert.deepEqual([c.result, c.dmg], ['roll', 0]);
  c = run('sword', ['lid'], { action: { type: 'defend', cardIds: [], timeout: true } });
  assert.deepEqual([c.timedOut, c.result], [true, 'hit']);
  c = run('sword', ['blame'], { action: { type: 'defend', cardIds: ['P1:0'], targetId: 'P2' } }, { p2: [] });
  assert.deepEqual([c.targetId, c.fromId, c.directReason], ['P2', 'P0', 'noArmor']);
  const keys = ['type', 'fromId', 'targetId', 'card', 'count', 'atk', 'result', 'armors', 'defSum', 'blocked', 'dmg', 'reflected', 'perfect', 'counter', 'snatch', 'direct', 'directReason', 'timedOut', 'selfHit'];
  assert.deepEqual(Object.keys(c).sort(), keys.sort());
});

test('V3 roll: 명중률 100 이면 없음, 미만이면 있음 / 반타블랙은 성공·실패 모두', () => {
  const g = makeV3(['DULI', 'GAMJA', 'KZM']);
  setHand(g, 'P0', ['sword', 'sword']);
  setHand(g, 'P1', []);
  setHand(g, 'P2', []);
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P2' });
  assert.equal(evOf(drainEvents(g), 'roll').length, 0);
  passUntil(g, 'P0');
  setHand(g, 'P0', ['sword', 'sword']);
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' }, scriptedRng({ chance: { [B.gamjaDodge]: [true] } }));
  let ev = drainEvents(g);
  assert.deepEqual(evOf(ev, 'roll')[0], { type: 'roll', kind: 'vanta', playerId: 'P1', chance: B.gamjaDodge, success: true, reason: 'vanta' });
  assert.deepEqual(ev.filter((e) => ['roll', 'dodge', 'clash'].includes(e.type)).map((e) => e.type), ['roll', 'dodge', 'clash']);
  assert.equal(evOf(ev, 'dodge')[0].by, 'vanta');
  assert.equal(evOf(ev, 'clash')[0].result, 'vanta');

  const h = makeV3(['DULI', 'GAMJA', 'KZM']);
  setHand(h, 'P0', ['sword']);
  setHand(h, 'P1', []);
  h.players.P0.statuses = [{ type: 'blind', turnsLeft: 2 }];
  drainEvents(h);
  act(h, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P1' }, scriptedRng({ chance: { 50: [true] } }));
  ev = drainEvents(h);
  assert.deepEqual(evOf(ev, 'roll').map((e) => [e.kind, e.reason, e.success]), [['hit', 'blind', true], ['vanta', 'vanta', false]]);
  assert.equal(h.players.P1.hp, MAX(h) - 8);
});

test('V3 eventsFor: 제3자에게 steal/loot/willDone 카드 정보 없음, 당사자에게는 있음', () => {
  const g = makeV3(T4);
  setHand(g, 'P0', ['pickpocket', 'stick']);
  setHand(g, 'P2', ['hammer']);
  drainEvents(g);
  act(g, 'P0', { type: 'use', cardId: 'P0:0', targetId: 'P2' });
  g.players.P1.hp = 1;
  setHand(g, 'P1', ['sword', 'pipe', 'guitar', 'stick', 'hammer']);
  act(g, 'P0', { type: 'attack', cardId: 'P0:1', targetId: 'P1' });
  act(g, 'P1', { type: 'will', targetId: 'P3' });
  const ev = drainEvents(g);
  const pick = (list, type) => list.find((e) => e.type === type);
  for (const viewer of [null, 'P2', 'P3']) {
    const v = eventsFor(ev, viewer);
    assert.equal(JSON.stringify(v).includes('"reveal"'), false);
    if (viewer !== 'P2') { assert.equal(pick(v, 'steal').cards, undefined); assert.equal(pick(v, 'steal').card, undefined); }
    assert.equal(pick(v, 'loot').cards, undefined);
    if (viewer !== 'P3') assert.equal(pick(v, 'willDone').cards, undefined);
  }
  const p0 = eventsFor(ev, 'P0');
  assert.deepEqual(pick(p0, 'steal').cards, ['hammer']);
  assert.equal(pick(p0, 'steal').card, 'hammer');
  assert.equal(pick(eventsFor(ev, 'P2'), 'steal').card, 'hammer');
  assert.deepEqual(pick(p0, 'loot').cards, ['sword', 'pipe']);
  assert.equal(pick(p0, 'willDone').cards, undefined);
  assert.deepEqual(pick(eventsFor(ev, 'P3'), 'willDone').cards, ['guitar', 'stick', 'hammer']);
  assert.deepEqual(pick(eventsFor(ev, 'P1'), 'willDone').cards, ['guitar', 'stick', 'hammer']);
  // 원본은 그대로
  assert.ok(pick(ev, 'steal').reveal);
});

test('pacing: paceMs 규칙 (clash 직후 무기 피해 0, 폭탄 700, miss/vanta clash 0, 상한 4000)', () => {
  assert.equal(paceMs([{ type: 'clash', armors: ['a', 'b', 'c', 'd'], reflected: 0, result: 'partial' }, { type: 'damage', by: 'weapon' }]), 620 + 330);
  assert.equal(paceMs([{ type: 'damage', by: 'weapon' }]), 260);
  assert.equal(paceMs([{ type: 'useItem', card: 'bomb' }, { type: 'useItem', card: 'flash' }]), 700 + 420);
  assert.equal(paceMs([{ type: 'clash', result: 'miss', armors: [] }, { type: 'unknownThing' }, { type: 'turnStart' }]), 0);
  assert.equal(paceMs(Array(20).fill({ type: 'gameOver' })), 4000);
});

test('V3 publicState: rules/round/heat/chaos/me.atk/pending 필드', () => {
  const g = makeV3(T3);
  setHand(g, 'P0', ['pipe', 'pipe', 'pipe', 'pipe', 'lid']);
  const v = publicState(g, 123, 'P0');
  assert.deepEqual(v.rules, { id: 'v3', itemFree: true, heat: true, stack: true, swing: true, perfect: true, deckV3: true, events: false, ghost: true, will: true, grudge: true, maxHp: MAX(g) });
  assert.equal(v.round, 1);
  assert.deepEqual(v.heatParts, { round: 0, duel: 0 });
  assert.deepEqual(v.me.atk.pipe.plain, [4, 8, 12]);
  assert.deepEqual(v.me.atk.pipe.swing, [8, 16, null]);
  assert.equal(v.me.atk.pipe.mods.length, 3);
  assert.equal(v.me.atk.pipe.hitChance, 100);
  assert.equal(v.me.atk.pipe.swingChance, 50);
  assert.deepEqual(publicState(g, null, 'P1').me, { atk: {} }); // 무기 없는 손패
  assert.equal(publicState(g, null, 'P2').me.atk.pipe, undefined);
  assert.equal(v.recap, null);
  setHand(g, 'P1', ['lid']);
  act(g, 'P0', { type: 'attack', cardIds: ['P0:0', 'P0:1'], targetId: 'P1' });
  const pend = publicState(g, null, 'P2').pending;
  assert.deepEqual(pend, {
    attackerId: 'P0', targetId: 'P1', card: 'pipe', cardIds: ['P0:0', 'P0:1'], count: 2, atk: 8,
    mods: { atk: 8, base: 4, count: 2, mult: 1, multBy: null, friday: 0, heat: 0, revenge: 0, capped: false },
    pierce: false, poison: false, drain: false, swing: false, sauced: false,
    via: [], redirects: 0, canRedirect: true, redirectTargets: ['P2'], lethal: false,
  });
  const pl = publicState(g, null, 'P2').players.P1;
  for (const k of ['itemUsedTurn', 'sauce', 'grudgeId', 'revengeFor', 'wanted', 'kills', 'place', 'killerId', 'deathCause', 'left', 'ghost', 'hauntBy']) {
    assert.ok(k in pl, k);
  }
});

test('V3: 64턴이 넘으면 방어구와 회복 카드는 뽑히지 않는다', () => {
  const g = makeV3(T3);
  g.turnCount = g.rules.dryTurn + 1;
  g.players.P0.hand = [];
  g.deck = ['lid', 'bandage', 'shield', 'firstaid', 'stick', 'pipe', 'energy'];
  act(g, 'P0', { type: 'pray' });
  const ids = g.players.P0.hand.map((c) => c.id);
  assert.deepEqual(ids, ['stick', 'pipe']);
  g.turnCount = 10;
  g.players.P1.hand = [];
  g.deck = ['lid', 'bandage', 'stick'];
  act(g, 'P1', { type: 'pray' });
  assert.deepEqual(g.players.P1.hand.map((c) => c.id), ['lid', 'bandage']);
});

test('V3: 집중포화 - 서로 다른 두 명에게 맞으면 맞을 때마다 카드 1장 (한 명에게만 맞으면 없음)', () => {
  const g = makeV3(T3);
  g.deck = ['stick', 'pipe', 'stick', 'pipe', 'stick', 'pipe'];
  setHand(g, 'P0', ['stick']);
  setHand(g, 'P1', ['stick']);
  setHand(g, 'P2', []);
  drainEvents(g);
  act(g, 'P0', { type: 'attack', cardId: 'P0:0', targetId: 'P2' });
  if (g.pending) act(g, 'P2', { type: 'defend', cardIds: [] });
  assert.equal(drainEvents(g).filter((e) => e.type === 'siege').length, 0); // 한 명에게만 맞음
  act(g, 'P1', { type: 'attack', cardId: 'P1:0', targetId: 'P2' });
  if (g.pending) act(g, 'P2', { type: 'defend', cardIds: [] });
  const sieges = drainEvents(g).filter((e) => e.type === 'siege');
  assert.equal(sieges.length, 1); // 두 번째 사람에게 맞아 오기 발동
  assert.equal(sieges[0].playerId, 'P2');
});

test('클래식: 집중포화 없음', () => {
  assert.equal(RULES_CLASSIC.siege, undefined);
});
