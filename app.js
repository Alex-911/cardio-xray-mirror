import { THORAX_VERT, THORAX_FRAG } from "./src/shaders.js";
import { evaluateCardiacCycle, evaluateBreathCycle, EcgStripRenderer } from "./src/physiology.js";
import { TorsoStabilizer, DeviceSensorStabilizer, requestHardwareCameraOIS } from "./src/stabilizer.js";
import { GuideCaptureController } from "./src/guide_capture.js";
import {
  ANGLE_SPECS,
  SUPRASTERNAL_NOTCH_LOCAL,
  STERNAL_ANGLE_LOCAL,
  XIPHOID_LOCAL,
  MAL_TOP_LOCAL,
  getProtocolSpec,
  getOrderedLeadsForProtocol,
  getClinicalLeadGuidance,
  evaluateCaptureReadiness,
} from "./src/placement.js";
import {
  rgbaToGray,
  detectFiducialMarkers,
  RoundDotTracker,
  computeDotScalePxPerCm,
} from "./src/marker_tracker.js";
import { printStickerSheet, downloadStickerSheetSvg } from "./src/sticker_sheet.js";

const $ = id => document.getElementById(id);

const THREE_LOCAL_URL = "./vendor/three.module.min.js";
const THREE_CDN_URL = "https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js";
const MP_LOCAL_URL = "./vendor/mediapipe";
const MP_CDN_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14";
const MP_CDN_MODELS = "https://storage.googleapis.com/mediapipe-models/";
const POSE_LOCAL_FULL = MP_LOCAL_URL + "/pose_landmarker_full.task";
const POSE_LOCAL_LITE = MP_LOCAL_URL + "/pose_landmarker_lite.task";
const POSE_CDN_FULL = MP_CDN_MODELS + "pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task";
const POSE_CDN_LITE = MP_CDN_MODELS + "pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
const HAND_MODEL = MP_CDN_MODELS + "hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

// MediaPipe Pose skeleton connections for optional telemetry overlay
const POSE_EDGES = [
  [11, 12], [11, 23], [12, 24], [23, 24],
  [11, 13], [13, 15], [12, 14], [14, 16],
  [23, 25], [25, 27], [24, 26], [26, 28],
  [0, 11], [0, 12],
];

// ------------------------------ State & Persistence ------------------------------
const DEFAULTS = {
  heart: true,
  lungs: false,
  ribcage: true,
  spine: false,
  outline: true,
  labels: false,
  ecg: true,
  ecgLabels: true,
  ecgStrip: false,      // Off by default so simulated ECG never confuses real bedside prep
  verifyOnly: false,    // Hide 3D organ fill so stuck pads are clearly visible through target rings
  stabilize: true,      // 1-Euro landmark stabilizer + handheld anti-shake
  poiLock: true,        // Zoom-in & counter-move video around Point-of-Interest (chest / custom tap)
  gyro: true,           // Phone IMU gyroscope sensor fusion counter-motion
  zoomLock: 1.22,       // POI stabilization zoom headroom (1.06 .. 1.70)
  autoCapture: false,   // Auto-capture once torso, angle, and steadiness all lock for 1.5s
  smooth: 1.0,          // Stabilizer strength (0.4 .. 1.6)
  markerMode: "none",   // "none" | "dot" (black dot / bullseye) | "fiducial" (4x4 AprilTag 6-DoF)
  dotAnchorRole: "sn",  // "sn" | "louis" | "custom"
  dotSizeMm: 10,        // Black dot core diameter (mm): 10mm for printed 20mm bullseye, 15-20mm for store dots
  dotSpacingCm: 0,      // Optional 2-dot distance (cm); 0 = auto SN-Xiphoid
  autoBullseye: true,   // Auto-detect black-on-white bullseye stickers without tapping
  tag0Anchor: "louis",  // "louis" (Angle of Louis 2nd rib) | "sn" (Suprasternal Notch)
  tagSizeMm: 30,        // Printed 4x4 fiducial tag size (mm): 30 | 25 | 40
  ecgMode: "12-std",    // "12-std" (6 chest + distal limbs) | "10-torso" (Mason-Likar) | "8-torso"
  sex: "male",          // "male" | "female" (adjusts anthropometrics + inframammary V4-V6 cue)
  colorStd: "aha",      // "aha" | "iec"
  activeLead: null,     // null = show all, or electrode id e.g. "V4"
  style: "xray",        // "xray" | "solid"
  posture: "supine",    // "supine" (Lying Flat default for ECG) | "standing"
  camera: "environment",// "environment" (Rear Patient Scan default) | "user" (Front Mirror)
  bpm: 72,
  rpm: 14,
  bright: 1.05,
  real: 0.45,
  feather: 0.24,
  reveal: "whole",
  cut: 0.5,
  showdata: false,
  fs: 1,
  fw: 1,
  fh: 1,
  fd: 1,
  fx: 0,
  fy: 0,
  fz: 0,
  froll: 0,
};

let S = Object.assign({}, DEFAULTS);
try {
  const saved = JSON.parse(localStorage.getItem("cardio_xray_settings_v2") || "{}");
  Object.assign(S, saved);
} catch { /* ignore storage errors */ }

function saveSettings() {
  try { localStorage.setItem("cardio_xray_settings_v2", JSON.stringify(S)); } catch { /* ignore */ }
}

// ------------------------------ App Runtime State ------------------------------
let THREE = null;
let META = null;
let renderer = null;
let scene = null;
let cam = null;
let baseProj = null;
let torsoGroup = null;
let ecgGroup = null;
let meshes = {};
let ecgObjects = [];
let W = 800, H = 600;

let mode = "idle"; // "idle" | "demo" | "live" | "photo"
let sessionToken = 0;
let activeStream = null;
let actualCameraFacing = null; // "user" | "environment" | null (from track.getSettings)
let rafId = 0;
let poseTracker = null;
let handTracker = null;
let handLoading = false;

// Stabilization, Hardware OIS, Phone IMU Gyro, Optical Skin Markers & Multi-Angle Blueprint Studio
const stabilizer = new TorsoStabilizer();
stabilizer.initFilters(S.smooth || 1.0);
const sensorStabilizer = new DeviceSensorStabilizer();
const dotTracker = new RoundDotTracker();
const markerCanvas = document.createElement("canvas");
const markerCtx = markerCanvas.getContext("2d", { willReadFrequently: true });
let oisInfo = { supported: false, applied: false, label: "Standby" };
let pickingPoi = false;
let pickingDotSlot = null; // "primary" | "secondary" | null
let lastMarkerFrame = { gray: null, w: 0, h: 0 };
let markerState = {
  tags: [],
  dots: { primary: null, secondary: null },
  opticalPoi: null,
  pxPerCm: 0,
  scaleLabel: "",
  trackingSource: "pose", // "pose" | "fiducial" | "hybrid_tag" | "hybrid_dot"
};
let pendingAngleKey = null; // "front" | "oblique" | "side" | null
let guideCapture = null;
let isFrozen = false;
let frozenPose = null;
let lastPoseLms = null;
let lastWorldLms = null;
let autoCaptureReadySince = 0;
let autoCaptureFired = false;
let photoPoseDirty = true;

// Cardiac & respiratory clock
let cardiacPhase = 0;
let lastFrameTime = 0;
let ecgRenderer = null;

// Demo interactive orbit state
const orbit = {
  yaw: 0.14,
  pitch: -0.04,
  dist: 78,
  dragging: false,
  moved: false,
  autoSway: true,
  startX: 0,
  startY: 0,
  startYaw: 0,
  startPitch: 0,
};

// Tracked pose state
const torso = {
  found: false,
  hipsVisible: false,
  pos: null,
  quat: null,
  autoScaleY: 1,
  fitS: 1,
  fitX: 0,
  fitY: 0,
  rollDeg: 0,
  yawDeg: 0,
  pitchDeg: 0,
  lms: null,
};

// Reusable Three.js math objects
let tmpM, tmpP, tmpQ, tmpS, tmpV, tmpN, fitM, corrM, clipState;
let pointer = null;
let projectedLeads = []; // [{ id, x, y, r }] for click hit-testing
const labelState = {};
let frameNo = 0;
let frames = 0, fps = 0, fpsAt = 0, telemetryAt = 0;

// ------------------------------ DOM Helpers ------------------------------
const stage = $("stage");
const stageViewport = $("stageViewport");
const video = $("video");
const photoStage = $("photoStage");
const statusEl = $("status");
const statusDot = $("statusDot");
const stabilityChip = $("stabilityChip");
let activeMediaUrl = null;

function setStatus(text, level = "") {
  statusEl.textContent = text;
  statusEl.className = "status-text" + (level ? " " + level : "");
  statusDot.className = "status-dot" + (level ? " " + level : "");
}

function isMirrored() {
  if (mode !== "live" || !activeStream) return false;
  const effectiveFacing = actualCameraFacing || S.camera;
  return effectiveFacing === "user";
}

function updateStageMirrorAttr() {
  stage.dataset.mirrored = isMirrored() ? "true" : "false";
}

function getEffectiveStabilizerZoom() {
  if (!S.stabilize) return 1.0;
  return S.poiLock ? Math.max(1.06, Math.min(1.70, S.zoomLock || 1.22)) : 1.08;
}

function applyStageAntiShake(active) {
  if (!stageViewport) return;
  if (active && mode === "live" && S.stabilize && !isFrozen && torso.found) {
    const zoom = getEffectiveStabilizerZoom();
    const sx = (isMirrored() ? -1 : 1) * stabilizer.shakeOffset.x * W;
    const sy = stabilizer.shakeOffset.y * H;
    stageViewport.classList.add("anti-shake");
    stageViewport.style.setProperty("--stab-zoom", zoom.toFixed(3));
    stageViewport.style.setProperty("--shake-x", `${sx.toFixed(2)}px`);
    stageViewport.style.setProperty("--shake-y", `${sy.toFixed(2)}px`);
  } else {
    stageViewport.classList.remove("anti-shake");
    stageViewport.style.setProperty("--stab-zoom", "1");
    stageViewport.style.setProperty("--shake-x", "0px");
    stageViewport.style.setProperty("--shake-y", "0px");
  }
}

function updateSensorStatusLine() {
  const el = $("sensorStatusLine");
  if (!el) return;
  const oisStr = mode === "live" && activeStream ? oisInfo.label : "Standby";
  const gyroStr = !S.gyro
    ? "Off"
    : sensorStabilizer.status === "denied"
      ? "Permission Denied"
      : sensorStabilizer.status === "unsupported"
        ? "Desktop (No IMU)"
        : sensorStabilizer.hasData
          ? "Active (IMU Live)"
          : sensorStabilizer.enabled
            ? "Armed (Move Phone)"
            : "Tap Toggle to Arm";
  const poiStr = pickingPoi
    ? "Tap Chest Now…"
    : markerState.opticalPoi
      ? `Optical Sticker (${getEffectiveStabilizerZoom().toFixed(2)}×)`
      : stabilizer.customPoiRel
        ? `Custom Lock (${getEffectiveStabilizerZoom().toFixed(2)}×)`
        : S.poiLock
          ? `Auto Chest (${getEffectiveStabilizerZoom().toFixed(2)}×)`
          : "Baseline";
  el.textContent = `OIS: ${oisStr} · Gyro: ${gyroStr} · POI: ${poiStr}`;

  const pickBtn = $("btnPickPoi");
  const resetBtn = $("btnResetPoi");
  if (pickBtn) {
    pickBtn.setAttribute("aria-pressed", String(pickingPoi));
    pickBtn.textContent = pickingPoi ? "Tap on Chest Now…" : "Tap Chest to Lock POI";
  }
  if (resetBtn) resetBtn.hidden = !stabilizer.customPoiRel;
  updateMarkerStatusLine();
}

function updateMarkerStatusLine() {
  const el = $("markerStatusLine");
  if (!el) return;
  const activeMode = S.markerMode || "none";
  el.hidden = activeMode === "none";

  const tap1 = $("btnTapDot1");
  const tap2 = $("btnTapDot2");
  const clrBtn = $("btnClearDots");
  const hasAnyDot = Boolean(markerState.dots.primary || markerState.dots.secondary);
  if (tap1) {
    tap1.setAttribute("aria-pressed", String(pickingDotSlot === "primary"));
    tap1.textContent = pickingDotSlot === "primary"
      ? "Tap Dot 1 Now…"
      : markerState.dots.primary
        ? "✓ Dot 1 Locked"
        : "Tap Dot 1";
  }
  if (tap2) {
    tap2.setAttribute("aria-pressed", String(pickingDotSlot === "secondary"));
    tap2.textContent = pickingDotSlot === "secondary"
      ? "Tap Dot 2 Now…"
      : markerState.dots.secondary
        ? "✓ Dot 2 Locked"
        : "Tap Dot 2 (Xiph)";
  }
  if (clrBtn) clrBtn.hidden = !hasAnyDot;

  if (activeMode === "none") return;

  if (mode === "idle" || mode === "demo") {
    el.textContent = activeMode === "fiducial"
      ? `AprilTag Ready (${S.tagSizeMm} mm) · Preview sticker positions on 3D Demo or print 1:1 sheet`
      : `Dot / Bullseye Ready (${S.dotSizeMm} mm core) · Start camera or scan photo to lock`;
    return;
  }

  if (activeMode === "fiducial") {
    if (markerState.tags.length > 0) {
      const ids = markerState.tags.map(t => `#${t.id}`).join(", ");
      const pxStr = markerState.pxPerCm > 0 ? ` · ${markerState.pxPerCm.toFixed(1)} px/cm` : "";
      const tag0 = markerState.tags.find(t => t.id === 0) || markerState.tags[0];
      const yawStr = tag0?.pose ? ` · Yaw ${Math.round(tag0.pose.yawDeg)}°` : "";
      el.textContent = `6-DoF Lock: Tag ${ids}${pxStr}${yawStr}`;
    } else {
      el.textContent = `Scanning for ${S.tagSizeMm} mm AprilTag (#0 Sternum / #1 Xiph / #2 Side)…`;
    }
    return;
  }

  // Round Dot / Bullseye mode
  const d1 = markerState.dots.primary;
  const d2 = markerState.dots.secondary;
  if (pickingDotSlot) {
    el.textContent = pickingDotSlot === "primary"
      ? "Tap directly on black dot / bullseye #1 on the chest…"
      : "Tap directly on black dot / bullseye #2 (lower sternum / Xiphoid)…";
  } else if (d1) {
    const kind = d1.isBullseye ? "Bullseye" : "Black Dot";
    const pxStr = markerState.pxPerCm > 0 ? ` · ${markerState.pxPerCm.toFixed(1)} px/cm` : "";
    el.textContent = d2
      ? `2-Dot Lock (${kind})${pxStr} · Auto Sternum`
      : `Dot 1 Lock (${kind})${pxStr}`;
  } else {
    el.textContent = S.autoBullseye
      ? "Auto-scanning chest for Bullseye ring, or tap 'Tap Dot 1' for a plain black dot"
      : "Click 'Tap Dot 1' and tap the black dot sticker on the patient's chest";
  }
}

function updateCaptureAndStabilityUI(nowMs = performance.now()) {
  const canCapture = Boolean(
    torsoGroup && torsoGroup.visible && (mode === "demo" || ((mode === "live" || mode === "photo") && torso.found))
  );
  const btnCapTop = $("btnCaptureGuide");
  const btnCapRail = $("btnCaptureRail");
  if (btnCapTop) btnCapTop.disabled = !canCapture;
  if (btnCapRail) btnCapRail.disabled = !canCapture;

  const dock = $("stageBottomDock");
  if (dock) dock.hidden = mode === "idle";

  const btnFreeze = $("btnFreeze");
  if (btnFreeze) {
    btnFreeze.hidden = mode !== "live";
    btnFreeze.setAttribute("aria-pressed", String(isFrozen));
    btnFreeze.textContent = isFrozen ? "Resume" : "Freeze";
  }

  const btnAuto = $("btnAutoCapture");
  if (btnAuto) {
    btnAuto.hidden = mode !== "live";
    btnAuto.setAttribute("aria-pressed", String(!!S.autoCapture));
  }

  const btnVerify = $("btnVerifyMode");
  if (btnVerify) {
    btnVerify.hidden = mode === "idle" || mode === "demo";
    btnVerify.setAttribute("aria-pressed", String(!!S.verifyOnly));
    btnVerify.textContent = S.verifyOnly ? "Verify: ON" : "Verify Pads";
  }

  // Update guided Multi-Angle banner if capturing a 2nd/3rd angle live
  const banner = $("anglePromptBanner");
  if (banner) {
    banner.hidden = !pendingAngleKey || mode !== "live";
    if (!banner.hidden && pendingAngleKey) {
      const spec = ANGLE_SPECS[pendingAngleKey] || ANGLE_SPECS.front;
      $("anglePromptTitle").textContent = `Capture ${spec.title}`;
      $("anglePromptDesc").textContent = spec.instruction;
      const yawEl = $("angleLiveYaw");
      const yDeg = Math.round(torso.yawDeg || 0);
      const aligned = pendingAngleKey === "front"
        ? Math.abs(yDeg) <= 22
        : pendingAngleKey === "oblique"
          ? (yDeg <= -22 && yDeg >= -68)
          : (yDeg <= -55);
      yawEl.textContent = `Yaw: ${yDeg}°${aligned ? " · Aligned ✓" : ""}`;
      yawEl.className = "angle-yaw-pill" + (aligned ? " aligned" : "");
      $("btnSnapPendingAngle").disabled = !canCapture;
    }
  }

  updateSensorStatusLine();

  // Live capture-readiness bar & 1.5s auto-capture countdown
  const rBar = $("readinessBar");
  const cdBadge = $("captureCountdown");
  const capDlg = $("captureModal");
  const modalOpen = Boolean(capDlg && capDlg.open);

  if (rBar) {
    const showReadiness = mode === "live" && !isFrozen;
    rBar.hidden = !showReadiness;
    if (showReadiness) {
      const targetAngle = pendingAngleKey || "front";
      const readiness = evaluateCaptureReadiness({
        found: torso.found,
        yawDeg: torso.yawDeg,
        pitchDeg: torso.pitchDeg,
        stability: stabilizer.stability,
        stabilizeEnabled: S.stabilize,
        distanceCm: torso.pos ? -torso.pos.z : 80,
        targetAngle,
      });

      const setPill = (id, chk) => {
        const el = $(id);
        if (!el) return;
        el.textContent = chk.label;
        el.className = "ready-pill" + (chk.ok ? " ok" : "");
      };
      setPill("chkReadyFrame", readiness.checks.framing);
      setPill("chkReadyAngle", readiness.checks.angle);
      setPill("chkReadySteady", readiness.checks.steady);

      if (btnCapTop) btnCapTop.classList.toggle("is-ready", readiness.ready);

      // Optional hands-free auto-capture countdown once all 3 checks stay green for 1.5s
      if (S.autoCapture && readiness.ready && canCapture && !modalOpen && !autoCaptureFired) {
        if (!autoCaptureReadySince) autoCaptureReadySince = nowMs;
        const elapsed = nowMs - autoCaptureReadySince;
        const remainSec = Math.max(0, (1500 - elapsed) / 1000);
        if (cdBadge) {
          cdBadge.hidden = false;
          cdBadge.textContent = `${remainSec.toFixed(1)}s`;
        }
        if (elapsed >= 1500) {
          autoCaptureFired = true;
          autoCaptureReadySince = 0;
          if (cdBadge) cdBadge.hidden = true;
          openCaptureGuide(pendingAngleKey || null);
        }
      } else {
        autoCaptureReadySince = 0;
        if (!readiness.ready) autoCaptureFired = false;
        if (cdBadge) cdBadge.hidden = true;
      }
    } else {
      autoCaptureReadySince = 0;
      if (cdBadge) cdBadge.hidden = true;
      if (btnCapTop) btnCapTop.classList.toggle("is-ready", canCapture && (mode === "photo" || isFrozen));
    }
  }

  if (!stabilityChip) return;
  if (mode === "idle" || mode === "demo") {
    stabilityChip.hidden = true;
    return;
  }
  if (mode === "photo") {
    stabilityChip.hidden = !torso.found;
    stabilityChip.textContent = "Locked · Ready";
    stabilityChip.className = "stability-chip locked";
    return;
  }
  stabilityChip.hidden = false;
  if (isFrozen) {
    stabilityChip.textContent = "Frozen · Ready";
    stabilityChip.className = "stability-chip frozen";
  } else if (!torso.found) {
    stabilityChip.textContent = "Scanning…";
    stabilityChip.className = "stability-chip";
  } else if (!S.stabilize || stabilizer.isLocked) {
    stabilityChip.textContent = S.stabilize
      ? (S.poiLock ? `POI Locked · ${getEffectiveStabilizerZoom().toFixed(2)}×` : "Stabilized · Locked")
      : "Tracking";
    stabilityChip.className = "stability-chip locked";
  } else {
    stabilityChip.textContent = "Stabilizing…";
    stabilityChip.className = "stability-chip";
  }
}

