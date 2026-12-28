import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  getProtocolSpec,
  getOrderedLeadsForProtocol,
  getClinicalLeadGuidance,
  getShoulderRatioForSex,
  evaluateCaptureReadiness,
  buildSternumAnchorTransform,
  applySternumAnchorTransform,
  computePlacementMetrics,
} from "../src/placement.js";
import { TorsoStabilizer, OneEuroFilter } from "../src/stabilizer.js";
import { evaluateCardiacCycle, evaluateBreathCycle } from "../src/physiology.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const META = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "assets", "thorax_meta.json"), "utf8")
);

test("bedside clinical order places V4 before V3 and V6 before V5 across protocols", () => {
  const std = getOrderedLeadsForProtocol(META.ecgLeads, "12-std").map(l => l.id);
  assert.deepEqual(std, ["V1", "V2", "V4", "V3", "V6", "V5"]);

  const ml10 = getOrderedLeadsForProtocol(META.ecgLeads, "10-torso").map(l => l.id);
  assert.deepEqual(ml10, ["V1", "V2", "V4", "V3", "V6", "V5", "RA", "LA", "RL", "LL"]);

  const torso8 = getOrderedLeadsForProtocol(META.ecgLeads, "8-torso").map(l => l.id);
  assert.deepEqual(torso8, ["V1", "V2", "V4", "V3", "V6", "V5", "RA", "LA"]);

  assert.equal(getProtocolSpec("12-std").limbMode, "distal");
  assert.equal(getProtocolSpec("10-torso").limbMode, "torso");
});

test("female placement guidance adds inframammary crease notes on V3-V6 only", () => {
  const v4 = META.ecgLeads.find(l => l.id === "V4");
  const v1 = META.ecgLeads.find(l => l.id === "V1");

  const v4Female = getClinicalLeadGuidance(v4, { sex: "female", colorStd: "iec" });
  const v4Male = getClinicalLeadGuidance(v4, { sex: "male", colorStd: "aha" });
  const v1Female = getClinicalLeadGuidance(v1, { sex: "female", colorStd: "aha" });

  assert.equal(v4Female.code, "C4");
  assert.equal(v4Female.altCode, "V4");
  assert.match(v4Female.femaleNote, /inframammary/i);
  assert.equal(v4Male.femaleNote, null);
  assert.equal(v1Female.femaleNote, null);
  assert.ok(getShoulderRatioForSex("female") < getShoulderRatioForSex("male"));
});

