/**
 * 연출 페이싱 표 (FUN_SPEC 4.3.5). 서버(자동 행동 지연/마감 연장)와 클라이언트(비트 큐)의 단일 출처.
 * 값은 비트 하나의 길이(ms). 0 = 병렬(큐를 막지 않음).
 */
export const BEAT_MS = {
  attack: 300, roll: 450, miss: 380, dodge: 420, defendStart: 0,
  clash: 620, clashPerArmor: 110, clashArmorMax: 3, reflect: 300,
  damage: 260, heal: 240, status: 260, useItem: 420, bombItem: 700, useAbility: 350,
  steal: 300, pray: 300, pass: 150, exhaustSkip: 450, death: 700, gameOver: 1600,
  redirect: 450, counter: 350, perfect: 350, snatch: 300, tickerPass: 350, tickerBoom: 600,
  loot: 350, wanted: 300, finalTwo: 900, heatUp: 800, chaosStart: 1100, hauntResult: 400,
  willDone: 450,
  turnStart: 0, draw: 0, roundStart: 0, chaosForecast: 0, chaosEnd: 0, ghostCharge: 0,
  haunt: 0, ghostPick: 0, willOpen: 0, bountyDraw: 0, block: 0,
};

export const PACE_CAP_MS = 4000;

/** 이벤트 하나의 비트 길이 (prev = 바로 앞 이벤트) */
export function beatOf(ev, prev = null) {
  switch (ev.type) {
    case 'clash': {
      if (ev.result === 'miss' || ev.result === 'vanta') return 0;
      const n = Math.min((ev.armors || []).length, BEAT_MS.clashArmorMax);
      return BEAT_MS.clash + BEAT_MS.clashPerArmor * n + (ev.reflected > 0 ? BEAT_MS.reflect : 0);
    }
    case 'damage':
      // clash 직후의 무기 피해는 clash 비트가 흡수
      if (ev.by === 'weapon' && prev && prev.type === 'clash') return 0;
      return BEAT_MS.damage;
    case 'useItem':
      return ev.card === 'bomb' ? BEAT_MS.bombItem : BEAT_MS.useItem;
    case 'clashPerArmor': case 'clashArmorMax': case 'reflect': case 'bombItem':
      return 0; // 표의 보조 키는 이벤트 타입이 아니다
    default:
      return Object.hasOwn(BEAT_MS, ev.type) ? BEAT_MS[ev.type] : 0;
  }
}

/** 한 브로드캐스트 이벤트 묶음의 연출 합계 (상한 4000ms) */
export function paceMs(events) {
  let sum = 0;
  let prev = null;
  for (const ev of events || []) {
    sum += beatOf(ev, prev);
    prev = ev;
  }
  return Math.min(sum, PACE_CAP_MS);
}
