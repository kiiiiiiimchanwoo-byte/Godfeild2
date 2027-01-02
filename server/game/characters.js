/**
 * CHAOS FIELD 캐릭터 정의 (데이터 주도).
 *
 * 공격은 전부 공용 덱의 카드(무기/방어구/아이템)로 한다 (server/game/cards.js).
 * 캐릭터마다 다른 건 패시브뿐이다.
 *  - auto: true  → 조건이 맞으면 저절로 발동하는 패시브
 *  - ability: {…} → 자기 턴에 직접 쓰는 패시브 (턴을 소비한다)
 */

/** CLASSIC 규칙의 기본 최대 HP (실제 HP 는 state.rules.maxHp) */
export const MAX_HP = 30;

/**
 * 패시브 수치. 엔진은 여기 값만 참조한다 (수치 조정 = 이 객체만 수정).
 * SPEC_BASELINE 은 명세 원본 값, BALANCE 가 현재 적용값이다.
 */
export const SPEC_BASELINE = {
  jipperBlindChance: 20,
  seterSelfHurtChance: 3, seterSelfHurt: 2, hackHitChance: 70,
  gamjaDodge: 60,
  duliHeal: 4,
  kzmLeech: 2, kzmLeechChance: 100,
};
export const BALANCE = {
  ...SPEC_BASELINE,
  jipperBlindChance: 30, // 밸런스 패치 v1: 20 → 30%
  kzmLeech: 1,           // 밸런스 패치 v1: 2 → 1
  // ── 카드 전투 개편 (봇 시뮬 5인전 기준 전원 15~25%) ──
  kzmLeechChance: 50,    // 입털기 발동 100 → 50%
  gamjaDodge: 50,        // 반타블랙 60 → 50%
  duliHeal: 5,           // 이동둘리주 4 → 5
  hackHitChance: 60,     // 해킹 명중률 제한 70 → 60%
};

export const CHARACTERS = {
  JIPPER: {
    id: 'JIPPER',
    name: 'Jipper',
    mark: 'J',
    color: '#ff5c8a',
    position: '교란형',
    motive: '얼불춤 고난도 WF 클리어 플레이어 모티브',
    passives: [
      {
        name: '이펙트 지옥',
        desc: '무기 공격을 받을 때 30% 확률로 공격자를 실명시킨다. 실명은 공격자의 다음 턴까지 지속되며, 실명 상태에서는 공격 명중률이 50%로 떨어진다.',
        auto: true, effectText: '공격자 실명', chanceText: '30%',
      },
    ],
  },

  SETER: {
    id: 'SETER',
    name: 'SETER',
    mark: 'S',
    color: '#39d98a',
    position: '해커형 / 디버퍼',
    passives: [
      {
        name: '가끔 아픔',
        desc: '자신의 턴마다 3% 확률로 자신의 HP가 2 감소한다. HP가 0 이하가 되면 사망한다.',
        auto: true, effectText: '자신 HP -2', chanceText: '3%',
      },
      {
        name: '해킹',
        desc: '자기 턴에 적 한 명을 해킹한다. 해킹당한 적은 2턴 동안 공격 명중률이 60%로 떨어진다. 턴을 쓰지 않고 턴당 1번, 같은 대상에게 연속으로 쓸 수 없다.',
        ability: { key: 'hack', needsTarget: true, free: true, effectText: '명중 60%', chanceText: '100%' },
      },
    ],
  },

  GAMJA: {
    id: 'GAMJA',
    name: 'GAMJA',
    mark: 'G',
    color: '#c9a86a',
    position: '생존형 / 도박형',
    passives: [
      {
        name: '반타블랙',
        desc: '무기 공격을 받을 때 50% 확률로 그 공격을 회피한다. 게임당 1회만 판정한다. 실패하면 평소처럼 방어구로 막는다.',
        auto: true, effectText: '회피 (1회)', chanceText: '50%',
      },
    ],
  },

  DULI: {
    id: 'DULI',
    name: 'DuLi',
    mark: 'D',
    color: '#5cc8ff',
    position: '밸런스형 / 회복형',
    passives: [
      {
        name: '이동둘리주',
        desc: '자기 턴에 이동둘리주 노래를 불러 HP를 5 회복한다 (과열만큼 추가). 턴 소비.',
        ability: { key: 'song', needsTarget: false, effectText: '회복 5', chanceText: '100%' },
      },
    ],
  },

  KZM: {
    id: 'KZM',
    name: 'KZM',
    mark: 'K',
    color: '#b78cff',
    position: '흡수형',
    passives: [
      {
        name: '입털기',
        desc: '무기 공격으로 피해를 주면 50% 확률로 자신의 HP를 1 회복한다. 최대 HP 초과 불가.',
        auto: true, effectText: '회복 1', chanceText: '50%',
      },
    ],
  },
};

export const CHARACTER_IDS = Object.keys(CHARACTERS);

/** 캐릭터의 직접 쓰는 패시브 (없으면 null) */
export function abilityOf(charId) {
  const ch = CHARACTERS[charId];
  const pas = ch?.passives.find((x) => x.ability);
  return pas ? { name: pas.name, desc: pas.desc, ...pas.ability } : null;
}
