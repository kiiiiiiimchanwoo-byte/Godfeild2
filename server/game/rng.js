/**
 * 서버 전용 난수 생성기.
 * 모든 확률 판정은 반드시 이 모듈을 통해 서버에서만 수행한다. (SPEC 2. 확률 시스템)
 *
 * 엔진에는 rng 객체를 주입하는 구조라서, 테스트에서는 시드 기반/스크립트 기반
 * rng로 교체해 결정적(deterministic) 검증이 가능하다.
 */
import { randomInt } from 'node:crypto';

/** 운영용 RNG: Node crypto 기반 (예측 불가). */
export function createSecureRng() {
  return {
    /** min~max 사이의 정수 (양 끝 포함) */
    int(min, max) {
      return randomInt(min, max + 1);
    },
    /** pct% 확률로 true (pct는 0~100, 소수 허용: 0.01% 단위 판정) */
    chance(pct) {
      if (pct <= 0) return false;
      if (pct >= 100) return true;
      return randomInt(0, 10000) < Math.round(pct * 100);
    },
    /** 배열에서 무작위 1개 선택 */
    pick(arr) {
      return arr[randomInt(0, arr.length)];
    },
    /** 배열을 섞은 새 배열 반환 (Fisher–Yates) */
    shuffle(arr) {
      const a = arr.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = randomInt(0, i + 1);
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    },
  };
}

/**
 * 테스트/시뮬레이션용 시드 기반 RNG (mulberry32).
 * 같은 시드면 항상 같은 결과를 내므로 밸런스 시뮬레이션 재현에 사용.
 */
export function createSeededRng(seed) {
  let s = seed >>> 0;
  const next = () => {
    s |= 0; s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    int(min, max) { return min + Math.floor(next() * (max - min + 1)); },
    chance(pct) {
      if (pct <= 0) return false;
      if (pct >= 100) return true;
      return next() * 100 < pct;
    },
    pick(arr) { return arr[Math.floor(next() * arr.length)]; },
    shuffle(arr) {
      const a = arr.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    },
  };
}
