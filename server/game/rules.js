/**
 * 규칙 세트 (FUN_SPEC F0).
 *  - RULES_CLASSIC: v2 카드 전투 규칙 완전 재현 (회귀 기준, sim 바이트 동일)
 *  - RULES_V3: "판 뒤집기" 업데이트 규칙
 * createGame(roster, rng, now, { rules }) 로 고른다. 기본값은 RULES_V3.
 */
export const RULES_CLASSIC = Object.freeze({
  id: 'classic', maxHp: 30, collapseTurn: 90, collapseEvery: 20,
  itemFree: false, heat: false, stack: false, swing: false, perfect: false,
  deckV3: false, events: false, ghost: false, will: false, grudge: false,
  spreadTargeting: false, presentation: true,
});

/**
 * maxHpByCount: 인원수별 HP (전원 동일 HP 원칙 유지). 5.9 sim 튜닝 결과 - docs/BALANCE.md 참고.
 * 명세 시작값 36 (손잡이 범위 32~40) 으로는 목표 판 길이에 못 미쳐 손잡이 1 을 범위 밖으로 늘렸다.
 */
export const RULES_V3 = Object.freeze({
  id: 'v3', maxHp: 52, maxHpByCount: Object.freeze({ 3: 58, 4: 54, 5: 52 }), collapseTurn: Infinity, collapseEvery: 10, dryTurn: 64,
  itemFree: true, heat: true, stack: true, swing: true, perfect: true,
  deckV3: true, events: true, ghost: true, will: true, grudge: true,
  spreadTargeting: true, presentation: true, siege: true,
});
