/**
 * CHAOS FIELD 캐릭터 정의 (데이터 주도).
 *
 * 모든 수치는 docs/SPEC.md 3장을 그대로 따른다. 수치를 임의로 바꾸지 않는다.
 * 새 캐릭터 추가 = 이 파일에 항목 추가 + engine.js 의 스킬 실행부에 타입 추가.
 *
 * 명세가 명시하지 않은 부분에 대한 해석(README에도 문서화됨):
 *  - SETER의 '해킹'과 DuLi의 '이동둘리주'는 "패시브"로 분류돼 있으나
 *    대상 지정/지속시간/사용 제한이 있는 능동 능력으로 기술되어 있어,
 *    턴을 소비하는 액티브 카드로 구현한다. (수치·조건은 명세 그대로)
 *  - KZM의 헌금 회복은 "한 턴에 최대 3HP" 제한이 별도로 명시된 점을 근거로,
 *    자신의 턴에 1회 쓸 수 있는 '무료 행동'(턴을 소비하지 않음)으로 구현한다.
 */

export const MAX_HP = 30;

/**
 * 밸런스 수치 모음. 엔진은 여기 값만 참조한다 (수치 조정 = 이 객체만 수정).
 * SPEC_BASELINE 은 명세 원본 값. BALANCE 가 현재 적용값이며, 원본과 다른 항목은
 * 사용자 요청(밸런스 패치)에 따라 조정한 것이다. 차이는 docs/BALANCE.md 참고.
 */
export const SPEC_BASELINE = {
  jipperBasic: 4, jipperBlindChance: 20, jipperUltDmg: 7,
  seterBasic: 5, seterSelfHurtChance: 3, seterSelfHurt: 2, seterUltMin: 4, seterUltMax: 8,
  gamjaDot: 3, gamjaDotTurns: 3, gamjaDodge: 60, gamjaUltDeath: 5, gamjaUltDmg: 2,
  duliHit: 3, duliHeal: 4, duliUltChance: 15, duliUltPct: 0.4,
  kzmMin: 3, kzmMax: 7, kzmLeech: 2, kzmUltDmg: 3, kzmOfferingHeal: 3,
};
export const BALANCE = {
  ...SPEC_BASELINE,
  // ── 밸런스 패치 v1 (5인전 시뮬 기준 전원 15~25%) ──
  jipperBasic: 5, jipperBlindChance: 30,   // Jipper 강화: 4→5, 실명 20→30%
  seterBasic: 7,                            // SETER 강화: 5→7
  gamjaDot: 4,                              // GAMJA 강화: 감자 3→4 (총 12)
  kzmMin: 2, kzmMax: 5, kzmLeech: 1,        // KZM 약화: 3~7→2~5, 입털기 2→1
  kzmUltDmg: 2,                             // KZM 약화: 67교 교주 3→2
};

