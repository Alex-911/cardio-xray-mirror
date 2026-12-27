// Adaptive 1€ (One Euro) low-pass filter, landmark stability monitor,
// and subtle digital anti-shake damper for handheld webcam / phone scanning.

class LowPass {
  constructor() {
    this.initialized = false;
    this.y = 0;
  }
  reset(val = 0) {
    this.initialized = false;
    this.y = val;
  }
  filter(x, alpha) {
    if (!this.initialized) {
      this.initialized = true;
      this.y = x;
      return x;
    }
    this.y = alpha * x + (1 - alpha) * this.y;
    return this.y;
  }
}

export class OneEuroFilter {
  /**
   * @param {number} minCutoff  Lower = smoother when still (Hz). Typical 0.5 - 1.2
   * @param {number} beta       Higher = faster response during intentional motion. Typical 0.8 - 2.5
   * @param {number} dCutoff    Cutoff for velocity derivative filter (Hz)
   */
  constructor(minCutoff = 0.85, beta = 1.6, dCutoff = 1.0) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xFilter = new LowPass();
    this.dxFilter = new LowPass();
    this.lastT = null;
  }

  static alpha(cutoff, dt) {
    const tau = 1.0 / (2 * Math.PI * Math.max(1e-4, cutoff));
    return 1.0 / (1.0 + tau / Math.max(1e-4, dt));
  }

  reset() {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.lastT = null;
  }

  filter(x, tSec) {
    if (this.lastT === null) {
      this.lastT = tSec;
      return this.xFilter.filter(x, 1.0);
    }
    const dt = Math.max(1 / 240, Math.min(0.25, tSec - this.lastT));
    this.lastT = tSec;

    const prevX = this.xFilter.initialized ? this.xFilter.y : x;
    const dx = (x - prevX) / dt;
    const edX = this.dxFilter.filter(dx, OneEuroFilter.alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edX);
    return this.xFilter.filter(x, OneEuroFilter.alpha(cutoff, dt));
  }
}

/**
 * Filters the 4 primary torso landmarks (shoulders 11/12, hips 23/24) + nose (0),
 * measures frame-to-frame stability (0..1), and computes a gentle handheld anti-shake
 * visual offset to dampen small phone/webcam hand tremor.
 */
export class TorsoStabilizer {
  constructor() {
    this.keys = [0, 11, 12, 23, 24];
    this.filters = new Map();
    this.deadband = 0.0022; // ignore sub-2px sensor noise when nearly still
    this.stability = 0;     // 0 (unstable) .. 1 (rock steady)
    this.stableSince = 0;
    this.prevAnchor = null;
    // Digital video anti-shake state (cancels high-frequency tremor relative to slow baseline)
    this.slowX = 0.5;
    this.slowY = 0.5;
    this.shakeOffset = { x: 0, y: 0 };
    this.initFilters(1.0);
  }

  initFilters(strength = 1.0) {
    // strength in [0.25 .. 1.6]: higher = smoother lock
    const minCut = Math.max(0.35, 1.15 / Math.max(0.3, strength));
    const beta = Math.max(0.4, 2.0 / Math.max(0.4, strength));
    this.filters.clear();
    for (const k of this.keys) {
      this.filters.set(k, {
        x: new OneEuroFilter(minCut, beta),
        y: new OneEuroFilter(minCut, beta),
        z: new OneEuroFilter(minCut * 0.75, beta * 0.6),
        lastOut: null,
      });
    }
  }

  reset() {
    for (const f of this.filters.values()) {
      f.x.reset();
      f.y.reset();
      f.z.reset();
      f.lastOut = null;
    }
    this.stability = 0;
    this.stableSince = 0;
    this.prevAnchor = null;
    this.slowX = 0.5;
    this.slowY = 0.5;
    this.shakeOffset = { x: 0, y: 0 };
  }

  /**
   * Filter stage-mapped landmarks and update stability + handheld camera shake offset.
   * @param {Array} lms   33 stage-normalized MediaPipe landmarks
   * @param {number} nowMs
   * @param {boolean} enabled
   */
  process(lms, nowMs, enabled = true) {
    if (!lms || !lms[11] || !lms[12]) {
      this.stability *= 0.82;
      this.stableSince = 0;
      this.shakeOffset.x *= 0.8;
      this.shakeOffset.y *= 0.8;
      return lms;
    }

    const tSec = nowMs * 0.001;
    const out = lms.slice();

    if (enabled) {
      for (const k of this.keys) {
        const p = lms[k];
        if (!p) continue;
        const f = this.filters.get(k);
        let fx = f.x.filter(p.x, tSec);
        let fy = f.y.filter(p.y, tSec);
        let fz = f.z.filter(p.z || 0, tSec);

        // Micro-deadband suppresses tiny 1-2px sensor buzz when user holds still
        if (f.lastOut && Math.hypot(fx - f.lastOut.x, fy - f.lastOut.y) < this.deadband) {
          fx = f.lastOut.x + (fx - f.lastOut.x) * 0.18;
          fy = f.lastOut.y + (fy - f.lastOut.y) * 0.18;
        }
        f.lastOut = { x: fx, y: fy, z: fz };
        out[k] = { x: fx, y: fy, z: fz, visibility: p.visibility };
      }
    }

    // Measure stability from shoulder midpoint + shoulder width motion
    const shL = out[11], shR = out[12];
    const cx = (shL.x + shR.x) * 0.5;
    const cy = (shL.y + shR.y) * 0.5;
    const sw = Math.hypot(shL.x - shR.x, shL.y - shR.y);

    if (!this.prevAnchor) {
      this.prevAnchor = { cx, cy, sw, t: tSec };
      this.slowX = cx;
      this.slowY = cy;
      this.stability = 0.25;
    } else {
      const dt = Math.max(1 / 120, Math.min(0.2, tSec - this.prevAnchor.t));
      const speed = (Math.hypot(cx - this.prevAnchor.cx, cy - this.prevAnchor.cy) + Math.abs(sw - this.prevAnchor.sw) * 1.4) / dt;
      // speed < 0.055 norm-units/sec = very steady
      const frameScore = Math.max(0, Math.min(1, 1 - (speed - 0.015) / 0.16));
      this.stability += (frameScore - this.stability) * 0.16;
      this.prevAnchor = { cx, cy, sw, t: tSec };

      if (this.stability > 0.72) {
        if (!this.stableSince) this.stableSince = nowMs;
      } else {
        this.stableSince = 0;
      }

      // Handheld digital anti-shake: cancel high-frequency jitter around slow-moving baseline
      if (enabled) {
        const rawMidX = (lms[11].x + lms[12].x) * 0.5;
        const rawMidY = (lms[11].y + lms[12].y) * 0.5;
        this.slowX += (rawMidX - this.slowX) * 0.07;
        this.slowY += (rawMidY - this.slowY) * 0.07;
        // Clamp compensation within +/- 2.6% so overscan (1.06x) never exposes black borders
        const targetOx = Math.max(-0.026, Math.min(0.026, this.slowX - rawMidX));
        const targetOy = Math.max(-0.026, Math.min(0.026, this.slowY - rawMidY));
        this.shakeOffset.x += (targetOx - this.shakeOffset.x) * 0.35;
        this.shakeOffset.y += (targetOy - this.shakeOffset.y) * 0.35;
      } else {
        this.shakeOffset.x = 0;
        this.shakeOffset.y = 0;
      }
    }

    return out;
  }

  get isLocked() {
    return this.stability > 0.72;
  }
}
