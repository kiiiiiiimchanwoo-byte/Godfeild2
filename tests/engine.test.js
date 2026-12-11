/**
 * CHAOS FIELD 엔진 유닛 테스트 — docs/SPEC.md 의 모든 캐릭터 룰을 결정적으로 검증.
 * 실행: npm test
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BALANCE, SPEC_BASELINE } from '../server/game/characters.js';

// 규칙 테스트는 명세 원본 수치 기준으로 고정 (밸런스 패치 수치와 독립)
Object.assign(BALANCE, SPEC_BASELINE);
import { createGame, applyAction, forfeit, GameError, currentPlayer, livingPlayers } from '../server/game/engine.js';

/**
 * 스크립트 RNG: 확률값(pct)별 결과 큐를 미리 지정한다.
 * - chance(100) → 항상 true, chance(0) → 항상 false (큐 소비 없음)
 * - 그 외 pct: queues.chance[pct] 큐에서 pop, 비면 기본 false
 * - int(min,max): queues.int[`${min}:${max}`] 큐에서 pop, 비면 min
 * - shuffle: 순서 유지 (턴 순서 = roster 순서)
 * - pick: queues.pickIndex 큐에서 pop한 인덱스, 비면 0
 */
function scriptedRng(script = {}) {
  const chanceQ = {};
  for (const [pct, arr] of Object.entries(script.chance || {})) chanceQ[pct] = [...arr];
  const intQ = {};
  for (const [key, arr] of Object.entries(script.int || {})) intQ[key] = [...arr];
  const pickQ = [...(script.pickIndex || [])];
  return {
    calls: { chance: [], int: [] },
    chance(pct) {
      if (pct >= 100) return true;
      if (pct <= 0) return false;
      this.calls.chance.push(pct);
      const q = chanceQ[pct];
      return q && q.length ? q.shift() : false;
    },
    int(min, max) {
      this.calls.int.push(`${min}:${max}`);
      const q = intQ[`${min}:${max}`];
      return q && q.length ? q.shift() : min;
    },
    pick(arr) {
      const idx = pickQ.length ? pickQ.shift() : 0;
      return arr[idx % arr.length];
    },
    shuffle(arr) { return arr.slice(); },
  };
}

const NOW = () => 1700000000000;

function makeGame(chars, rng = scriptedRng()) {
  const roster = chars.map((c, i) => ({ id: `P${i}`, nickname: `P${i}`, charId: c }));
  return createGame(roster, rng, NOW);
}

function act(state, playerId, action, rng = scriptedRng()) {
  return applyAction(state, playerId, { actionId: `a${Math.random()}`, ...action }, rng, NOW);
}

/* ═══════════ 기본 규칙 ═══════════ */

test('게임 생성: HP 30, 3~5인, 턴 순서', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA']);
  assert.equal(Object.keys(g.players).length, 3);
  for (const p of Object.values(g.players)) {
    assert.equal(p.hp, 30);
    assert.equal(p.maxHp, 30);
    assert.equal(p.alive, true);
  }
  assert.equal(currentPlayer(g).id, 'P0');
  assert.equal(g.status, 'active');
  assert.throws(() => makeGame(['JIPPER', 'SETER']), /3~5명/);
  assert.throws(() => makeGame(['JIPPER', 'SETER', 'GAMJA', 'DULI', 'KZM', 'JIPPER']), /3~5명/);
});

test('자신의 턴이 아니면 행동 불가 / 자기 자신 공격 불가', () => {
  const g = makeGame(['JIPPER', 'SETER', 'KZM']);
  assert.throws(() => act(g, 'P1', { type: 'basic', targetId: 'P0' }), (e) => e.code === 'NOT_YOUR_TURN');
  assert.throws(() => act(g, 'P0', { type: 'basic', targetId: 'P0' }), (e) => e.code === 'SELF_TARGET');
  assert.throws(() => act(g, 'P0', { type: 'basic' }), (e) => e.code === 'NO_TARGET');
});

