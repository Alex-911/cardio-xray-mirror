// Adaptive 1€ (One Euro) low-pass pose filter, Hardware Camera OIS helper,
// Device IMU Gyroscope counter-motion sensor fusion, and Point-of-Interest (POI)
// Zoom-Lock video stabilization for handheld webcam / mobile ECG scanning.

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
 * Opportunistically enable hardware camera Optical Image Stabilization (OIS)
 * and continuous autofocus/exposure via MediaStreamTrack constraints when exposed
 * by the mobile browser/driver. Never throws on desktop/unsupported browsers.
 */
export async function requestHardwareCameraOIS(stream) {
  const result = { supported: false, active: false, label: "Native OIS + Digital Lock" };
  try {
    const track = stream && stream.getVideoTracks && stream.getVideoTracks()[0];
    if (!track || typeof track.getCapabilities !== "function") return result;

    const caps = track.getCapabilities() || {};
    const adv = {};
    let askedOis = false;

    if ("videoStabilization" in caps) {
      adv.videoStabilization = Array.isArray(caps.videoStabilization)
        ? (caps.videoStabilization.includes("optical") ? "optical" : caps.videoStabilization.includes(true) ? true : caps.videoStabilization[0])
        : true;
      askedOis = true;
    }
    if ("imageStabilization" in caps) {
      adv.imageStabilization = true;
      askedOis = true;
    }
    if (Array.isArray(caps.focusMode) && caps.focusMode.includes("continuous")) {
      adv.focusMode = "continuous";
    }
    if (Array.isArray(caps.exposureMode) && caps.exposureMode.includes("continuous")) {
      adv.exposureMode = "continuous";
    }

    if (Object.keys(adv).length > 0 && typeof track.applyConstraints === "function") {
      await track.applyConstraints({ advanced: [adv] });
    }

    const settings = typeof track.getSettings === "function" ? (track.getSettings() || {}) : {};
    if (askedOis || settings.videoStabilization || settings.imageStabilization) {
      result.supported = true;
      result.active = true;
      result.label = "Hardware OIS Active";
    } else {
      result.label = "Auto OS OIS + Digital Lock";
    }
  } catch {
    // Browser rejected optional advanced constraint — keep running smoothly with digital + gyro lock
    result.label = "Auto OS OIS + Digital Lock";
  }
  return result;
}

/**
 * High-frequency phone gyroscope (DeviceMotionEvent.rotationRate) counter-motion damper.
 * Cancels sub-frame handheld phone wrist tremor (2-15 Hz) while allowing intentional panning.
 */
export class DeviceSensorStabilizer {
  constructor() {
    this.enabled = false;
    this.hasData = false;
    this.status = "idle"; // "idle" | "active" | "unsupported" | "denied"
    this.offset = { x: 0, y: 0 }; // normalized viewport counter-shift
    this.lastTs = 0;
    this._boundMotion = this._onMotion.bind(this);
  }

  static isSupported() {
    return typeof window !== "undefined" && "DeviceMotionEvent" in window;
  }

  static needsPermissionPrompt() {
    return typeof DeviceMotionEvent !== "undefined" && typeof DeviceMotionEvent.requestPermission === "function";
  }

  async enable() {
    if (!DeviceSensorStabilizer.isSupported()) {
      this.status = "unsupported";
      this.enabled = false;
      return this.status;
    }
    if (DeviceSensorStabilizer.needsPermissionPrompt()) {
      try {
        const perm = await DeviceMotionEvent.requestPermission();
        if (perm !== "granted") {
          this.status = "denied";
          this.enabled = false;
          return this.status;
        }
      } catch {
        this.status = "denied";
        this.enabled = false;
        return this.status;
      }
    }
    if (!this.enabled) {
      window.addEventListener("devicemotion", this._boundMotion, { passive: true });
      this.enabled = true;
    }
    this.status = "active";
    this.lastTs = 0;
    this.offset.x = 0;
    this.offset.y = 0;
    return this.status;
  }