/**
 * Map normalized MediaPipe (x, y) from raw media dimensions (srcW x srcH)
 * into visible #stage normalized coordinates under CSS object-fit: cover.
 */
function mapMediaLandmarksToStage(lms, srcW, srcH) {
  if (!lms || !srcW || !srcH || !W || !H) return lms;
  const srcAr = srcW / srcH;
  const stageAr = W / H;
  let sx = 1, sy = 1;
  if (srcAr > stageAr) sx = srcAr / stageAr;
  else if (stageAr > srcAr) sy = stageAr / srcAr;
  if (Math.abs(sx - 1) < 1e-4 && Math.abs(sy - 1) < 1e-4) return lms;
  return lms.map(p => ({
    x: (p.x - 0.5) * sx + 0.5,
    y: (p.y - 0.5) * sy + 0.5,
    z: p.z,
    visibility: p.visibility,
  }));
}

function getVisibleLeads() {
  if (!META) return [];
  return getOrderedLeadsForProtocol(META.ecgLeads, S.ecgMode);
}

function getLeadColor(lead) {
  return S.colorStd === "iec" ? lead.iecColor : lead.ahaColor;
}

function getLeadCode(lead) {
  return S.colorStd === "iec" ? `${lead.iec}` : lead.id;
}

function formatSliderValue(key, val) {
  if (key === "bpm") return `${Math.round(val)} BPM`;
  if (key === "rpm") return `${Math.round(val)} RPM`;
  if (key === "zoomLock") return `${val.toFixed(2)}×`;
  if (key === "froll") return `${val > 0 ? "+" : ""}${Math.round(val)}°`;
  if (key === "fx" || key === "fy" || key === "fz") return `${val > 0 ? "+" : ""}${val.toFixed(1)} cm`;
  return `${Math.round(val * 100)}%`;
}

function syncSliderCSS(el) {
  el.style.setProperty("--attr-min", el.min || 0);
  el.style.setProperty("--attr-max", el.max || 100);
  el.style.setProperty("--control-value", el.value);
}

// ------------------------------ UI Sync & Bindings ------------------------------
const LAYER_CHECKS = [
  "heart", "lungs", "ribcage", "spine", "outline", "labels",
  "ecg", "ecgLabels", "ecgStrip", "verifyOnly", "stabilize", "poiLock", "gyro", "autoCapture", "autoBullseye",
];
const SLIDER_KEYS = ["zoomLock", "smooth", "bpm", "rpm", "bright", "real", "feather", "cut", "fs", "fw", "fh", "fd", "fx", "fy", "fz", "froll"];

function speakText(text) {
  try {
    if (!("speechSynthesis" in window) || !text) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 0.98;
    window.speechSynthesis.speak(u);
  } catch { /* ignore speech errors */ }
}

function renderLeadPills() {
  const grid = $("leadGrid");
  if (!META || !grid) return;
  const visible = getVisibleLeads();
  if (S.activeLead && !visible.some(l => l.id === S.activeLead)) {
    S.activeLead = null;
  }
  grid.innerHTML = "";
  visible.forEach((lead, idx) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "lead-pill";
    btn.dataset.leadId = lead.id;
    btn.setAttribute("aria-pressed", String(S.activeLead === lead.id));
    const dot = document.createElement("span");
    dot.className = "dot-lead";
    dot.style.background = getLeadColor(lead);
    dot.setAttribute("aria-hidden", "true");
    const txt = document.createTextNode(`${idx + 1}·${getLeadCode(lead)}`);
    btn.append(dot, txt);
    btn.addEventListener("click", () => {
      S.activeLead = S.activeLead === lead.id ? null : lead.id;
      saveSettings();
      syncUI();
    });
    grid.appendChild(btn);
  });
}

function syncLeadGuide() {
  const visible = getVisibleLeads();
  const proto = getProtocolSpec(S.ecgMode);
  const activeIdx = visible.findIndex(l => l.id === S.activeLead);
  const active = activeIdx >= 0 ? visible[activeIdx] : null;
  const hud = $("activeLeadHud");

  const limbNote = $("railLimbNote");
  if (limbNote) {
    limbNote.textContent = S.colorStd === "iec" ? proto.limbSummaryIec : proto.limbSummaryAha;
    limbNote.className = "limb-protocol-note" + (proto.limbMode === "distal" ? " distal" : " torso");
  }

  const femEl = $("guideFemaleNote");
  const cautEl = $("guideCaution");

  if (active) {
    const g = getClinicalLeadGuidance(active, { sex: S.sex, colorStd: S.colorStd });
    const alt = S.colorStd === "iec" ? `AHA: ${g.altCode}` : `IEC: ${g.altCode}`;
    const col = getLeadColor(active);
    $("guideBadge").textContent = `#${activeIdx + 1} ${g.code}`;
    $("guideBadge").style.background = col;
    $("guideBadge").style.color = isLightHex(col) ? "#06111c" : "#ffffff";
    $("guideTitle").textContent = `${active.name.split("—")[1]?.trim() || active.id} (${alt})`;
    $("guideDesc").textContent = g.palpation;

    if (femEl) {
      femEl.hidden = !g.femaleNote;
      if (g.femaleNote) femEl.textContent = `Female Placement: ${g.femaleNote}`;
    }
    if (cautEl) {
      cautEl.hidden = !g.caution;
      if (g.caution) cautEl.textContent = `Avoid: ${g.caution}`;
    }

    if (mode !== "idle" && S.ecg) {
      hud.hidden = false;
      $("activeLeadSwatch").style.background = col;
      $("activeLeadTitle").textContent = `#${activeIdx + 1} ${g.code} (${alt}) — ${active.name.split("—")[1]?.trim() || ""}`;
      $("activeLeadLandmark").textContent = g.femaleNote ? `${active.landmark} · ${g.femaleNote}` : active.landmark;
    } else {
      hud.hidden = true;
    }
  } else {
    const seqStr = visible.map(l => getLeadCode(l)).join(" → ");
    $("guideBadge").textContent = "ALL";
    $("guideBadge").style.background = "var(--accent)";
    $("guideBadge").style.color = "var(--accent-ink)";
    $("guideTitle").textContent = `Bedside Sequence: ${seqStr || "V1 → V2 → V4 → V3 → V6 → V5"}`;
    $("guideDesc").textContent = "Select any electrode above—or click a marker on the chest—for exact Angle of Louis rib-counting & palpation steps.";
    if (femEl) {
      if (S.sex === "female") {
        femEl.hidden = false;
        femEl.textContent = "Female Patient Mode: Place V4–V6 on the chest wall in the inframammary crease (under left breast), never over breast tissue.";
      } else {
        femEl.hidden = true;
      }
    }
    if (cautEl) cautEl.hidden = true;
    hud.hidden = true;
  }
}

function isLightHex(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return (r * 0.299 + g * 0.587 + b * 0.114) > 155;
}

function syncUI() {
  for (const k of LAYER_CHECKS) {
    const el = $("L_" + k);
    if (el) el.checked = !!S[k];
  }

  for (const k of SLIDER_KEYS) {
    const el = $(k);
    if (!el) continue;
    el.value = S[k];
    syncSliderCSS(el);
    const formatted = formatSliderValue(k, S[k]);
    el.setAttribute("aria-valuetext", formatted);
    const out = $(k + "v");
    if (out) out.textContent = formatted;
  }

  // Segmented buttons
  for (const b of document.querySelectorAll("[data-style]")) b.setAttribute("aria-pressed", String(b.dataset.style === S.style));
  for (const b of document.querySelectorAll("[data-ecgmode]")) b.setAttribute("aria-pressed", String(b.dataset.ecgmode === S.ecgMode));
  for (const b of document.querySelectorAll("[data-sex]")) b.setAttribute("aria-pressed", String(b.dataset.sex === S.sex));
  for (const b of document.querySelectorAll("[data-std]")) b.setAttribute("aria-pressed", String(b.dataset.std === S.colorStd));
  for (const b of document.querySelectorAll("[data-posture]")) b.setAttribute("aria-pressed", String(b.dataset.posture === S.posture));
  for (const b of document.querySelectorAll("[data-cam]")) b.setAttribute("aria-pressed", String(b.dataset.cam === S.camera));
  for (const b of document.querySelectorAll("[data-marker]")) b.setAttribute("aria-pressed", String(b.dataset.marker === S.markerMode));

  // Optical Skin Marker subpanels
  if ($("markerDotPanel")) $("markerDotPanel").hidden = S.markerMode !== "dot";
  if ($("markerTagPanel")) $("markerTagPanel").hidden = S.markerMode !== "fiducial";
  if ($("markerSheetRow")) $("markerSheetRow").hidden = S.markerMode === "none";
  if ($("dotAnchorRole")) $("dotAnchorRole").value = S.dotAnchorRole || "sn";
  if ($("dotSizeMm")) $("dotSizeMm").value = String(S.dotSizeMm || 10);
  if ($("dotSpacingCm")) $("dotSpacingCm").value = String(S.dotSpacingCm || 0);
  if ($("tag0Anchor")) $("tag0Anchor").value = S.tag0Anchor || "louis";
  if ($("tagSizeMm")) $("tagSizeMm").value = String(S.tagSizeMm || 30);

  const proto = getProtocolSpec(S.ecgMode);
  $("leadCountBadge").textContent = proto.badge;
  const effFacing = (mode === "live" && actualCameraFacing) ? actualCameraFacing : S.camera;
  $("camLabel").textContent = effFacing === "user" ? "Front (Mirror)" : "Rear (Patient)";
  $("bpmDisplay").textContent = String(Math.round(S.bpm));
  $("reveal").value = S.reveal;
  $("showdata").checked = S.showdata;
  $("cutRow").hidden = S.reveal === "whole";
  $("cutLabel").textContent = S.reveal === "lens" ? "Lens diameter" : "Cut position";
  $("ecgStripCard").hidden = mode === "idle" || !S.ecgStrip;
  $("btnSwitchCam").hidden = mode !== "live" || !activeStream;
  $("btnResetOrbit").hidden = mode !== "demo";

  const smoothSlider = $("smooth");
  if (smoothSlider) smoothSlider.disabled = !S.stabilize;
  const zoomSlider = $("zoomLock");
  if (zoomSlider) zoomSlider.disabled = !S.stabilize || !S.poiLock;
  if (!S.stabilize) applyStageAntiShake(false);

  photoPoseDirty = true;
  updateStageMirrorAttr();
  updateCaptureAndStabilityUI();
  renderLeadPills();
  syncLeadGuide();
  applyStyle();
  updateEcg3DAppearance();
}