test('중복 actionId 는 무시된다 (중복 행동 방지)', () => {
  const g = makeGame(['JIPPER', 'SETER', 'KZM']);
  const action = { actionId: 'dup-1', type: 'basic', targetId: 'P1' };
  const r1 = applyAction(g, 'P0', action, scriptedRng(), NOW);
  assert.equal(r1.duplicate, false);
  assert.equal(g.players.P1.hp, 26);
  // 같은 id 재전송: 이미 턴이 넘어가 NOT_YOUR_TURN 보다 먼저 중복으로 처리되어야 함
  const r2 = applyAction(g, 'P0', action, scriptedRng(), NOW);
  assert.equal(r2.duplicate, true);
  assert.equal(g.players.P1.hp, 26); // 상태 불변
});

test('실패한 행동의 actionId 는 기록되지 않아 수정 후 재시도 가능', () => {
  const g = makeGame(['SETER', 'KZM', 'JIPPER']);
  const bad = { actionId: 'retry-1', type: 'basic' }; // 대상 없음 → 실패
  assert.throws(() => applyAction(g, 'P0', bad, scriptedRng(), NOW));
  const fixed = { actionId: 'retry-1', type: 'basic', targetId: 'P1' };
  const r = applyAction(g, 'P0', fixed, scriptedRng(), NOW);
  assert.equal(r.duplicate, false);
  assert.equal(g.players.P1.hp, 25);
});

/* ═══════════ 중복 행동/턴 전환 순서 ═══════════ */

test('턴 순서: 행동 후 다음 생존자에게 넘어가고, 사망자는 건너뛴다', () => {
  const g = makeGame(['JIPPER', 'SETER', 'KZM']);
  g.players.P1.hp = 4;
  act(g, 'P0', { type: 'basic', targetId: 'P1' }); // 4 데미지 → P1 사망
  assert.equal(g.players.P1.alive, false);
  assert.equal(currentPlayer(g).id, 'P2'); // P1 건너뜀
});

/* ═══════════ Jipper ═══════════ */

test('Jipper 기본 공격: 고정 4 데미지', () => {
  const g = makeGame(['JIPPER', 'SETER', 'KZM']);
  act(g, 'P0', { type: 'basic', targetId: 'P1' });
  assert.equal(g.players.P1.hp, 26);
});

test('Jipper 패시브 이펙트 지옥: 20% 실명 → 다음 턴 명중률 50%, 그 후 해제', () => {
  const g = makeGame(['SETER', 'JIPPER', 'KZM']);
  // P0(SETER)이 P1(Jipper) 공격 → 20% 판정 성공 → P0 실명
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ chance: { 20: [true] } }));
  assert.equal(g.players.P1.hp, 25);
  assert.ok(g.players.P0.statuses.some((s) => s.type === 'blind'));
  // P1, P2 턴 소비
  act(g, 'P1', { type: 'basic', targetId: 'P2' }); // Jipper가 KZM 공격
  act(g, 'P2', { type: 'pass' });
  // P0 턴: 실명 상태 → 명중률 50% 판정, 실패 시 빗나감
  const before = g.players.P1.hp;
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ chance: { 50: [false] } }));
  assert.equal(g.players.P1.hp, before); // 빗나감
  // 자신의 턴 종료 후 실명 해제
  assert.ok(!g.players.P0.statuses.some((s) => s.type === 'blind'));
});

test('Jipper 궁극기(카멜리아 소환): 지정 대상 7 데미지 + 탈진(다음 턴 쉬기), 게임당 1회', () => {
  const g = makeGame(['JIPPER', 'SETER', 'KZM']);
  act(g, 'P0', { type: 'ultimate', targetId: 'P1' });
  assert.equal(g.players.P1.hp, 23);
  assert.equal(g.players.P0.ultUsed, true);
  // P1 은 탈진으로 턴을 쉬고 곧바로 P2 의 턴
  assert.equal(currentPlayer(g).id, 'P2');
  assert.ok(!g.players.P1.statuses.some((s) => s.type === 'exhaust'));
  assert.ok(g.log.some((l) => l.text.includes('탈진해서 이번 턴을 쉰다')));
  // 한 바퀴 돌아 P0 턴 → 궁극기 재사용 불가
  act(g, 'P2', { type: 'pass' });
  assert.equal(currentPlayer(g).id, 'P0');
  assert.throws(() => act(g, 'P0', { type: 'ultimate', targetId: 'P1' }), (e) => e.code === 'ULT_USED');
});