export const CHARACTERS = {
  JIPPER: {
    id: 'JIPPER',
    name: 'Jipper',
    mark: 'J',
    color: '#ff5c8a',
    position: '교란형 / 군중 제어형',
    motive: '얼불춤 고난도 WF 클리어 플레이어 모티브',
    basic: {
      key: 'basic',
      name: '아콘 M1 PROMAX2',
      desc: '지정한 적에게 5의 고정 데미지를 입힌다.',
      damageText: '5',
      chanceText: '100%',
      needsTarget: true,
    },
    skill: null,
    passives: [
      {
        name: '이펙트 지옥',
        desc: '공격을 받을 때 30% 확률로 공격자를 실명시킨다. 실명은 공격자의 다음 턴까지 지속되며, 실명 상태에서는 공격 명중률이 50%로 감소한다.',
      },
    ],
    // 궁극기: 명세에서는 '미정'이었으나 사용자가 직접 설계해 추가함 (사용자 지정).
    // 카멜리아(얼불춤 맵 제작자)를 소환해 HELLO 2025를 시켜 대상을 탈진시킨다.
    ultimate: {
      key: 'ultimate',
      name: '카멜리아 소환 — HELLO 2025',
      desc: '카멜리아를 소환해 HELLO 2025를 시킨다. 지정한 적이 탈진해 7의 데미지를 입고, 다음 자신의 턴 1턴을 쉰다.',
      damageText: '7 + 1턴 탈진',
      chanceText: '100%',
      needsTarget: true,
    },
  },

  SETER: {
    id: 'SETER',
    name: 'SETER',
    mark: 'S',
    color: '#39d98a',
    position: '해커형 / 디버퍼',
    basic: {
      key: 'basic',
      name: '카포에라',
      desc: '지정한 적에게 7의 고정 데미지를 입힌다.',
      damageText: '7',
      chanceText: '100%',
      needsTarget: true,
    },
    skill: {
      key: 'skill',
      name: '해킹',
      desc: '지정한 상대방의 스킬 성공 확률을 70%로 제한한다. 지속시간 2턴. 동일 대상에게 연속으로 사용할 수 없다.',
      damageText: '-',
      chanceText: '100%',
      needsTarget: true,
    },
    passives: [
      {
        name: '가끔 아픔',
        desc: '자신의 턴마다 3% 확률로 자신의 HP가 2 감소한다. HP가 0 이하가 되면 사망한다.',
      },
      {
        name: '해킹',
        desc: '(액티브 카드로 사용) 지정한 상대방의 스킬 성공 확률을 70%로 제한. 2턴 지속. 동일 대상 연속 사용 불가.',
      },
    ],
    ultimate: {
      key: 'ultimate',
      name: '해킹 오버로드',
      desc: '무작위 적 한 명에게 4~8 사이의 랜덤 데미지(정수)를 입힌다.',
      damageText: '4~8',
      chanceText: '100%',
      needsTarget: false, // 서버가 무작위 대상 선정
    },
  },

  GAMJA: {
    id: 'GAMJA',
    name: 'GAMJA',
    mark: 'G',
    color: '#c9a86a',
    position: '생존형 / 도박형',
    basic: {
      key: 'basic',
      name: '싹튼 감자',
      desc: '지정한 적에게 매 턴 4의 데미지를 입힌다. 3턴 지속 (총 12 데미지).',
      damageText: '4×3턴',
      chanceText: '100%',
      needsTarget: true,
    },
    skill: null,
    passives: [
      {
        name: '반타블랙',
        desc: '공격을 받을 때 60% 확률로 해당 공격을 회피한다. 게임당 1회만 발동. 성공 시 해당 공격의 데미지를 전부 무효화하고, 실패하면 정상적으로 피해를 받는다.',
      },
    ],
    ultimate: {
      key: 'ultimate',
      name: '알러지 유발',
      desc: '자신을 포함한 모든 생존 플레이어에게 5% 확률 즉사 판정, 즉사하지 않으면 HP 2 감소. 최대 3회 반복.',
      damageText: '2×3회',
      chanceText: '즉사 5%',
      needsTarget: false,
    },
  },

  DULI: {
    id: 'DULI',
    name: 'DuLi',
    mark: 'D',
    color: '#5cc8ff',
    position: '밸런스형 / 근접 공격형',
    basic: {
      key: 'basic',
      name: '링강둘리',
      desc: '쇠자물쇠로 지정한 상대를 두 번 공격한다. 각 공격 3 데미지 (총 6). 두 번의 공격은 독립적으로 처리된다.',
      damageText: '3+3',
      chanceText: '100%',
      needsTarget: true,
    },
    skill: {
      key: 'skill',
      name: '이동둘리주',
      desc: '이동둘리주 노래를 부르며 자신의 HP를 4 회복한다. (최대 HP 30 초과 불가)',
      damageText: '회복 4',
      chanceText: '100%',
      needsTarget: false,
    },
    passives: [
      {
        name: '이동둘리주',
        desc: '(액티브 카드로 사용) 자신의 HP를 4 회복한다. 최대 HP 30.',
      },
    ],
    ultimate: {
      key: 'ultimate',
      name: '이둘둘둘막스둘스타펜',
      desc: '지정한 적 한 명에게 15% 확률로 발동. 성공 시 대상의 현재 HP를 40% 감소(올림). 실패 시 아무 효과 없음. 자신은 대상 불가.',
      damageText: '현재 HP 40%',
      chanceText: '15%',
      needsTarget: true,
    },
  },

  KZM: {
    id: 'KZM',
    name: 'KZM',
    mark: 'K',
    color: '#b78cff',
    position: '전략형 / 자원 관리형',
    basic: {
      key: 'basic',
      name: '사이버러브',
      desc: '지정한 적 한 명에게 2~5 사이의 랜덤 데미지(정수)를 입힌다.',
      damageText: '2~5',
      chanceText: '100%',
      needsTarget: true,
    },
    skill: {
      key: 'skill',
      name: '헌금 회복',
      desc: '헌금 3을 소비하여 HP 3을 회복한다. 턴당 최대 3HP. 헌금이 3 미만이면 남은 양만큼만 회복. (턴을 소비하지 않는 무료 행동)',
      damageText: '회복 ≤3',
      chanceText: '100%',
      needsTarget: false,
      free: true, // 턴을 소비하지 않음
    },
    passives: [
      {
        name: '입털기',
        desc: '공격 성공 시 자신의 HP를 1 회복한다. 턴당 최대 1회. 최대 HP 30 초과 불가.',
      },
    ],
    ultimate: {
      key: 'ultimate',
      name: '67교 교주',
      desc: '모든 생존 플레이어(자신 포함)의 HP를 2씩 차감하고, 차감된 총량을 헌금으로 저장한다. 이후 자신의 턴에 헌금 3을 소비해 HP 3을 회복할 수 있다.',
      damageText: '전체 2',
      chanceText: '100%',
      needsTarget: false,
    },
  },
};

export const CHARACTER_IDS = Object.keys(CHARACTERS);
