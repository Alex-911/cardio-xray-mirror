// Synchronized cardiac cycle (P-QRS-T waveform + mechanical chamber contraction)
// and respiratory cycle (asymmetric inspiration / expiration).

function gauss(x, mu, sigma) {
  const z = (x - mu) / sigma;
  return Math.exp(-0.5 * z * z);
}

/**
 * Evaluate physiological cardiac mechanics and Lead II ECG voltage at phase p in [0, 1).
 * Timing:
 *   0.08 - 0.16 : P-wave (atrial depolarization) -> atrial systole peaks ~0.16
 *   0.20 - 0.27 : QRS complex (ventricular depolarization) -> rapid ventricular systole peaks ~0.34
 *   0.46 - 0.60 : T-wave (ventricular repolarization) -> diastolic relaxation
 */
export function evaluateCardiacCycle(phase) {
  const p = ((phase % 1) + 1) % 1;

  // Simulated Lead II ECG deflection (normalized -0.3 .. +1.15)
  const ecgMv =
    0.16 * gauss(p, 0.11, 0.024) -    // P wave
    0.14 * gauss(p, 0.215, 0.008) +   // Q dip
    1.12 * gauss(p, 0.235, 0.011) -   // R spike
    0.26 * gauss(p, 0.256, 0.010) +   // S dip
    0.30 * gauss(p, 0.49, 0.042);     // T wave

  // Mechanical atrial contraction (lags P-wave slightly)
  const atrial = gauss(p, 0.165, 0.042);

  // Mechanical ventricular systole (fast rise after QRS, smooth diastolic decay)
  let vent = 0;
  if (p >= 0.23 && p < 0.36) {
    const u = (p - 0.23) / 0.13;
    vent = Math.sin(u * Math.PI * 0.5);
    vent = vent * vent;
  } else if (p >= 0.36 && p < 0.68) {
    const u = (p - 0.36) / 0.32;
    vent = Math.cos(u * Math.PI * 0.5);
    vent = vent * vent * 0.92 + 0.08 * Math.exp(-u * 4.5);
  }

  // Systolic arterial pulse wave in aorta & pulmonary trunk
  const pulse = gauss(p, 0.37, 0.075);

  return { atrial, vent, pulse, ecgMv };
}

/**
 * Evaluate asymmetric breathing curve in [0, 1] (40% inhale, 60% exhale).
 */
export function evaluateBreathCycle(timeSec, rpm) {
  const period = 60 / Math.max(4, rpm);
  const p = ((timeSec / period) % 1 + 1) % 1;
  if (p < 0.42) {
    // Smooth inhalation rise
    const u = p / 0.42;
    return 0.5 - 0.5 * Math.cos(Math.PI * u);
  }
  // Longer relaxed exhalation fall
  const u = (p - 0.42) / 0.58;
  return 0.5 + 0.5 * Math.cos(Math.PI * Math.pow(u, 0.85));
}

/**
 * Compact real-time scrolling ECG monitor oscilloscope synced to the cardiac clock.
 */
export class EcgStripRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.samples = new Float32Array(180);
    this.cursor = 0;
    this.lastTime = 0;
  }

  update(nowSec, cardiacPhase, bpm = 72) {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const h = this.canvas.height;
    if (!this.lastTime) this.lastTime = nowSec;
    const dt = Math.min(0.16, Math.max(0, nowSec - this.lastTime));
    this.lastTime = nowSec;

    // Advance sweep at ~72 samples/sec, sub-sampling the exact cardiac phase per sample
    const sampleRate = 72;
    const steps = Math.max(1, Math.min(24, Math.round(dt * sampleRate)));
    const totalPhaseDelta = dt * (bpm / 60);
    const startPhase = cardiacPhase - totalPhaseDelta;
    for (let i = 1; i <= steps; i++) {
      const subPhase = startPhase + (i / steps) * totalPhaseDelta;
      const { ecgMv } = evaluateCardiacCycle(subPhase);
      this.cursor = (this.cursor + 1) % this.samples.length;
      this.samples[this.cursor] = ecgMv;
    }

    ctx.clearRect(0, 0, w, h);

    // Subtle ECG paper grid
    ctx.strokeStyle = "rgba(103, 213, 255, 0.08)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x += 20) { ctx.moveTo(x, 0); ctx.lineTo(x, h); }
    for (let y = 0; y <= h; y += 14) { ctx.moveTo(0, y); ctx.lineTo(w, y); }
    ctx.stroke();

    // Baseline
    const baseY = h * 0.72;
    const ampY = h * 0.56;
    const n = this.samples.length;
    const dx = w / (n - 1);

    // Draw phosphor sweep with blanking gap ahead of cursor
    ctx.lineWidth = 1.75;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const gap = 8;

    const drawSegment = (start, end, alpha) => {
      if (end <= start) return;
      ctx.strokeStyle = `rgba(74, 222, 128, ${alpha})`;
      ctx.beginPath();
      for (let i = start; i <= end; i++) {
        const x = i * dx;
        const y = baseY - this.samples[i] * ampY;
        if (i === start) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    };

    // Older trace ahead of gap
    if (this.cursor + gap < n - 1) {
      drawSegment(this.cursor + gap, n - 1, 0.42);
    }
    // Fresh trace up to cursor
    drawSegment(0, this.cursor, 0.96);

    // Glowing lead dot at sweep head
    const hx = this.cursor * dx;
    const hy = baseY - this.samples[this.cursor] * ampY;
    ctx.fillStyle = "#86efac";
    ctx.beginPath();
    ctx.arc(hx, hy, 2.6, 0, Math.PI * 2);
    ctx.fill();
  }
}