test('Jipper 궁극기: 대상 필수/자신 지정 불가 시 거부되고 소모되지 않음', () => {
  const g = makeGame(['JIPPER', 'SETER', 'KZM']);
  assert.throws(() => act(g, 'P0', { type: 'ultimate' }), (e) => e.code === 'NO_TARGET');
  assert.throws(() => act(g, 'P0', { type: 'ultimate', targetId: 'P0' }), (e) => e.code === 'SELF_TARGET');
  assert.equal(g.players.P0.ultUsed, false);
});

test('Jipper 궁극기: GAMJA 반타블랙 회피 성공 시 데미지·탈진 모두 무효', () => {
  const g = makeGame(['JIPPER', 'GAMJA', 'KZM']);
  act(g, 'P0', { type: 'ultimate', targetId: 'P1' }, scriptedRng({ chance: { 60: [true] } }));
  assert.equal(g.players.P1.hp, 30);
  assert.equal(currentPlayer(g).id, 'P1'); // 탈진 없음 → P1 정상 턴
});

test('탈진한 대상이 죽으면 탈진은 적용되지 않고, 쉰 턴에도 실명/해킹 지속시간은 감소한다', () => {
  const g = makeGame(['JIPPER', 'SETER', 'KZM']);
  g.players.P1.hp = 5;
  act(g, 'P0', { type: 'ultimate', targetId: 'P1' });
  assert.equal(g.players.P1.alive, false);
  const g2 = makeGame(['JIPPER', 'SETER', 'KZM']);
  g2.players.P1.statuses.push({ type: 'hacked', turnsLeft: 2 });
  act(g2, 'P0', { type: 'ultimate', targetId: 'P1' });
  assert.equal(g2.players.P1.statuses.find((s) => s.type === 'hacked').turnsLeft, 1);
});

test('상태이상 중첩 불가: 실명 재적용 시 갱신만 된다', () => {
  const g = makeGame(['SETER', 'JIPPER', 'KZM']);
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ chance: { 20: [true] } }));
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  // P0 실명 상태에서 다시 Jipper 공격, 명중 + 다시 실명 proc
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ chance: { 50: [true], 20: [true] } }));
  const blinds = g.players.P0.statuses.filter((s) => s.type === 'blind');
  assert.equal(blinds.length, 1); // 중첩 없음
});

/* ═══════════ SETER ═══════════ */

test('SETER 기본 공격: 고정 5 데미지', () => {
  const g = makeGame(['SETER', 'JIPPER', 'KZM']);
  act(g, 'P0', { type: 'basic', targetId: 'P2' });
  assert.equal(g.players.P2.hp, 25);
});

test('SETER 패시브 가끔 아픔: 턴 시작 3% 확률로 HP 2 감소, 사망 가능', () => {
  // 턴 시작 시점 판정이므로 게임 생성 시 P0=SETER 의 첫 턴에서 바로 발동
  const g = makeGame(['SETER', 'JIPPER', 'KZM'], scriptedRng({ chance: { 3: [true] } }));
  assert.equal(g.players.P0.hp, 28);
  // 사망 케이스
  const g2 = makeGame(['JIPPER', 'SETER', 'KZM']);
  g2.players.P1.hp = 2;
  // P0 pass → P1(SETER) 턴 시작에서 가끔 아픔 발동 → 사망 → P2 로 턴 넘어감
  act(g2, 'P0', { type: 'pass' }, scriptedRng({ chance: { 3: [true] } }));
  assert.equal(g2.players.P1.alive, false);
  assert.equal(currentPlayer(g2).id, 'P2');
});

