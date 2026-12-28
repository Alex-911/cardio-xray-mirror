// Clinical ECG bedside placement protocol, anthropometric scaling,
// live capture-readiness checks, 2-point sternum anchoring math,
// and real-world cm placement calculations.

export const SUPRASTERNAL_NOTCH_LOCAL = [0, 12.2, 5.68];
export const STERNAL_ANGLE_LOCAL = [0, 7.7, 8.77]; // Angle of Louis (manubriosternal joint / 2nd rib)
export const XIPHOID_LOCAL = [0, -4.8, 11.64];
export const MCL_TOP_LOCAL = [8.36, 11.6, 5.4];
export const MCL_BOT_LOCAL = [8.36, -12.0, 11.8];
export const AAL_TOP_LOCAL = [12.98, 4.2, 9.0];
export const AAL_BOT_LOCAL = [12.98, -12.0, 9.0];
export const MAL_TOP_LOCAL = [16.57, 4.2, 0.0];
export const MAL_BOT_LOCAL = [16.57, -12.0, 0.0];
export const REF_SHOULDER_MODEL_CM = 34.76; // META.anchors[11][0] - META.anchors[12][0]

export const ANGLE_SPECS = {
  front: {
    key: "front",
    shortLabel: "Front (0°)",
    title: "1. FRONT VIEW (0°)",
    focusText: "Best for V1–V4, RA, LA",
    instruction: "Square camera straight-on (0°) over/in front of the sternum.",
    primaryLeads: ["V1", "V2", "V3", "V4", "RA", "LA", "RL", "LL"],
    demoYaw: 0.04,
    demoPitch: -0.02,
  },
  oblique: {
    key: "oblique",
    shortLabel: "Front-Side (45°)",
    title: "2. FRONT-SIDE OBLIQUE (45°)",
    focusText: "Best for V3, V4, V5",
    instruction: "Turn patient ~45° right (or move camera ~45° left) so left front-side chest faces camera.",
    primaryLeads: ["V2", "V3", "V4", "V5", "LA"],
    demoYaw: -0.76,
    demoPitch: -0.02,
  },
  side: {
    key: "side",
    shortLabel: "Left Side (90°)",
    title: "3. LEFT SIDE / LATERAL (90°)",
    focusText: "Best for V5, V6 & Axillary Lines",
    instruction: "Turn patient ~80–90° (or move camera to left side) so left armpit & lateral ribs face camera.",
    primaryLeads: ["V4", "V5", "V6"],
    demoYaw: -1.42,
    demoPitch: -0.02,
  },
};

export const LEAD_BEST_VIEW = {
  V1: "Front",
  V2: "Front",
  V3: "Front / 45°",
  V4: "Front / 45°",
  V5: "45° / Side",
  V6: "Left Side",
  RA: "Front",
  LA: "Front / 45°",
  RL: "Front",
  LL: "Front",
};

// Clinical bedside placement sequence:
// Place V1 & V2 (4th ICS sternal borders) -> V4 (5th ICS L-MCL) -> V3 (midway V2-V4)
// -> V6 (mid-axillary, horizontal with V4) -> V5 (anterior axillary, midway V4-V6).
export const BEDSIDE_SEQUENCE_PRECORDIAL = ["V1", "V2", "V4", "V3", "V6", "V5"];
export const BEDSIDE_SEQUENCE_TORSO_8 = ["V1", "V2", "V4", "V3", "V6", "V5", "RA", "LA"];
export const BEDSIDE_SEQUENCE_TORSO_10 = ["V1", "V2", "V4", "V3", "V6", "V5", "RA", "LA", "RL", "LL"];