function bindEvents() {
  for (const k of LAYER_CHECKS) {
    const el = $("L_" + k);
    if (!el) continue;
    el.addEventListener("change", async () => {
      S[k] = el.checked;
      if (k === "stabilize" || k === "poiLock") {
        stabilizer.reset();
        if (!S.stabilize) applyStageAntiShake(false);
      }
      if (k === "gyro") {
        if (S.gyro) {
          await sensorStabilizer.enable();
        } else {
          sensorStabilizer.disable();
        }
      }
      if (k === "autoCapture") {
        autoCaptureReadySince = 0;
        autoCaptureFired = false;
      }
      saveSettings();
      syncUI();
    });
  }

  for (const k of SLIDER_KEYS) {
    const el = $(k);
    if (!el) continue;
    el.addEventListener("input", () => {
      S[k] = parseFloat(el.value);
      if (k === "smooth") stabilizer.initFilters(S.smooth);
      saveSettings();
      syncUI();
    });
  }

  for (const b of document.querySelectorAll("[data-style]")) {
    b.addEventListener("click", () => { S.style = b.dataset.style; saveSettings(); syncUI(); });
  }

  for (const b of document.querySelectorAll("[data-ecgmode]")) {
    b.addEventListener("click", () => { S.ecgMode = b.dataset.ecgmode; saveSettings(); syncUI(); });
  }

  for (const b of document.querySelectorAll("[data-sex]")) {
    b.addEventListener("click", () => { S.sex = b.dataset.sex; saveSettings(); syncUI(); });
  }

  for (const b of document.querySelectorAll("[data-std]")) {
    b.addEventListener("click", () => { S.colorStd = b.dataset.std; saveSettings(); syncUI(); });
  }

  for (const b of document.querySelectorAll("[data-posture]")) {
    b.addEventListener("click", () => {
      S.posture = b.dataset.posture;
      if (mode === "demo") applyDemoPosturePreset();
      saveSettings();
      syncUI();
    });
  }

  for (const b of document.querySelectorAll("[data-cam]")) {
    b.addEventListener("click", () => {
      const next = b.dataset.cam;
      if (S.camera === next) return;
      S.camera = next;
      saveSettings();
      syncUI();
      if (mode === "live") startLiveCamera();
    });
  }

  for (const b of document.querySelectorAll("[data-marker]")) {
    b.addEventListener("click", () => {
      const next = b.dataset.marker;
      if (S.markerMode === next) return;
      S.markerMode = next;
      pickingDotSlot = null;
      resetMarkerState();
      saveSettings();
      syncUI();
      if (next === "fiducial") {
        setStatus(`AprilTag (3D) mode active (${S.tagSizeMm} mm) — stick Tag #0 flat on the sternum or print the 1:1 sticker sheet.`, "ok");
      } else if (next === "dot") {
        setStatus("Dot / Bullseye mode active — auto-locks white-ring bullseyes or click 'Tap Dot 1' to lock a matte black dot.", "ok");
      }
    });
  }

  if ($("dotAnchorRole")) {
    $("dotAnchorRole").addEventListener("change", e => {
      S.dotAnchorRole = e.target.value;
      saveSettings();
      syncUI();
    });
  }

  if ($("dotSizeMm")) {
    $("dotSizeMm").addEventListener("input", e => {
      const v = parseFloat(e.target.value);
      if (v >= 5 && v <= 40) { S.dotSizeMm = v; saveSettings(); photoPoseDirty = true; }
    });
  }

  if ($("dotSpacingCm")) {
    $("dotSpacingCm").addEventListener("input", e => {
      const v = parseFloat(e.target.value);
      if (v >= 0 && v <= 30) { S.dotSpacingCm = v; saveSettings(); photoPoseDirty = true; }
    });
  }

  if ($("tag0Anchor")) {
    $("tag0Anchor").addEventListener("change", e => {
      S.tag0Anchor = e.target.value;
      saveSettings();
      syncUI();
    });
  }

  if ($("tagSizeMm")) {
    $("tagSizeMm").addEventListener("change", e => {
      S.tagSizeMm = parseFloat(e.target.value) || 30;
      saveSettings();
      syncUI();
    });
  }

  if ($("btnTapDot1")) {
    $("btnTapDot1").addEventListener("click", () => {
      if (mode !== "live" && mode !== "photo") {
        setStatus("Start Patient Camera or scan a chest photo before tapping Dot 1.", "warn");
        return;
      }
      S.markerMode = "dot";
      pickingPoi = false;
      pickingDotSlot = pickingDotSlot === "primary" ? null : "primary";
      saveSettings();
      syncUI();
      if (pickingDotSlot) setStatus("Tap directly on black dot / bullseye sticker #1 on the chest.", "ok");
    });
  }

  if ($("btnTapDot2")) {
    $("btnTapDot2").addEventListener("click", () => {
      if (mode !== "live" && mode !== "photo") {
        setStatus("Start Patient Camera or scan a chest photo before tapping Dot 2.", "warn");
        return;
      }
      S.markerMode = "dot";
      pickingPoi = false;
      pickingDotSlot = pickingDotSlot === "secondary" ? null : "secondary";
      saveSettings();
      syncUI();
      if (pickingDotSlot) setStatus("Tap directly on black dot / bullseye sticker #2 (Xiphoid / lower sternum).", "ok");
    });
  }

  if ($("btnClearDots")) {
    $("btnClearDots").addEventListener("click", () => {
      pickingDotSlot = null;
      dotTracker.reset();
      markerState.dots = { primary: null, secondary: null };
      markerState.opticalPoi = null;
      markerState.pxPerCm = 0;
      markerState.scaleLabel = "";
      photoPoseDirty = true;
      syncUI();
      setStatus("Cleared locked skin dots.", "ok");
    });
  }

  if ($("btnPrintStickers")) {
    $("btnPrintStickers").addEventListener("click", () => {
      printStickerSheet();
      setStatus("Opened 1:1 true-scale sticker sheet — print at 100% Actual Size and verify the 10 cm bar.", "ok");
    });
  }

  if ($("btnDownloadStickers")) {
    $("btnDownloadStickers").addEventListener("click", () => {
      downloadStickerSheetSvg();
      setStatus("Downloaded cardio-xray-1to1-skin-stickers.svg (true millimeter scale for A4 / US Letter).", "ok");
    });
  }

  $("btnSwitchCam").addEventListener("click", () => {
    S.camera = S.camera === "user" ? "environment" : "user";
    saveSettings();
    syncUI();
    if (mode === "live") startLiveCamera();
  });

  $("btnFreeze").addEventListener("click", () => toggleFreeze());
  $("btnCaptureGuide").addEventListener("click", () => openCaptureGuide());
  $("btnCaptureRail").addEventListener("click", () => openCaptureGuide());

  if ($("btnPickPoi")) {
    $("btnPickPoi").addEventListener("click", () => {
      if (mode !== "live") {
        setStatus("Start Patient Camera or Video Scan to tap a custom Point of Interest on the chest.", "warn");
        return;
      }
      S.stabilize = true;
      S.poiLock = true;
      pickingPoi = !pickingPoi;
      saveSettings();
      syncUI();
      if (pickingPoi) {
        setStatus("Tap directly on the patient's chest (e.g., sternum or heart area) to lock the stabilization tracker.", "ok");
      }
    });
  }

  if ($("btnResetPoi")) {
    $("btnResetPoi").addEventListener("click", () => {
      stabilizer.clearCustomPoi();
      pickingPoi = false;
      syncUI();
      setStatus("POI tracker reset to automatic chest center.", "ok");
    });
  }

  if ($("btnSnapPendingAngle")) {
    $("btnSnapPendingAngle").addEventListener("click", () => {
      const target = pendingAngleKey || "front";
      pendingAngleKey = null;
      openCaptureGuide(target);
    });
  }

  if ($("btnCancelPendingAngle")) {
    $("btnCancelPendingAngle").addEventListener("click", () => {
      pendingAngleKey = null;
      updateCaptureAndStabilityUI();
      if (guideCapture && guideCapture.getCapturedAngleKeys().length > 0) {
        guideCapture.openExisting();
      }
    });
  }

  const btnAuto = $("btnAutoCapture");
  if (btnAuto) {
    btnAuto.addEventListener("click", () => {
      S.autoCapture = !S.autoCapture;
      autoCaptureReadySince = 0;
      autoCaptureFired = false;
      saveSettings();
      syncUI();
    });
  }

  const btnVerify = $("btnVerifyMode");
  if (btnVerify) {
    btnVerify.addEventListener("click", () => {
      S.verifyOnly = !S.verifyOnly;
      saveSettings();
      syncUI();
    });
  }

  const btnSpeak = $("btnSpeakLeadRail");
  if (btnSpeak) {
    btnSpeak.addEventListener("click", () => {
      const visible = getVisibleLeads();
      const active = visible.find(l => l.id === S.activeLead) || visible[0];
      if (!active) return;
      if (!S.activeLead) {
        S.activeLead = active.id;
        saveSettings();
        syncUI();
      }
      const g = getClinicalLeadGuidance(active, { sex: S.sex, colorStd: S.colorStd });
      if (g) speakText(g.voiceText);
    });
  }

  const fsBtn = $("btnFullscreen");
  if (fsBtn) {
    if (!document.fullscreenEnabled && !stage.requestFullscreen) {
      fsBtn.hidden = true;
    } else {
      fsBtn.addEventListener("click", async () => {
        try {
          if (document.fullscreenElement) await document.exitFullscreen();
          else await stage.requestFullscreen();
        } catch { /* ignore blocked fullscreen */ }
      });
      document.addEventListener("fullscreenchange", () => {
        fsBtn.textContent = document.fullscreenElement ? "Exit Full" : "Fullscreen";
        resize();
      });
    }
  }

  $("btnResetOrbit").addEventListener("click", () => {
    applyDemoPosturePreset();
    orbit.autoSway = true;
  });

  $("btnStop").addEventListener("click", stopSession);

  $("btnPrevLead").addEventListener("click", () => stepLead(-1));
  $("btnNextLead").addEventListener("click", () => stepLead(1));
  $("btnAllLeads").addEventListener("click", () => { S.activeLead = null; saveSettings(); syncUI(); });

  for (const b of document.querySelectorAll("[data-preset]")) {
    b.addEventListener("click", () => {
      const p = b.dataset.preset;
      S.verifyOnly = false;
      if (p === "bedside") {
        S.heart = true; S.lungs = false; S.ribcage = true; S.spine = false; S.outline = true; S.ecg = true; S.ecgLabels = true;
      } else if (p === "cardio") {
        S.heart = true; S.lungs = true; S.ribcage = true; S.spine = false; S.outline = true; S.ecg = true; S.ecgLabels = true;
      } else if (p === "lungs") {
        S.heart = false; S.lungs = true; S.ribcage = true; S.spine = false; S.outline = true; S.ecg = false;
      } else if (p === "all") {
        S.heart = true; S.lungs = true; S.ribcage = true; S.spine = true; S.outline = true; S.ecg = true; S.ecgLabels = true;
      }
      saveSettings();
      syncUI();
    });
  }

  $("reveal").addEventListener("change", e => {
    S.reveal = e.target.value;
    S.cut = 0.5;
    if (S.reveal === "lens" && mode === "live" && !handTracker && !handLoading) {
      loadHandTracker();
    }
    saveSettings();
    syncUI();
  });

  $("showdata").addEventListener("change", e => {
    S.showdata = e.target.checked;
    saveSettings();
    syncUI();
  });

  $("btnFitReset").addEventListener("click", () => {
    S.fs = S.fw = S.fh = S.fd = 1;
    S.fx = S.fy = S.fz = S.froll = 0;
    saveSettings();
    syncUI();
  });

  $("btnStartCamera").addEventListener("click", () => startLiveCamera());
  $("btnStartDemo").addEventListener("click", () => startDemoMode());
  $("btnScanMedia").addEventListener("click", () => $("mediaFileInput").click());
  $("mediaFileInput").addEventListener("change", e => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (file) startMediaScan(file);
  });

  const stagePointerPos = e => {
    const r = (stageViewport || stage).getBoundingClientRect();
    return {
      x: (e.clientX - r.left) * (W / Math.max(1, r.width)),
      y: (e.clientY - r.top) * (H / Math.max(1, r.height)),
    };
  };

  // Pointer orbit (in Demo) + lens tracking + custom POI tap + click-to-select ECG electrodes
  stage.addEventListener("pointerdown", e => {
    if (e.target.closest("button") || e.target.closest("#intro")) return;
    orbit.dragging = true;
    orbit.moved = false;
    orbit.startX = e.clientX;
    orbit.startY = e.clientY;
    orbit.startYaw = orbit.yaw;
    orbit.startPitch = orbit.pitch;
    try { stage.setPointerCapture(e.pointerId); } catch { /* ignore synthetic/unsupported pointer capture */ }
  });

  stage.addEventListener("pointermove", e => {
    pointer = stagePointerPos(e);
    if (!orbit.dragging || mode !== "demo") return;
    const dx = e.clientX - orbit.startX;
    const dy = e.clientY - orbit.startY;
    if (Math.hypot(dx, dy) > 4) {
      orbit.moved = true;
      orbit.autoSway = false;
    }
    orbit.yaw = orbit.startYaw + dx * 0.009;
    orbit.pitch = Math.max(-1.25, Math.min(1.25, orbit.startPitch + dy * 0.008));
  });

  stage.addEventListener("pointerup", e => {
    if (orbit.dragging && !orbit.moved && mode !== "idle") {
      const pt = stagePointerPos(e);

      // If user clicked "Tap Dot 1" or "Tap Dot 2", lock optical dot tracker onto tapped skin sticker
      if (pickingDotSlot && (mode === "live" || mode === "photo")) {
        const rawNormX = isMirrored() ? (1 - pt.x / Math.max(1, W)) : (pt.x / Math.max(1, W));
        const rawNormY = pt.y / Math.max(1, H);
        if (!lastMarkerFrame.gray) {
          if (mode === "photo" && photoStage && photoStage.naturalWidth > 0) {
            extractStageGrayFrame(photoStage, photoStage.naturalWidth, photoStage.naturalHeight);
          } else if (mode === "live" && video && video.videoWidth > 0) {
            extractStageGrayFrame(video, video.videoWidth, video.videoHeight);
          }
        }
        const locked = lastMarkerFrame.gray
          ? dotTracker.lockAtNormalizedPoint(pickingDotSlot, lastMarkerFrame.gray, lastMarkerFrame.w, lastMarkerFrame.h, rawNormX, rawNormY, performance.now())
          : null;
        if (locked) {
          const slotLabel = pickingDotSlot === "primary" ? "Dot 1" : "Dot 2";
          pickingDotSlot = null;
          markerState.dots = { primary: dotTracker.slots.primary, secondary: dotTracker.slots.secondary };
          markerState.opticalPoi = dotTracker.slots.primary ? { x: dotTracker.slots.primary.x, y: dotTracker.slots.primary.y } : null;
          const sc = computeDotScalePxPerCm({
            primary: markerState.dots.primary,
            secondary: markerState.dots.secondary,
            stageW: W,
            stageH: H,
            dotSizeMm: S.dotSizeMm,
            dotSpacingCm: S.dotSpacingCm,
          });
          markerState.pxPerCm = sc.pxPerCm;
          markerState.scaleLabel = sc.sourceLabel;
          photoPoseDirty = true;
          syncUI();
          setStatus(
            `${slotLabel} locked (${locked.isBullseye ? "Bullseye" : "Black Dot"}${sc.pxPerCm > 0 ? ` · ${sc.pxPerCm.toFixed(1)} px/cm` : ""}).`,
            "ok"
          );
        } else {
          setStatus("No dark dot sticker found right there — tap directly on the center of the matte black dot.", "warn");
        }
        orbit.dragging = false;
        return;
      }

      // If user clicked "Tap Chest to Lock POI", anchor POI tracker to this exact chest coordinate
      if (pickingPoi && mode === "live" && lastPoseLms) {
        const rawNormX = isMirrored() ? (1 - pt.x / Math.max(1, W)) : (pt.x / Math.max(1, W));
        const rawNormY = pt.y / Math.max(1, H);
        if (stabilizer.setCustomPoiFromStage(rawNormX, rawNormY, lastPoseLms)) {
          pickingPoi = false;
          syncUI();
          setStatus("Custom Point of Interest locked — zooming & countering movement around this point.", "ok");
        }
        orbit.dragging = false;
        return;
      }

      // Check click on a 2D ECG badge
      let hit = null, bestD = 26;
      for (const p of projectedLeads) {
        const d = Math.hypot(pt.x - p.x, pt.y - p.y);
        if (d < bestD) { bestD = d; hit = p.id; }
      }
      if (hit) {
        S.activeLead = S.activeLead === hit ? null : hit;
        saveSettings();
        syncUI();
      }
    }
    orbit.dragging = false;
  });

  stage.addEventListener("pointerleave", () => { pointer = null; });

  stage.addEventListener("wheel", e => {
    if (mode !== "demo") return;
    e.preventDefault();
    orbit.dist = Math.max(44, Math.min(135, orbit.dist + e.deltaY * 0.06));
  }, { passive: false });

  stage.addEventListener("dblclick", e => {
    if (mode !== "demo" || e.target.closest("button")) return;
    applyDemoPosturePreset();
    orbit.autoSway = true;
  });
}

function stepLead(dir) {
  const list = getVisibleLeads();
  if (!list.length) return;
  const idx = list.findIndex(l => l.id === S.activeLead);
  if (idx === -1) {
    S.activeLead = dir > 0 ? list[0].id : list[list.length - 1].id;
  } else {
    S.activeLead = list[(idx + dir + list.length) % list.length].id;
  }
  saveSettings();
  syncUI();
}

function applyDemoPosturePreset() {
  if (S.posture === "supine") {
    // Bedside overhead ECG view looking slightly obliquely down at a supine chest
    orbit.yaw = 0.08;
    orbit.pitch = 0.36;
    orbit.dist = 82;
  } else {
    orbit.yaw = 0.16;
    orbit.pitch = -0.04;
    orbit.dist = 78;
  }
}

// ------------------------------ 3D Engine & Anatomy Mesh Loading ------------------------------
let assetsPromise = null;

async function loadThreeModule() {
  try {
    return await import(THREE_LOCAL_URL);
  } catch (localErr) {
    try {
      return await import(THREE_CDN_URL);
    } catch {
      throw new Error("Could not load Three.js engine (local and CDN failed): " + (localErr?.message || localErr));
    }
  }
}

async function ensureEngineReady() {
  if (renderer && META) return;
  if (!assetsPromise) {
    assetsPromise = (async () => {
      try {
        const [threeMod, metaResp, binResp] = await Promise.all([
          loadThreeModule(),
          fetch("./assets/thorax_meta.json"),
          fetch("./assets/thorax_meshes.bin"),
        ]);
        if (!metaResp.ok || !binResp.ok) {
          throw new Error(`Could not load thoracic 3D anatomy assets (HTTP ${metaResp.status}/${binResp.status}).`);
        }
        THREE = threeMod;
        META = await metaResp.json();
        const binBuf = await binResp.arrayBuffer();
        initMath();
        buildScene(binBuf);
        syncUI();
      } catch (err) {
        // Clear cached promise so subsequent retries succeed instead of re-throwing stale errors
        assetsPromise = null;
        if (location.protocol === "file:") {
          throw new Error("Browser blocked local file fetches over file://. Serve this folder over HTTP (e.g. python3 -m http.server 8181).");
        }
        throw err;
      }
    })();
  }
  await assetsPromise;
}

function initMath() {
  tmpM = new THREE.Matrix4();
  tmpP = new THREE.Vector3();
  tmpQ = new THREE.Quaternion();
  tmpS = new THREE.Vector3();
  tmpV = new THREE.Vector3();
  tmpN = new THREE.Vector3();
  fitM = new THREE.Matrix4();
  corrM = new THREE.Matrix4();
  clipState = { on: 0, x: 1, y: 0, w: 0 };
  torso.pos = new THREE.Vector3(0, 0, -78);
  torso.quat = new THREE.Quaternion();
}

function makeAnatomyMat(xrayHex, solidHex, opts = {}) {
  const { fixedMode, organType = 0, pivot = [0, 0, 0], fade = 0 } = opts;
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(xrayHex) },
      uSolidColor: { value: new THREE.Color(solidHex) },
      uOpacity: { value: 1 },
      uGain: { value: 1 },
      uMode: { value: fixedMode ?? 0 },
      uClipOn: { value: 0 },
      uClip: { value: new THREE.Vector4(1, 0, 0, 0) },
      uFade: { value: fade },
      uFeather: { value: 0 },
      uCutSoft: { value: 0 },
      uOrganType: { value: organType },
      uPivot: { value: new THREE.Vector3().fromArray(pivot) },
      uAtrial: { value: 0 },
      uVent: { value: 0 },
      uPulse: { value: 0 },
      uBreath: { value: 0 },
    },
    vertexShader: THORAX_VERT,
    fragmentShader: THORAX_FRAG,
    side: THREE.DoubleSide,
    transparent: true,
    depthTest: fixedMode === 1,
    depthWrite: fixedMode === 1,
    blending: fixedMode === 2 ? THREE.NormalBlending : THREE.AdditiveBlending,
  });
}

function decodeMeshes(binBuf) {
  const out = {};
  for (const m of META.meshes) {
    const q = new Uint16Array(binBuf, m.offV, m.nv * 3);
    const pos = new Float32Array(m.nv * 3);
    for (let i = 0; i < q.length; i++) {
      pos[i] = m.min[i % 3] + (q[i] / 65535) * m.size[i % 3];
    }
    const idx = new Uint16Array(binBuf, m.offI, m.ni).slice();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    out[m.name] = geo;
  }
  return out;
}

function createWebGLRenderer(canvas) {
  try {
    return new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: true, powerPreference: "high-performance" });
  } catch {
    try {
      return new THREE.WebGLRenderer({ canvas, alpha: true, antialias: false, preserveDrawingBuffer: true, failIfMajorPerformanceCaveat: false });
    } catch (err) {
      throw new Error("WebGL is unavailable in this browser context (" + (err?.message || "context creation failed") + ").");
    }
  }
}

function buildScene(binBuf) {
  const glCanvas = $("gl");
  renderer = createWebGLRenderer(glCanvas);
  glCanvas.addEventListener("webglcontextlost", e => {
    e.preventDefault();
    setStatus("WebGL graphics context interrupted — waiting to recover…", "warn");
  });
  glCanvas.addEventListener("webglcontextrestored", () => {
    if (mode !== "idle") setStatus("WebGL graphics context restored.", "ok");
  });
  renderer.setClearColor(0x000000, 0);
  scene = new THREE.Scene();

  // Subtle ambient + directional light for 3D ECG electrode pads
  scene.add(new THREE.AmbientLight(0xd8e8ff, 0.9));
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.15);
  dirLight.position.set(25, 35, 60);
  scene.add(dirLight);

  cam = new THREE.PerspectiveCamera(56, W / H, 2, 1200);
  const geos = decodeMeshes(binBuf);

  torsoGroup = new THREE.Group();
  torsoGroup.matrixAutoUpdate = false;
  torsoGroup.visible = false;
  scene.add(torsoGroup);

  const addOrgan = (name, geo, layer, xray, solid, order, opts = {}) => {
    const mat = makeAnatomyMat(xray, solid, opts);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    torsoGroup.add(mesh);
    meshes[name] = { mesh, layer, fixedMode: opts.fixedMode };
    return mesh;
  };

  addOrgan("veil", geos.torso_skin, "veil", 0x050912, 0x050912, -10, { fixedMode: 2, fade: 1 });
  addOrgan("outline", geos.torso_skin, "outline", 0x56c3ff, 0x56c3ff, 1, { fixedMode: 0, fade: 1 });
  addOrgan("spine", geos.spine, "spine", 0x89acd4, 0xd9d2c0, 2, { organType: 0 });
  addOrgan("ribcage", geos.ribcage, "ribcage", 0xc6e5ff, 0xebe3cf, 3, { organType: 1, pivot: META.pivots.ribSpine });
  addOrgan("lung_l", geos.lung_l, "lungs", 0x52e0c0, 0xd8969e, 4, { organType: 2, pivot: META.pivots.lungL });
  addOrgan("lung_r", geos.lung_r, "lungs", 0x52e0c0, 0xd8969e, 4, { organType: 2, pivot: META.pivots.lungR });
  addOrgan("airways", geos.airways, "lungs", 0x8ef2dc, 0xd9e4eb, 4, { organType: 0 });
  addOrgan("heart_vessels", geos.heart_vessels, "heart", 0xff7082, 0xc73b4b, 5, { organType: 5, pivot: META.pivots.heartVessels });
  addOrgan("heart_atria", geos.heart_atria, "heart", 0xff4968, 0xb82b3b, 6, { organType: 3, pivot: META.pivots.heartAtria });
  addOrgan("heart_ventricles", geos.heart_ventricles, "heart", 0xff3658, 0xa82032, 6, { organType: 4, pivot: META.pivots.heartVentricles });

  // Build 3D chest-mounted ECG electrodes
  ecgGroup = new THREE.Group();
  torsoGroup.add(ecgGroup);

  const padGeo = new THREE.CylinderGeometry(1.15, 1.25, 0.32, 24);
  const ringGeo = new THREE.TorusGeometry(0.95, 0.16, 12, 28);
  ringGeo.rotateX(Math.PI / 2);
  const studGeo = new THREE.CylinderGeometry(0.32, 0.36, 0.45, 16);
  const haloGeo = new THREE.RingGeometry(1.45, 1.85, 32);
  haloGeo.rotateX(-Math.PI / 2);

  const upVec = new THREE.Vector3(0, 1, 0);
  ecgObjects = META.ecgLeads.map(lead => {
    const holder = new THREE.Group();
    const basePos = new THREE.Vector3().fromArray(lead.pos);
    const norm = new THREE.Vector3().fromArray(lead.norm).normalize();
    holder.position.copy(basePos);
    holder.quaternion.setFromUnitVectors(upVec, norm);

    const padMat = new THREE.MeshStandardMaterial({
      color: 0x0d1522, roughness: 0.45, metalness: 0.15, transparent: true, opacity: 0.94,
    });
    const ringMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(lead.ahaColor), transparent: true, opacity: 0.96,
    });
    const studMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0, roughness: 0.25, metalness: 0.85, transparent: true, opacity: 0.95,
    });
    const haloMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(lead.ahaColor), side: THREE.DoubleSide, transparent: true, opacity: 0.0,
      depthWrite: false,
    });

    const pad = new THREE.Mesh(padGeo, padMat);
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.y = 0.15;
    const stud = new THREE.Mesh(studGeo, studMat);
    stud.position.y = 0.18;
    const halo = new THREE.Mesh(haloGeo, haloMat);
    halo.position.y = 0.22;

    pad.renderOrder = 10;
    ring.renderOrder = 11;
    stud.renderOrder = 12;
    halo.renderOrder = 13;

    holder.add(pad, ring, stud, halo);
    ecgGroup.add(holder);

    return { lead, holder, basePos, norm, padMat, ringMat, studMat, halo, haloMat };
  });

  ecgRenderer = new EcgStripRenderer($("ecgCanvas"));
  applyStyle();
  updateEcg3DAppearance();
  resize();
}

