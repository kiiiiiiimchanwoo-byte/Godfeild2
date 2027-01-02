/**
 * 사운드 킷 (WebAudio 합성만, 외부 에셋 없음) + 진동(Haptic) + 탭 제목 알림(Alert).
 *
 * 그래프: voice -> master gain 0.8 -> compressor -> destination.
 * 노이즈 버퍼 1초를 공유하고, 동시에 울리는 voice 는 최대 8개(오래된 것부터 정지).
 * 난수는 디튠(장식)에만 쓴다.
 */
let ctx = null;
let master = null;
let noiseBuf = null;
const voices = [];
const MAX_VOICES = 8;

function ensureCtx() {
  if (!ctx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
    } catch {
      return null;
    }
    master = ctx.createGain();
    master.gain.value = 0.8;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -18;
    comp.ratio.value = 6;
    comp.attack.value = 0.003;
    comp.release.value = 0.12;
    master.connect(comp).connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

function track(node, stopAt) {
  voices.push({ node, stopAt });
  while (voices.length > MAX_VOICES) {
    const v = voices.shift();
    try { v.node.stop(); } catch { /* 이미 정지 */ }
  }
  node.onended = () => {
    const i = voices.findIndex((v) => v.node === node);
    if (i >= 0) voices.splice(i, 1);
  };
}

let detune = 1;

/** 톤 하나. f0 -> f1 지수 램프 */
function tone({ type = 'sine', f0 = 440, f1 = f0, dur = 0.12, gain = 0.06, when = 0, attack = 0.004 }) {
  const ac = ctx;
  const t0 = ac.currentTime + when;
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(Math.max(1, f0 * detune), t0);
  if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1 * detune), t0 + dur);
  const peak = Math.min(gain, 0.1);
  g.gain.setValueAtTime(0.0001, t0);
  g.gain.exponentialRampToValueAtTime(peak, t0 + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g).connect(master);
  osc.start(t0);
  osc.stop(t0 + dur + 0.03);
  track(osc, t0 + dur);
}