export const ECG_PROTOCOLS = {
  "12-std": {
    id: "12-std",
    shortLabel: "12-Lead Std",
    badge: "12-Lead (Std)",
    title: "Standard Resting 12-Lead ECG (6 Chest + 4 Distal Limb)",
    order: BEDSIDE_SEQUENCE_PRECORDIAL,
    limbMode: "distal",
    limbSummaryAha: "Distal limbs: RA (right arm/wrist), LA (left arm/wrist), RL (right leg/ankle), LL (left leg/ankle).",
    limbSummaryIec: "Distal limbs: R (right arm/wrist), L (left arm/wrist), N (right leg/ankle), F (left leg/ankle).",
  },
  "10-torso": {
    id: "10-torso",
    shortLabel: "10-Torso (ML)",
    badge: "10-Lead (ML)",
    title: "Mason-Likar Torso 10-Electrode ECG (Monitoring / Stress)",
    order: BEDSIDE_SEQUENCE_TORSO_10,
    limbMode: "torso",
    limbSummaryAha: "Mason-Likar torso limb pads (RA, LA below clavicles; RL, LL above iliac crests). Note: may slightly shift frontal axis vs resting distal limb leads.",
    limbSummaryIec: "Mason-Likar torso limb pads (R, L below clavicles; N, F above iliac crests). Note: may slightly shift frontal axis vs resting distal limb leads.",
  },
  "8-torso": {
    id: "8-torso",
    shortLabel: "8-Torso",
    badge: "8-Lead Torso",
    title: "8-Electrode Upper Torso Map (V1–V6 + RA, LA)",
    order: BEDSIDE_SEQUENCE_TORSO_8,
    limbMode: "torso",
    limbSummaryAha: "Includes upper torso reference pads RA & LA below clavicles.",
    limbSummaryIec: "Includes upper torso reference pads R & L below clavicles.",
  },
};

export const DISTAL_LIMB_LEADS = [
  { id: "RA", iec: "R", ahaColor: "#f8fafc", iecColor: "#ef4444", site: "Right wrist / inner forearm (avoid bony prominence)" },
  { id: "LA", iec: "L", ahaColor: "#94a3b8", iecColor: "#facc15", site: "Left wrist / inner forearm (symmetric with RA)" },
  { id: "RL", iec: "N", ahaColor: "#22c55e", iecColor: "#1e293b", site: "Right inner ankle / lower leg (ground / neutral)" },
  { id: "LL", iec: "F", ahaColor: "#ef4444", iecColor: "#22c55e", site: "Left inner ankle / lower leg (symmetric with RL)" },
];

export const SHOULDER_TO_HEIGHT_RATIO = {
  male: 0.212,
  female: 0.198,
};

export function getShoulderRatioForSex(sex) {
  return sex === "female" ? SHOULDER_TO_HEIGHT_RATIO.female : SHOULDER_TO_HEIGHT_RATIO.male;
}

export function getProtocolSpec(ecgMode) {
  return ECG_PROTOCOLS[ecgMode] || ECG_PROTOCOLS["12-std"];
}

/**
 * Filter and sort leads in real bedside clinical placement order.
 */
export function getOrderedLeadsForProtocol(allLeads, ecgMode) {
  if (!Array.isArray(allLeads) || !allLeads.length) return [];
  const spec = getProtocolSpec(ecgMode);
  const byId = new Map(allLeads.map(l => [l.id, l]));
  const ordered = [];
  for (const id of spec.order) {
    if (byId.has(id)) ordered.push(byId.get(id));
  }
  return ordered;
}