  disable() {
    if (this.enabled) {
      window.removeEventListener("devicemotion", this._boundMotion);
      this.enabled = false;
    }
    this.status = "idle";
    this.hasData = false;
    this.offset.x = 0;
    this.offset.y = 0;
    this.lastTs = 0;
  }

  reset() {
    this.offset.x = 0;
    this.offset.y = 0;
    this.lastTs = 0;
  }

  _onMotion(e) {
    const rr = e.rotationRate;
    if (!rr) return;
    const alpha = rr.alpha || 0; // z-axis (roll)
    const beta = rr.beta || 0;   // x-axis (pitch, deg/s)
    const gamma = rr.gamma || 0; // y-axis (yaw, deg/s)

    if (Math.abs(beta) > 0.05 || Math.abs(gamma) > 0.05 || Math.abs(alpha) > 0.05) {
      this.hasData = true;
    }

    const now = performance.now();
    if (!this.lastTs) {
      this.lastTs = now;
      return;
    }
    const dt = Math.max(0.004, Math.min(0.06, (now - this.lastTs) * 0.001));
    this.lastTs = now;

    // Map device pitch/yaw to screen axes respecting portrait vs landscape rotation
    const orient = (screen.orientation && typeof screen.orientation.angle === "number")
      ? screen.orientation.angle
      : (typeof window.orientation === "number" ? window.orientation : 0);

    let yawRate = gamma;   // horizontal tilt rate (deg/s)
    let pitchRate = beta;  // vertical tilt rate (deg/s)
    if (orient === 90) {
      yawRate = -beta;
      pitchRate = gamma;
    } else if (orient === -90 || orient === 270) {
      yawRate = beta;
      pitchRate = -gamma;
    } else if (orient === 180) {
      yawRate = -gamma;
      pitchRate = -beta;
    }

    // Clamp extreme motion spikes and convert deg/s -> normalized frame shift (~56 deg FOV)
    yawRate = Math.max(-180, Math.min(180, yawRate));
    pitchRate = Math.max(-180, Math.min(180, pitchRate));
    const degToNorm = 1 / 56;

    // Leaky high-pass integrator: immediately cancels fast hand shake, decays slow pan smoothly
    const decay = Math.exp(-dt / 0.16);
    this.offset.x = this.offset.x * decay + yawRate * dt * degToNorm * 0.85;
    this.offset.y = this.offset.y * decay - pitchRate * dt * degToNorm * 0.85;

    // Hard safety clamp
    this.offset.x = Math.max(-0.08, Math.min(0.08, this.offset.x));
    this.offset.y = Math.max(-0.08, Math.min(0.08, this.offset.y));
  }
}

/**
 * Filters core torso landmarks (shoulders 11/12, hips 23/24, nose 0), tracks a
 * selectable Point of Interest (POI) on the chest, fuses optional phone gyro data,
 * and computes zoom-safe counter-movement translation to pin the tracked POI steady.
 */
export class TorsoStabilizer {
  constructor() {
    this.keys = [0, 11, 12, 23, 24];
    this.filters = new Map();
    this.deadband = 0.0022;
    this.stability = 0;
    this.stableSince = 0;
    this.prevAnchor = null;

    // Point-of-Interest (POI) tracking & counter-movement state
    this.customPoiRel = null; // { u, v } relative to torso shoulder frame, or null = auto chest center
    this.activePoi = null;    // { x, y } in unmirrored stage-normalized coords (0..1)
    this.slowX = 0.5;
    this.slowY = 0.5;
    this.shakeOffset = { x: 0, y: 0 };
    this.residualNorm = 0;

    this.initFilters(1.0);
  }

  initFilters(strength = 1.0) {
    const minCut = Math.max(0.32, 1.15 / Math.max(0.3, strength));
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
    this.activePoi = null;
    this.slowX = 0.5;
    this.slowY = 0.5;
    this.shakeOffset = { x: 0, y: 0 };
    this.residualNorm = 0;
  }

