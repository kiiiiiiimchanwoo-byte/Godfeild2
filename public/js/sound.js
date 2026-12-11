/**
 * WebAudio 기반 사운드 효과 (외부 에셋 없이 신스 생성).
 */
let ctx = null;

function ensureCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
  }
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

function tone({ freq = 440, to = freq, dur = 0.12, type = 'square', gain = 0.06, when = 0 }) {
  const ac = ensureCtx();
  if (!ac) return;
  const t0 = ac.currentTime + when;
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  osc.frequency.exponentialRampToValueAtTime(Math.max(to, 1), t0 + dur);
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

const PRESETS = {
  click:  () => tone({ freq: 700, to: 900, dur: 0.05, type: 'triangle', gain: 0.04 }),
  attack: () => { tone({ freq: 320, to: 120, dur: 0.1, type: 'sawtooth' }); },
  hit:    () => { tone({ freq: 180, to: 60, dur: 0.16, type: 'square', gain: 0.08 }); },
  miss:   () => tone({ freq: 500, to: 300, dur: 0.12, type: 'sine', gain: 0.04 }),
  dodge:  () => { tone({ freq: 900, to: 1400, dur: 0.1, type: 'sine', gain: 0.05 }); },
  heal:   () => { tone({ freq: 520, to: 780, dur: 0.14, type: 'sine', gain: 0.05 }); tone({ freq: 780, to: 1040, dur: 0.14, type: 'sine', gain: 0.04, when: 0.1 }); },
  status: () => tone({ freq: 240, to: 480, dur: 0.14, type: 'triangle', gain: 0.05 }),
  death:  () => { tone({ freq: 220, to: 40, dur: 0.5, type: 'sawtooth', gain: 0.09 }); },
  ult:    () => {
    tone({ freq: 160, to: 640, dur: 0.3, type: 'sawtooth', gain: 0.07 });
    tone({ freq: 80, to: 320, dur: 0.35, type: 'square', gain: 0.06, when: 0.08 });
  },
  myturn: () => { tone({ freq: 660, dur: 0.1, type: 'sine', gain: 0.06 }); tone({ freq: 990, dur: 0.14, type: 'sine', gain: 0.06, when: 0.11 }); },
  win:    () => { [523, 659, 784, 1047].forEach((f, i) => tone({ freq: f, dur: 0.18, type: 'triangle', gain: 0.06, when: i * 0.14 })); },
  lose:   () => { [392, 330, 262].forEach((f, i) => tone({ freq: f, dur: 0.22, type: 'sine', gain: 0.06, when: i * 0.18 })); },
};

export const Sound = {
  enabled: true,
  unlock() { ensureCtx(); },
  play(name) {
    if (!this.enabled) return;
    try { PRESETS[name]?.(); } catch { /* 사운드 실패는 무시 */ }
  },
};