test("capture readiness gate catches missing torso, oblique angles, and camera shake", () => {
  const ready = evaluateCaptureReadiness({
    found: true,
    yawDeg: 4,
    pitchDeg: -5,
    stability: 0.9,
    stabilizeEnabled: true,
    distanceCm: 75,
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.score, 1);

  const oblique = evaluateCaptureReadiness({
    found: true,
    yawDeg: 24,
    pitchDeg: 2,
    stability: 0.95,
    stabilizeEnabled: true,
    distanceCm: 75,
  });
  assert.equal(oblique.ready, false);
  assert.equal(oblique.checks.angle.ok, false);

  const shaky = evaluateCaptureReadiness({
    found: true,
    yawDeg: 2,
    pitchDeg: 1,
    stability: 0.35,
    stabilizeEnabled: true,
    distanceCm: 75,
  });
  assert.equal(shaky.ready, false);
  assert.equal(shaky.checks.steady.ok, false);

  const missing = evaluateCaptureReadiness({ found: false });
  assert.equal(missing.ready, false);
});

test("2-point sternum anchor similarity transform maps SN, Xiphoid, and orthogonal points accurately", () => {
  const origSn = { x: 100, y: 100 };
  const origXiph = { x: 100, y: 200 }; // length 100, pointing +Y

  // Translate (+20, -10), scale 1.5x, rotate 90 deg CCW (pointing +X? Wait: +Y rotated -90 deg = +X)
  const newSn = { x: 120, y: 90 };
  const newXiph = { x: 270, y: 90 }; // length 150, pointing +X

  const xform = buildSternumAnchorTransform(origSn, origXiph, newSn, newXiph);
  assert.equal(xform.valid, true);
  assert.ok(Math.abs(xform.scale - 1.5) < 1e-6);

  const mappedSn = applySternumAnchorTransform(origSn, xform);
  const mappedXiph = applySternumAnchorTransform(origXiph, xform);
  assert.ok(Math.hypot(mappedSn.x - newSn.x, mappedSn.y - newSn.y) < 1e-6);
  assert.ok(Math.hypot(mappedXiph.x - newXiph.x, mappedXiph.y - newXiph.y) < 1e-6);

  // Point 40px to the right of origSn should now sit 60px ABOVE newSn (since +Y -> +X implies +X -> -Y)
  const rightPt = applySternumAnchorTransform({ x: 140, y: 100 }, xform);
  assert.ok(Math.hypot(rightPt.x - 120, rightPt.y - 30) < 1e-6);

  // Degenerate zero-length anchor is guarded safely
  const bad = buildSternumAnchorTransform(origSn, origSn, newSn, newXiph);
  assert.equal(bad.valid, false);
});

test("computePlacementMetrics calibrates height, object card, sex, and sternum anchor scale consistently", () => {
  const leadItems = META.ecgLeads.map(l => ({
    ...l,
    code: l.id,
    altCode: l.iec,
    color: l.ahaColor,
    localPos: l.pos,
  }));

  const mMale = computePlacementMetrics({
    leads: leadItems,
    ecgMode: "12-std",
    sex: "male",
    calMode: "height",
    heightCm: 175,
    rawPxPerModelCm: 12,
  });

  assert.equal(mMale.rows.length, 6);
  assert.deepEqual(mMale.rows.map(r => r.id), ["V1", "V2", "V4", "V3", "V6", "V5"]);
  assert.ok(mMale.sternalAngleDownCm > 4.0 && mMale.sternalAngleDownCm < 6.0);
  const v1 = mMale.rows.find(r => r.id === "V1");
  const v4 = mMale.rows.find(r => r.id === "V4");
  const v6 = mMale.rows.find(r => r.id === "V6");
  assert.ok(v4.downSnCm > v1.downSnCm, "5th ICS (V4) must be below 4th ICS (V1)");
  assert.ok(v6.latCm > v4.latCm, "V6 curved lateral distance must exceed V4");

  // Reference object (credit card 8.56 cm = 171.2 px -> exactly 20 px/cm)
  const mCard = computePlacementMetrics({
    leads: leadItems,
    ecgMode: "12-std",
    sex: "male",
    calMode: "object",
    refObjCm: 8.56,
    calibSegmentPx: 171.2,
    rawPxPerModelCm: 20,
    anchorScale: 1.0,
  });
  assert.ok(Math.abs(mCard.pxPerCm - 20) < 1e-6);
  assert.ok(Math.abs(mCard.unitRatio - 1.0) < 1e-6);

  // Stretching sternum pins by 1.2x under locked card calibration increases real cm measurements by 1.2x
  const mStretched = computePlacementMetrics({
    leads: leadItems,
    ecgMode: "12-std",
    sex: "male",
    calMode: "object",
    refObjCm: 8.56,
    calibSegmentPx: 171.2,
    rawPxPerModelCm: 20,
    anchorScale: 1.2,
  });
  assert.ok(Math.abs(mStretched.pxPerCm - 20) < 1e-6, "Locked card px/cm should remain exact");
  assert.ok(Math.abs(mStretched.sternumLenCm / mCard.sternumLenCm - 1.2) < 1e-6);
});

test("TorsoStabilizer locks on steady landmarks and OneEuroFilter smooths high-frequency jitter", () => {
  const f = new OneEuroFilter(0.8, 1.2);
  let out = 0;
  for (let i = 0; i < 30; i++) {
    const noisy = 0.5 + (i % 2 === 0 ? 0.005 : -0.005);
    out = f.filter(noisy, i * 0.033);
  }
  assert.ok(Math.abs(out - 0.5) < 0.004);

  const stab = new TorsoStabilizer();
  const makePose = dx => {
    const arr = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0.99 }));
    arr[0] = { x: 0.5 + dx, y: 0.25, z: 0, visibility: 0.99 };
    arr[11] = { x: 0.65 + dx, y: 0.4, z: 0, visibility: 0.99 };
    arr[12] = { x: 0.35 + dx, y: 0.4, z: 0, visibility: 0.99 };
    arr[23] = { x: 0.6 + dx, y: 0.78, z: 0, visibility: 0.99 };
    arr[24] = { x: 0.4 + dx, y: 0.78, z: 0, visibility: 0.99 };
    return arr;
  };
  for (let i = 0; i < 25; i++) {
    stab.process(makePose(0), i * 33, true);
  }
  assert.equal(stab.isLocked, true);
});