function applyStyle() {
  if (!renderer) return;
  const solid = S.style === "solid";
  for (const k in meshes) {
    const info = meshes[k];
    if (info.fixedMode !== undefined) continue;
    const m = info.mesh.material;
    m.uniforms.uMode.value = solid ? 1 : 0;
    m.blending = solid ? THREE.NormalBlending : THREE.AdditiveBlending;
    m.depthTest = solid;
    m.depthWrite = solid;
    m.needsUpdate = true;
  }
}

function updateEcg3DAppearance() {
  if (!THREE || !ecgObjects.length) return;
  for (const obj of ecgObjects) {
    const col = new THREE.Color(getLeadColor(obj.lead));
    obj.ringMat.color.copy(col);
    obj.haloMat.color.copy(col);
  }
}

function resize() {
  const r = stage.getBoundingClientRect();
  W = Math.max(2, Math.round(r.width));
  H = Math.max(2, Math.round(r.height));
  photoPoseDirty = true;
  if (renderer) {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(W, H, false);
    cam.aspect = W / H;
    cam.updateProjectionMatrix();
    baseProj = cam.projectionMatrix.clone();
  }
  const hud = $("hud");
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  hud.width = Math.round(W * dpr);
  hud.height = Math.round(H * dpr);
  hud.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
}
new ResizeObserver(resize).observe(stage);

// ------------------------------ Layer Uniforms & Clipping ------------------------------
const XRAY_GAIN = {
  outline: 0.42,
  spine: 0.34,
  ribcage: 0.72,
  lung_l: 0.50,
  lung_r: 0.50,
  airways: 0.65,
  heart_vessels: 0.72,
  heart_atria: 0.92,
  heart_ventricles: 1.0,
};

function applyFrameUniforms(phys, breath, nowSec) {
  const reveal = S.reveal;
  let clipOn = 0, cx = 1, cy = 0, cz = 0, cw = 0;
  if (reveal === "left")   { clipOn = 1; cx = 1;  cy = 0; cw = (S.cut - 0.5) * 36; }
  if (reveal === "right")  { clipOn = 1; cx = -1; cy = 0; cw = (S.cut - 0.5) * 36; }
  if (reveal === "top")    { clipOn = 1; cx = 0;  cy = 1; cw = -22 + (1 - S.cut) * 42; }
  if (reveal === "bottom") { clipOn = 1; cx = 0;  cy = -1; cw = -(-22 + S.cut * 42); }
  clipState.on = clipOn; clipState.x = cx; clipState.y = cy; clipState.w = cw;

  const activeHeavy = (S.heart ? 1 : 0) + (S.lungs ? 1 : 0) + (S.ribcage ? 1 : 0) + (S.spine ? 0.4 : 0);
  const share = 1 / (0.48 + 0.48 * Math.max(1, activeHeavy));
  const hideOrgans = Boolean(S.verifyOnly && (mode === "live" || mode === "photo"));

  for (const k in meshes) {
    const { mesh, layer } = meshes[k];
    const u = mesh.material.uniforms;
    mesh.visible = hideOrgans ? false : (layer === "veil" ? (mode === "live" || mode === "photo") : !!S[layer]);
    u.uGain.value = (S.style === "solid" && layer !== "outline")
      ? Math.min(1.3, 0.62 + 0.42 * S.bright)
      : S.bright * (XRAY_GAIN[k] || 1) * (layer === "outline" ? 1 : share);
    u.uOpacity.value = layer === "veil" ? (1 - S.real) : 1;
    u.uClipOn.value = clipOn;
    u.uClip.value.set(cx, cy, cz, cw);
    u.uFeather.value = S.feather * 0.72;
    u.uCutSoft.value = S.feather * 7.0;
    u.uAtrial.value = phys.atrial;
    u.uVent.value = phys.vent;
    u.uPulse.value = phys.pulse;
    u.uBreath.value = breath;
  }

  // Update 3D ECG pads (visibility, breathing chest wall lift, active target halo)
  const allowedIds = new Set(getProtocolSpec(S.ecgMode).order);
  ecgGroup.visible = S.ecg && torsoGroup.visible && !hideOrgans;
  for (const obj of ecgObjects) {
    const inSet = allowedIds.has(obj.lead.id);
    const clipped = clipOn && (cx * obj.basePos.x + cy * obj.basePos.y < cw);
    obj.holder.visible = inSet && !clipped;
    if (!obj.holder.visible) continue;

    // Ride chest wall slightly during inspiration for thoracic pads
    const chestFactor = obj.basePos.y > -12 ? 1 : 0.25;
    obj.holder.position.copy(obj.basePos).addScaledVector(obj.norm, breath * 0.42 * chestFactor);

    if (!ecgGroup.visible) continue;
    const pulseWave = 0.5 + 0.5 * Math.sin(nowSec * 5.2);
    const isActive = S.activeLead === obj.lead.id;
    const dimmed = S.activeLead !== null && !isActive;
    const op = dimmed ? 0.28 : 0.96;
    obj.padMat.opacity = op;
    obj.ringMat.opacity = op;
    obj.studMat.opacity = op;

    const s = isActive ? (1.22 + 0.14 * pulseWave) : 1.0;
    obj.holder.scale.setScalar(s);
    obj.haloMat.opacity = isActive ? (0.35 + 0.55 * (1 - pulseWave)) : 0;
    const hs = 1.0 + 0.55 * pulseWave;
    obj.halo.scale.set(hs, hs, hs);
  }
}

// ------------------------------ Pose Tracking Solver (Front, 45° Oblique & 90° Side + Supine) ------------------------------
function updateTorsoFromPose(lms, worldLms, opts = {}) {
  const shL = lms[11], shR = lms[12], hpL = lms[23], hpR = lms[24];
  const shOk = shL && shR && (shL.visibility ?? 1) > 0.36 && (shR.visibility ?? 1) > 0.36;
  if (!shOk) {
    torso.found = false;
    return false;
  }

  const aspect = W / H;
  const toAsp = p => ({ x: (p.x - 0.5) * aspect, y: 0.5 - p.y });
  const pShL = toAsp(shL), pShR = toAsp(shR);
  const shMid = { x: (pShL.x + pShR.x) * 0.5, y: (pShL.y + pShR.y) * 0.5 };
  const shVecX = pShL.x - pShR.x;
  const shVecY = pShL.y - pShR.y;
  const shWidth = Math.hypot(shVecX, shVecY);

  // Check if hips are reliably inside the visible frame (essential for 90° side profile!)
  const hpOk = hpL && hpR &&
    (hpL.visibility ?? 0) > 0.45 && (hpR.visibility ?? 0) > 0.45 &&
    hpL.y > 0.04 && hpL.y < 0.99 && hpR.y > 0.04 && hpR.y < 0.99;
  torso.hipsVisible = hpOk;

  let hpMid = null;
  let measuredLen = 0;
  if (hpOk) {
    const pHpL = toAsp(hpL), pHpR = toAsp(hpR);
    hpMid = { x: (pHpL.x + pHpR.x) * 0.5, y: (pHpL.y + pHpR.y) * 0.5 };
    measuredLen = Math.hypot(shMid.x - hpMid.x, shMid.y - hpMid.y);
  }

  // Allow 90° side profile where shoulders overlap (shWidth small) as long as hips give clear torso length
  if (shWidth < 0.04 && !(hpOk && measuredLen > 0.12)) {
    torso.found = false;
    return false;
  }

  let uY;
  let torsoLen = shWidth * 1.34;
  if (hpOk && measuredLen > 0.08) {
    torsoLen = measuredLen;
    uY = { x: (shMid.x - hpMid.x) / measuredLen, y: (shMid.y - hpMid.y) / measuredLen };
  } else {
    const safeSw = Math.max(0.01, shWidth);
    const uX = { x: shVecX / safeSw, y: shVecY / safeSw };
    uY = { x: -uX.y, y: uX.x };
    if (lms[0] && (lms[0].visibility ?? 0) > 0.4) {
      const pNose = toAsp(lms[0]);
      if ((pNose.x - shMid.x) * uY.x + (pNose.y - shMid.y) * uY.y < 0) {
        uY = { x: -uY.x, y: -uY.y };
      }
    }
    hpMid = { x: shMid.x - uY.x * torsoLen, y: shMid.y - uY.y * torsoLen };
  }

  // Exact in-plane torso roll angle (supports upright standing, supine & 90° side profile!)
  const inPlaneRoll = Math.atan2(uY.y, uY.x) - Math.PI * 0.5;

  // Extract full-range 3D yaw (±87° for Front, 45° Oblique & 90° Left Side views) & pitch
  let yaw = 0, pitch = 0;
  if (worldLms && worldLms[11] && worldLms[12]) {
    const wShX = worldLms[11].x - worldLms[12].x;
    const wShZ = worldLms[11].z - worldLms[12].z;
    // In Three.js right-handed space, R_y(yaw) rotates +X (patient left) toward +Z (camera) when yaw < 0
    yaw = Math.atan2(wShZ, Math.max(0.015, wShX));
    yaw = Math.max(-1.52, Math.min(1.52, yaw));

    if (worldLms[23] && worldLms[24]) {
      const wTopY = (worldLms[11].y + worldLms[12].y) * 0.5;
      const wTopZ = (worldLms[11].z + worldLms[12].z) * 0.5;
      const wBotY = (worldLms[23].y + worldLms[24].y) * 0.5;
      const wBotZ = (worldLms[23].z + worldLms[24].z) * 0.5;
      pitch = Math.atan2(wBotZ - wTopZ, Math.max(0.1, wBotY - wTopY));
      pitch = Math.max(-0.55, Math.min(0.55, pitch));
    }
  }

  // In Supine (lying flat) mode, damp spurious gravity pitch drift while preserving intentional 45°/90° angle turns
  if (S.posture === "supine") {
    pitch *= 0.25;
    if (pendingAngleKey !== "oblique" && pendingAngleKey !== "side" && Math.abs(yaw) < 0.55) {
      yaw *= 0.65;
    }
  }

  const userRollRad = (S.froll * Math.PI) / 180;
  const euler = new THREE.Euler(pitch, yaw, inPlaneRoll + userRollRad, "ZXY");
  tmpQ.setFromEuler(euler);

  // Estimate depth (cm) using un-foreshortened scale: seamlessly blends to torso length in 45°/90° side views!
  const skelShWidth = Math.abs(META.anchors[11][0] - META.anchors[12][0]);
  const skelTorsoLen = Math.abs(META.anchors[11][1] - META.anchors[23][1]);
  const fovRad = (cam.fov * Math.PI) / 180;
  const halfTan = Math.tan(fovRad * 0.5);
  const cosYaw = Math.max(0.24, Math.abs(Math.cos(yaw)));

  const zFromSh = skelShWidth / Math.max(0.06, (shWidth / cosYaw) * halfTan * 2);
  const zFromLen = hpOk ? (skelTorsoLen / Math.max(0.08, torsoLen * halfTan * 2)) : zFromSh;
  const sideBlend = hpOk ? Math.min(1, Math.max(0, (Math.abs(yaw) - 0.35) / 0.55)) : 0;
  const zEst = -Math.max(42, Math.min(340, zFromSh * (1 - sideBlend) + zFromLen * sideBlend));

  // Rough 3D translation centered on torso midpoint
  const midX = (shMid.x * 0.72 + hpMid.x * 0.28);
  const midY = (shMid.y * 0.72 + hpMid.y * 0.28);
  tmpP.set(midX * (-zEst) * halfTan * 2, midY * (-zEst) * halfTan * 2, zEst);

  // Guard torso aspect auto-fit against horizontal shoulder foreshortening during 45°/90° turns
  const unforeshortenedSh = shWidth / Math.max(0.35, Math.abs(Math.cos(yaw)));
  const rawRatio = hpOk ? Math.max(0.82, Math.min(1.22, (torsoLen / Math.max(0.06, unforeshortenedSh)) / 1.34)) : 1.0;
  const ratioTarget = rawRatio * (1 - sideBlend) + 1.0 * sideBlend;

  const stabOn = S.stabilize && mode === "live" && !opts.instant;
  const k = Math.max(0.5, Math.min(1.6, S.smooth || 1.0));
  const posAlpha = opts.instant ? 1 : (stabOn ? 0.24 / k : 0.45);
  const quatAlpha = opts.instant ? 1 : (stabOn ? 0.22 / k : 0.45);
  const fitSAlpha = opts.instant ? 1 : (stabOn ? 0.22 / k : 0.45);
  const fitXYAlpha = opts.instant ? 1 : (stabOn ? 0.30 / k : 0.65);

  if (!torso.found) {
    torso.pos.copy(tmpP);
    torso.quat.copy(tmpQ);
    torso.autoScaleY = ratioTarget;
    torso.fitS = 1;
    torso.fitX = 0;
    torso.fitY = 0;
  } else {
    torso.pos.lerp(tmpP, posAlpha);
    torso.quat.slerp(tmpQ, quatAlpha);
    torso.autoScaleY += (ratioTarget - torso.autoScaleY) * (opts.instant ? 1 : (stabOn ? 0.08 : 0.15));
  }

  torso.found = true;
  torso.lms = lms;
  torso.rollDeg = ((inPlaneRoll + userRollRad) * 180) / Math.PI;
  torso.yawDeg = (yaw * 180) / Math.PI;
  torso.pitchDeg = (pitch * 180) / Math.PI;

  tmpS.set(1, torso.autoScaleY, 1);
  tmpM.compose(torso.pos, torso.quat, tmpS);

  // 2D screen-space affine pinning (locks 3D shoulders & hips cleanly onto live video landmarks across 0°–90°)
  const anchorPairs = [
    [META.anchors[11], [shL.x * 2 - 1, 1 - shL.y * 2]],
    [META.anchors[12], [shR.x * 2 - 1, 1 - shR.y * 2]],
  ];
  if (hpOk) {
    anchorPairs.push(
      [META.anchors[23], [hpL.x * 2 - 1, 1 - hpL.y * 2]],
      [META.anchors[24], [hpR.x * 2 - 1, 1 - hpR.y * 2]]
    );
  } else {
    // Synthetic mid-hip anchor in NDC so scale & vertical pinning stay rock-solid even close-up
    const ndcHpX = (hpMid.x / aspect) * 2;
    const ndcHpY = hpMid.y * 2;
    anchorPairs.push([[0, META.anchors[23][1], 0], [ndcHpX, ndcHpY]]);
  }

  const P = [], Q = [];
  let pmx = 0, pmy = 0, qmx = 0, qmy = 0;
  for (const [a3, q2] of anchorPairs) {
    tmpV.fromArray(a3).applyMatrix4(tmpM).applyMatrix4(baseProj);
    P.push([tmpV.x, tmpV.y]);
    Q.push(q2);
    pmx += tmpV.x; pmy += tmpV.y; qmx += q2[0]; qmy += q2[1];
  }
  const n = P.length;
  pmx /= n; pmy /= n; qmx /= n; qmy /= n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const ax = P[i][0] - pmx, ay = P[i][1] - pmy;
    num += ax * (Q[i][0] - qmx) + ay * (Q[i][1] - qmy);
    den += ax * ax + ay * ay;
  }
  const s = Math.max(0.62, Math.min(1.55, den > 1e-8 ? num / den : 1));
  torso.fitS += (s - torso.fitS) * fitSAlpha;
  torso.fitX += (qmx - torso.fitS * pmx - torso.fitX) * fitXYAlpha;
  torso.fitY += (qmy - torso.fitS * pmy - torso.fitY) * fitXYAlpha;

  corrM.set(torso.fitS, 0, 0, torso.fitX, 0, torso.fitS, 0, torso.fitY, 0, 0, 1, 0, 0, 0, 0, 1);
  cam.projectionMatrix.copy(baseProj).premultiply(corrM);
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();

  // Apply user calibration fit in local chest coordinates
  const flipX = isMirrored() ? -1 : 1;
  fitM.makeScale(S.fs * S.fw, S.fs * S.fh, S.fs * S.fd).setPosition(flipX * S.fx, S.fy, S.fz);
  torsoGroup.matrix.copy(tmpM).multiply(fitM);
  torsoGroup.matrixWorldNeedsUpdate = true;
  torsoGroup.visible = true;
  return true;
}

// ------------------------------ Optical Skin-Marker Pipeline (AprilTag 6-DoF + Dot / Bullseye) ------------------------------
function resetMarkerState() {
  dotTracker.reset();
  pickingDotSlot = null;
  lastMarkerFrame = { gray: null, w: 0, h: 0 };
  markerState = {
    tags: [],
    dots: { primary: null, secondary: null },
    opticalPoi: null,
    pxPerCm: 0,
    scaleLabel: "",
    trackingSource: "pose",
  };
}

/**
 * Draw current video or photo source using the exact CSS object-fit: cover crop
 * into a downscaled analysis buffer (max 560 px) whose normalized [0..1] coords match #stage 1:1.
 */
function extractStageGrayFrame(source, srcW, srcH) {
  if (!source || !srcW || !srcH || !W || !H) return null;
  const maxDim = 560;
  const scale = Math.min(1, maxDim / Math.max(W, H));
  const mw = Math.max(160, Math.round(W * scale));
  const mh = Math.max(120, Math.round(H * scale));
  if (markerCanvas.width !== mw || markerCanvas.height !== mh) {
    markerCanvas.width = mw;
    markerCanvas.height = mh;
  }

  const srcAr = srcW / srcH;
  const dstAr = mw / mh;
  let sx = 0, sy = 0, sw = srcW, sh = srcH;
  if (srcAr > dstAr) {
    sw = srcH * dstAr;
    sx = (srcW - sw) * 0.5;
  } else {
    sh = srcW / dstAr;
    sy = (srcH - sh) * 0.5;
  }

  markerCtx.drawImage(source, sx, sy, sw, sh, 0, 0, mw, mh);
  const imgData = markerCtx.getImageData(0, 0, mw, mh);
  const gray = rgbaToGray(imgData.data, mw, mh);
  lastMarkerFrame = { gray, w: mw, h: mh };
  return lastMarkerFrame;
}