const CLINICAL_TIPS = {
  V1: {
    palpation: "Find the Angle of Louis (bony ridge ~4.5 cm below SN) = 2nd rib. Walk fingers down 2 spaces to the 4th intercostal space, right sternal border.",
    caution: "Most common error: placing too high (2nd/3rd ICS), which creates false anterior/septal changes.",
    femaleNote: null,
  },
  V2: {
    palpation: "Directly across the sternum from V1 in the 4th intercostal space at the left sternal border.",
    caution: "Confirm V1 and V2 sit level horizontally across the sternum.",
    femaleNote: null,
  },
  V4: {
    palpation: "Place V4 BEFORE V3: slide one space down from V2 to the 5th intercostal space, aligned vertically with the midpoint of the left clavicle (L-MCL).",
    caution: "Do not rely on nipple position—always use the left midclavicular line and 5th ICS.",
    femaleNote: "Gently lift the left breast and place V4 on the chest wall in the inframammary crease—not over breast tissue.",
  },
  V3: {
    palpation: "Place midway on a straight diagonal line directly between V2 and V4 (typically over the 5th left rib).",
    caution: "Always place V2 and V4 first so V3 bisects them accurately.",
    femaleNote: "Keep on the chest wall along the V2–V4 midpoint; avoid shifting laterally onto breast tissue.",
  },
  V6: {
    palpation: "Place V6 BEFORE V5: follow a strict horizontal line from V4 around to the left mid-axillary line (center of armpit).",
    caution: "Keep strictly horizontal with V4—do NOT curve upward following the 5th rib.",
    femaleNote: "Keep level with V4 on the lateral chest wall at the mid-axillary line.",
  },
  V5: {
    palpation: "Place midway between V4 and V6 on the left anterior axillary line (front fold of armpit), horizontal with V4 & V6.",
    caution: "Check that V4, V5, and V6 form a clean horizontal band around the left lateral chest.",
    femaleNote: "Place under the lateral breast fold on the chest wall, level with V4 and V6.",
  },
  RA: {
    palpation: "Mason-Likar torso position: right infraclavicular fossa, 2–3 cm below the outer clavicle (soft tissue, not bone).",
    caution: "Verify Patient Right vs Left to prevent RA/LA limb reversal.",
    femaleNote: null,
  },
  LA: {
    palpation: "Mason-Likar torso position: left infraclavicular fossa, symmetric with RA below the outer left clavicle.",
    caution: "Keep symmetric with RA and clear of the deltoid muscle belly to reduce movement artifact.",
    femaleNote: null,
  },
  RL: {
    palpation: "Mason-Likar lower right torso: right lower abdomen / flank just above the iliac crest (neutral ground).",
    caution: "Avoid bony iliac crest prominence for better pad adhesion.",
    femaleNote: null,
  },
  LL: {
    palpation: "Mason-Likar lower left torso: left lower abdomen / flank just above the iliac crest, symmetric with RL.",
    caution: "Keep symmetric with RL; for standard resting 12-lead ECG use distal ankles/legs instead.",
    femaleNote: null,
  },
};

export function getClinicalLeadGuidance(lead, opts = {}) {
  if (!lead) return null;
  const { sex = "male", colorStd = "aha" } = opts;
  const tip = CLINICAL_TIPS[lead.id] || {
    palpation: lead.landmark,
    caution: "Confirm intercostal space by manual palpation.",
    femaleNote: null,
  };
  const code = colorStd === "iec" ? lead.iec : lead.id;
  const altCode = colorStd === "iec" ? lead.id : lead.iec;
  const femaleNote = sex === "female" ? tip.femaleNote : null;
  const voiceParts = [`Place ${code}.`, tip.palpation];
  if (femaleNote) voiceParts.push(femaleNote);
  return {
    code,
    altCode,
    palpation: tip.palpation,
    caution: tip.caution,
    femaleNote,
    voiceText: voiceParts.join(" "),
  };
}

/**
 * Evaluate live viewfinder readiness for capturing a low-distortion ECG placement photo
 * across Front (0°), Front-Side Oblique (45°), or Left Side Lateral (90°) target angles.
 */
