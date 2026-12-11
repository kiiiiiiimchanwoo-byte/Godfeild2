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

export const RULES_V3 = Object.freeze({
  id: 'v3', maxHp: 36, collapseTurn: 60, collapseEvery: 10,
  itemFree: true, heat: true, stack: true, swing: true, perfect: true,
  deckV3: true, events: true, ghost: true, will: true, grudge: true,
  spreadTargeting: true, presentation: true,
});