function processOpticalMarkers(source, srcW, srcH, nowMs, poseLms) {
  if (S.markerMode === "none") {
    markerState.tags = [];
    markerState.dots = { primary: null, secondary: null };
    markerState.opticalPoi = null;
    markerState.pxPerCm = 0;
    markerState.scaleLabel = "";
    markerState.trackingSource = "pose";
    return markerState;
  }

  const frame = extractStageGrayFrame(source, srcW, srcH);
  if (!frame) return markerState;
  const { gray, w, h } = frame;
  const stageScaleY = H / h;

  if (S.markerMode === "fiducial") {
    const rawTags = detectFiducialMarkers(gray, w, h, {
      isGray: true,
      tagSizeMm: S.tagSizeMm || 30,
      fovDeg: cam ? cam.fov : 56,
    });
    const mapped = rawTags.map(t => ({
      ...t,
      normCorners: t.corners.map(([x, y]) => [x / w, y / h]),
      normCenter: [t.center[0] / w, t.center[1] / h],
      stagePxPerCm: t.pose ? t.pose.pxPerCm * stageScaleY : 0,
    }));
    markerState.tags = mapped;
    markerState.dots = { primary: null, secondary: null };

    const primaryTag = mapped.find(t => t.id === 0) || mapped.find(t => t.id === 2) || mapped[0] || null;
    markerState.opticalPoi = primaryTag ? { x: primaryTag.normCenter[0], y: primaryTag.normCenter[1] } : null;
    markerState.pxPerCm = primaryTag ? primaryTag.stagePxPerCm : 0;
    markerState.scaleLabel = primaryTag
      ? `${primaryTag.code} (${S.tagSizeMm || 30} mm)`
      : "";
    return markerState;
  }

  // Round Matte Black Dot / Concentric Bullseye mode
  markerState.tags = [];
  let searchBox = null;
  if (poseLms && poseLms[11] && poseLms[12]) {
    const shL = poseLms[11], shR = poseLms[12];
    const minShX = Math.min(shL.x, shR.x);
    const maxShX = Math.max(shL.x, shR.x);
    const topY = Math.min(shL.y, shR.y);
    const sw = Math.max(0.14, maxShX - minShX);
    const padX = sw * 0.25;
    searchBox = {
      x0: Math.max(2, (minShX - padX) * w),
      x1: Math.min(w - 3, (maxShX + padX) * w),
      y0: Math.max(2, (topY - sw * 0.38) * h),
      y1: Math.min(h - 3, (topY + sw * 1.55) * h),
    };
  }

  const dots = dotTracker.update(gray, w, h, nowMs, {
    autoBullseye: !!S.autoBullseye,
    searchBox,
  });
  markerState.dots = dots;
  markerState.opticalPoi = dots.primary ? { x: dots.primary.x, y: dots.primary.y } : null;

  const sc = computeDotScalePxPerCm({
    primary: dots.primary,
    secondary: dots.secondary,
    stageW: W,
    stageH: H,
    dotSizeMm: S.dotSizeMm || 10,
    dotSpacingCm: S.dotSpacingCm || 0,
  });
  markerState.pxPerCm = sc.pxPerCm;
  markerState.scaleLabel = sc.sourceLabel;
  return markerState;
}

/**
 * Fuse optical skin-marker measurements with (or independently of!) MediaPipe Pose.
 * - AprilTag #0 (Upper Sternum) or #2 (Left Side 90°) provides direct 6-DoF thorax placement even in tight close-ups!
 * - Round Dot / Bullseye #1 (+ optional #2) pins the 3D sternum pixel-accurately onto the physical skin dot(s).
 */
function applyMarkerPoseOrRefinement(poseOk, opts = {}) {
  if (!THREE || !META || !torsoGroup || !baseProj || S.markerMode === "none") {
    markerState.trackingSource = poseOk ? "pose" : "none";
    return poseOk;
  }

  const stabOn = S.stabilize && mode === "live" && !opts.instant;
  const k = Math.max(0.5, Math.min(1.6, S.smooth || 1.0));
  const posAlpha = opts.instant ? 1 : (stabOn ? 0.34 / k : 0.62);
  const quatAlpha = opts.instant ? 1 : (stabOn ? 0.30 / k : 0.58);

  if (S.markerMode === "fiducial" && markerState.tags.length > 0) {
    const tag0 = markerState.tags.find(t => t.id === 0 && t.pose);
    const tag1 = markerState.tags.find(t => t.id === 1 && t.pose);
    const tag2 = markerState.tags.find(t => t.id === 2 && t.pose);
    const driver = tag0 || tag2;

    if (driver && driver.pose) {
      const [r1, r2, r3] = driver.pose.rotCols;
      const rotM = new THREE.Matrix4().set(
        r1[0], r2[0], r3[0], 0,
        r1[1], r2[1], r3[1], 0,
        r1[2], r2[2], r3[2], 0,
        0,     0,     0,     1
      );

      let anchorLocal;
      if (driver.id === 2) {
        // Tag #2 sits on patient's left lateral wall (+X outward) -> rotate tag frame by -90 deg around Y
        const sideRot = new THREE.Matrix4().makeRotationY(-Math.PI * 0.5);
        rotM.multiply(sideRot);
        anchorLocal = [16.57, -5.07, 0.07];
      } else {
        anchorLocal = S.tag0Anchor === "sn" ? SUPRASTERNAL_NOTCH_LOCAL : STERNAL_ANGLE_LOCAL;
      }

      // If both Tag #0 and Tag #1 (Xiphoid) are visible simultaneously, lock exact sternum scale Y!
      if (tag0 && tag1 && tag0.pose && tag1.pose) {
        const d01 = Math.hypot(
          tag1.pose.pos[0] - tag0.pose.pos[0],
          tag1.pose.pos[1] - tag0.pose.pos[1],
          tag1.pose.pos[2] - tag0.pose.pos[2]
        );
        const modelSpan = Math.max(8, anchorLocal[1] - XIPHOID_LOCAL[1]);
        const targetY = Math.max(0.72, Math.min(1.35, d01 / modelSpan));
        torso.autoScaleY = (opts.instant || !torso.found)
          ? targetY
          : torso.autoScaleY + (targetY - torso.autoScaleY) * 0.25;
      } else if (!poseOk) {
        torso.autoScaleY = 1.0;
      }

      tmpQ.setFromRotationMatrix(rotM);
      const localOffset = new THREE.Vector3(anchorLocal[0], anchorLocal[1] * torso.autoScaleY, anchorLocal[2]);
      localOffset.applyQuaternion(tmpQ);
      tmpP.fromArray(driver.pose.pos).sub(localOffset);

      if (!torso.found || opts.instant) {
        torso.pos.copy(tmpP);
        torso.quat.copy(tmpQ);
      } else {
        torso.pos.lerp(tmpP, posAlpha);
        torso.quat.slerp(tmpQ, quatAlpha);
      }

      torso.found = true;
      torso.fitS = 1;
      torso.fitX = 0;
      torso.fitY = 0;

      // Derive thorax yaw / pitch / roll from the fused thorax quaternion
      const thoraxZ = new THREE.Vector3(0, 0, 1).applyQuaternion(torso.quat);
      const thoraxX = new THREE.Vector3(1, 0, 0).applyQuaternion(torso.quat);
      torso.yawDeg = (Math.atan2(thoraxZ.x, thoraxZ.z) * 180) / Math.PI;
      torso.pitchDeg = (Math.atan2(-thoraxZ.y, Math.hypot(thoraxZ.x, thoraxZ.z)) * 180) / Math.PI;
      torso.rollDeg = (Math.atan2(thoraxX.y, thoraxX.x) * 180) / Math.PI;

      // Exact pinhole camera projection — no screen-space affine shear needed when 6-DoF tag drives pose
      cam.projectionMatrix.copy(baseProj);
      cam.projectionMatrixInverse.copy(baseProj).invert();

      tmpS.set(1, torso.autoScaleY, 1);
      tmpM.compose(torso.pos, torso.quat, tmpS);
      const flipX = isMirrored() ? -1 : 1;
      fitM.makeScale(S.fs * S.fw, S.fs * S.fh, S.fs * S.fd).setPosition(flipX * S.fx, S.fy, S.fz);
      torsoGroup.matrix.copy(tmpM).multiply(fitM);
      torsoGroup.matrixWorldNeedsUpdate = true;
      torsoGroup.visible = true;
      markerState.trackingSource = poseOk ? "hybrid_tag" : "fiducial";
      return true;
    }
  }

  // Round Black Dot / Bullseye hybrid sternum pinning (when Dot 1 is placed on SN or Angle of Louis)
  if (S.markerMode === "dot" && poseOk && markerState.dots.primary && S.dotAnchorRole !== "custom") {
    const d1 = markerState.dots.primary;
    const d2 = markerState.dots.secondary;
    const anchorLocal = S.dotAnchorRole === "louis" ? STERNAL_ANGLE_LOCAL : SUPRASTERNAL_NOTCH_LOCAL;

    // Project current 3D anchor landmark into unmirrored NDC [-1..1]
    const p1 = tmpV.fromArray(anchorLocal).applyMatrix4(torsoGroup.matrix).applyMatrix4(cam.projectionMatrix).clone();
    const q1x = d1.x * 2 - 1;
    const q1y = 1 - d1.y * 2;

    let dScale = 1.0;
    let dxNdc = Math.max(-0.28, Math.min(0.28, q1x - p1.x));
    let dyNdc = Math.max(-0.28, Math.min(0.28, q1y - p1.y));

    if (d2) {
      const p2 = tmpV.fromArray(XIPHOID_LOCAL).applyMatrix4(torsoGroup.matrix).applyMatrix4(cam.projectionMatrix).clone();
      const q2x = d2.x * 2 - 1;
      const q2y = 1 - d2.y * 2;
      const lenP = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const lenQ = Math.hypot(q2x - q1x, q2y - q1y);
      if (lenP > 0.04 && lenQ > 0.04) {
        dScale = Math.max(0.72, Math.min(1.38, lenQ / lenP));
      }
      dxNdc = Math.max(-0.35, Math.min(0.35, q1x - p1.x * dScale));
      dyNdc = Math.max(-0.35, Math.min(0.35, q1y - p1.y * dScale));
    }

    const pinM = new THREE.Matrix4().set(
      dScale, 0,      0, dxNdc,
      0,      dScale, 0, dyNdc,
      0,      0,      1, 0,
      0,      0,      0, 1
    );
    cam.projectionMatrix.premultiply(pinM);
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    markerState.trackingSource = "hybrid_dot";
    return true;
  }

  markerState.trackingSource = poseOk ? "pose" : "none";
  return poseOk;
}

/**
 * Package active optical marker calibration & physical skin anchors for GuideCaptureController.
 */
function buildMarkerCalibrationForCapture() {
  if (S.markerMode === "none") return null;
  const toStagePt = (nx, ny) => ({
    x: (isMirrored() ? (1 - nx) : nx) * W,
    y: ny * H,
  });

  if (S.markerMode === "fiducial" && markerState.tags.length > 0) {
    const tag0 = markerState.tags.find(t => t.id === 0);
    const tag1 = markerState.tags.find(t => t.id === 1);
    const snPt = tag0 && S.tag0Anchor === "sn" ? toStagePt(tag0.normCenter[0], tag0.normCenter[1]) : null;
    const xiphPt = tag1 ? toStagePt(tag1.normCenter[0], tag1.normCenter[1]) : null;
    return {
      pxPerCm: markerState.pxPerCm,
      label: markerState.scaleLabel || `AprilTag (${S.tagSizeMm} mm)`,
      snPt,
      xiphPt,
      customRefPt: null,
      customRefLabel: null,
    };
  }

  if (S.markerMode === "dot" && markerState.dots.primary) {
    const d1 = markerState.dots.primary;
    const d2 = markerState.dots.secondary;
    const p1 = toStagePt(d1.x, d1.y);
    const p2 = d2 ? toStagePt(d2.x, d2.y) : null;
    if (S.dotAnchorRole === "custom") {
      return {
        pxPerCm: markerState.pxPerCm,
        label: markerState.scaleLabel || `${d1.isBullseye ? "Bullseye" : "Black Dot"} (${S.dotSizeMm} mm)`,
        snPt: null,
        xiphPt: null,
        customRefPt: p1,
        customRefLabel: d1.isBullseye ? "Bullseye Skin Dot" : "Black Dot Marker",
      };
    }
    return {
      pxPerCm: markerState.pxPerCm,
      label: markerState.scaleLabel || `${d1.isBullseye ? "Bullseye" : "Black Dot"} (${S.dotSizeMm} mm)`,
      snPt: S.dotAnchorRole === "sn" ? p1 : null,
      xiphPt: p2,
      customRefPt: null,
      customRefLabel: null,
    };
  }

  return null;
}

/**
 * Draw crisp live optical skin-marker overlays (4x4 Fiducial quads + corner IDs,
 * Round Dot / Bullseye rings, or 3D Demo sticker placement previews).
 */
function drawMarkerHudOverlay(g, nowMs) {
  if (S.markerMode === "none") return;

  // In 3D Practice Demo, show exact sticker placement targets on the 3D chest so staff know where to stick them!
  if (mode === "demo" && torsoGroup && torsoGroup.visible) {
    const targets = S.markerMode === "fiducial"
      ? [
          { local: S.tag0Anchor === "sn" ? SUPRASTERNAL_NOTCH_LOCAL : STERNAL_ANGLE_LOCAL, label: `STICK TAG #0 (${S.tagSizeMm}mm)`, color: "#38bdf8" },
          { local: XIPHOID_LOCAL, label: "OPT. TAG #1 (XIPH)", color: "#34d399" },
          { local: [16.57, -5.07, 0.07], label: "OPT. TAG #2 (SIDE 90°)", color: "#c084fc" },
        ]
      : [
          { local: S.dotAnchorRole === "louis" ? STERNAL_ANGLE_LOCAL : SUPRASTERNAL_NOTCH_LOCAL, label: `STICK DOT 1 (${S.dotSizeMm}mm)`, color: "#4ade80" },
          { local: XIPHOID_LOCAL, label: "OPT. DOT 2 (XIPH)", color: "#fbbf24" },
        ];

    g.save();
    for (const t of targets) {
      const p = projectLocalToHud(tmpN.fromArray(t.local));
      g.strokeStyle = t.color;
      g.lineWidth = 1.6;
      g.setLineDash([4, 3]);
      if (S.markerMode === "fiducial") {
        g.strokeRect(p.x - 14, p.y - 14, 28, 28);
      } else {
        g.beginPath();
        g.arc(p.x, p.y, 11, 0, Math.PI * 2);
        g.stroke();
      }
      g.setLineDash([]);
      g.font = '700 9.5px "JetBrains Mono", ui-monospace, monospace';
      const tw = g.measureText(t.label).width + 10;
      g.fillStyle = "rgba(6, 11, 20, 0.88)";
      g.fillRect(p.x - tw * 0.5, p.y - 30, tw, 15);
      g.strokeStyle = t.color;
      g.lineWidth = 1;
      g.strokeRect(p.x - tw * 0.5, p.y - 30, tw, 15);
      g.fillStyle = t.color;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(t.label, p.x, p.y - 22.5);
    }
    g.restore();
    return;
  }

  if (mode !== "live" && mode !== "photo") return;
  const toDisp = (nx, ny) => ({
    x: (isMirrored() ? (1 - nx) : nx) * W,
    y: ny * H,
  });

  if (S.markerMode === "fiducial" && markerState.tags.length > 0) {
    g.save();
    for (const tag of markerState.tags) {
      const pts = tag.normCorners.map(([nx, ny]) => toDisp(nx, ny));
      const c = toDisp(tag.normCenter[0], tag.normCenter[1]);
      g.strokeStyle = tag.color || "#38bdf8";
      g.lineWidth = 2.4;
      g.beginPath();
      g.moveTo(pts[0].x, pts[0].y);
      g.lineTo(pts[1].x, pts[1].y);
      g.lineTo(pts[2].x, pts[2].y);
      g.lineTo(pts[3].x, pts[3].y);
      g.closePath();
      g.stroke();

      // Highlight top edge (TL -> TR) in bright white-cyan to confirm upright orientation
      g.strokeStyle = "#ffffff";
      g.lineWidth = 2.8;
      g.beginPath();
      g.moveTo(pts[0].x, pts[0].y);
      g.lineTo(pts[1].x, pts[1].y);
      g.stroke();

      // Center crosshair
      g.strokeStyle = tag.color || "#38bdf8";
      g.lineWidth = 1.6;
      g.beginPath();
      g.moveTo(c.x - 7, c.y); g.lineTo(c.x + 7, c.y);
      g.moveTo(c.x, c.y - 7); g.lineTo(c.x, c.y + 7);
      g.stroke();

      const lbl = `${tag.code}${tag.stagePxPerCm > 0 ? ` · ${tag.stagePxPerCm.toFixed(1)} px/cm` : ""}`;
      g.font = '700 10.5px "JetBrains Mono", ui-monospace, monospace';
      const tw = g.measureText(lbl).width + 12;
      const ly = Math.min(pts[0].y, pts[1].y) - 14;
      g.fillStyle = "rgba(5, 10, 18, 0.9)";
      g.fillRect(c.x - tw * 0.5, ly - 9, tw, 18);
      g.strokeStyle = tag.color || "#38bdf8";
      g.lineWidth = 1.3;
      g.strokeRect(c.x - tw * 0.5, ly - 9, tw, 18);
      g.fillStyle = "#f8fafc";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(lbl, c.x, ly);
    }
    g.restore();
    return;
  }

  if (S.markerMode === "dot") {
    const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.008);
    const drawDot = (st, label, color) => {
      if (!st) return;
      const c = toDisp(st.x, st.y);
      const r = Math.max(8, (st.diamNormH * H) * 0.52);
      g.save();
      g.strokeStyle = color;
      g.lineWidth = 2.2;
      g.beginPath();
      g.arc(c.x, c.y, r + 3, 0, Math.PI * 2);
      g.stroke();

      g.globalAlpha = 0.4 + 0.4 * pulse;
      g.lineWidth = 1.3;
      g.beginPath();
      g.arc(c.x, c.y, r + 8 + pulse * 4, 0, Math.PI * 2);
      g.stroke();
      g.globalAlpha = 1;

      g.beginPath();
      g.moveTo(c.x - r - 6, c.y); g.lineTo(c.x - 3, c.y);
      g.moveTo(c.x + 3, c.y); g.lineTo(c.x + r + 6, c.y);
      g.moveTo(c.x, c.y - r - 6); g.lineTo(c.x, c.y - 3);
      g.moveTo(c.x, c.y + 3); g.lineTo(c.x, c.y + r + 6);
      g.stroke();

      g.font = '700 10px "JetBrains Mono", ui-monospace, monospace';
      const tw = g.measureText(label).width + 10;
      const ly = c.y - r - 15;
      g.fillStyle = "rgba(5, 10, 18, 0.9)";
      g.fillRect(c.x - tw * 0.5, ly - 8, tw, 16);
      g.strokeStyle = color;
      g.lineWidth = 1.2;
      g.strokeRect(c.x - tw * 0.5, ly - 8, tw, 16);
      g.fillStyle = "#f8fafc";
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(label, c.x, ly);
      g.restore();
    };

    const d1 = markerState.dots.primary;
    const d2 = markerState.dots.secondary;
    if (d1) {
      const roleTag = S.dotAnchorRole === "louis" ? "AoL" : S.dotAnchorRole === "custom" ? "REF" : "SN";
      const lbl = `DOT 1 (${roleTag})${markerState.pxPerCm > 0 ? ` · ${markerState.pxPerCm.toFixed(1)} px/cm` : ""}`;
      drawDot(d1, lbl, d1.isBullseye ? "#4ade80" : "#38bdf8");
    }
    if (d2) {
      drawDot(d2, "DOT 2 (XIPH)", "#fbbf24");
    }
  }
}

// ------------------------------ 2D HUD Projection & Collision-Free Callouts ------------------------------
function projectLocalToHud(localVec) {
  tmpV.copy(localVec).applyMatrix4(torsoGroup.matrix).applyMatrix4(cam.projectionMatrix);
  const rawX = (tmpV.x + 1) * 0.5 * W;
  const y = (1 - tmpV.y) * 0.5 * H;
  return {
    x: isMirrored() ? W - rawX : rawX,
    y,
    ndcZ: tmpV.z,
  };
}

