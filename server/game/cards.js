/**
 * CHAOS FIELD 카드 덱 (데이터 주도).
 *
 * 전투 방식: 공용 덱에서 카드를 뽑아 쓰는 방식.
 *  - 무기 카드로 적 한 명을 공격하면, 공격받은 사람이 자기 손패의 방어구 카드로 막는다.
 *    받는 피해 = 무기 공격력 - 고른 방어구 방어력 합 (0 미만이면 0).
 *  - 아이템 카드는 회복, 드로우, 상태이상 등 즉시 효과.
 *  - 쓴 카드는 버린 더미로 가고, 덱이 비면 버린 더미를 섞어 다시 덱으로 만든다.
 *
 * 카드 추가 = 이 파일에 항목 추가 (+ 새 효과면 engine.js 의 useItem 에 분기 추가).
 */

export const START_HAND = 6;   // 시작 손패
export const HAND_MAX = 9;     // 손패 최대 (꽉 차면 더 뽑지 않음)
export const DRAW_PER_TURN = 1; // 자기 턴 시작 시 드로우
export const PRAY_DRAW = 2;     // 기도: 카드 2장 받고 턴 종료

export const CARDS = {
  /* ───────────── 무기 ───────────── */
  stick:    { id: 'stick',    type: 'weapon', name: '나무 막대기',   atk: 3, count: 8, desc: '공격 3.' },
  pipe:     { id: 'pipe',     type: 'weapon', name: '쇠파이프',      atk: 4, count: 8, desc: '공격 4.' },
  keyboard: { id: 'keyboard', type: 'weapon', name: '기계식 키보드', atk: 5, count: 5, desc: '공격 5. 청축이라 시끄럽다.' },
  guitar:   { id: 'guitar',   type: 'weapon', name: '일렉 기타',     atk: 6, count: 5, desc: '공격 6.' },
  sword:    { id: 'sword',    type: 'weapon', name: '대검',          atk: 8, count: 3, desc: '공격 8.' },
  hammer:   { id: 'hammer',   type: 'weapon', name: '해머',          atk: 10, count: 2, desc: '공격 10.' },
  laser:    { id: 'laser',    type: 'weapon', name: '레이저 포인터', atk: 4, count: 2, pierce: true, desc: '공격 4. 관통: 방어구로 막을 수 없다.' },
  dagger:   { id: 'dagger',   type: 'weapon', name: '독 바른 단검',  atk: 3, count: 2, poison: true, desc: '공격 3. 피해를 주면 독 (매 턴 2 피해, 3턴).' },
  scythe:   { id: 'scythe',   type: 'weapon', name: '흡혈 낫',       atk: 5, count: 2, drain: true, desc: '공격 5. 준 피해만큼 HP 회복.' },

  /* ───────────── 방어구 ───────────── */
  lid:       { id: 'lid',       type: 'armor', name: '냄비 뚜껑',   def: 2, count: 3, desc: '방어 2.' },
  cardboard: { id: 'cardboard', type: 'armor', name: '골판지 갑옷', def: 3, count: 3, desc: '방어 3.' },
  vest:      { id: 'vest',      type: 'armor', name: '방탄 조끼',   def: 4, count: 3, desc: '방어 4.' },
  shield:    { id: 'shield',    type: 'armor', name: '기사의 방패', def: 6, count: 2, desc: '방어 6.' },
  mirror:    { id: 'mirror',    type: 'armor', name: '거울 방패',   def: 2, count: 2, reflect: true, desc: '방어 2. 막아낸 피해만큼 공격자에게 되돌려준다.' },
  roll:      { id: 'roll',      type: 'armor', name: '구르기',      def: 0, count: 1, evade: true, desc: '공격을 완전히 피한다. (관통 공격은 못 피함)' },

  /* ───────────── 아이템 ───────────── */
  bandage:  { id: 'bandage',  type: 'item', name: '반창고',        count: 3, effect: 'heal', amount: 4, desc: 'HP 4 회복.' },
  firstaid: { id: 'firstaid', type: 'item', name: '구급상자',      count: 2, effect: 'heal', amount: 9, desc: 'HP 9 회복.' },
  energy:   { id: 'energy',   type: 'item', name: '에너지 드링크', count: 3, effect: 'draw', amount: 2, desc: '카드 2장을 뽑는다. 쓰고 나서도 턴이 이어진다.' },
  antidote: { id: 'antidote', type: 'item', name: '해독제',        count: 2, effect: 'cleanse', amount: 2, desc: '내 상태이상을 전부 풀고 HP 2 회복.' },
  flash:    { id: 'flash',    type: 'item', name: '섬광탄',        count: 2, effect: 'blind', needsTarget: true, desc: '지정한 적을 실명시킨다. (다음 턴까지 명중률 50%)' },
  pill:     { id: 'pill',     type: 'item', name: '수면제',        count: 2, effect: 'sleep', needsTarget: true, desc: '지정한 적이 다음 자기 턴 1턴을 쉰다.' },
  milk:     { id: 'milk',     type: 'item', name: '상한 우유',     count: 2, effect: 'poison', needsTarget: true, desc: '지정한 적에게 독 (매 턴 2 피해, 3턴).' },
  pickpocket: { id: 'pickpocket', type: 'item', name: '소매치기',  count: 2, effect: 'steal', needsTarget: true, desc: '지정한 적의 손패에서 카드 1장을 무작위로 훔친다.' },
  bomb:     { id: 'bomb',     type: 'item', name: '폭탄',          count: 2, effect: 'bomb', amount: 3, desc: '나를 뺀 모든 플레이어에게 3 피해. 방어구로 막을 수 없다.' },
};

export const POISON = { damage: 2, turns: 3 };

/** 카드 정의 조회 (own-property 만) */
export function cardDef(id) {
  return typeof id === 'string' && Object.hasOwn(CARDS, id) ? CARDS[id] : null;
}

/** 새 덱 (카드 id 배열, 섞기 전) */
export function buildDeck() {
  const deck = [];
  for (const c of Object.values(CARDS)) for (let i = 0; i < c.count; i++) deck.push(c.id);
  return deck;
}