test("Physiological cardiac and breath cycles stay within expected normalized bounds", () => {
  let maxEcg = -Infinity;
  let maxVent = 0;
  for (let p = 0; p < 1; p += 0.005) {
    const c = evaluateCardiacCycle(p);
    maxEcg = Math.max(maxEcg, c.ecgMv);
    maxVent = Math.max(maxVent, c.vent);
    assert.ok(c.atrial >= 0 && c.atrial <= 1.01);
    assert.ok(c.vent >= 0 && c.vent <= 1.01);
  }
  assert.ok(maxEcg > 0.9, "R-wave peak should be prominent");
  assert.ok(maxVent > 0.95, "Ventricular systole should reach full contraction");

  const bInhale = evaluateBreathCycle(1.0, 15);
  const bZero = evaluateBreathCycle(0, 15);
  assert.ok(bZero >= 0 && bZero <= 0.05);
  assert.ok(bInhale > 0.5 && bInhale <= 1.0);
});

test("3D thoracic electrode geometry snaps V3 midway between V2-V4 and keeps V4-V6 horizontally level", () => {
  const byId = Object.fromEntries(META.ecgLeads.map(l => [l.id, l]));
  const v2 = byId.V2.pos, v3 = byId.V3.pos, v4 = byId.V4.pos, v5 = byId.V5.pos, v6 = byId.V6.pos;

  // V3 midpoint between V2 and V4 in X and Y
  const midX = (v2[0] + v4[0]) * 0.5;
  const midY = (v2[1] + v4[1]) * 0.5;
  assert.ok(Math.abs(v3[0] - midX) < 0.6, `V3.x=${v3[0]} should match V2-V4 midX=${midX}`);
  assert.ok(Math.abs(v3[1] - midY) < 0.6, `V3.y=${v3[1]} should match V2-V4 midY=${midY}`);

  // V4, V5, V6 horizontal alignment along 5th intercostal space
  assert.ok(Math.abs(v5[1] - v4[1]) < 0.35, `V5.y=${v5[1]} should be level with V4.y=${v4[1]}`);
  assert.ok(Math.abs(v6[1] - v4[1]) < 0.35, `V6.y=${v6[1]} should be level with V4.y=${v4[1]}`);

  // Palpable landmark vectors present
  assert.ok(META.landmarks && META.landmarks.suprasternalNotch && META.landmarks.angleOfLouis);
  assert.ok(META.landmarks.leftMclTop && META.landmarks.leftAalTop && META.landmarks.leftMalTop);
});

test("multi-angle readiness gate validates 45° oblique and 90° left-side target angles", () => {
  const obliqueOk = evaluateCaptureReadiness({
    found: true,
    yawDeg: -45,
    pitchDeg: 2,
    stability: 0.9,
    stabilizeEnabled: true,
    distanceCm: 80,
    targetAngle: "oblique",
  });
  assert.equal(obliqueOk.ready, true);
  assert.equal(obliqueOk.checks.angle.ok, true);

  const sideOk = evaluateCaptureReadiness({
    found: true,
    yawDeg: -72,
    pitchDeg: 0,
    stability: 0.9,
    stabilizeEnabled: true,
    distanceCm: 80,
    targetAngle: "side",
  });
  assert.equal(sideOk.ready, true);

  const sideTooFront = evaluateCaptureReadiness({
    found: true,
    yawDeg: -10,
    pitchDeg: 0,
    stability: 0.95,
    stabilizeEnabled: true,
    distanceCm: 80,
    targetAngle: "side",
  });
  assert.equal(sideTooFront.ready, false);
  assert.equal(sideTooFront.checks.angle.ok, false);
});