function drawHud(g, lens, handPts, poseLms, nowMs) {
  g.clearRect(0, 0, W, H);
  projectedLeads = [];

  // Lens outline ring
  if (lens) {
    g.strokeStyle = "rgba(103, 213, 255, 0.85)";
    g.lineWidth = 2;
    g.beginPath();
    g.arc(lens.x, lens.y, lens.r, 0, Math.PI * 2);
    g.stroke();
  }

  // Optical Skin-Marker Overlay (AprilTag 6-DoF quads / Dot & Bullseye rings / Demo guide)
  drawMarkerHudOverlay(g, nowMs);

  // POI Zoom-Lock Tracker Reticle in Live Mode
  if (mode === "live" && S.stabilize && S.poiLock && stabilizer.activePoi && torso.found) {
    const px = isMirrored() ? (1 - stabilizer.activePoi.x) * W : stabilizer.activePoi.x * W;
    const py = stabilizer.activePoi.y * H;
    const r = 18;
    const c = 7;
    g.save();
    g.strokeStyle = stabilizer.isLocked ? "rgba(74, 222, 128, 0.88)" : "rgba(103, 213, 255, 0.88)";
    g.lineWidth = 1.8;
    g.beginPath();
    g.moveTo(px - r, py - r + c); g.lineTo(px - r, py - r); g.lineTo(px - r + c, py - r);
    g.moveTo(px + r - c, py - r); g.lineTo(px + r, py - r); g.lineTo(px + r, py - r + c);
    g.moveTo(px - r, py + r - c); g.lineTo(px - r, py + r); g.lineTo(px - r + c, py + r);
    g.moveTo(px + r - c, py + r); g.lineTo(px + r, py + r); g.lineTo(px + r, py + r - c);
    g.stroke();
    g.fillStyle = g.strokeStyle;
    g.beginPath();
    g.arc(px, py, 2.2, 0, Math.PI * 2);
    g.fill();
    g.font = '600 9.5px "JetBrains Mono", ui-monospace, monospace';
    g.textAlign = "center";
    const poiLabel = markerState.opticalPoi
      ? "OPTICAL POI LOCK"
      : stabilizer.customPoiRel
        ? "CUSTOM POI LOCK"
        : "POI LOCK";
    g.fillText(poiLabel, px, py - r - 5);
    g.restore();
  }

  // Optional 33-point MediaPipe body skeleton overlay
  if (S.showdata && poseLms) {
    const mx = p => (isMirrored() ? (1 - p.x) * W : p.x * W);
    const my = p => p.y * H;

    // Highlight torso calibration trapezoid (11-12-24-23)
    if (poseLms[11] && poseLms[12] && poseLms[23] && poseLms[24]) {
      g.fillStyle = "rgba(103, 213, 255, 0.08)";
      g.beginPath();
      g.moveTo(mx(poseLms[11]), my(poseLms[11]));
      g.lineTo(mx(poseLms[12]), my(poseLms[12]));
      g.lineTo(mx(poseLms[24]), my(poseLms[24]));
      g.lineTo(mx(poseLms[23]), my(poseLms[23]));
      g.closePath();
      g.fill();
    }

    g.strokeStyle = "rgba(74, 222, 128, 0.72)";
    g.lineWidth = 1.6;
    for (const [a, b] of POSE_EDGES) {
      const pa = poseLms[a], pb = poseLms[b];
      if (!pa || !pb || (pa.visibility ?? 1) < 0.35 || (pb.visibility ?? 1) < 0.35) continue;
      g.beginPath();
      g.moveTo(mx(pa), my(pa));
      g.lineTo(mx(pb), my(pb));
      g.stroke();
    }

    for (let i = 0; i < poseLms.length; i++) {
      const p = poseLms[i];
      if ((p.visibility ?? 1) < 0.35) continue;
      const isAnchor = i === 11 || i === 12 || i === 23 || i === 24;
      g.fillStyle = isAnchor ? "#67d5ff" : "#4ade80";
      g.beginPath();
      g.arc(mx(p), my(p), isAnchor ? 4.2 : 2.5, 0, Math.PI * 2);
      g.fill();
    }
  }

  // Hand fingertip indicator when lens uses hand tracking
  if (S.showdata && handPts) {
    const tip = handPts[8];
    const tx = isMirrored() ? (1 - tip.x) * W : tip.x * W;
    const ty = tip.y * H;
    g.fillStyle = "#fbbf24";
    g.beginPath();
    g.arc(tx, ty, 5, 0, Math.PI * 2);
    g.fill();
  }

  if (!torsoGroup.visible) return;

  // 1. Draw ECG Lead Badges (unmirrored, edge-clamped, de-overlapped)
  if (S.ecg && S.ecgLabels) {
    drawEcgBadges(g, lens, nowMs);
  }

  // 2. Draw Anatomical Labels (edge-clamped two-column layout)
  if (S.labels) {
    drawAnatomyLabels(g, lens);
  }
}

function drawEcgBadges(g, lens, nowMs) {
  const items = [];
  for (const obj of ecgObjects) {
    if (!obj.holder.visible) continue;
    const p = projectLocalToHud(obj.holder.position);
    if (lens && Math.hypot(p.x - lens.x, p.y - lens.y) > lens.r + 6) continue;
    // Check if electrode faces away from camera (for rotated Demo views)
    tmpN.copy(obj.norm).transformDirection(torsoGroup.matrix);
    const facing = tmpN.z;
    items.push({
      lead: obj.lead,
      ax: p.x,
      ay: p.y,
      bx: p.x,
      by: p.y,
      facing,
      active: S.activeLead === obj.lead.id,
      dimmed: S.activeLead !== null && S.activeLead !== obj.lead.id,
    });
  }

  // Gentle 2D repulsion so V5/V6 don't stack on top of each other from straight-on views
  const minDist = 27;
  for (let iter = 0; iter < 5; iter++) {
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const dx = items[j].bx - items[i].bx;
        const dy = items[j].by - items[i].by;
        const d = Math.hypot(dx, dy) || 0.01;
        if (d < minDist) {
          const push = (minDist - d) * 0.5;
          const ux = dx / d, uy = dy / d;
          items[i].bx -= ux * push; items[i].by -= uy * push;
          items[j].bx += ux * push; items[j].by += uy * push;
        }
      }
    }
  }

  // Clamp cleanly inside stage bounds
  const pad = 18;
  for (const it of items) {
    it.bx = Math.max(pad, Math.min(W - pad, it.bx));
    it.by = Math.max(pad + 34, Math.min(H - pad - 14, it.by));
  }

  // Draw active lead last so it stays on top
  items.sort((a, b) => (a.active ? 1 : 0) - (b.active ? 1 : 0));

  const pulse = 0.5 + 0.5 * Math.sin(nowMs * 0.006);

  for (const it of items) {
    const col = getLeadColor(it.lead);
    const code = getLeadCode(it.lead);
    const alpha = it.dimmed ? 0.34 : (it.facing < -0.25 ? 0.55 : 0.98);
    const radius = it.active ? 15 : 12.5;

    g.save();
    g.globalAlpha = alpha;

    // In Verify Pads mode, draw an open target crosshair ring right at the skin anchor
    // so the operator can visually inspect real stuck electrodes inside the ring.
    if (S.verifyOnly && (mode === "live" || mode === "photo")) {
      const targetR = it.active ? 16 : 13;
      g.strokeStyle = col;
      g.lineWidth = it.active ? 2.6 : 2.0;
      g.beginPath();
      g.arc(it.ax, it.ay, targetR, 0, Math.PI * 2);
      g.moveTo(it.ax - targetR - 5, it.ay);
      g.lineTo(it.ax - targetR + 4, it.ay);
      g.moveTo(it.ax + targetR - 4, it.ay);
      g.lineTo(it.ax + targetR + 5, it.ay);
      g.moveTo(it.ax, it.ay - targetR - 5);
      g.lineTo(it.ax, it.ay - targetR + 4);
      g.moveTo(it.ax, it.ay + targetR - 4);
      g.lineTo(it.ax, it.ay + targetR + 5);
      g.stroke();

      // Compact floating label tag offset slightly above the ring
      const ly = it.ay - targetR - 11;
      g.font = `700 10.5px "JetBrains Mono", ui-monospace, monospace`;
      const tw = g.measureText(code).width + 10;
      g.fillStyle = "rgba(6, 11, 19, 0.88)";
      g.fillRect(it.ax - tw * 0.5, ly - 8, tw, 16);
      g.strokeStyle = col;
      g.lineWidth = 1.4;
      g.strokeRect(it.ax - tw * 0.5, ly - 8, tw, 16);
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillStyle = "#f8fafc";
      g.fillText(code, it.ax, ly + 0.5);
      g.restore();

      projectedLeads.push({ id: it.lead.id, x: it.ax, y: it.ay, r: targetR + 6 });
      continue;
    }

    // Leader line if repelled from exact 3D anchor
    if (Math.hypot(it.bx - it.ax, it.by - it.ay) > 5) {
      g.strokeStyle = col;
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(it.ax, it.ay);
      g.lineTo(it.bx, it.by);
      g.stroke();

      g.fillStyle = col;
      g.beginPath();
      g.arc(it.ax, it.ay, 2.8, 0, Math.PI * 2);
      g.fill();
    }

    // Pulsing target ring for active lead
    if (it.active) {
      g.strokeStyle = col;
      g.lineWidth = 2;
      g.globalAlpha = 0.3 + 0.6 * (1 - pulse);
      g.beginPath();
      g.arc(it.bx, it.by, radius + 4 + pulse * 7, 0, Math.PI * 2);
      g.stroke();
      g.globalAlpha = alpha;
    }

    // Crisp clinical badge disc
    g.fillStyle = "rgba(6, 11, 19, 0.92)";
    g.beginPath();
    g.arc(it.bx, it.by, radius, 0, Math.PI * 2);
    g.fill();

    g.strokeStyle = col;
    g.lineWidth = it.active ? 2.6 : 2.0;
    g.stroke();

    g.font = `600 ${it.active ? 11.5 : 10.5}px "JetBrains Mono", ui-monospace, monospace`;
    g.textAlign = "center";
    g.textBaseline = "middle";
    g.fillStyle = "#f8fafc";
    g.fillText(code, it.bx, it.by + 0.5);
    g.restore();

    projectedLeads.push({ id: it.lead.id, x: it.bx, y: it.by, r: radius + 6 });
  }
}

const ANATOMY_LABEL_COLORS = {
  ribcage: "#d4ecff",
  lungs: "#86f5db",
  heart: "#ff99a8",
};

function drawAnatomyLabels(g, lens) {
  frameNo++;
  const center = projectLocalToHud(tmpN.set(0, 0, 0));
  const edge = projectLocalToHud(tmpN.set(17, 0, 0));
  const halfW = Math.min(W * 0.28, Math.max(70, Math.abs(edge.x - center.x)));

  const items = [];
  for (const L of META.labels) {
    if (!S[L.layer]) continue;
    if (clipState.on && clipState.x * L.pt[0] + clipState.y * L.pt[1] < clipState.w) continue;
    const s = projectLocalToHud(tmpN.set(L.pt[0], L.pt[1], L.pt[2]));
    if (lens && Math.hypot(s.x - lens.x, s.y - lens.y) > lens.r) continue;
    items.push({ text: L.t, color: ANATOMY_LABEL_COLORS[L.layer] || "#eef3fa", ax: s.x, ay: s.y });
  }

  const cols = { left: [], right: [] };
  for (const it of items) {
    const st = labelState[it.text] || (labelState[it.text] = { side: it.ax < center.x ? "left" : "right", wy: it.ay, seen: 0 });
    if (st.side === "left" && it.ax > center.x + halfW * 0.18) st.side = "right";
    else if (st.side === "right" && it.ax < center.x - halfW * 0.18) st.side = "left";
    if (frameNo - st.seen > 4) st.wy = it.ay;
    else st.wy += (it.ay - st.wy) * 0.35;
    st.seen = frameNo;
    it.st = st;
    cols[st.side].push(it);
  }

  g.font = '600 11.5px "Inter", system-ui, sans-serif';
  g.textBaseline = "middle";
  g.lineJoin = "round";

  const margin = 12;
  const topBound = 56;
  const botBound = H - 86;

  for (const side of ["left", "right"]) {
    const list = cols[side];
    if (!list.length) continue;
    list.sort((a, b) => a.st.wy - b.st.wy);

    const gap = 19;
    let prev = topBound - gap;
    for (const it of list) {
      it.ty = Math.max(it.st.wy, prev + gap);
      prev = it.ty;
    }
    if (prev > botBound) {
      const shift = prev - botBound;
      for (const it of list) it.ty = Math.max(topBound, it.ty - shift);
    }

    // Measure widest label so column NEVER clips outside stage bounds
    let maxTextW = 0;
    for (const it of list) maxTextW = Math.max(maxTextW, g.measureText(it.text).width);

    const desiredX = side === "left" ? center.x - halfW - 18 : center.x + halfW + 18;
    const tx = side === "left"
      ? Math.max(margin + maxTextW, Math.min(W - margin, desiredX))
      : Math.min(W - margin - maxTextW, Math.max(margin, desiredX));

    for (const it of list) {
      const y = it.ty;
      const lineEnd = tx + (side === "left" ? 6 : -6);

      g.strokeStyle = it.color;
      g.globalAlpha = 0.65;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(it.ax, it.ay);
      g.lineTo(lineEnd, y);
      g.stroke();

      g.globalAlpha = 1;
      g.fillStyle = it.color;
      g.beginPath();
      g.arc(it.ax, it.ay, 2.5, 0, Math.PI * 2);
      g.fill();

      g.textAlign = side === "left" ? "right" : "left";
      g.strokeStyle = "rgba(5, 9, 16, 0.92)";
      g.lineWidth = 3.5;
      g.strokeText(it.text, tx, y);
      g.fillText(it.text, tx, y);
    }
  }
}

// ------------------------------ Main Render Pass ------------------------------
function renderSceneFrame(nowMs, poseLms, handPts) {
  const nowSec = nowMs * 0.001;
  if (!lastFrameTime) lastFrameTime = nowSec;
  const dt = Math.min(0.08, Math.max(0, nowSec - lastFrameTime));
  lastFrameTime = nowSec;

  // Advance synchronized cardiac phase
  cardiacPhase = (cardiacPhase + dt * (S.bpm / 60)) % 1;
  const phys = evaluateCardiacCycle(cardiacPhase);
  const breath = evaluateBreathCycle(nowSec, S.rpm);

  // Subtle heartbeat dot pulse
  const pulseDot = $("pulseIndicator");
  if (pulseDot) pulseDot.style.transform = `scale(${(1 + phys.vent * 0.48).toFixed(2)})`;

  if (ecgRenderer && S.ecgStrip) {
    ecgRenderer.update(nowSec, cardiacPhase, S.bpm);
  }

  applyFrameUniforms(phys, breath, nowSec);

  // Optional circular X-ray lens reveal via CSS mask
  let mask = "none";
  let lens = null;
  if (S.reveal === "lens") {
    const rad = (0.09 + 0.34 * S.cut) * Math.min(W, H);
    let hudX = W * 0.5, hudY = H * 0.5;
    if (handPts && handPts[8]) {
      hudX = isMirrored() ? (1 - handPts[8].x) * W : handPts[8].x * W;
      hudY = handPts[8].y * H;
    } else if (pointer) {
      hudX = pointer.x;
      hudY = pointer.y;
    } else if (torsoGroup.visible) {
      const c = projectLocalToHud(tmpN.set(2, -1, 6));
      hudX = c.x; hudY = c.y;
    }
    const glX = isMirrored() ? (W - hudX) : hudX;
    const stop = Math.round(98 - 72 * S.feather);
    mask = `radial-gradient(circle ${rad.toFixed(1)}px at ${glX.toFixed(1)}px ${hudY.toFixed(1)}px, #000 ${stop}%, transparent 100%)`;
    lens = { x: hudX, y: hudY, r: rad };
  }
  const glStyle = $("gl").style;
  glStyle.maskImage = mask;
  glStyle.webkitMaskImage = mask;

  renderer.render(scene, cam);

  const hudCtx = $("hud").getContext("2d");
  drawHud(hudCtx, lens, handPts, poseLms, nowMs);

  // FPS & Telemetry update
  frames++;
  if (nowMs - fpsAt >= 1000) {
    fps = Math.round((frames * 1000) / (nowMs - fpsAt));
    frames = 0;
    fpsAt = nowMs;
  }
  if (nowMs - telemetryAt > 140) {
    telemetryAt = nowMs;
    updateTelemetryBox(handPts);
  }
}

function updateTelemetryBox(handPts) {
  const code = $("telemetry").firstElementChild;
  if (!code) return;
  const proto = getProtocolSpec(S.ecgMode);
  const effFacing = (mode === "live" && actualCameraFacing) ? actualCameraFacing : S.camera;
  const rows = [
    ["mode", mode === "demo" ? "3D Practice Demo" : mode === "photo" ? "Photo · MediaPipe Scan" : `Live (${effFacing === "user" ? "Front Mirror" : "Rear Patient"})`],
    ["posture", S.posture === "supine" ? "Lying Flat (Supine)" : "Standing / Sitting"],
    ["protocol", `${proto.badge} (${S.colorStd.toUpperCase()}) · ${S.sex === "female" ? "Female" : "Male"}${S.activeLead ? " · " + S.activeLead : ""}`],
    ["overlay", S.verifyOnly ? "Verify Pads Only" : (S.style === "solid" ? "Solid Anatomy" : "X-Ray Anatomy")],
    ["sensors", `${oisInfo.label} · Gyro ${sensorStabilizer.hasData ? "Live" : sensorStabilizer.status}`],
    ["markers", S.markerMode === "none" ? "Off (Pose Only)" : `${S.markerMode === "fiducial" ? "AprilTag 3D" : "Dot/Bullseye"} · ${markerState.trackingSource}${markerState.pxPerCm > 0 ? ` · ${markerState.pxPerCm.toFixed(1)} px/cm` : ""}`],
  ];
  if (mode === "live" || mode === "photo") {
    if (torso.found) {
      rows.push(
        ["tracking", markerState.trackingSource === "fiducial" ? "6-DoF Optical Tag (Close-Up)" : torso.hipsVisible ? "Full torso (shoulders + hips)" : "Upper body (shoulders)"],
        ["stability", mode === "photo" ? "100% (Static Photo)" : isFrozen ? "Frozen Frame" : S.stabilize ? `${Math.round(stabilizer.stability * 100)}% (${S.poiLock ? "POI " + getEffectiveStabilizerZoom().toFixed(2) + "×" : "Anti-Shake"})` : "Off (Raw)"],
        ["distance", `${Math.round(-torso.pos.z)} cm (est.)`],
        ["yaw / pitch", `${Math.round(torso.yawDeg)}° / ${Math.round(torso.pitchDeg)}° (roll ${Math.round(torso.rollDeg)}°)`],
        ["screen fit", `scale ${torso.fitS.toFixed(2)}, Y-ratio ${torso.autoScaleY.toFixed(2)}`]
      );
    } else {
      rows.push(["tracking", "Searching for shoulders / torso…"]);
    }
    if (handPts) rows.push(["lens finger", `${(handPts[8].x * 100).toFixed(0)}%, ${(handPts[8].y * 100).toFixed(0)}%`]);
  } else if (mode === "demo") {
    rows.push(["orbit", `yaw ${Math.round((orbit.yaw * 180) / Math.PI)}°, pitch ${Math.round((orbit.pitch * 180) / Math.PI)}°`]);
  }
  rows.push(["render", `${fps} FPS · ${W}×${H}`]);
  code.textContent = rows.map(([k, v]) => `${k.padEnd(13)} ${v}`).join("\n");
}