  /**
   * Lock custom Point of Interest onto an exact normalized stage coordinate (0..1, unmirrored),
   * stored relative to the current torso frame so the tracker follows that anatomical point.
   */
  setCustomPoiFromStage(stageX, stageY, lms) {
    if (!lms || !lms[11] || !lms[12]) {
      this.customPoiRel = null;
      return false;
    }
    const shL = lms[11], shR = lms[12];
    const midX = (shL.x + shR.x) * 0.5;
    const midY = (shL.y + shR.y) * 0.5;
    const vx = shL.x - shR.x;
    const vy = shL.y - shR.y;
    const sw = Math.hypot(vx, vy);
    if (sw < 0.025) {
      this.customPoiRel = null;
      return false;
    }
    const ux = vx / sw, uy = vy / sw;
    const px = -uy, py = ux; // perpendicular torso down/up axis
    const dx = stageX - midX;
    const dy = stageY - midY;
    this.customPoiRel = {
      u: Math.max(-1.2, Math.min(1.2, (dx * ux + dy * uy) / sw)),
      v: Math.max(-0.8, Math.min(2.0, (dx * px + dy * py) / sw)),
    };
    return true;
  }

  clearCustomPoi() {
    this.customPoiRel = null;
  }

  _computePoiFromLms(lms) {
    const shL = lms[11], shR = lms[12];
    const midX = (shL.x + shR.x) * 0.5;
    const midY = (shL.y + shR.y) * 0.5;
    const vx = shL.x - shR.x;
    const vy = shL.y - shR.y;
    const sw = Math.hypot(vx, vy);

    if (this.customPoiRel && sw >= 0.025) {
      const ux = vx / sw, uy = vy / sw;
      const px = -uy, py = ux;
      return {
        x: midX + (this.customPoiRel.u * ux + this.customPoiRel.v * px) * sw,
        y: midY + (this.customPoiRel.u * uy + this.customPoiRel.v * py) * sw,
      };
    }

    // Default anatomical POI: mid-sternum / heart center
    const hpL = lms[23], hpR = lms[24];
    const hpOk = hpL && hpR && (hpL.visibility ?? 0) > 0.45 && (hpR.visibility ?? 0) > 0.45;
    if (hpOk) {
      const hpX = (hpL.x + hpR.x) * 0.5;
      const hpY = (hpL.y + hpR.y) * 0.5;
      return {
        x: midX * 0.72 + hpX * 0.28,
        y: midY * 0.72 + hpY * 0.28,
      };
    }
    return { x: midX, y: Math.min(0.85, midY + sw * 0.34) };
  }