test("computePlacementMetrics supports Angle of Louis and custom photo Reference Point (e.g. Left Nipple)", () => {
  const pxPerCm = 20;
  const leadItems = META.ecgLeads.map(l => ({
    ...l,
    code: l.id,
    altCode: l.iec,
    color: l.ahaColor,
    localPos: l.pos,
    pt: { x: 400 + l.pos[0] * pxPerCm, y: 300 - l.pos[1] * pxPerCm },
  }));

  const mAol = computePlacementMetrics({
    leads: leadItems,
    ecgMode: "12-std",
    sex: "male",
    calMode: "object",
    refObjCm: 10,
    calibSegmentPx: 200,
    rawPxPerModelCm: pxPerCm,
    refOrigin: "louis",
  });
  assert.equal(mAol.originShort, "AoL 2nd Rib");
  const v1Aol = mAol.rows.find(r => r.id === "V1");
  assert.ok(Math.abs((v1Aol.downSnCm - v1Aol.downAolCm) - mAol.sternalAngleDownCm) < 0.05);

  // Place custom reference point 2 cm above and 1 cm medial of V4's projected pixel
  const v4Item = leadItems.find(l => l.id === "V4");
  const nipplePt = { x: v4Item.pt.x - 1 * pxPerCm, y: v4Item.pt.y - 2 * pxPerCm, label: "Left Nipple" };
  const mCustom = computePlacementMetrics({
    leads: leadItems,
    ecgMode: "12-std",
    sex: "male",
    calMode: "object",
    refObjCm: 10,
    calibSegmentPx: 200,
    rawPxPerModelCm: pxPerCm,
    refOrigin: "custom",
    customRef: nipplePt,
    patientLeftOnViewerRight: true,
  });
  assert.equal(mCustom.useCustomRef, true);
  assert.equal(mCustom.originShort, "Left Nipple");
  const v4Custom = mCustom.rows.find(r => r.id === "V4");
  assert.ok(Math.abs(v4Custom.customDyCm - 2.0) < 0.05, "V4 should be 2.0 cm below Left Nipple");
  assert.ok(Math.abs(v4Custom.customDxCm - 1.0) < 0.05, "V4 should be 1.0 cm left of Left Nipple");
  assert.ok(Math.abs(v4Custom.customDistCm - Math.hypot(1, 2)) < 0.05);
  assert.match(v4Custom.vertText, /2\.0 cm ↓/);
  assert.match(v4Custom.horizText, /1\.0 cm L/);
});

test("TorsoStabilizer POI Zoom-Lock counters chest drift within zoom-safe bounds and supports custom POI", () => {
  const stab = new TorsoStabilizer();
  const makePose = (dx, dy) => {
    const arr = Array.from({ length: 33 }, () => ({ x: 0.5 + dx, y: 0.5 + dy, z: 0, visibility: 0.99 }));
    arr[0] = { x: 0.5 + dx, y: 0.25 + dy, z: 0, visibility: 0.99 };
    arr[11] = { x: 0.65 + dx, y: 0.4 + dy, z: 0, visibility: 0.99 };
    arr[12] = { x: 0.35 + dx, y: 0.4 + dy, z: 0, visibility: 0.99 };
    arr[23] = { x: 0.6 + dx, y: 0.78 + dy, z: 0, visibility: 0.99 };
    arr[24] = { x: 0.4 + dx, y: 0.78 + dy, z: 0, visibility: 0.99 };
    return arr;
  };

  const zoom = 1.3;
  const maxSafe = (zoom - 1) / (2 * zoom);
  // Settle baseline at center
  for (let i = 0; i < 15; i++) {
    stab.process(makePose(0, 0), i * 33, { enabled: true, poiLock: true, zoom });
  }
  // Pin custom POI on chest
  const pinned = stab.setCustomPoiFromStage(0.54, 0.48, makePose(0, 0));
  assert.equal(pinned, true);
  assert.ok(stab.customPoiRel !== null);

  // Introduce sudden chest drift (+0.04 right, +0.03 down)
  stab.process(makePose(0.04, 0.03), 16 * 33, { enabled: true, poiLock: true, zoom });
  assert.ok(stab.shakeOffset.x < 0, "Counter-movement X must oppose rightward drift");
  assert.ok(stab.shakeOffset.y < 0, "Counter-movement Y must oppose downward drift");
  assert.ok(Math.abs(stab.shakeOffset.x) <= maxSafe, "Counter-movement X must stay inside zoom-safe bounds");
  assert.ok(Math.abs(stab.shakeOffset.y) <= maxSafe, "Counter-movement Y must stay inside zoom-safe bounds");

  // Close-up optical POI lock continues stabilizing even when MediaPipe landmarks are null
  const closeStab = new TorsoStabilizer();
  for (let i = 0; i < 12; i++) {
    closeStab.process(null, i * 33, { enabled: true, poiLock: true, zoom: 1.25, opticalPoi: { x: 0.56, y: 0.52 } });
  }
  assert.equal(closeStab.isLocked, true);
  assert.ok(closeStab.shakeOffset.x < 0, "Optical POI right of center should shift viewport left");
});

