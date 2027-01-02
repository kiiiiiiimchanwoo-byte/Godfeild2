/**
 * 혼돈 이벤트 (FUN_SPEC F9). 짝수 라운드(4, 6, ...) 동안 필드 규칙 하나가 바뀐다.
 * 다음 이벤트는 한 라운드 전(홀수 라운드 시작)에 예고된다.
 */
export const EVENT_IDS = ['blackout', 'friday', 'frog', 'lightning', 'closed', 'quake'];

export const CHAOS_EVENTS = {
  blackout:  { id: 'blackout',  name: '정전',          text: '방어구를 쓸 수 없다' },
  friday:    { id: 'friday',    name: '불금',          text: '모든 무기 공격 +3' },
  frog:      { id: 'frog',      name: '청개구리의 날', text: '무기 공격력이 뒤집힌다 (13 - 공격력)' },
  lightning: { id: 'lightning', name: '벼락 주의보',   text: '라운드가 끝날 때 HP 1등이 7 피해' },
  closed:    { id: 'closed',    name: '병원 휴진',     text: '회복 불가' },
  quake:     { id: 'quake',     name: '지진',          text: '모두 3 피해' },
};

export const LIGHTNING_DMG = 7;
export const QUAKE_DMG = 3;
export const FROG_PIVOT = 13;
export const FRIDAY_BONUS = 3;

/** 가방에서 다음 이벤트 하나. 가방이 비면 새로 섞고, 직전 이벤트가 맨 앞이면 맨 뒤로 보낸다. */
export function drawEvent(state, rng) {
  const chaos = state.chaos;
  if (chaos.bag.length === 0) {
    chaos.bag = rng.shuffle(EVENT_IDS);
    if (chaos.bag.length > 1 && chaos.bag[0] === chaos.lastId) chaos.bag.push(chaos.bag.shift());
  }
  const id = chaos.bag.shift();
  chaos.lastId = id;
  return id;
}