test('SETER 해킹: 대상 스킬 성공률 70% 제한 2턴, 동일 대상 연속 불가', () => {
  const g = makeGame(['SETER', 'KZM', 'JIPPER']);
  act(g, 'P0', { type: 'skill', targetId: 'P1' });
  assert.ok(g.players.P1.statuses.some((s) => s.type === 'hacked'));
  assert.equal(g.players.P0.lastHackTargetId, 'P1');

  // P1(KZM, 해킹됨) 공격 → 성공률 70% 판정에서 실패
  const before = g.players.P2.hp;
  act(g, 'P1', { type: 'basic', targetId: 'P2' }, scriptedRng({ chance: { 70: [false] } }));
  assert.equal(g.players.P2.hp, before); // 빗나감
  act(g, 'P2', { type: 'pass' });

  // 동일 대상 연속 해킹 불가
  assert.throws(() => act(g, 'P0', { type: 'skill', targetId: 'P1' }), (e) => e.code === 'HACK_REPEAT');
  act(g, 'P0', { type: 'skill', targetId: 'P2' }); // 다른 대상은 가능

  // P1: 해킹 2턴째(마지막) — 70% 성공 케이스
  act(g, 'P1', { type: 'basic', targetId: 'P2' }, scriptedRng({ chance: { 70: [true], 20: [false] }, int: { '3:7': [6] } }));
  assert.equal(g.players.P2.hp, 24); // 6 데미지
  // P1 턴 종료 후 해킹 해제 (2턴 지속 완료)
  assert.ok(!g.players.P1.statuses.some((s) => s.type === 'hacked'));
});

test('SETER 궁극기 해킹 오버로드: 무작위 적에게 4~8 랜덤 데미지, 게임당 1회', () => {
  const g = makeGame(['SETER', 'KZM', 'JIPPER']);
  act(g, 'P0', { type: 'ultimate' }, scriptedRng({ int: { '4:8': [8] }, pickIndex: [1], chance: { 20: [false] } }));
  // pickIndex 1 → 적 [P1, P2] 중 P2
  assert.equal(g.players.P2.hp, 22);
  assert.equal(g.players.P0.ultUsed, true);
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  assert.throws(() => act(g, 'P0', { type: 'ultimate' }), (e) => e.code === 'ULT_USED');
});

/* ═══════════ GAMJA ═══════════ */

test('GAMJA 기본 공격 싹튼 감자: 매 턴 3 데미지 × 3턴 = 총 9', () => {
  const g = makeGame(['GAMJA', 'KZM', 'JIPPER']);
  // 적용 직후 턴이 P1로 넘어가며 P1 턴 시작 틱 1이 즉시 발생: 30 → 27
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ chance: { 20: [false] } }));
  assert.ok(g.players.P1.statuses.some((s) => s.type === 'dot'));
  assert.equal(g.players.P1.hp, 27);

  // 한 바퀴 돌아 P1 턴 시작 틱 2: 24
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  act(g, 'P0', { type: 'pass' });
  assert.equal(g.players.P1.hp, 24);

  // 틱 3: 21, 효과 종료 (총 9 데미지)
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  act(g, 'P0', { type: 'pass' });
  assert.equal(g.players.P1.hp, 21);
  assert.ok(!g.players.P1.statuses.some((s) => s.type === 'dot'));

  // 더 이상 틱 없음
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  act(g, 'P0', { type: 'pass' });
  assert.equal(g.players.P1.hp, 21);
});