import {
  CLINICAL_TAGS,
  getTagGrid6x6,
  solveHomography,
  applyHomography,
  detectFiducialMarkers,
  detectDarkDotInRoi,
  autoDetectBullseyeDots,
  RoundDotTracker,
  computeDotScalePxPerCm,
} from "../src/marker_tracker.js";
import { buildStickerSheetSvg } from "../src/sticker_sheet.js";

// Synthetic pinhole camera renderer for a square fiducial tag in grayscale buffer
function drawSyntheticTagInGray(gray, w, h, tagId, dstCorners) {
  const grid = getTagGrid6x6(tagId);
  // Compute inverse homography: image pixel -> canonical [-1..7] (including 1-cell white quiet zone)
  const invH = solveHomography(dstCorners, [[0, 0], [6, 0], [6, 6], [0, 6]]);
  let minX = w, maxX = 0, minY = h, maxY = 0;
  for (const [x, y] of dstCorners) {
    minX = Math.min(minX, Math.floor(x) - 18);
    maxX = Math.max(maxX, Math.ceil(x) + 18);
    minY = Math.min(minY, Math.floor(y) - 18);
    maxY = Math.max(maxY, Math.ceil(y) + 18);
  }
  minX = Math.max(0, minX); maxX = Math.min(w - 1, maxX);
  minY = Math.max(0, minY); maxY = Math.min(h - 1, maxY);

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const p = applyHomography(invH, x + 0.5, y + 0.5);
      if (p.x >= -1.0 && p.x <= 7.0 && p.y >= -1.0 && p.y <= 7.0) {
        if (p.x >= 0 && p.x < 6 && p.y >= 0 && p.y < 6) {
          const c = Math.min(5, Math.floor(p.x));
          const r = Math.min(5, Math.floor(p.y));
          gray[y * w + x] = grid[r][c] === 1 ? 245 : 22;
        } else {
          gray[y * w + x] = 248; // white quiet zone
        }
      }
    }
  }
}

test("4x4 clinical fiducial detector decodes Tag #0, #1, #2 across rotations and recovers accurate 6-DoF depth & scale", () => {
  const w = 360, h = 280;
  const fovDeg = 56;
  const f = (h * 0.5) / Math.tan(((fovDeg * Math.PI) / 180) * 0.5);
  const tagSizeCm = 3.0; // 30 mm
  const distCm = 36.0;   // 36 cm camera distance -> expected edge ~ (3/36)*f = 21.9 px? Let's use 24 cm -> ~33 px edge
  const trueZ = 22.0;
  const halfPx = (tagSizeCm * 0.5 / trueZ) * f;
  const cx = 180, cy = 140;

  // Test all 3 tags + 90 deg rotation invariance
  for (const tag of CLINICAL_TAGS) {
    for (const rotStep of [0, 1, 2, 3]) {
      const gray = new Uint8Array(w * h).fill(168); // warm skin mid-tone
      const base = [
        [cx - halfPx, cy - halfPx],
        [cx + halfPx, cy - halfPx],
        [cx + halfPx, cy + halfPx],
        [cx - halfPx, cy + halfPx],
      ];
      // Rotate corners CW by rotStep
      const dst = [
        base[rotStep % 4],
        base[(rotStep + 1) % 4],
        base[(rotStep + 2) % 4],
        base[(rotStep + 3) % 4],
      ];
      drawSyntheticTagInGray(gray, w, h, tag.id, dst);

      const dets = detectFiducialMarkers(gray, w, h, { isGray: true, tagSizeMm: 30, fovDeg });
      assert.equal(dets.length, 1, `Should detect exactly 1 tag for id=${tag.id} rot=${rotStep}`);
      const d = dets[0];
      assert.equal(d.id, tag.id);
      assert.ok(Math.hypot(d.center[0] - cx, d.center[1] - cy) < 1.2, "Sub-pixel tag center accuracy");
      assert.ok(Math.hypot(d.corners[0][0] - dst[0][0], d.corners[0][1] - dst[0][1]) < 2.2, `Canonical TL corner must track rotation rot=${rotStep}`);
      assert.ok(d.pose && Math.abs(d.pose.distanceCm - trueZ) < 1.8, `Recovered depth ${d.pose?.distanceCm} should match ${trueZ} cm`);
      const expectedPxPerCm = f / trueZ;
      assert.ok(Math.abs(d.pose.pxPerCm - expectedPxPerCm) / expectedPxPerCm < 0.08, "Optical px/cm scale within 8%");
    }
  }
});