export function evaluateCaptureReadiness({
  found = false,
  yawDeg = 0,
  pitchDeg = 0,
  stability = 0,
  stabilizeEnabled = true,
  distanceCm = 80,
  targetAngle = "front",
}) {
  const distOk = found && distanceCm >= 30 && distanceCm <= 230;
  const framing = {
    ok: distOk,
    label: !found ? "No Torso" : distanceCm < 30 ? "Too Close" : distanceCm > 230 ? "Move Closer" : "Torso OK",
  };

  const maxPitch = 18;
  const yDeg = yawDeg || 0;
  const absYaw = Math.abs(yDeg);
  const absPitch = Math.abs(pitchDeg || 0);

  let angleOk = false;
  let angleLabel = "Angle —";
  let angleHint = "Square the camera directly over/in front of the sternum to prevent perspective error.";

  if (found) {
    if (targetAngle === "oblique") {
      // Patient turned ~45° to their right (left front chest toward camera: yaw in [-68°, -20°])
      angleOk = yDeg <= -20 && yDeg >= -68 && absPitch <= maxPitch;
      angleLabel = angleOk ? "45° OK" : yDeg > -20 ? "Turn More L" : yDeg < -68 ? "Turn Back" : "Level Tilt";
      angleHint = "Turn patient ~45° right so the left front-side chest (V3–V5) faces camera.";
    } else if (targetAngle === "side") {
      // Left side profile facing camera: yaw <= -55°
      angleOk = yDeg <= -55 && absPitch <= maxPitch;
      angleLabel = angleOk ? "Side 90° OK" : yDeg > -55 ? "Turn to Side" : "Level Tilt";
      angleHint = "Turn patient to their left side (80–90°) so the left armpit & lateral ribs face camera.";
    } else {
      const maxOblique = 16;
      angleOk = absYaw <= maxOblique && absPitch <= maxOblique;
      angleLabel = absYaw > maxOblique ? "Square Side" : absPitch > maxOblique ? "Level Tilt" : "Square OK";
    }
  }

  const angle = { ok: angleOk, label: angleLabel };

  const steadyOk = found && (!stabilizeEnabled || stability > 0.72);
  const steady = {
    ok: steadyOk,
    label: !found ? "Steady —" : steadyOk ? "Steady OK" : "Hold Still",
  };

  const ready = framing.ok && angle.ok && steady.ok;
  const passed = (framing.ok ? 1 : 0) + (angle.ok ? 1 : 0) + (steady.ok ? 1 : 0);

  let hint = "Align patient's shoulders & chest in frame.";
  if (!found) {
    hint = "Point rear camera squarely at the patient's chest.";
  } else if (!framing.ok) {
    hint = distanceCm < 30 ? "Step back slightly so both shoulders fit comfortably." : "Move closer to the patient's chest.";
  } else if (!angle.ok) {
    hint = angleHint;
  } else if (!steady.ok) {
    hint = "Hold steady for 1 second to lock anti-shake…";
  } else {
    hint = targetAngle === "front"
      ? "Aligned & steady — tap Capture Guide to lock patient blueprint."
      : `Aligned for ${ANGLE_SPECS[targetAngle]?.shortLabel || targetAngle} — tap Snap Angle!`;
  }

  return {
    ready,
    score: passed / 3,
    checks: { framing, angle, steady },
    hint,
  };
}

/**
 * Compute 2D similarity transform mapping (origSn -> newSn, origXiph -> newXiph).
 * Returns { scale, cos, sin, origSn, newSn, valid } for re-anchoring projected landmarks.
 */
export function buildSternumAnchorTransform(origSn, origXiph, newSn, newXiph) {
  if (!origSn || !origXiph || !newSn || !newXiph) {
    return { scale: 1, cos: 1, sin: 0, origSn, newSn: origSn, valid: false };
  }
  const v0x = origXiph.x - origSn.x;
  const v0y = origXiph.y - origSn.y;
  const v1x = newXiph.x - newSn.x;
  const v1y = newXiph.y - newSn.y;
  const len0 = Math.hypot(v0x, v0y);
  const len1 = Math.hypot(v1x, v1y);
  if (len0 < 8 || len1 < 8) {
    return { scale: 1, cos: 1, sin: 0, origSn, newSn: origSn, valid: false };
  }
  const rawScale = len1 / len0;
  const scale = Math.max(0.45, Math.min(2.2, rawScale));
  const a0 = Math.atan2(v0y, v0x);
  const a1 = Math.atan2(v1y, v1x);
  const dTheta = a1 - a0;
  return {
    scale,
    cos: Math.cos(dTheta),
    sin: Math.sin(dTheta),
    origSn,
    newSn,
    valid: true,
  };
}