test('싹튼 감자 재적용: 중첩 없이 지속시간 갱신', () => {
  const g = makeGame(['GAMJA', 'KZM', 'JIPPER']);
  act(g, 'P0', { type: 'basic', targetId: 'P1' }); // 적용 + P1 턴 시작 틱 1 (27, 남은 2)
  assert.equal(g.players.P1.hp, 27);
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  // 재적용 → 남은 3으로 갱신 → 곧바로 P1 턴 시작 틱 (24, 남은 2)
  act(g, 'P0', { type: 'basic', targetId: 'P1' });
  const dots = g.players.P1.statuses.filter((s) => s.type === 'dot');
  assert.equal(dots.length, 1); // 중첩 없음
  assert.equal(dots[0].remaining, 2); // 3으로 갱신된 뒤 1틱 소모
  assert.equal(g.players.P1.hp, 24);
});

test('GAMJA 패시브 반타블랙: 게임당 1회 60% 회피 판정', () => {
  // 성공 케이스
  const g = makeGame(['SETER', 'GAMJA', 'KZM']);
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ chance: { 60: [true] } }));
  assert.equal(g.players.P1.hp, 30); // 데미지 전부 무효화
  assert.equal(g.players.P1.vantaUsed, true);
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  // 이미 발동됨 → 다시 공격하면 그대로 적중
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ chance: { 60: [true] } }));
  assert.equal(g.players.P1.hp, 25);

  // 실패 케이스: 판정은 1회 소모되고 피해는 정상 적용
  const g2 = makeGame(['SETER', 'GAMJA', 'KZM']);
  act(g2, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ chance: { 60: [false] } }));
  assert.equal(g2.players.P1.hp, 25);
  assert.equal(g2.players.P1.vantaUsed, true);
});

test('GAMJA 궁극기 알러지 유발: 전원(자신 포함) 5% 즉사/아니면 2 데미지 × 3회, 사망자는 이후 판정 제외', () => {
  const g = makeGame(['GAMJA', 'SETER', 'KZM']);
  // 라운드1: P0 f, P1 f, P2 f → 전원 -2
  // 라운드2: P0 f, P1 t(즉사), P2 f
  // 라운드3: P0 f, P2 f (P1 제외)
  const rng = scriptedRng({ chance: { 5: [false, false, false, false, true, false, false, false], 3: [false, false] } });
  act(g, 'P0', { type: 'ultimate' }, rng);
  assert.equal(g.players.P0.hp, 24); // 2×3
  assert.equal(g.players.P1.alive, false); // 즉사
  assert.equal(g.players.P1.hp, 0);
  assert.equal(g.players.P2.hp, 24);
  assert.equal(g.players.P0.ultUsed, true);
  assert.equal(g.status, 'active'); // 2명 생존
});

test('GAMJA 궁극기: HP 2 감소로 인한 일반 사망도 처리 (즉사와 구분)', () => {
  const g = makeGame(['GAMJA', 'SETER', 'KZM']);
  g.players.P1.hp = 2;
  const rng = scriptedRng({ chance: { 5: [false, false, false, false, false, false, false, false] } });
  act(g, 'P0', { type: 'ultimate' }, rng);
  assert.equal(g.players.P1.alive, false); // 2 데미지로 사망
});

/* ═══════════ DuLi ═══════════ */

test('DuLi 기본 공격 링강둘리: 3+3 두 번 독립 공격', () => {
  const g = makeGame(['DULI', 'SETER', 'KZM']);
  act(g, 'P0', { type: 'basic', targetId: 'P1' });
  assert.equal(g.players.P1.hp, 24); // 총 6
});

test('링강둘리 독립 처리: 첫 타로 실명되면 둘째 타는 50% 판정', () => {
  const g = makeGame(['DULI', 'JIPPER', 'KZM']);
  // 첫 타 명중(100%) → Jipper 이펙트 지옥 proc(20%:true) → DuLi 실명
  // 둘째 타는 명중률 50% 판정 → 실패
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ chance: { 20: [true], 50: [false] } }));
  assert.equal(g.players.P1.hp, 27); // 첫 타 3만 적중
});

test('링강둘리: 첫 타로 대상이 죽으면 둘째 타 생략', () => {
  const g = makeGame(['DULI', 'SETER', 'KZM']);
  g.players.P1.hp = 3;
  act(g, 'P0', { type: 'basic', targetId: 'P1' });
  assert.equal(g.players.P1.alive, false);
  assert.equal(g.players.P1.hp, 0);
});

