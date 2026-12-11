/**
 * CHAOS FIELD 엔진 유닛 테스트 — 카드 전투 규칙과 캐릭터 패시브를 결정적으로 검증.
 * 실행: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BALANCE as B } from '../server/game/characters.js';
import { START_HAND, HAND_MAX, PRAY_DRAW, POISON, buildDeck, CARDS } from '../server/game/cards.js';
import {
  createGame, applyAction, forfeit, publicState, currentPlayer, actorId, COLLAPSE_TURN,
} from '../server/game/engine.js';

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
function makeGame(chars, { rng = scriptedRng(), deck = Array(200).fill('lid') } = {}) {
  const roster = chars.map((c, i) => ({ id: `P${i}`, nickname: `P${i}`, charId: c }));
  return createGame(roster, rng, NOW, { deck });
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