// ------------------------------ Freeze Frame & Multi-Angle ECG Blueprint Studio ------------------------------
function initGuideCapture() {
  if (guideCapture) return;
  const dialog = $("captureModal");
  if (!dialog) return;
  guideCapture = new GuideCaptureController({
    dialog,
    canvas: $("captureCanvas"),
    tableBody: $("captureTableBody"),
    tableHeadRow: $("captureTableHeadRow"),
    summaryEl: $("captureSummary"),
    scaleBadgeEl: $("captureScaleBadge"),
    toolHintEl: $("captureToolHint"),
    printImg: $("printSheetImg"),
    btnAngleFront: $("btnAngleFront"),
    btnAngleOblique: $("btnAngleOblique"),
    btnAngleSide: $("btnAngleSide"),
    btnCaptureAngleAction: $("btnCaptureAngleAction"),
    btnUploadAnglePhoto: $("btnUploadAnglePhoto"),
    anglePhotoInput: $("anglePhotoInput"),
    btnAutoAll3: $("btnAutoAll3"),
    angleFocusHintEl: $("angleFocusHint"),
    calModeEl: $("capCalMode"),
    sexEl: $("capSexSelect"),
    heightRow: $("capHeightRow"),
    heightInput: $("capHeightInput"),
    shoulderRow: $("capShoulderRow"),
    shoulderInput: $("capShoulderInput"),
    refObjRow: $("capRefObjRow"),
    refPresetEl: $("capRefPreset"),
    refCmInput: $("capRefCmInput"),
    refOriginEl: $("capRefOrigin"),
    customRefRow: $("capCustomRefRow"),
    customRefLabelEl: $("capCustomRefLabel"),
    btnClearCustomRef: $("btnClearCustomRef"),
    chkXray: $("capShowXray"),
    chkGuides: $("capShowGuides"),
    chkScaleBar: $("capShowScaleBar"),
    chkFlip: $("capFlipH"),
    chkLightPrint: $("capLightPrint"),
    btnToolAnchor: $("btnToolAnchor"),
    btnToolRefPt: $("btnToolRefPt"),
    btnToolMeasure: $("btnToolMeasure"),
    btnToolCalib: $("btnToolCalib"),
    btnResetAnchors: $("btnResetAnchors"),
    btnClearRuler: $("btnClearRuler"),
    stepCardEl: $("capStepCard"),
    stepProgressEl: $("capStepProgress"),
    stepBadgeEl: $("capStepBadge"),
    stepTitleEl: $("capStepTitle"),
    stepMetricsEl: $("capStepMetrics"),
    stepPalpationEl: $("capStepPalpation"),
    stepFemaleNoteEl: $("capStepFemaleNote"),
    stepCautionEl: $("capStepCaution"),
    btnStepPrev: $("btnStepPrev"),
    btnStepPlaceNext: $("btnStepPlaceNext"),
    btnStepAll: $("btnStepAll"),
    btnStepSpeak: $("btnStepSpeak"),
    limbBannerEl: $("capLimbBanner"),
    btnDownloadPng: $("btnDownloadGuidePng"),
    btnDownloadSinglePng: $("btnDownloadSinglePng"),
    btnPrintPdf: $("btnPrintGuide"),
    btnVerifyOverlay: $("btnVerifyOverlay"),
    btnClose: $("btnCaptureClose"),
    btnCloseFoot: $("btnCaptureCloseFoot"),
  }, {
    onRequestAngleCapture: angleKey => handleRequestAngleCapture(angleKey),
    onUploadAnglePhoto: (angleKey, file) => handleUploadAnglePhoto(angleKey, file),
    onAutoCaptureDemoAngles: () => autoCaptureAllDemoAngles(),
  });
}

function toggleFreeze(forceState) {
  if (mode !== "live") return;
  const next = typeof forceState === "boolean" ? forceState : !isFrozen;
  if (next === isFrozen) return;
  isFrozen = next;
  if (isFrozen) {
    video.pause();
    frozenPose = lastPoseLms ? { lms: lastPoseLms, worldLms: lastWorldLms } : null;
    applyStageAntiShake(false);
    setStatus("Feed frozen — tap Capture Placement Guide to anchor sternum & measure.", "ok");
  } else {
    frozenPose = null;
    autoCaptureReadySince = 0;
    autoCaptureFired = false;
    stabilizer.reset();
    sensorStabilizer.reset();
    video.play().catch(() => {});
    setStatus("Live camera resumed — stabilizing torso lock…", "ok");
  }
  updateCaptureAndStabilityUI();
}

function applyDemoMatrixForOrbit(yawRad, pitchRad) {
  const rollBase = (S.froll * Math.PI) / 180;
  if (baseProj) {
    cam.projectionMatrix.copy(baseProj);
    cam.projectionMatrixInverse.copy(baseProj).invert();
  }
  const euler = new THREE.Euler(pitchRad, yawRad, rollBase, "YXZ");
  tmpQ.setFromEuler(euler);
  tmpP.set(0, 2.2, -orbit.dist);
  tmpS.set(1, 1, 1);
  tmpM.compose(tmpP, tmpQ, tmpS);
  fitM.makeScale(S.fs * S.fw, S.fs * S.fh, S.fs * S.fd).setPosition(S.fx, S.fy, S.fz);
  torsoGroup.matrix.copy(tmpM).multiply(fitM);
  torsoGroup.matrixWorldNeedsUpdate = true;
  torsoGroup.visible = true;
}

function buildCaptureContext(overrides = {}) {
  const orderedIds = new Set(getProtocolSpec(S.ecgMode).order);
  const visibleLeads = ecgObjects
    .filter(obj => orderedIds.has(obj.lead.id))
    .map(obj => {
      tmpN.copy(obj.norm).transformDirection(torsoGroup.matrix);
      return {
        lead: obj.lead,
        code: getLeadCode(obj.lead),
        altCode: S.colorStd === "iec" ? obj.lead.id : obj.lead.iec,
        color: getLeadColor(obj.lead),
        facing: tmpN.z,
        localVecArr: obj.holder.position.toArray(),
      };
    });

  const capMode = overrides.mode || mode;
  const yawDeg = capMode === "demo"
    ? Math.round(((overrides.demoYaw ?? orbit.yaw) * 180) / Math.PI)
    : Math.round(torso.yawDeg || 0);

  return {
    width: W,
    height: H,
    mode: capMode,
    mirrored: overrides.mirrored !== undefined ? overrides.mirrored : isMirrored(),
    video,
    photoStage: overrides.photoStage || photoStage,
    glCanvas: $("gl"),
    renderCleanXray: () => {
      // Ensure subtle ribcage/sternum X-ray renders cleanly into blueprint even if Verify Pads Only was toggled
      for (const k in meshes) {
        const { mesh, layer } = meshes[k];
        mesh.visible = layer === "veil" ? false : (S.verifyOnly ? (layer === "ribcage" || layer === "outline") : !!S[layer]);
      }
      ecgGroup.visible = false;
      renderer.render(scene, cam);
    },
    projectLocal: arr => projectLocalToHud(tmpN.fromArray(arr)),
    leads: visibleLeads,
    ecgMode: S.ecgMode,
    colorStd: S.colorStd,
    posture: S.posture,
    sex: S.sex,
    scaleX: S.fs * S.fw,
    scaleY: S.fs * S.fh * (capMode === "demo" ? 1 : torso.autoScaleY),
    scaleZ: S.fs * S.fd,
    anchors: META.anchors,
    landmarks: META.landmarks,
    yawDeg,
    markerCalib: capMode === "demo" ? null : (overrides.markerCalib !== undefined ? overrides.markerCalib : buildMarkerCalibrationForCapture()),
    onSexChange: nextSex => {
      S.sex = nextSex;
      saveSettings();
      syncUI();
    },
    onVerify: () => {
      S.verifyOnly = true;
      saveSettings();
      syncUI();
      setStatus("Verify Pads Mode active — align stuck electrodes inside the live target rings.", "ok");
    },
    onClose: overrides.onClose || null,
  };
}

function inferAngleKeyFromYaw(yawDeg) {
  if (yawDeg <= -56) return "side";
  if (yawDeg <= -24) return "oblique";
  return "front";
}

function openCaptureGuide(explicitAngleKey = null) {
  if (!guideCapture) initGuideCapture();
  if (!guideCapture || !META || !renderer || !torsoGroup || !torsoGroup.visible) return;
  if ((mode === "live" || mode === "photo") && !torso.found) return;

  const targetAngle = explicitAngleKey || pendingAngleKey || (
    mode === "demo"
      ? inferAngleKeyFromYaw((orbit.yaw * 180) / Math.PI)
      : inferAngleKeyFromYaw(torso.yawDeg || 0)
  );
  pendingAngleKey = null;

  const wasFrozen = isFrozen;
  const autoFreeze = mode === "live" && !isFrozen;
  if (autoFreeze) {
    video.pause();
    isFrozen = true;
    frozenPose = lastPoseLms ? { lms: lastPoseLms, worldLms: lastWorldLms } : null;
    applyStageAntiShake(false);
    updateCaptureAndStabilityUI();
  }

  const prevEcgVis = ecgGroup.visible;
  const prevMeshVis = {};
  for (const k in meshes) prevMeshVis[k] = meshes[k].mesh.visible;

  try {
    const ctx = buildCaptureContext({
      onClose: () => {
        autoCaptureReadySince = 0;
        if (autoFreeze && !wasFrozen && mode === "live" && !pendingAngleKey) {
          toggleFreeze(false);
        }
      },
    });
    guideCapture.captureAndOpen(ctx, targetAngle);
  } finally {
    for (const k in meshes) meshes[k].mesh.visible = prevMeshVis[k];
    ecgGroup.visible = prevEcgVis;
    renderer.render(scene, cam);
  }
}

function handleRequestAngleCapture(angleKey) {
  if (!guideCapture) return;
  const spec = ANGLE_SPECS[angleKey] || ANGLE_SPECS.front;

  if (mode === "demo") {
    // Instantly rotate 3D demo torso to exact clinical angle and capture cleanly
    const prevYaw = orbit.yaw;
    const prevPitch = orbit.pitch;
    const prevSway = orbit.autoSway;
    const prevEcgVis = ecgGroup.visible;
    const prevMeshVis = {};
    for (const k in meshes) prevMeshVis[k] = meshes[k].mesh.visible;
    try {
      orbit.yaw = spec.demoYaw;
      orbit.pitch = spec.demoPitch;
      orbit.autoSway = false;
      applyDemoMatrixForOrbit(spec.demoYaw, spec.demoPitch);
      const ctx = buildCaptureContext({ demoYaw: spec.demoYaw });
      guideCapture.captureAndOpen(ctx, angleKey);
    } finally {
      for (const k in meshes) meshes[k].mesh.visible = prevMeshVis[k];
      ecgGroup.visible = prevEcgVis;
      orbit.yaw = prevYaw;
      orbit.pitch = prevPitch;
      orbit.autoSway = prevSway;
      applyDemoMatrixForOrbit(prevYaw, prevPitch);
      renderer.render(scene, cam);
    }
    return;
  }

  if (mode === "live") {
    // Close modal, unfreeze camera, and display guided multi-angle capture banner
    pendingAngleKey = angleKey;
    autoCaptureReadySince = 0;
    autoCaptureFired = false;
    if ($("captureModal")?.open) $("captureModal").close();
    if (isFrozen) toggleFreeze(false);
    updateCaptureAndStabilityUI();
    setStatus(`${spec.title}: ${spec.instruction}`, "ok");
    return;
  }

  // Photo mode: prompt user to select a photo taken from that angle
  if ($("anglePhotoInput")) {
    guideCapture.activeAngle = angleKey;
    $("anglePhotoInput").click();
  }
}

function autoCaptureAllDemoAngles() {
  if (mode !== "demo" || !guideCapture || !META || !renderer) return;
  const prevYaw = orbit.yaw;
  const prevPitch = orbit.pitch;
  const prevSway = orbit.autoSway;
  const prevEcgVis = ecgGroup.visible;
  const prevMeshVis = {};
  for (const k in meshes) prevMeshVis[k] = meshes[k].mesh.visible;
  try {
    for (const key of ["front", "oblique", "side"]) {
      const spec = ANGLE_SPECS[key];
      applyDemoMatrixForOrbit(spec.demoYaw, spec.demoPitch);
      const ctx = buildCaptureContext({ demoYaw: spec.demoYaw });
      guideCapture.captureSlot(ctx, key);
    }
    guideCapture.openExisting("front");
  } finally {
    for (const k in meshes) meshes[k].mesh.visible = prevMeshVis[k];
    ecgGroup.visible = prevEcgVis;
    orbit.yaw = prevYaw;
    orbit.pitch = prevPitch;
    orbit.autoSway = prevSway;
    applyDemoMatrixForOrbit(prevYaw, prevPitch);
    renderer.render(scene, cam);
  }
}

async function handleUploadAnglePhoto(angleKey, file) {
  if (!guideCapture || !file) return;
  const url = URL.createObjectURL(file);
  const prevMode = mode;
  const prevPoseMode = poseRunningMode;
  const prevEcgVis = ecgGroup ? ecgGroup.visible : true;
  const prevMeshVis = {};
  for (const k in meshes) prevMeshVis[k] = meshes[k].mesh.visible;
  const prevMatrix = torsoGroup ? torsoGroup.matrix.clone() : null;
  const prevProj = cam ? cam.projectionMatrix.clone() : null;
  const prevTorso = {
    found: torso.found,
    pos: torso.pos ? torso.pos.clone() : null,
    quat: torso.quat ? torso.quat.clone() : null,
    autoScaleY: torso.autoScaleY,
    fitS: torso.fitS,
    fitX: torso.fitX,
    fitY: torso.fitY,
    yawDeg: torso.yawDeg,
  };

  try {
    setStatus(`Analyzing ${ANGLE_SPECS[angleKey].shortLabel} photo with MediaPipe & optical markers…`);
    await ensureEngineReady();
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error("Could not decode uploaded angle photo."));
      img.src = url;
    });

    await loadPoseTracker("IMAGE");
    const pr = poseTracker.detect(img);
    const rawPose = pr.landmarks && pr.landmarks[0];
    const worldLms = pr.worldLandmarks && pr.worldLandmarks[0];
    const mapped = rawPose ? mapMediaLandmarksToStage(rawPose, img.naturalWidth, img.naturalHeight) : null;

    if (S.markerMode !== "none") {
      dotTracker.reset();
      processOpticalMarkers(img, img.naturalWidth, img.naturalHeight, performance.now(), mapped);
    }

    torso.found = false;
    const poseOk = mapped ? updateTorsoFromPose(mapped, worldLms, { instant: true }) : false;
    const lockedOk = applyMarkerPoseOrRefinement(poseOk, { instant: true });
    if (!lockedOk) {
      setStatus(`No torso or skin marker detected in ${ANGLE_SPECS[angleKey].shortLabel} photo. Try a clearer upper-body shot.`, "warn");
      return;
    }

    const ctx = buildCaptureContext({
      mode: "photo",
      mirrored: false,
      photoStage: img,
    });
    guideCapture.captureAndOpen(ctx, angleKey);
    setStatus(`Captured ${ANGLE_SPECS[angleKey].shortLabel} angle into multi-angle ECG blueprint.`, "ok");
  } catch (err) {
    setStatus("Angle photo scan failed: " + (err?.message || err), "bad");
  } finally {
    URL.revokeObjectURL(url);
    if (prevMode === "live" && poseTracker && prevPoseMode === "VIDEO") {
      try { await loadPoseTracker("VIDEO"); } catch { /* ignore */ }
    }
    if (prevTorso.pos && torso.pos) torso.pos.copy(prevTorso.pos);
    if (prevTorso.quat && torso.quat) torso.quat.copy(prevTorso.quat);
    torso.found = prevTorso.found;
    torso.autoScaleY = prevTorso.autoScaleY;
    torso.fitS = prevTorso.fitS;
    torso.fitX = prevTorso.fitX;
    torso.fitY = prevTorso.fitY;
    torso.yawDeg = prevTorso.yawDeg;
    if (prevMatrix && torsoGroup) {
      torsoGroup.matrix.copy(prevMatrix);
      torsoGroup.matrixWorldNeedsUpdate = true;
    }
    if (prevProj && cam) {
      cam.projectionMatrix.copy(prevProj);
      cam.projectionMatrixInverse.copy(prevProj).invert();
    }
    for (const k in meshes) meshes[k].mesh.visible = prevMeshVis[k];
    if (ecgGroup) ecgGroup.visible = prevEcgVis;
    if (renderer && scene && cam) renderer.render(scene, cam);
  }
}

// ------------------------------ Session Controllers (Demo, Live Camera & Photo/Video Scan) ------------------------------
function stopSession() {
  sessionToken++;
  if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  if (activeStream) {
    for (const t of activeStream.getTracks()) t.stop();
    activeStream = null;
  }
  actualCameraFacing = null;
  if (activeMediaUrl) {
    URL.revokeObjectURL(activeMediaUrl);
    activeMediaUrl = null;
  }
  const capDlg = $("captureModal");
  if (capDlg && capDlg.open) capDlg.close();
  if (guideCapture) guideCapture.clearAllAngles();
  pendingAngleKey = null;
  pickingPoi = false;
  resetMarkerState();
  oisInfo = { supported: false, applied: false, label: "Standby" };
  isFrozen = false;
  frozenPose = null;
  lastPoseLms = null;
  lastWorldLms = null;
  autoCaptureReadySince = 0;
  autoCaptureFired = false;
  photoPoseDirty = true;
  stabilizer.clearCustomPoi();
  stabilizer.reset();
  sensorStabilizer.reset();
  applyStageAntiShake(false);

  video.pause();
  video.srcObject = null;
  video.removeAttribute("src");
  video.loop = false;
  video.hidden = false;
  photoStage.hidden = true;
  photoStage.removeAttribute("src");
  mode = "idle";
  torso.found = false;
  if (torsoGroup) torsoGroup.visible = false;
  if (renderer) renderer.clear();
  $("hud").getContext("2d").clearRect(0, 0, W, H);
  $("intro").hidden = false;
  $("stageTopbar").hidden = true;
  if ($("readinessBar")) $("readinessBar").hidden = true;
  if ($("anglePromptBanner")) $("anglePromptBanner").hidden = true;
  if ($("stageBottomDock")) $("stageBottomDock").hidden = true;
  $("ecgStripCard").hidden = true;
  $("activeLeadHud").hidden = true;
  $("btnStartCamera").disabled = false;
  $("btnStartDemo").disabled = false;
  if ($("btnScanMedia")) $("btnScanMedia").disabled = false;
  setStatus("Start Patient Camera, scan a chest photo, or open 3D Practice Demo.");
  syncUI();
}

async function startDemoMode() {
  stopSession();
  const token = ++sessionToken;
  $("btnStartDemo").disabled = true;
  $("btnStartCamera").disabled = true;
  if ($("btnScanMedia")) $("btnScanMedia").disabled = true;
  setStatus("Loading CT-reconstructed thoracic 3D anatomy…");
  try {
    await ensureEngineReady();
    if (token !== sessionToken) return;
    mode = "demo";
    $("intro").hidden = true;
    $("stageTopbar").hidden = false;
    $("stageModeBadge").textContent = "3D Practice · Drag to Orbit";
    applyDemoPosturePreset();
    orbit.autoSway = true;
    setStatus("3D Practice Demo active — drag to inspect leads or tap Capture Placement Guide.", "ok");
    syncUI();
    resize();

    const tick = nowMs => {
      if (mode !== "demo" || token !== sessionToken) return;
      rafId = requestAnimationFrame(tick);
      try {
        const t = nowMs * 0.001;
        const swayYaw = orbit.autoSway ? Math.sin(t * 0.42) * 0.24 : 0;
        const rollBase = (S.froll * Math.PI) / 180;

        if (baseProj) {
          cam.projectionMatrix.copy(baseProj);
          cam.projectionMatrixInverse.copy(baseProj).invert();
        }

        const euler = new THREE.Euler(orbit.pitch, orbit.yaw + swayYaw, rollBase, "YXZ");
        tmpQ.setFromEuler(euler);
        tmpP.set(0, 2.2, -orbit.dist);
        tmpS.set(1, 1, 1);
        tmpM.compose(tmpP, tmpQ, tmpS);

        fitM.makeScale(S.fs * S.fw, S.fs * S.fh, S.fs * S.fd).setPosition(S.fx, S.fy, S.fz);
        torsoGroup.matrix.copy(tmpM).multiply(fitM);
        torsoGroup.matrixWorldNeedsUpdate = true;
        if (!torsoGroup.visible) {
          torsoGroup.visible = true;
          updateCaptureAndStabilityUI(nowMs);
        }

        renderSceneFrame(nowMs, null, null);
      } catch (frameErr) {
        stopSession();
        setStatus("3D Demo render error: " + (frameErr?.message || frameErr), "bad");
      }
    };
    rafId = requestAnimationFrame(tick);
  } catch (err) {
    if (token !== sessionToken) return;
    stopSession();
    setStatus("Could not load 3D anatomy: " + (err?.message || err), "bad");
  }
}