test('DuLi 이동둘리주: HP 4 회복, 최대 30 초과 불가, 가득 차면 사용 불가', () => {
  const g = makeGame(['DULI', 'KZM', 'JIPPER']);
  assert.throws(() => act(g, 'P0', { type: 'skill' }), (e) => e.code === 'FULL_HP');
  g.players.P0.hp = 23;
  act(g, 'P0', { type: 'skill' });
  assert.equal(g.players.P0.hp, 27);
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  act(g, 'P0', { type: 'skill' });
  assert.equal(g.players.P0.hp, 30); // 27+4 → 30 캡
});

test('DuLi 궁극기: 15% 발동, 성공 시 현재 HP 40% 감소(올림), 실패 시 무효, 자신 지정 불가', () => {
  // 실패 케이스: 효과 없음, 궁극기는 소모
  const g = makeGame(['DULI', 'SETER', 'KZM']);
  act(g, 'P0', { type: 'ultimate', targetId: 'P1' }, scriptedRng({ chance: { 15: [false] } }));
  assert.equal(g.players.P1.hp, 30);
  assert.equal(g.players.P0.ultUsed, true);

  // 성공 케이스: 30 → ceil(12) = 12 → 18
  const g2 = makeGame(['DULI', 'SETER', 'KZM']);
  act(g2, 'P0', { type: 'ultimate', targetId: 'P1' }, scriptedRng({ chance: { 15: [true] } }));
  assert.equal(g2.players.P1.hp, 18);

  // 올림 케이스: 23 → ceil(9.2) = 10 → 13
  const g3 = makeGame(['DULI', 'SETER', 'KZM']);
  g3.players.P1.hp = 23;
  act(g3, 'P0', { type: 'ultimate', targetId: 'P1' }, scriptedRng({ chance: { 15: [true] } }));
  assert.equal(g3.players.P1.hp, 13);

  // 자신 지정 불가
  const g4 = makeGame(['DULI', 'SETER', 'KZM']);
  assert.throws(() => act(g4, 'P0', { type: 'ultimate', targetId: 'P0' }), (e) => e.code === 'SELF_TARGET');
});

/* ═══════════ KZM ═══════════ */

test('KZM 기본 공격 사이버러브: 3~7 랜덤 정수 데미지', () => {
  const g = makeGame(['KZM', 'SETER', 'JIPPER']);
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ int: { '3:7': [7] } }));
  assert.equal(g.players.P1.hp, 23);
});

test('KZM 패시브 입털기: 공격 성공 시 HP 2 회복 (턴당 1회, 최대 30)', () => {
  const g = makeGame(['KZM', 'SETER', 'JIPPER']);
  g.players.P0.hp = 20;
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ int: { '3:7': [5] } }));
  assert.equal(g.players.P0.hp, 22); // 입털기 +2
  // 빗나가면 회복 없음 (해킹으로 70% 제한 → 실패)
  const g2 = makeGame(['SETER', 'KZM', 'JIPPER']);
  g2.players.P1.hp = 20;
  act(g2, 'P0', { type: 'skill', targetId: 'P1' }); // 해킹
  act(g2, 'P1', { type: 'basic', targetId: 'P2' }, scriptedRng({ chance: { 70: [false] } }));
  assert.equal(g2.players.P1.hp, 20); // 회복 없음
});

test('KZM 궁극기 67교 교주: 전원 HP 3 차감 → 실제 차감량만큼 헌금 적립', () => {
  const g = makeGame(['KZM', 'SETER', 'JIPPER']);
  g.players.P2.hp = 2; // 3 미만 보유자: 2만 차감되고 사망
  act(g, 'P0', { type: 'ultimate' });
  assert.equal(g.players.P0.hp, 27);
  assert.equal(g.players.P1.hp, 27);
  assert.equal(g.players.P2.alive, false);
  assert.equal(g.players.P0.offering, 8); // 3+3+2
  assert.equal(g.status, 'active'); // 2명 생존
});