test("RoundDotTracker tracks both plain matte black dots and auto-detected concentric bullseye stickers with cm scale", () => {
  const w = 320, h = 240;
  const drawCircle = (gray, cx, cy, r, val) => {
    for (let y = Math.max(0, Math.floor(cy - r - 1)); y <= Math.min(h - 1, Math.ceil(cy + r + 1)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r - 1)); x <= Math.min(w - 1, Math.ceil(cx + r + 1)); x++) {
        if (Math.hypot(x - cx, y - cy) <= r) gray[y * w + x] = val;
      }
    }
  };

  // 1. Plain matte black dot on skin (14 px diameter) -> tap-to-lock
  const plainGray = new Uint8Array(w * h).fill(158);
  drawCircle(plainGray, 162.4, 98.2, 7.0, 20);
  const plainDet = detectDarkDotInRoi(plainGray, w, h, 166, 102, 26);
  assert.ok(plainDet, "Plain black dot should lock inside ROI");
  assert.ok(Math.hypot(plainDet.x - 162.4, plainDet.y - 98.2) < 1.0);
  assert.ok(Math.abs(plainDet.diamPx - 14.0) < 1.6);

  // 2. Two concentric bullseye stickers (white ring r=14, black core r=7, spaced 80 px apart = 10 cm -> 8 px/cm)
  const bullGray = new Uint8Array(w * h).fill(135);
  drawCircle(bullGray, 160, 72, 14, 246);
  drawCircle(bullGray, 160, 72, 7, 18);
  drawCircle(bullGray, 160, 152, 14, 246);
  drawCircle(bullGray, 160, 152, 7, 18);

  const autoFound = autoDetectBullseyeDots(bullGray, w, h, { isGray: true, maxDots: 2 });
  assert.equal(autoFound.length, 2, "Should auto-detect both concentric bullseye dots");
  assert.equal(autoFound[0].isBullseye, true);
  assert.ok(autoFound[0].y < autoFound[1].y, "Primary dot should be ordered above secondary dot");

  const tracker = new RoundDotTracker();
  const res = tracker.update(bullGray, w, h, 1000, { autoBullseye: true });
  assert.ok(res.primary && res.secondary);

  const sc2 = computeDotScalePxPerCm({
    primary: res.primary,
    secondary: res.secondary,
    stageW: w,
    stageH: h,
    dotSizeMm: 10,
    dotSpacingCm: 10,
  });
  assert.ok(Math.abs(sc2.pxPerCm - 8.0) < 0.3, `2-dot spacing px/cm=${sc2.pxPerCm} should equal 8.0`);

  // Verify optical marker calibration plugs cleanly into computePlacementMetrics
  const leadItems = META.ecgLeads.map(l => ({ ...l, code: l.id, altCode: l.iec, color: l.ahaColor, localPos: l.pos }));
  const mMarker = computePlacementMetrics({
    leads: leadItems,
    ecgMode: "12-std",
    calMode: "marker",
    markerPxPerCm: 16.0,
    markerLabel: "TAG #0 (30 mm)",
    rawPxPerModelCm: 16.0,
  });
  assert.ok(Math.abs(mMarker.pxPerCm - 16.0) < 1e-6);
  assert.match(mMarker.basisLabel, /TAG #0 \(30 mm\)/);

  // Verify 1:1 Printable Sticker Sheet SVG includes millimeter units, ruler, all 3 tags, and bullseyes
  const svg = buildStickerSheetSvg();
  assert.match(svg, /width="204mm" height="272mm"/);
  assert.match(svg, /10\.0 cm \(100 mm\)/);
  assert.match(svg, /data-tag-id="0"/);
  assert.match(svg, /data-tag-id="1"/);
  assert.match(svg, /data-tag-id="2"/);
  assert.match(svg, /data-bullseye-core-mm="10"/);
});