let visionRuntime = null;
let poseRunningMode = "VIDEO";

async function loadVisionRuntime() {
  if (visionRuntime) return visionRuntime;
  try {
    const vision = await import(MP_LOCAL_URL + "/vision_bundle.mjs");
    const files = await vision.FilesetResolver.forVisionTasks(MP_LOCAL_URL + "/wasm");
    visionRuntime = { vision, files, isLocal: true };
    return visionRuntime;
  } catch {
    const vision = await import(MP_CDN_URL + "/vision_bundle.mjs");
    const files = await vision.FilesetResolver.forVisionTasks(MP_CDN_URL + "/wasm");
    visionRuntime = { vision, files, isLocal: false };
    return visionRuntime;
  }
}

async function loadPoseTracker(targetMode = "VIDEO") {
  if (poseTracker) {
    if (poseRunningMode !== targetMode) {
      await poseTracker.setOptions({ runningMode: targetMode });
      poseRunningMode = targetMode;
    }
    return poseTracker;
  }
  const { vision, files, isLocal } = await loadVisionRuntime();
  const tryCreate = async (modelUrl, delegate) => vision.PoseLandmarker.createFromOptions(files, {
    baseOptions: { modelAssetPath: modelUrl, delegate },
    runningMode: targetMode,
    numPoses: 1,
    minPoseDetectionConfidence: 0.4,
    minPosePresenceConfidence: 0.4,
    minTrackingConfidence: 0.4,
  });

  // Prefer the lighter/faster 5.6 MB model on mobile phones for faster startup & smoother handheld FPS
  const isMobile = (navigator.maxTouchPoints || 0) > 0 && Math.min(screen.width || 1200, screen.height || 1200) <= 900;
  const candidates = isLocal
    ? (isMobile
        ? [
            [POSE_LOCAL_LITE, "GPU"],
            [POSE_LOCAL_LITE, "CPU"],
            [POSE_LOCAL_FULL, "GPU"],
            [POSE_LOCAL_FULL, "CPU"],
          ]
        : [
            [POSE_LOCAL_FULL, "GPU"],
            [POSE_LOCAL_FULL, "CPU"],
            [POSE_LOCAL_LITE, "GPU"],
            [POSE_LOCAL_LITE, "CPU"],
          ])
    : (isMobile
        ? [
            [POSE_CDN_LITE, "GPU"],
            [POSE_CDN_LITE, "CPU"],
            [POSE_CDN_FULL, "CPU"],
          ]
        : [
            [POSE_CDN_FULL, "GPU"],
            [POSE_CDN_FULL, "CPU"],
            [POSE_CDN_LITE, "CPU"],
          ]);

  let lastErr = null;
  for (const [url, delegate] of candidates) {
    try {
      poseTracker = await tryCreate(url, delegate);
      poseRunningMode = targetMode;
      return poseTracker;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr || new Error("Could not initialize MediaPipe PoseLandmarker.");
}

async function loadHandTracker() {
  if (handTracker || handLoading) return;
  handLoading = true;
  try {
    const { vision, files } = await loadVisionRuntime();
    const mk = d => vision.HandLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: HAND_MODEL, delegate: d },
      runningMode: "VIDEO",
      numHands: 1,
    });
    try { handTracker = await mk("GPU"); } catch { handTracker = await mk("CPU"); }
  } catch {
    handTracker = null;
  } finally {
    handLoading = false;
  }
}

async function startLiveCamera() {
  stopSession();
  const token = ++sessionToken;

  $("btnStartCamera").disabled = true;
  $("btnStartDemo").disabled = true;
  if ($("btnScanMedia")) $("btnScanMedia").disabled = true;
  let stepName = "camera";
  try {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new Error("Camera access is unavailable in this browser. Try 3D Practice Demo or Scan Photo / Video instead.");
    }
    setStatus(`Requesting ${S.camera === "user" ? "front mirror" : "rear patient"} camera…`);
    const constraints = {
      video: {
        facingMode: { ideal: S.camera },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    if (token !== sessionToken) {
      for (const t of stream.getTracks()) t.stop();
      return;
    }
    activeStream = stream;
    const trackSettings = stream.getVideoTracks()[0]?.getSettings?.() || {};
    actualCameraFacing = (trackSettings.facingMode === "user" || trackSettings.facingMode === "environment")
      ? trackSettings.facingMode
      : null;

    // Opportunistically enable phone hardware Optical Image Stabilization (OIS) + continuous AF/AE
    oisInfo = await requestHardwareCameraOIS(stream);

    // Arm phone IMU gyroscope sensor fusion automatically where no explicit iOS gesture prompt is required
    if (S.gyro && !DeviceSensorStabilizer.needsPermissionPrompt()) {
      sensorStabilizer.enable().then(() => updateSensorStatusLine());
    }

    video.hidden = false;
    photoStage.hidden = true;
    video.srcObject = activeStream;
    await video.play();
    if (token !== sessionToken) return;

    $("intro").hidden = true;
    $("stageTopbar").hidden = false;
    mode = "live";
    const effFacing = actualCameraFacing || S.camera;
    $("stageModeBadge").textContent = effFacing === "user" ? "Live · Mirror" : "Live · Patient Scan";

    stepName = "3D anatomy engine";
    setStatus("Loading CT-reconstructed thoracic anatomy…");
    await ensureEngineReady();
    if (token !== sessionToken) return;

    stepName = "MediaPipe Pose tracker";
    setStatus("Loading on-device MediaPipe 33-point body tracker…");
    await loadPoseTracker("VIDEO");
    if (token !== sessionToken) return;
    if (S.reveal === "lens") loadHandTracker();

    stabilizer.reset();
    stabilizer.initFilters(S.smooth || 1.0);
    syncUI();
    resize();

    let lastVideoTime = -1;
    let lostAt = 0;
    let lastMsg = "";
    const say = (msg, cls) => { if (lastMsg !== msg) { lastMsg = msg; setStatus(msg, cls); } };

    const tick = nowMs => {
      if (mode !== "live" || token !== sessionToken) return;
      rafId = requestAnimationFrame(tick);

      if (isFrozen) {
        const poseOk = Boolean(frozenPose && frozenPose.lms && updateTorsoFromPose(frozenPose.lms, frozenPose.worldLms, { instant: true }));
        applyMarkerPoseOrRefinement(poseOk, { instant: true });
        applyStageAntiShake(false);
        updateCaptureAndStabilityUI(nowMs);
        renderSceneFrame(nowMs, frozenPose ? frozenPose.lms : null, null);
        return;
      }

      if (video.readyState < 2 || !video.videoWidth || !video.videoHeight || video.currentTime === lastVideoTime) return;
      lastVideoTime = video.currentTime;

      const ts = nextVideoTs(nowMs);
      let poseLms = null;
      let handPts = null;
      try {
        const pr = poseTracker.detectForVideo(video, ts);
        const rawPose = pr.landmarks && pr.landmarks[0];
        const worldLms = pr.worldLandmarks && pr.worldLandmarks[0];
        const stagePose = rawPose ? mapMediaLandmarksToStage(rawPose, video.videoWidth, video.videoHeight) : null;

        // Run optical skin-marker detection (AprilTag 4x4 or Black Dot / Bullseye) before stabilizer POI lock
        processOpticalMarkers(video, video.videoWidth, video.videoHeight, nowMs, stagePose);

        const gyroOff = (S.gyro && sensorStabilizer.hasData) ? sensorStabilizer.getOffset(nowMs) : null;
        poseLms = stabilizer.process(stagePose, nowMs, {
          enabled: S.stabilize,
          poiLock: S.poiLock,
          zoom: getEffectiveStabilizerZoom(),
          gyroOffset: gyroOff,
          mirrored: isMirrored(),
          opticalPoi: markerState.opticalPoi,
        });

        const poseOk = Boolean(poseLms && updateTorsoFromPose(poseLms, worldLms));
        const fusedOk = applyMarkerPoseOrRefinement(poseOk);
        if (fusedOk) {
          if (poseLms) {
            lastPoseLms = poseLms;
            lastWorldLms = worldLms;
          }
          lostAt = 0;
        } else {
          if (!lostAt) lostAt = nowMs;
          if (nowMs - lostAt > 350) {
            torso.found = false;
            torsoGroup.visible = false;
          }
        }

        if (S.reveal === "lens" && handTracker) {
          const hr = handTracker.detectForVideo(video, ts);
          const rawHand = hr.landmarks && hr.landmarks[0];
          handPts = rawHand ? mapMediaLandmarksToStage(rawHand, video.videoWidth, video.videoHeight) : null;
        }
      } catch (err) {
        say("Tracker error: " + err.message, "bad");
        return;
      }

      applyStageAntiShake(true);
      updateCaptureAndStabilityUI(nowMs);

      const readiness = evaluateCaptureReadiness({
        found: torso.found,
        yawDeg: torso.yawDeg,
        pitchDeg: torso.pitchDeg,
        stability: stabilizer.stability,
        stabilizeEnabled: S.stabilize,
        distanceCm: torso.pos ? -torso.pos.z : 80,
        targetAngle: pendingAngleKey || "front",
      });
      say(readiness.hint, readiness.ready ? "ok" : torso.found ? "" : "warn");

      renderSceneFrame(nowMs, poseLms, handPts);
    };
    rafId = requestAnimationFrame(tick);
  } catch (err) {
    if (token !== sessionToken) return;
    stopSession();
    const denied = err && (err.name === "NotAllowedError" || err.name === "SecurityError");
    const msg = err?.message || String(err);
    setStatus(
      denied
        ? "Camera permission blocked. Allow camera access or try Scan Photo / Video or 3D Practice Demo."
        : `Could not start ${stepName}: ${msg} — try Scan Photo / Video or 3D Practice Demo.`,
      "bad"
    );
  }
}

let lastMpVideoTs = 0;
function nextVideoTs(nowMs) {
  const candidate = Math.round(nowMs);
  lastMpVideoTs = candidate > lastMpVideoTs ? candidate : lastMpVideoTs + 1;
  return lastMpVideoTs;
}

async function startMediaScan(fileOrUrl) {
  stopSession();
  const token = ++sessionToken;
  $("btnStartCamera").disabled = true;
  $("btnStartDemo").disabled = true;
  if ($("btnScanMedia")) $("btnScanMedia").disabled = true;

  const isFile = typeof fileOrUrl !== "string";
  const isVideo = isFile ? fileOrUrl.type.startsWith("video/") : /\.(mp4|webm|mov)(\?|$)/i.test(fileOrUrl);
  const srcUrl = isFile ? URL.createObjectURL(fileOrUrl) : fileOrUrl;
  if (isFile) activeMediaUrl = srcUrl;

  try {
    setStatus("Loading CT-reconstructed thoracic anatomy…");
    await ensureEngineReady();
    if (token !== sessionToken) return;

    if (isVideo) {
      video.hidden = false;
      photoStage.hidden = true;
      video.src = srcUrl;
      video.loop = true;
      await video.play();
      if (token !== sessionToken) return;

      $("intro").hidden = true;
      $("stageTopbar").hidden = false;
      mode = "live";
      $("stageModeBadge").textContent = "Video · Patient Scan";
      setStatus("Loading on-device MediaPipe 33-point body tracker…");
      await loadPoseTracker("VIDEO");
      if (token !== sessionToken) return;
      stabilizer.reset();
      stabilizer.initFilters(S.smooth || 1.0);
      syncUI();
      resize();

      let lastT = -1;
      let lastMsg = "";
      const say = (msg, cls) => { if (lastMsg !== msg) { lastMsg = msg; setStatus(msg, cls); } };

      const tick = nowMs => {
        if (mode !== "live" || token !== sessionToken) return;
        rafId = requestAnimationFrame(tick);

        if (isFrozen) {
          const poseOk = Boolean(frozenPose && frozenPose.lms && updateTorsoFromPose(frozenPose.lms, frozenPose.worldLms, { instant: true }));
          applyMarkerPoseOrRefinement(poseOk, { instant: true });
          applyStageAntiShake(false);
          updateCaptureAndStabilityUI(nowMs);
          renderSceneFrame(nowMs, frozenPose ? frozenPose.lms : null, null);
          return;
        }

        if (video.readyState < 2 || !video.videoWidth || !video.videoHeight || video.currentTime === lastT) return;
        lastT = video.currentTime;
        const ts = nextVideoTs(nowMs);
        let poseLms = null;
        try {
          const pr = poseTracker.detectForVideo(video, ts);
          const rawPose = pr.landmarks && pr.landmarks[0];
          const worldLms = pr.worldLandmarks && pr.worldLandmarks[0];
          const stagePose = rawPose ? mapMediaLandmarksToStage(rawPose, video.videoWidth, video.videoHeight) : null;

          processOpticalMarkers(video, video.videoWidth, video.videoHeight, nowMs, stagePose);

          poseLms = stabilizer.process(stagePose, nowMs, {
            enabled: S.stabilize,
            poiLock: S.poiLock,
            zoom: getEffectiveStabilizerZoom(),
            mirrored: false,
            opticalPoi: markerState.opticalPoi,
          });
          const poseOk = Boolean(poseLms && updateTorsoFromPose(poseLms, worldLms));
          const fusedOk = applyMarkerPoseOrRefinement(poseOk);
          if (fusedOk) {
            if (poseLms) {
              lastPoseLms = poseLms;
              lastWorldLms = worldLms;
            }
            say(
              markerState.trackingSource === "fiducial"
                ? "Optical 6-DoF Tag locked — tap Capture Placement Guide."
                : "Video patient scan locked — tap Capture Placement Guide.",
              "ok"
            );
          } else {
            torso.found = false;
            torsoGroup.visible = false;
            say("Searching for patient's torso or skin marker in video…", "warn");
          }
        } catch (err) {
          say("Video tracker error: " + (err?.message || err), "bad");
          return;
        }
        applyStageAntiShake(true);
        updateCaptureAndStabilityUI(nowMs);
        renderSceneFrame(nowMs, poseLms, null);
      };
      rafId = requestAnimationFrame(tick);
    } else {
      // Photo scan via MediaPipe PoseLandmarker (IMAGE mode) + Optical Skin Marker analysis
      video.hidden = true;
      photoStage.hidden = false;
      await new Promise((resolve, reject) => {
        photoStage.onload = () => resolve();
        photoStage.onerror = () => reject(new Error("Could not decode the selected image."));
        photoStage.src = srcUrl;
      });
      if (token !== sessionToken) return;

      $("intro").hidden = true;
      $("stageTopbar").hidden = false;
      mode = "photo";
      $("stageModeBadge").textContent = "Photo · Patient Scan";
      setStatus("Running on-device MediaPipe 33-point body & optical marker detection…");
      await loadPoseTracker("IMAGE");
      if (token !== sessionToken) return;
      syncUI();
      resize();

      const pr = poseTracker.detect(photoStage);
      const rawPose = pr.landmarks && pr.landmarks[0];
      const worldLms = pr.worldLandmarks && pr.worldLandmarks[0];

      let cachedPoseLms = null;
      photoPoseDirty = true;

      const tick = nowMs => {
        if (mode !== "photo" || token !== sessionToken) return;
        rafId = requestAnimationFrame(tick);
        if (photoPoseDirty) {
          photoPoseDirty = false;
          cachedPoseLms = rawPose ? mapMediaLandmarksToStage(rawPose, photoStage.naturalWidth, photoStage.naturalHeight) : null;
          if (S.markerMode !== "none") {
            processOpticalMarkers(photoStage, photoStage.naturalWidth, photoStage.naturalHeight, nowMs, cachedPoseLms);
          } else {
            markerState.tags = [];
            markerState.dots = { primary: null, secondary: null };
            markerState.opticalPoi = null;
            markerState.pxPerCm = 0;
            markerState.scaleLabel = "";
          }
          const poseOk = cachedPoseLms ? updateTorsoFromPose(cachedPoseLms, worldLms, { instant: true }) : false;
          const fusedOk = applyMarkerPoseOrRefinement(poseOk, { instant: true });
          if (!fusedOk) {
            torso.found = false;
            torsoGroup.visible = false;
            setStatus("No patient torso or skin marker detected in photo. Try a clearer chest shot.", "warn");
          } else if (markerState.trackingSource === "fiducial" || markerState.trackingSource === "hybrid_tag") {
            setStatus(`AprilTag 6-DoF locked (${markerState.scaleLabel} · ${markerState.pxPerCm.toFixed(1)} px/cm) — tap Capture Placement Guide.`, "ok");
          } else if (markerState.trackingSource === "hybrid_dot" || (S.markerMode === "dot" && markerState.dots.primary)) {
            setStatus(`Skin dot locked (${markerState.scaleLabel || "Dot 1"}) — tap Capture Placement Guide.`, "ok");
          } else {
            setStatus("Torso detected — tap Capture Placement Guide to anchor SN & measure.", "ok");
          }
          updateCaptureAndStabilityUI(nowMs);
        }
        renderSceneFrame(nowMs, cachedPoseLms, null);
      };
      rafId = requestAnimationFrame(tick);
    }
  } catch (err) {
    if (token !== sessionToken) return;
    stopSession();
    setStatus("Media scan failed: " + (err?.message || err), "bad");
  }
}

// ------------------------------ Boot ------------------------------
const bootParams = new URLSearchParams(location.search);
const bootMarker = bootParams.get("marker");
if (bootMarker === "none" || bootMarker === "dot" || bootMarker === "fiducial") {
  S.markerMode = bootMarker;
}
if (bootParams.get("tagSize")) {
  const ts = parseFloat(bootParams.get("tagSize"));
  if (ts >= 15 && ts <= 60) S.tagSizeMm = ts;
}
if (bootParams.get("dotSize")) {
  const ds = parseFloat(bootParams.get("dotSize"));
  if (ds >= 5 && ds <= 40) S.dotSizeMm = ds;
}

initGuideCapture();
bindEvents();
syncUI();

// Pre-fetch metadata quickly so ECG pills populate immediately on load
fetch("./assets/thorax_meta.json")
  .then(r => (r.ok ? r.json() : null))
  .then(m => {
    if (m && !META) {
      META = m;
      renderLeadPills();
      syncLeadGuide();
    }
  })
  .catch(() => { /* loaded on demand */ });

// Support #demo URL hash or ?sample=<url> for instant test/preview launch
if (bootParams.get("sample")) {
  startMediaScan(bootParams.get("sample"));
} else if (location.hash === "#demo") {
  startDemoMode();
}