/**
 * Apply a 2-point sternum similarity transform to a 2D point on the captured photo.
 */
export function applySternumAnchorTransform(pt, xform) {
  if (!pt || !xform || !xform.valid) return pt;
  const rx = pt.x - xform.origSn.x;
  const ry = pt.y - xform.origSn.y;
  const sx = rx * xform.scale;
  const sy = ry * xform.scale;
  return {
    x: xform.newSn.x + (sx * xform.cos - sy * xform.sin),
    y: xform.newSn.y + (sx * xform.sin + sy * xform.cos),
  };
}

/**
 * Pure real-world ECG placement calculation in cm, supporting:
 * - Patient height + sex anthropometric scaling
 * - Measured shoulder width
 * - 2-point reference object (ID card / ruler)
 * - 2-point post-capture sternum anchor scale adjustment
 * - Selectable Reference Origin: Suprasternal Notch (sn), Angle of Louis (louis),
 *   or Custom Reference Point tapped on the patient photo (e.g. Left Nipple / Landmark)
 * - Multi-angle primary lead annotations (front, oblique, side)
 * Outputs rows ordered in real clinical placement order (V1, V2, V4, V3, V6, V5, ...).
 */
export function computePlacementMetrics({
  leads,
  ecgMode = "12-std",
  sex = "male",
  calMode = "height",
  heightCm = 172,
  shoulderCm = 36.5,
  refObjCm = 8.56,
  calibSegmentPx = 0,
  markerPxPerCm = 0,
  markerLabel = "",
  rawPxPerModelCm = 12,
  scaleX = 1,
  scaleY = 1,
  scaleZ = 1,
  anchorScale = 1,
  refOrigin = "sn",
  customRef = null,
  angleKey = "front",
  anchorXform = null,
  patientLeftOnViewerRight = true,
  frontIsLeftOnSide = true,
  flipH = false,
  width = 1000,
}) {
  const safeAnchorScale = Math.max(0.45, Math.min(2.2, anchorScale || 1));
  const effectiveRawPxPerModelCm = Math.max(0.5, rawPxPerModelCm * safeAnchorScale);
  const modelShCm = REF_SHOULDER_MODEL_CM * scaleX;

  let unitRatio = 1.0;
  let pxPerCm = effectiveRawPxPerModelCm;
  let basisLabel = "";

  if (calMode === "marker" && markerPxPerCm > 0.5) {
    pxPerCm = markerPxPerCm;
    unitRatio = effectiveRawPxPerModelCm / pxPerCm;
    const estSh = (modelShCm * unitRatio).toFixed(1);
    basisLabel = `${markerLabel || "Skin Marker"} (Auto Scale) · Est. Shoulders ${estSh} cm`;
  } else if (calMode === "object" && calibSegmentPx > 6 && refObjCm > 0) {
    pxPerCm = calibSegmentPx / refObjCm;
    unitRatio = effectiveRawPxPerModelCm / pxPerCm;
    const estSh = (modelShCm * unitRatio).toFixed(1);
    basisLabel = `Ref Object (${refObjCm} cm) · Est. Shoulders ${estSh} cm`;
  } else {
    const ratio = getShoulderRatioForSex(sex);
    const targetShCm = calMode === "shoulder" ? shoulderCm : heightCm * ratio;
    unitRatio = targetShCm / Math.max(10, modelShCm);
    pxPerCm = effectiveRawPxPerModelCm / Math.max(0.25, unitRatio);
    if (calMode === "shoulder") {
      basisLabel = `Measured Shoulders ${targetShCm.toFixed(1)} cm`;
    } else if (calMode === "marker") {
      basisLabel = `No optical marker locked (fallback: Height ${Math.round(heightCm)} cm)`;
    } else if (calMode === "object") {
      basisLabel = `Awaiting 2-pt card/ruler drag (Height ${Math.round(heightCm)} cm · ${sex === "female" ? "Female" : "Male"})`;
    } else {
      basisLabel = `Height ${Math.round(heightCm)} cm (${sex === "female" ? "Female" : "Male"}) · Est. Shoulders ${targetShCm.toFixed(1)} cm`;
    }
  }

  const toReal3D = localPos => [
    localPos[0] * scaleX * unitRatio,
    localPos[1] * scaleY * unitRatio,
    localPos[2] * scaleZ * unitRatio,
  ];

  const sn3 = toReal3D(SUPRASTERNAL_NOTCH_LOCAL);
  const aol3 = toReal3D(STERNAL_ANGLE_LOCAL);
  const xiph3 = toReal3D(XIPHOID_LOCAL);
  const malTop3 = toReal3D(MAL_TOP_LOCAL);
  const sternalAngleDownCm = sn3[1] - aol3[1];
  const sternumLenCm = sn3[1] - xiph3[1];

  const orderedLeads = getOrderedLeadsForProtocol(leads, ecgMode);
  const realById = {};
  for (const l of orderedLeads) {
    realById[l.id] = toReal3D(l.localPos || l.pos);
  }

  const chestArcDist = (pA, pB) => {
    if (!pA || !pB) return null;
    const dx = pB[0] - pA[0];
    const dy = pB[1] - pA[1];
    const dz = pB[2] - pA[2];
    const chord = Math.hypot(dx, dy, dz);
    const arcBoost = Math.abs(dz) > 2.0 ? 1.055 : 1.015;
    return chord * arcBoost;
  };

  const useCustomRef = refOrigin === "custom" && Boolean(customRef);
  const originName = useCustomRef
    ? customRef.label
    : refOrigin === "louis"
      ? "Angle of Louis (2nd Rib)"
      : "Suprasternal Notch (SN)";
  const originShort = useCustomRef
    ? customRef.label
    : refOrigin === "louis"
      ? "AoL 2nd Rib"
      : "SN";

  const spec = ANGLE_SPECS[angleKey] || ANGLE_SPECS.front;
  const toDispX = pt => (flipH ? width - pt.x : pt.x);

  const rows = orderedLeads.map((l, stepIdx) => {
    const r3 = realById[l.id];
    const downSnCm = sn3[1] - r3[1];
    const downAolCm = aol3[1] - r3[1];
    const downArmpitCm = malTop3[1] - r3[1];

    // Lateral chest-surface distance from Midsternal Line (curves around V4 -> V5 -> V6)
    let latCm = Math.abs(r3[0]);
    if (l.id === "V5" && realById.V4) {
      latCm = Math.abs(realById.V4[0]) + chestArcDist(realById.V4, r3);
    } else if (l.id === "V6" && realById.V4 && realById.V5) {
      latCm = Math.abs(realById.V4[0]) + chestArcDist(realById.V4, realById.V5) + chestArcDist(realById.V5, r3);
    }
    const side = r3[0] < -0.2 ? "R" : r3[0] > 0.2 ? "L" : "Mid";

    // Clinical step-by-step tape instructions matching real V1->V2->V4->V3->V6->V5 order
    let stepCm = null;
    let stepText = "—";
    if (l.id === "V1") {
      stepCm = Math.abs(r3[0]);
      stepText = `${stepCm.toFixed(1)} cm R of midline`;
    } else if (l.id === "V2" && realById.V1) {
      stepCm = chestArcDist(realById.V1, r3);
      stepText = `${stepCm.toFixed(1)} cm L of V1`;
    } else if (l.id === "V4") {
      stepCm = Math.abs(r3[0]);
      stepText = `${stepCm.toFixed(1)} cm L on L-MCL`;
    } else if (l.id === "V3" && realById.V2 && realById.V4) {
      stepCm = chestArcDist(realById.V2, realById.V4) * 0.5;
      stepText = `Midway V2–V4 (${stepCm.toFixed(1)} cm)`;
    } else if (l.id === "V6" && realById.V4 && realById.V5) {
      stepCm = chestArcDist(realById.V4, realById.V5) + chestArcDist(realById.V5, r3);
      stepText = `${stepCm.toFixed(1)} cm around from V4`;
    } else if (l.id === "V5" && realById.V4) {
      stepCm = chestArcDist(realById.V4, r3);
      stepText = `Midway V4–V6 (${stepCm.toFixed(1)} cm)`;
    } else if (l.id === "RA") {
      stepCm = chestArcDist(sn3, r3);
      stepText = `${stepCm.toFixed(1)} cm R from SN`;
    } else if (l.id === "LA") {
      stepCm = chestArcDist(sn3, r3);
      stepText = `${stepCm.toFixed(1)} cm L from SN`;
    } else if (l.id === "RL" || l.id === "LL") {
      stepCm = Math.abs(r3[0]);
      stepText = `${stepCm.toFixed(1)} cm ${side} of midline`;
    }

    const downActiveCm = refOrigin === "louis" ? downAolCm : downSnCm;
    let vertText = `${Math.abs(downActiveCm).toFixed(1)} cm${refOrigin === "louis" ? (downActiveCm >= 0 ? " ↓" : " ↑") : ""}`;
    let horizText = `${latCm.toFixed(1)} cm ${side}`;
    let displayStepText = stepText;
    let customDxCm = 0, customDyCm = 0, customDistCm = 0;

    if (useCustomRef && l.pt) {
      const leadPt = anchorXform && anchorXform.valid ? applySternumAnchorTransform(l.pt, anchorXform) : l.pt;
      const refDxDisp = toDispX(leadPt) - toDispX(customRef);
      const refDyDisp = leadPt.y - customRef.y; // + = down
      const anatDxPx = patientLeftOnViewerRight ? refDxDisp : -refDxDisp;
      customDxCm = anatDxPx / Math.max(0.5, pxPerCm);
      customDyCm = refDyDisp / Math.max(0.5, pxPerCm);
      customDistCm = Math.hypot(customDxCm, customDyCm);

      vertText = `${Math.abs(customDyCm).toFixed(1)} cm ${customDyCm >= 0 ? "↓" : "↑"}`;
      if (angleKey === "side") {
        const antPx = frontIsLeftOnSide ? -refDxDisp : refDxDisp;
        const antCm = antPx / Math.max(0.5, pxPerCm);
        horizText = `${Math.abs(antCm).toFixed(1)} cm ${antCm >= 0 ? "Ant" : "Post"}`;
      } else {
        horizText = `${Math.abs(customDxCm).toFixed(1)} cm ${customDxCm >= 0 ? "L" : "R"}`;
      }
      displayStepText = `${customDistCm.toFixed(1)} cm direct`;
    }

    return {
      ...l,
      stepNumber: stepIdx + 1,
      real3D: r3,
      downSnCm,
      downAolCm,
      downArmpitCm,
      latCm,
      side,
      stepCm,
      stepText,
      vertText,
      horizText,
      displayStepText,
      customDxCm,
      customDyCm,
      customDistCm,
      isPrimaryForAngle: spec.primaryLeads.includes(l.id),
      bestView: LEAD_BEST_VIEW[l.id] || "Front",
    };
  });

  return {
    unitRatio,
    pxPerCm,
    basisLabel,
    originName,
    originShort,
    useCustomRef,
    sternalAngleDownCm,
    sternumLenCm,
    rows,
    sn3,
    aol3,
    xiph3,
  };
}