/** 필터 노이즈 버스트 */
function noise({ dur = 0.15, gain = 0.06, when = 0, type = 'bandpass', freq = 1200, q = 1, f1 = freq }) {
  const ac = ctx;
  const t0 = ac.currentTime + when;
  const src = ac.createBufferSource();
  src.buffer = noiseBuf;
  const filt = ac.createBiquadFilter();
  filt.type = type;
  filt.frequency.setValueAtTime(freq, t0);
  if (f1 !== freq) filt.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
  filt.Q.value = q;
  const g = ac.createGain();
  g.gain.setValueAtTime(Math.min(gain, 0.1), t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  src.connect(filt).connect(g).connect(master);
  src.start(t0, Math.random() * 0.5);
  src.stop(t0 + dur + 0.03);
  track(src, t0 + dur);
}

const seq = (notes, step, opts) => notes.forEach((f, i) => tone({ ...opts, f0: f, when: (opts.when || 0) + i * step }));

/* cue 표 (이름 = Sound.play 인자) */
const CUES = {
  click: () => tone({ type: 'triangle', f0: 700, f1: 900, dur: 0.05, gain: 0.04 }),
  cardLift: () => tone({ type: 'sine', f0: 520, f1: 780, dur: 0.07, gain: 0.04 }),
  cardPlay: () => { noise({ dur: 0.09, freq: 2400, f1: 900, q: 0.8, gain: 0.05 }); tone({ type: 'triangle', f0: 300, f1: 160, dur: 0.08, gain: 0.05 }); },
  draw: () => noise({ dur: 0.07, freq: 3000, f1: 5000, q: 1.2, gain: 0.035 }),
  hitS: () => { tone({ type: 'square', f0: 220, f1: 110, dur: 0.08, gain: 0.05 }); noise({ dur: 0.05, freq: 1800, gain: 0.04 }); },
  hitM: () => { tone({ type: 'square', f0: 180, f1: 60, dur: 0.14, gain: 0.07 }); noise({ dur: 0.1, freq: 1200, f1: 400, gain: 0.06 }); },
  hitL: () => { tone({ type: 'sawtooth', f0: 150, f1: 40, dur: 0.26, gain: 0.09 }); noise({ dur: 0.2, type: 'lowpass', freq: 2000, f1: 200, gain: 0.08 }); },
  thump: () => { tone({ type: 'sine', f0: 90, f1: 30, dur: 0.35, gain: 0.1 }); },
  block: () => { tone({ type: 'triangle', f0: 1200, f1: 900, dur: 0.12, gain: 0.05 }); noise({ dur: 0.08, freq: 4000, q: 3, gain: 0.04 }); },
  perfect: () => { seq([880, 1320, 1760], 0.06, { type: 'triangle', dur: 0.14, gain: 0.06 }); },
  mirror: () => { tone({ type: 'sine', f0: 1500, f1: 2400, dur: 0.18, gain: 0.05 }); tone({ type: 'sine', f0: 2250, f1: 1500, dur: 0.18, gain: 0.03, when: 0.05 }); },
  whiff: () => noise({ dur: 0.22, freq: 600, f1: 2400, q: 0.7, gain: 0.06 }),
  evade: () => { tone({ type: 'sine', f0: 900, f1: 1400, dur: 0.1, gain: 0.05 }); noise({ dur: 0.12, freq: 3000, f1: 6000, gain: 0.03 }); },
  rollTick: () => tone({ type: 'square', f0: 1800, dur: 0.02, gain: 0.025 }),
  rollWin: () => seq([660, 990], 0.08, { type: 'triangle', dur: 0.12, gain: 0.06 }),
  rollFail: () => seq([400, 280], 0.09, { type: 'sine', dur: 0.14, gain: 0.05 }),
  heal: () => { tone({ type: 'sine', f0: 520, f1: 780, dur: 0.14, gain: 0.05 }); tone({ type: 'sine', f0: 780, f1: 1040, dur: 0.14, gain: 0.04, when: 0.1 }); },
  status: () => tone({ type: 'triangle', f0: 240, f1: 480, dur: 0.14, gain: 0.05 }),
  bomb: () => { seq([1000, 1000, 1000], 0.083, { type: 'square', dur: 0.04, gain: 0.035 }); tone({ type: 'sawtooth', f0: 140, f1: 30, dur: 0.5, gain: 0.09, when: 0.26 }); noise({ dur: 0.5, type: 'lowpass', freq: 1800, f1: 120, gain: 0.09, when: 0.26 }); },
  tick: () => tone({ type: 'sine', f0: 900, dur: 0.025, gain: 0.05 }),
  boom: () => { tone({ type: 'sawtooth', f0: 120, f1: 30, dur: 0.45, gain: 0.09 }); tone({ type: 'square', f0: 60, f1: 20, dur: 0.45, gain: 0.06 }); noise({ dur: 0.4, type: 'lowpass', freq: 1500, f1: 100, gain: 0.08 }); },
  steal: () => { noise({ dur: 0.08, freq: 5000, q: 2, gain: 0.04 }); tone({ type: 'triangle', f0: 600, f1: 1200, dur: 0.1, gain: 0.04, when: 0.05 }); },
  myTurn: () => { tone({ type: 'sine', f0: 660, dur: 0.1, gain: 0.06 }); tone({ type: 'sine', f0: 990, dur: 0.16, gain: 0.06, when: 0.11 }); },
  defendAlert: () => seq([880, 660, 880], 0.09, { type: 'square', dur: 0.07, gain: 0.05 }),
  heartbeat: () => { tone({ type: 'sine', f0: 70, f1: 45, dur: 0.1, gain: 0.1 }); tone({ type: 'sine', f0: 60, f1: 40, dur: 0.12, gain: 0.08, when: 0.16 }); },
  death: () => { tone({ type: 'sawtooth', f0: 220, f1: 40, dur: 0.55, gain: 0.08 }); noise({ dur: 0.3, type: 'lowpass', freq: 900, f1: 100, gain: 0.05 }); },
  finalTwo: () => { seq([392, 523, 659], 0.11, { type: 'sawtooth', dur: 0.16, gain: 0.05 }); tone({ type: 'square', f0: 784, dur: 0.35, gain: 0.05, when: 0.33 }); },
  win: () => seq([523, 659, 784, 1047, 1319], 0.13, { type: 'triangle', dur: 0.2, gain: 0.06 }),
  lose: () => seq([392, 330, 262], 0.18, { type: 'sine', dur: 0.24, gain: 0.06 }),
  chaos: () => { tone({ type: 'sawtooth', f0: 220, f1: 660, dur: 0.18, gain: 0.05 }); tone({ type: 'sawtooth', f0: 660, f1: 220, dur: 0.18, gain: 0.05, when: 0.18 }); tone({ type: 'sawtooth', f0: 220, f1: 660, dur: 0.18, gain: 0.05, when: 0.36 }); tone({ type: 'sawtooth', f0: 660, f1: 220, dur: 0.18, gain: 0.05, when: 0.54 }); },
  heat: () => { tone({ type: 'sawtooth', f0: 110, f1: 440, dur: 0.4, gain: 0.06 }); tone({ type: 'square', f0: 55, f1: 220, dur: 0.4, gain: 0.04 }); },
  stamp: () => tone({ type: 'triangle', f0: 300, f1: 150, dur: 0.08, gain: 0.07 }),
  ghost: () => { tone({ type: 'sine', f0: 700, f1: 350, dur: 0.25, gain: 0.05 }); detune *= 1.03; tone({ type: 'sine', f0: 700, f1: 350, dur: 0.25, gain: 0.04 }); },
  poke: () => seq([880, 880], 0.12, { type: 'square', dur: 0.07, gain: 0.05 }),
  award: () => tone({ type: 'triangle', f0: 1046, dur: 0.09, gain: 0.05 }),
};
CUES.timeUp = CUES.whiff;

export const Sound = {
  enabled: true,
  unlock() { ensureCtx(); },
  /** 도시락 째깍: 남은 턴이 적을수록 높게 */
  tick(turnsLeft = 3) {
    if (!this.enabled || !ensureCtx()) return;
    const f = 1300 - Math.min(4, Math.max(1, turnsLeft)) * 120;
    try {
      tone({ type: 'sine', f0: f, dur: 0.025, gain: 0.05 });
      if (turnsLeft <= 2) tone({ type: 'sine', f0: f * 1.2, dur: 0.025, gain: 0.05, when: 0.09 });
    } catch { /* 무시 */ }
  },
  play(name) {
    if (!this.enabled) return;
    const fn = CUES[name];
    if (!fn || !ensureCtx()) return;
    detune = 1 + (Math.random() * 0.08 - 0.04);
    try { fn(); } catch { /* 사운드 실패는 무시 */ }
  },
};

export const Haptic = {
  enabled: true,
  pulse(pattern) {
    if (!this.enabled || typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
    try { navigator.vibrate(pattern); } catch { /* 무시 */ }
  },
};

const BASE_TITLE = 'CHAOS FIELD';
export const Alert = {
  /** kind: 'turn' | 'defend' — 탭이 숨겨져 있을 때만 제목에 플래그 */
  flag(kind) {
    if (!document.hidden) return;
    document.title = kind === 'defend' ? `[막아!] ${BASE_TITLE}` : `[내 차례] ${BASE_TITLE}`;
  },
  clear() { document.title = BASE_TITLE; },
};
document.addEventListener('visibilitychange', () => { if (!document.hidden) Alert.clear(); });