  /**
   * Filter stage-mapped landmarks, compute stability score, and output zoom-safe
   * POI counter-movement translation fused with optional IMU gyro offset and
   * optional optical skin-marker POI (dot / bullseye / fiducial sticker).
   * @param {Array|null} lms     33 stage-normalized MediaPipe landmarks (unmirrored), or null in close-up marker-only mode
   * @param {number} nowMs
   * @param {object} opts        { enabled, poiLock, zoom, gyroOffset, mirrored, opticalPoi }
   */
  process(lms, nowMs, opts = {}) {
    const cfg = typeof opts === "boolean" ? { enabled: opts } : (opts || {});
    const enabled = cfg.enabled !== false;
    const poiLock = Boolean(cfg.poiLock);
    const zoom = Math.max(1.04, Math.min(1.85, cfg.zoom || (poiLock ? 1.24 : 1.08)));
    const gyroOffset = cfg.gyroOffset || null;
    const mirrored = Boolean(cfg.mirrored);
    const opticalPoi = cfg.opticalPoi && Number.isFinite(cfg.opticalPoi.x) && Number.isFinite(cfg.opticalPoi.y)
      ? cfg.opticalPoi
      : null;

    const hasPose = Boolean(lms && lms[11] && lms[12]);
    if (!hasPose && !opticalPoi) {
      this.stability *= 0.82;
      this.stableSince = 0;
      this.activePoi = null;
      this.shakeOffset.x *= 0.82;
      this.shakeOffset.y *= 0.82;
      return lms;
    }

    const tSec = nowMs * 0.001;
    const out = hasPose ? lms.slice() : null;

    if (hasPose && enabled) {
      for (const k of this.keys) {
        const p = lms[k];
        if (!p) continue;
        const f = this.filters.get(k);
        let fx = f.x.filter(p.x, tSec);
        let fy = f.y.filter(p.y, tSec);
        let fz = f.z.filter(p.z || 0, tSec);

        if (f.lastOut && Math.hypot(fx - f.lastOut.x, fy - f.lastOut.y) < this.deadband) {
          fx = f.lastOut.x + (fx - f.lastOut.x) * 0.16;
          fy = f.lastOut.y + (fy - f.lastOut.y) * 0.16;
        }
        f.lastOut = { x: fx, y: fy, z: fz };
        out[k] = { x: fx, y: fy, z: fz, visibility: p.visibility };
      }
    }

    const rawPoi = opticalPoi || this._computePoiFromLms(lms);
    const filtPoi = opticalPoi || this._computePoiFromLms(out);
    this.activePoi = filtPoi;

    // Measure stability from POI velocity + optional torso shoulder span change
    let sw = 0.25;
    if (hasPose) {
      const shL = out[11], shR = out[12];
      sw = Math.hypot(shL.x - shR.x, shL.y - shR.y);
    } else if (this.prevAnchor) {
      sw = this.prevAnchor.sw;
    }

    if (!this.prevAnchor) {
      this.prevAnchor = { cx: filtPoi.x, cy: filtPoi.y, sw, t: tSec };
      this.slowX = rawPoi.x;
      this.slowY = rawPoi.y;
      this.stability = opticalPoi ? 0.55 : 0.25;
    } else {
      const dt = Math.max(1 / 120, Math.min(0.2, tSec - this.prevAnchor.t));
      const dPos = Math.hypot(filtPoi.x - this.prevAnchor.cx, filtPoi.y - this.prevAnchor.cy);
      this.residualNorm = dPos;
      const speed = (dPos + (hasPose ? Math.abs(sw - this.prevAnchor.sw) * 1.1 : 0)) / dt;
      const frameScore = Math.max(0, Math.min(1, 1 - (speed - 0.015) / 0.17));
      this.stability += (frameScore - this.stability) * (opticalPoi ? 0.24 : 0.16);
      this.prevAnchor = { cx: filtPoi.x, cy: filtPoi.y, sw, t: tSec };

      if (this.stability > 0.72) {
        if (!this.stableSince) this.stableSince = nowMs;
      } else {
        this.stableSince = 0;
      }

      if (enabled) {
        // Maximum safe counter-translation in unscaled normalized units so zoomed viewport never exposes black edges
        const maxNorm = ((zoom - 1) / (2 * zoom)) * 0.94;
        let targetOx = 0;
        let targetOy = 0;

        if (poiLock) {
          // True Point-of-Interest Zoom-Lock: actively pull tracked POI to viewport center & counter all drift
          targetOx = 0.5 - rawPoi.x;
          targetOy = 0.48 - rawPoi.y;
        } else {
          // Baseline anti-shake: cancel high-frequency jitter around slow baseline
          this.slowX += (rawPoi.x - this.slowX) * 0.065;
          this.slowY += (rawPoi.y - this.slowY) * 0.065;
          targetOx = this.slowX - rawPoi.x;
          targetOy = this.slowY - rawPoi.y;
        }

        // Fuse high-frequency phone gyroscope counter-motion (if sensor active)
        if (gyroOffset) {
          // Flip gyro X sign if unmirrored/mirrored orientation differs (gyroOffset is screen-space)
          const gx = mirrored ? -gyroOffset.x : gyroOffset.x;
          targetOx += gx * 0.7;
          targetOy += gyroOffset.y * 0.7;
        }

        targetOx = Math.max(-maxNorm, Math.min(maxNorm, targetOx));
        targetOy = Math.max(-maxNorm, Math.min(maxNorm, targetOy));

        const trackGain = poiLock ? 0.42 : 0.34;
        this.shakeOffset.x += (targetOx - this.shakeOffset.x) * trackGain;
        this.shakeOffset.y += (targetOy - this.shakeOffset.y) * trackGain;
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