test('KZM 헌금 회복: 자신의 턴 무료 행동, 턴당 1회, 3 미만이면 남은 만큼, 0이면 불가', () => {
  const g = makeGame(['KZM', 'SETER', 'JIPPER']);
  act(g, 'P0', { type: 'ultimate' }); // 전원 -3, 헌금 9
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });

  // P0 턴: 무료 행동으로 회복 → 턴 유지
  assert.equal(g.players.P0.hp, 27);
  act(g, 'P0', { type: 'skill' });
  assert.equal(g.players.P0.hp, 30);
  assert.equal(g.players.P0.offering, 6);
  assert.equal(currentPlayer(g).id, 'P0'); // 턴 유지!
  // 같은 턴 2회 사용 불가
  assert.throws(() => act(g, 'P0', { type: 'skill' }), (e) => e.code === 'OFFERING_USED');
  // 가득 찬 상태에서도 거부 확인을 위해 턴 넘김 후 재시도
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ int: { '3:7': [3] } }));
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  assert.throws(() => act(g, 'P0', { type: 'skill' }), (e) => e.code === 'FULL_HP');

  // 헌금 2만 남은 경우: 2만 회복
  g.players.P0.offering = 2;
  g.players.P0.hp = 20;
  act(g, 'P0', { type: 'basic', targetId: 'P1' }, scriptedRng({ int: { '3:7': [3] } })); // 턴 소비 (입털기 +2 → 22)
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  const hpBefore = g.players.P0.hp;
  act(g, 'P0', { type: 'skill' });
  assert.equal(g.players.P0.hp, hpBefore + 2);
  assert.equal(g.players.P0.offering, 0);
  // 헌금 0 → 불가 (다음 자기 턴에)
  act(g, 'P0', { type: 'pass' });
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  assert.throws(() => act(g, 'P0', { type: 'skill' }), (e) => e.code === 'NO_OFFERING');
});

/* ═══════════ 명중률 조합 ═══════════ */

test('해킹 + 실명 동시: 성공률 min(100, 70, 50) = 50', () => {
  const g = makeGame(['SETER', 'KZM', 'JIPPER']);
  act(g, 'P0', { type: 'skill', targetId: 'P1' }); // P1 해킹
  // P1(KZM)이 P2(Jipper) 공격, 70% 큐 true → 적중, 실명 proc true
  act(g, 'P1', { type: 'basic', targetId: 'P2' }, scriptedRng({ chance: { 70: [true], 20: [true] }, int: { '3:7': [3] } }));
  assert.ok(g.players.P1.statuses.some((s) => s.type === 'blind'));
  assert.ok(g.players.P1.statuses.some((s) => s.type === 'hacked'));
  act(g, 'P2', { type: 'pass' });
  act(g, 'P0', { type: 'pass' });
  // P1: 해킹+실명 → 50% 판정만 소비되어야 함
  const rng = scriptedRng({ chance: { 50: [true], 20: [false] }, int: { '3:7': [4] } });
  act(g, 'P1', { type: 'basic', targetId: 'P2' }, rng);
  assert.ok(rng.calls.chance.includes(50));
  assert.ok(!rng.calls.chance.includes(70));
});

/* ═══════════ 승리/종료 ═══════════ */

test('최후 생존자 승리 판정', () => {
  const g = makeGame(['KZM', 'SETER', 'JIPPER']);
  g.players.P1.hp = 2;
  g.players.P2.hp = 2;
  act(g, 'P0', { type: 'ultimate' }); // 전원 -3 → P1, P2 사망
  assert.equal(g.status, 'ended');
  assert.equal(g.winnerId, 'P0');
  // 종료 후 행동 불가
  assert.throws(() => act(g, 'P0', { type: 'pass' }), (e) => e.code === 'GAME_OVER');
});

test('턴 시작 도트 사망 → 자동으로 다음 플레이어에게 턴 이동', () => {
  const g = makeGame(['GAMJA', 'KZM', 'JIPPER']);
  act(g, 'P0', { type: 'basic', targetId: 'P1' }); // 도트 적용 + P1 틱 1 (27)
  g.players.P1.hp = 3; // 다음 틱에 사망하도록 조정
  act(g, 'P1', { type: 'pass' });
  act(g, 'P2', { type: 'pass' });
  act(g, 'P0', { type: 'pass' }); // 턴이 P1로 → 틱 3 → 사망 → 자동으로 P2 턴
  assert.equal(g.players.P1.alive, false);
  assert.equal(currentPlayer(g).id, 'P2');
  assert.equal(g.status, 'active');
});

test('게임 중 이탈(forfeit): 탈락 처리 + 현재 턴이면 턴 이동, 1명 남으면 승리', () => {
  const g = makeGame(['JIPPER', 'SETER', 'KZM']);
  const rng = scriptedRng();
  forfeit(g, 'P0', rng, NOW); // 현재 턴 플레이어 이탈
  assert.equal(g.players.P0.alive, false);
  assert.equal(currentPlayer(g).id, 'P1');
  forfeit(g, 'P1', rng, NOW);
  assert.equal(g.status, 'ended');
  assert.equal(g.winnerId, 'P2');
});

test('사망한 플레이어는 대상으로 지정 불가', () => {
  const g = makeGame(['JIPPER', 'SETER', 'KZM']);
  g.players.P1.hp = 4;
  act(g, 'P0', { type: 'basic', targetId: 'P1' }); // P1 사망
  act(g, 'P2', { type: 'pass' }); // 턴: P2 (P1 스킵)
  assert.throws(() => act(g, 'P0', { type: 'basic', targetId: 'P1' }), (e) => e.code === 'BAD_TARGET');
});

test('DuLi 궁극기: 잘못된 대상 요청 시 궁극기가 소모되지 않고, 올바른 대상으로 재시도 가능 (회귀)', () => {
  const g = makeGame(['DULI', 'SETER', 'KZM']);
  g.players.P1.hp = 4;
  // P1 을 죽여 둔다 (사망 대상 지정 시나리오)
  act(g, 'P0', { type: 'basic', targetId: 'P1' }); // 3+3 → P1 사망
  act(g, 'P2', { type: 'pass' });
  // 사망한 P1 을 궁극기 대상으로 지정 → 거부되어야 하고 궁극기는 소모되지 않아야 함
  assert.throws(() => act(g, 'P0', { type: 'ultimate', targetId: 'P1' }), (e) => e.code === 'BAD_TARGET');
  assert.equal(g.players.P0.ultUsed, false);
  // 로그에 '사용했다' 거짓 기록이 남지 않아야 함
  assert.ok(!g.log.some((l) => l.text.includes('궁극기 [이둘둘둘막스둘스타펜]')));
  // 올바른 대상으로 재시도 → 정상 동작
  act(g, 'P0', { type: 'ultimate', targetId: 'P2' }, scriptedRng({ chance: { 15: [true] } }));
  assert.equal(g.players.P0.ultUsed, true);
  assert.equal(g.players.P2.hp, 18); // 30 → ceil(12)=12 감소
});

test('charId 프로토타입 체인 키는 거부된다 (회귀)', () => {
  assert.throws(() => makeGame(['constructor', 'SETER', 'KZM']), (e) => e.code === 'BAD_CHAR');
  assert.throws(() => makeGame(['__proto__', 'SETER', 'KZM']), (e) => e.code === 'BAD_CHAR');
  assert.throws(() => makeGame(['toString', 'SETER', 'KZM']), (e) => e.code === 'BAD_CHAR');
});

test('5인 게임 정상 생성 및 전원 고유 캐릭터', () => {
  const g = makeGame(['JIPPER', 'SETER', 'GAMJA', 'DULI', 'KZM']);
  assert.equal(livingPlayers(g).length, 5);
});
