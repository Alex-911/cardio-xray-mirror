// Detailed Measurable ECG Placement Blueprint Generator & Interactive Caliper Tool
// Captures the live/frozen person + 3D thoracic X-Ray layer, calibrates real-world cm
// (by Patient Height, Shoulder Width, or 2-Point Reference Object), draws anatomical
// reference lines (Suprasternal Notch, Midsternal Line, Midclavicular Line, 10 cm Scale Bar),
// supports interactive 2-point cm/mm measuring, and exports a high-resolution clinical PNG sheet.

const SUPRASTERNAL_NOTCH_LOCAL = [0, 12.4, 7.6];
const XIPHOID_LOCAL = [0, -4.8, 11.0];
const MCL_TOP_LOCAL = [8.36, 11.6, 5.2];
const MCL_BOT_LOCAL = [8.36, -12.0, 11.6];
const REF_SHOULDER_MODEL_CM = 34.76; // META.anchors[11][0] - META.anchors[12][0]

function isLightHex(hex) {
  const n = parseInt(String(hex || "#ffffff").replace("#", ""), 16);
  const r = (n >> 16) & 255;
  const g = (n >> 8) & 255;
  const b = n & 255;
  return r * 0.299 + g * 0.587 + b * 0.114 > 155;
}

function drawCoverImage(ctx, source, srcW, srcH, dstW, dstH, mirrorX) {
  const srcAr = srcW / srcH;
  const dstAr = dstW / dstH;
  let sx = 0, sy = 0, sw = srcW, sh = srcH;
  if (srcAr > dstAr) {
    sw = srcH * dstAr;
    sx = (srcW - sw) * 0.5;
  } else {
    sh = srcW / dstAr;
    sy = (srcH - sh) * 0.5;
  }
  ctx.save();
  if (mirrorX) {
    ctx.translate(dstW, 0);
    ctx.scale(-1, 1);
  }
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, dstW, dstH);
  ctx.restore();
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function drawPillTag(ctx, text, x, y, opts = {}) {
  const {
    bg = "rgba(6, 11, 20, 0.88)",
    border = "rgba(103, 213, 255, 0.65)",
    color = "#eef3fa",
    font = '600 11px "JetBrains Mono", ui-monospace, monospace',
    padX = 6,
    padY = 3,
    align = "center",
  } = opts;
  ctx.save();
  ctx.font = font;
  const tw = ctx.measureText(text).width;
  const bw = tw + padX * 2;
  const bh = 16 + padY;
  let bx = x - bw * 0.5;
  if (align === "left") bx = x;
  if (align === "right") bx = x - bw;
  const by = y - bh * 0.5;

  drawRoundedRect(ctx, bx, by, bw, bh, 5);
  ctx.fillStyle = bg;
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, bx + bw * 0.5, by + bh * 0.5 + 0.5);
  ctx.restore();
}

export class GuideCaptureController {
  constructor(dom) {
    this.dialog = dom.dialog;
    this.canvas = dom.canvas;
    this.ctx = dom.canvas.getContext("2d");
    this.tableBody = dom.tableBody;
    this.summaryEl = dom.summaryEl;
    this.scaleBadgeEl = dom.scaleBadgeEl;
    this.toolHintEl = dom.toolHintEl;
    this.printImg = dom.printImg;

    // Controls
    this.calModeEl = dom.calModeEl;
    this.heightRow = dom.heightRow;
    this.heightInput = dom.heightInput;
    this.shoulderRow = dom.shoulderRow;
    this.shoulderInput = dom.shoulderInput;
    this.refObjRow = dom.refObjRow;
    this.refPresetEl = dom.refPresetEl;
    this.refCmInput = dom.refCmInput;

    this.chkXray = dom.chkXray;
    this.chkGuides = dom.chkGuides;
    this.chkScaleBar = dom.chkScaleBar;
    this.chkFlip = dom.chkFlip;

    this.btnToolMeasure = dom.btnToolMeasure;
    this.btnToolCalib = dom.btnToolCalib;
    this.btnClearRuler = dom.btnClearRuler;
    this.btnDownloadPng = dom.btnDownloadPng;
    this.btnPrintPdf = dom.btnPrintPdf;
    this.btnClose = dom.btnClose;
    this.btnCloseFoot = dom.btnCloseFoot;

    this.snapshot = null;
    this.calMode = "height"; // "height" | "shoulder" | "object"
    this.heightCm = 172;
    this.shoulderCm = 36.5;
    this.refObjCm = 8.56; // ISO/IEC 7810 ID-1 credit/ID card width

    this.showXray = true;
    this.showGuides = true;
    this.showScaleBar = true;
    this.flipH = false;

    this.activeTool = "measure"; // "measure" | "calibrate"
    this.measurements = [];      // [{ a: {x, y}, b: {x, y} }] in snapshot stage coords (0..W, 0..H)
    this.calibSegment = null;    // { a: {x, y}, b: {x, y} } in snapshot stage coords
    this.draftSeg = null;
    this.dragging = false;

    this.onCloseCallback = null;
    this._bindEvents();
  }

  _bindEvents() {
    this.calModeEl.addEventListener("change", () => {
      this.calMode = this.calModeEl.value;
      if (this.calMode === "object") {
        this.activeTool = "calibrate";
      } else if (this.activeTool === "calibrate") {
        this.activeTool = "measure";
      }
      this._syncControls();
      this.render();
    });

    this.heightInput.addEventListener("input", () => {
      const v = parseFloat(this.heightInput.value);
      if (Number.isFinite(v) && v >= 90 && v <= 240) {
        this.heightCm = v;
        this.shoulderCm = +(v * 0.212).toFixed(1);
        this.shoulderInput.value = String(this.shoulderCm);
        this.render();
      }
    });

    this.shoulderInput.addEventListener("input", () => {
      const v = parseFloat(this.shoulderInput.value);
      if (Number.isFinite(v) && v >= 20 && v <= 65) {
        this.shoulderCm = v;
        this.render();
      }
    });

    this.refPresetEl.addEventListener("change", () => {
      const val = parseFloat(this.refPresetEl.value);
      if (Number.isFinite(val) && val > 0) {
        this.refObjCm = val;
        this.refCmInput.value = String(val);
        this.render();
      }
    });

    this.refCmInput.addEventListener("input", () => {
      const v = parseFloat(this.refCmInput.value);
      if (Number.isFinite(v) && v >= 1 && v <= 100) {
        this.refObjCm = v;
        this.render();
      }
    });

    this.chkXray.addEventListener("change", () => { this.showXray = this.chkXray.checked; this.render(); });
    this.chkGuides.addEventListener("change", () => { this.showGuides = this.chkGuides.checked; this.render(); });
    this.chkScaleBar.addEventListener("change", () => { this.showScaleBar = this.chkScaleBar.checked; this.render(); });
    this.chkFlip.addEventListener("change", () => {
      this.flipH = this.chkFlip.checked;
      this.render();
    });

    this.btnToolMeasure.addEventListener("click", () => {
      this.activeTool = "measure";
      this._syncControls();
    });

    this.btnToolCalib.addEventListener("click", () => {
      this.calMode = "object";
      this.calModeEl.value = "object";
      this.activeTool = "calibrate";
      this._syncControls();
      this.render();
    });

    this.btnClearRuler.addEventListener("click", () => {
      this.measurements = [];
      this.draftSeg = null;
      this.render();
    });

    this.btnDownloadPng.addEventListener("click", () => this.downloadDetailedPng());
    this.btnPrintPdf.addEventListener("click", () => this.printSheet());

    const closeHandler = () => {
      if (this.dialog.open) this.dialog.close();
    };
    this.btnClose.addEventListener("click", closeHandler);
    this.btnCloseFoot.addEventListener("click", closeHandler);
    this.dialog.addEventListener("close", () => {
      if (typeof this.onCloseCallback === "function") this.onCloseCallback();
    });

    // Pointer interaction on blueprint canvas (2-point ruler & object calibration)
    const toCanvasPt = e => {
      const r = this.canvas.getBoundingClientRect();
      const scaleX = this.snapshot.width / Math.max(1, r.width);
      const scaleY = this.snapshot.height / Math.max(1, r.height);
      const dispX = Math.max(0, Math.min(this.snapshot.width, (e.clientX - r.left) * scaleX));
      const dispY = Math.max(0, Math.min(this.snapshot.height, (e.clientY - r.top) * scaleY));
      // Store unflipped coordinates so toggling Flip H keeps lines locked to body
      return {
        x: this.flipH ? this.snapshot.width - dispX : dispX,
        y: dispY,
      };
    };

    this.canvas.addEventListener("pointerdown", e => {
      if (!this.snapshot) return;
      e.preventDefault();
      const pt = toCanvasPt(e);
      this.dragging = true;
      this.draftSeg = { a: pt, b: pt };
      try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      this.render();
    });

    this.canvas.addEventListener("pointermove", e => {
      if (!this.dragging || !this.draftSeg || !this.snapshot) return;
      this.draftSeg.b = toCanvasPt(e);
      this.render();
    });

    const finishDrag = () => {
      if (!this.dragging || !this.draftSeg || !this.snapshot) return;
      this.dragging = false;
      const seg = this.draftSeg;
      this.draftSeg = null;
      const len = Math.hypot(seg.b.x - seg.a.x, seg.b.y - seg.a.y);
      if (len >= 8) {
        if (this.activeTool === "calibrate") {
          this.calibSegment = seg;
          this.calMode = "object";
          this.calModeEl.value = "object";
          // Switch back to measure after calibrating so next drag measures body distances
          this.activeTool = "measure";
          this._syncControls();
        } else {
          if (this.measurements.length >= 6) this.measurements.shift();
          this.measurements.push(seg);
        }
      }
      this.render();
    };

    this.canvas.addEventListener("pointerup", finishDrag);
    this.canvas.addEventListener("pointercancel", () => {
      this.dragging = false;
      this.draftSeg = null;
      this.render();
    });
  }

  _syncControls() {
    this.heightRow.hidden = this.calMode !== "height";
    this.shoulderRow.hidden = this.calMode !== "shoulder";
    this.refObjRow.hidden = this.calMode !== "object";
    this.btnToolMeasure.setAttribute("aria-pressed", String(this.activeTool === "measure"));
    this.btnToolCalib.setAttribute("aria-pressed", String(this.activeTool === "calibrate"));
    this.chkXray.checked = this.showXray;
    this.chkGuides.checked = this.showGuides;
    this.chkScaleBar.checked = this.showScaleBar;
    this.chkFlip.checked = this.flipH;
    this.calModeEl.value = this.calMode;
    this.heightInput.value = String(this.heightCm);
    this.shoulderInput.value = String(this.shoulderCm);
    this.refCmInput.value = String(this.refObjCm);

    if (this.activeTool === "calibrate") {
      this.toolHintEl.textContent = `Drag across a known object (e.g. ${this.refObjCm} cm card or ruler) in the photo to lock exact scale.`;
    } else {
      this.toolHintEl.textContent = "Drag anywhere on the chest image to measure real distance in cm & mm.";
    }
  }

  /**
   * Capture current stage snapshot and open the measurable ECG blueprint dialog.
   */
  captureAndOpen(ctx) {
    const {
      width,
      height,
      mode,
      mirrored,
      video,
      photoStage,
      glCanvas,
      renderCleanXray,
      projectLocal,
      leads,
      leadPreset,
      colorStd,
      posture,
      scaleX,
      scaleY,
      scaleZ,
      anchors,
      onClose,
    } = ctx;

    this.onCloseCallback = onClose || null;

    // Limit internal blueprint resolution cleanly while keeping sharp detail
    const maxDim = 1120;
    const scaleRatio = Math.min(1.5, maxDim / Math.max(width, height));
    const capW = Math.max(320, Math.round(width * scaleRatio));
    const capH = Math.max(240, Math.round(height * scaleRatio));
    const ptScaleX = capW / width;
    const ptScaleY = capH / height;

    // 1. Capture clean background image (video frame, scanned photo, or studio backdrop)
    const bgCanvas = document.createElement("canvas");
    bgCanvas.width = capW;
    bgCanvas.height = capH;
    const bgCtx = bgCanvas.getContext("2d");

    if (mode === "live" && video && video.readyState >= 2 && video.videoWidth > 0) {
      drawCoverImage(bgCtx, video, video.videoWidth, video.videoHeight, capW, capH, mirrored);
    } else if (mode === "photo" && photoStage && photoStage.naturalWidth > 0) {
      drawCoverImage(bgCtx, photoStage, photoStage.naturalWidth, photoStage.naturalHeight, capW, capH, mirrored);
    } else {
      const grad = bgCtx.createRadialGradient(capW * 0.5, capH * 0.44, 10, capW * 0.5, capH * 0.44, Math.max(capW, capH) * 0.7);
      grad.addColorStop(0, "#122138");
      grad.addColorStop(0.7, "#080d16");
      grad.addColorStop(1, "#04070d");
      bgCtx.fillStyle = grad;
      bgCtx.fillRect(0, 0, capW, capH);
    }

    // 2. Capture clean 3D thoracic X-ray anatomy layer (without 3D electrode studs to avoid overlap)
    if (typeof renderCleanXray === "function") renderCleanXray();
    const xrayCanvas = document.createElement("canvas");
    xrayCanvas.width = capW;
    xrayCanvas.height = capH;
    const xCtx = xrayCanvas.getContext("2d");
    xCtx.save();
    if (mirrored) {
      xCtx.translate(capW, 0);
      xCtx.scale(-1, 1);
    }
    xCtx.drawImage(glCanvas, 0, 0, capW, capH);
    xCtx.restore();

    const projScaled = localArr => {
      const p = projectLocal(localArr);
      return { x: p.x * ptScaleX, y: p.y * ptScaleY, ndcZ: p.ndcZ };
    };

    // Project key palpable anatomical landmarks
    const snPt = projScaled(SUPRASTERNAL_NOTCH_LOCAL);
    const xiphPt = projScaled(XIPHOID_LOCAL);
    const sh11Pt = projScaled(anchors[11]); // Patient Left shoulder
    const sh12Pt = projScaled(anchors[12]); // Patient Right shoulder
    const mclTop = projScaled(MCL_TOP_LOCAL);
    const mclBot = projScaled(MCL_BOT_LOCAL);

    // Measure projected pixels per 1.0 model-scaled cm right at the anterior chest plane (z = 12.5)
    const c0 = projScaled([0, 0, 12.5]);
    const cX10 = projScaled([10 / Math.max(0.1, scaleX), 0, 12.5]);
    const cY10 = projScaled([0, 10 / Math.max(0.1, scaleY), 12.5]);
    const rawPxPerModelCmX = Math.hypot(cX10.x - c0.x, cX10.y - c0.y) / 10;
    const rawPxPerModelCmY = Math.hypot(cY10.x - c0.x, cY10.y - c0.y) / 10;
    const rawPxPerModelCm = Math.max(1, (rawPxPerModelCmX + rawPxPerModelCmY) * 0.5);

    const capturedLeads = leads.map(item => ({
      id: item.lead.id,
      iec: item.lead.iec,
      code: item.code,
      altCode: item.altCode,
      color: item.color,
      name: item.lead.name,
      landmark: item.lead.landmark,
      view: item.lead.view,
      group: item.lead.group,
      localPos: item.lead.pos.slice(),
      pt: projScaled(item.localVecArr || item.lead.pos),
    }));

    this.snapshot = {
      width: capW,
      height: capH,
      mode,
      mirrored,
      leadPreset,
      colorStd,
      posture,
      timestamp: new Date(),
      bgCanvas,
      xrayCanvas,
      scaleX,
      scaleY,
      scaleZ,
      rawPxPerModelCm,
      snPt,
      xiphPt,
      sh11Pt,
      sh12Pt,
      mclTop,
      mclBot,
      leads: capturedLeads,
    };

    // Reset transient overlays for fresh capture
    this.measurements = [];
    this.calibSegment = null;
    this.draftSeg = null;
    this.flipH = false;
    if (this.calMode === "object") {
      this.calMode = "height";
      this.activeTool = "measure";
    }

    this.canvas.width = capW;
    this.canvas.height = capH;
    this._syncControls();
    this.render();

    if (!this.dialog.open) {
      this.dialog.showModal();
    }
  }

  /**
   * Compute calibrated physical scale (pxPerCm at chest wall, real-world cm multiplier, and lead table rows).
   */
  computeMetrics() {
    const snap = this.snapshot;
    const modelShCm = REF_SHOULDER_MODEL_CM * snap.scaleX;
    let unitRatio = 1.0;
    let pxPerCm = snap.rawPxPerModelCm;
    let basisLabel = "";

    if (this.calMode === "object" && this.calibSegment) {
      const segPx = Math.hypot(
        this.calibSegment.b.x - this.calibSegment.a.x,
        this.calibSegment.b.y - this.calibSegment.a.y
      );
      if (segPx > 6 && this.refObjCm > 0) {
        pxPerCm = segPx / this.refObjCm;
        unitRatio = snap.rawPxPerModelCm / pxPerCm;
        const estSh = (modelShCm * unitRatio).toFixed(1);
        basisLabel = `Ref Object (${this.refObjCm} cm) · Est. Shoulders ${estSh} cm`;
      }
    }

    if (!basisLabel) {
      const targetShCm = this.calMode === "shoulder" ? this.shoulderCm : this.heightCm * 0.212;
      unitRatio = targetShCm / Math.max(10, modelShCm);
      pxPerCm = snap.rawPxPerModelCm / Math.max(0.25, unitRatio);
      if (this.calMode === "shoulder") {
        basisLabel = `Measured Shoulders ${targetShCm.toFixed(1)} cm`;
      } else if (this.calMode === "object") {
        basisLabel = `Waiting for 2-pt object drag (using Height ${this.heightCm} cm)`;
      } else {
        basisLabel = `Height ${Math.round(this.heightCm)} cm · Est. Shoulders ${targetShCm.toFixed(1)} cm`;
      }
    }

    const toReal3D = localPos => [
      localPos[0] * snap.scaleX * unitRatio,
      localPos[1] * snap.scaleY * unitRatio,
      localPos[2] * snap.scaleZ * unitRatio,
    ];

    const sn3 = toReal3D(SUPRASTERNAL_NOTCH_LOCAL);

    // Build map for step-to-step tape distances
    const realById = {};
    for (const l of snap.leads) {
      realById[l.id] = toReal3D(l.localPos);
    }

    const chestArcDist = (pA, pB) => {
      if (!pA || !pB) return null;
      const dx = pB[0] - pA[0];
      const dy = pB[1] - pA[1];
      const dz = pB[2] - pA[2];
      const chord = Math.hypot(dx, dy, dz);
      // Ribcage wraps elliptically around lateral chest; slight arc correction when Δz is large
      const arcBoost = Math.abs(dz) > 2.0 ? 1.055 : 1.015;
      return chord * arcBoost;
    };

    const prevRefMap = {
      V1: { ref: "MSL", label: "from midline" },
      V2: { ref: "V1", label: "L of V1" },
      V3: { ref: "V2", label: "from V2" },
      V4: { ref: "V3", label: "from V3" },
      V5: { ref: "V4", label: "around from V4" },
      V6: { ref: "V5", label: "around from V5" },
      RA: { ref: "SN", label: "R from SN" },
      LA: { ref: "SN", label: "L from SN" },
      RL: { ref: "MSL", label: "R of midline" },
      LL: { ref: "MSL", label: "L of midline" },
    };

    const rows = snap.leads.map(l => {
      const r3 = realById[l.id];
      const downSnCm = sn3[1] - r3[1];

      // Lateral surface distance from Midsternal Line (accounts for chest wrap on V5/V6)
      let latCm = Math.abs(r3[0]);
      if (l.id === "V5" && realById.V4) {
        latCm = Math.abs(realById.V4[0]) + chestArcDist(realById.V4, r3);
      } else if (l.id === "V6" && realById.V4 && realById.V5) {
        latCm = Math.abs(realById.V4[0]) + chestArcDist(realById.V4, realById.V5) + chestArcDist(realById.V5, r3);
      }
      const side = r3[0] < -0.2 ? "R" : r3[0] > 0.2 ? "L" : "Mid";

      let stepText = "—";
      let stepCm = null;
      const spec = prevRefMap[l.id];
      if (spec) {
        if (spec.ref === "MSL") {
          stepCm = Math.abs(r3[0]);
          stepText = `${stepCm.toFixed(1)} cm ${side === "R" ? "R" : "L"} of midline`;
        } else if (spec.ref === "SN") {
          stepCm = chestArcDist(sn3, r3);
          stepText = `${stepCm.toFixed(1)} cm ${spec.label}`;
        } else if (realById[spec.ref]) {
          stepCm = chestArcDist(realById[spec.ref], r3);
          stepText = `${stepCm.toFixed(1)} cm ${spec.label}`;
        }
      }

      return {
        ...l,
        real3D: r3,
        downSnCm,
        latCm,
        side,
        stepCm,
        stepText,
      };
    });

    return {
      unitRatio,
      pxPerCm,
      basisLabel,
      rows,
      sn3,
    };
  }

  /**
   * Draw the complete annotated chest photo onto any 2D canvas context.
   */
  drawBlueprintToContext(ctx, targetW, targetH, metrics) {
    const snap = this.snapshot;
    const sx = targetW / snap.width;
    const sy = targetH / snap.height;
    const sAvg = (sx + sy) * 0.5;
    const pxPerCmScaled = metrics.pxPerCm * sAvg;

    const mapPt = p => ({
      x: (this.flipH ? snap.width - p.x : p.x) * sx,
      y: p.y * sy,
    });

    ctx.save();
    ctx.clearRect(0, 0, targetW, targetH);

    // 1. Background person photo / video frame
    ctx.save();
    if (this.flipH) {
      ctx.translate(targetW, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(snap.bgCanvas, 0, 0, targetW, targetH);
    if (this.showXray) {
      ctx.drawImage(snap.xrayCanvas, 0, 0, targetW, targetH);
    }
    ctx.restore();

    const sn = mapPt(snap.snPt);
    const xiph = mapPt(snap.xiphPt);
    const sh11 = mapPt(snap.sh11Pt); // Patient Left
    const sh12 = mapPt(snap.sh12Pt); // Patient Right
    const mclTop = mapPt(snap.mclTop);
    const mclBot = mapPt(snap.mclBot);

    const patientLeftOnViewerRight = sh11.x >= sh12.x;

    // 2. Anatomical Reference Lines & Real-cm Guides
    if (this.showGuides) {
      // Midsternal Line (MSL) extending slightly past SN and xiphoid
      const dxM = xiph.x - sn.x;
      const dyM = xiph.y - sn.y;
      const lenM = Math.hypot(dxM, dyM) || 1;
      const uxM = dxM / lenM, uyM = dyM / lenM;

      ctx.save();
      ctx.setLineDash([6 * sAvg, 5 * sAvg]);
      ctx.strokeStyle = "rgba(103, 213, 255, 0.72)";
      ctx.lineWidth = Math.max(1.3, 1.5 * sAvg);
      ctx.beginPath();
      ctx.moveTo(sn.x - uxM * 22 * sAvg, sn.y - uyM * 22 * sAvg);
      ctx.lineTo(xiph.x + uxM * 85 * sAvg, xiph.y + uyM * 85 * sAvg);
      ctx.stroke();

      // Left Midclavicular Line (MCL)
      ctx.strokeStyle = "rgba(95, 224, 192, 0.62)";
      ctx.beginPath();
      ctx.moveTo(mclTop.x, mclTop.y);
      ctx.lineTo(mclBot.x, mclBot.y);
      ctx.stroke();

      // Precordial connecting dashed guide path (V1 -> V2 -> V3 -> V4 -> V5 -> V6)
      const byId = Object.fromEntries(metrics.rows.map(r => [r.id, r]));
      const chain = ["V1", "V2", "V3", "V4", "V5", "V6"].filter(k => byId[k]);
      if (chain.length >= 2) {
        ctx.setLineDash([3 * sAvg, 3 * sAvg]);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
        ctx.lineWidth = Math.max(1.2, 1.3 * sAvg);
        ctx.beginPath();
        chain.forEach((k, idx) => {
          const p = mapPt(byId[k].pt);
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();
      }
      ctx.restore();

      // Suprasternal Notch (SN) Origin Crosshair
      const cr = 9 * sAvg;
      ctx.save();
      ctx.strokeStyle = "#67d5ff";
      ctx.lineWidth = Math.max(1.8, 2.0 * sAvg);
      ctx.beginPath();
      ctx.arc(sn.x, sn.y, cr * 0.72, 0, Math.PI * 2);
      ctx.moveTo(sn.x - cr * 1.35, sn.y);
      ctx.lineTo(sn.x + cr * 1.35, sn.y);
      ctx.moveTo(sn.x, sn.y - cr * 1.35);
      ctx.lineTo(sn.x, sn.y + cr * 1.35);
      ctx.stroke();
      ctx.restore();

      drawPillTag(ctx, "SN (0 cm Origin)", sn.x, Math.max(18 * sAvg, sn.y - 20 * sAvg), {
        bg: "rgba(4, 19, 29, 0.92)",
        border: "#67d5ff",
        color: "#8be0ff",
        font: `700 ${Math.round(10.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
      });

      // MCL label near top of line
      drawPillTag(ctx, "L-MCL", mclTop.x, Math.max(18 * sAvg, mclTop.y - 12 * sAvg), {
        bg: "rgba(6, 18, 22, 0.86)",
        border: "rgba(95, 224, 192, 0.7)",
        color: "#86f5db",
        font: `600 ${Math.round(10 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
      });

      // Key distance bracket: SN down to 4th ICS (V1/V2 level)
      if (byId.V1 && byId.V2) {
        const p1 = mapPt(byId.V1.pt);
        const p2 = mapPt(byId.V2.pt);
        const mid12 = { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
        drawPillTag(ctx, `↓ ${byId.V1.downSnCm.toFixed(1)} cm`, (sn.x + mid12.x) * 0.5, (sn.y + mid12.y) * 0.5, {
          bg: "rgba(6, 11, 20, 0.86)",
          border: "rgba(103, 213, 255, 0.55)",
          color: "#dbeafe",
          font: `600 ${Math.round(10 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
        });

        // V1-V2 span callout just above the midpoint
        drawPillTag(ctx, `↔ ${byId.V2.stepCm.toFixed(1)} cm`, mid12.x, mid12.y - 18 * sAvg, {
          bg: "rgba(6, 11, 20, 0.85)",
          border: "rgba(250, 204, 21, 0.6)",
          color: "#fef08a",
          font: `600 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
        });
      }

      // V4 vertical drop from SN callout near MCL
      if (byId.V4) {
        const p4 = mapPt(byId.V4.pt);
        drawPillTag(ctx, `5th ICS · ↓${byId.V4.downSnCm.toFixed(1)} cm`, p4.x, Math.min(targetH - 44 * sAvg, p4.y + 26 * sAvg), {
          bg: "rgba(6, 11, 20, 0.86)",
          border: "rgba(95, 224, 192, 0.6)",
          color: "#a7f3d0",
          font: `600 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
        });
      }

      // Patient Anatomical Orientation Corner Badges (Zero Left/Right confusion for staff!)
      const leftCornerLabel = patientLeftOnViewerRight ? "PATIENT RIGHT (R)" : "PATIENT LEFT (L)";
      const rightCornerLabel = patientLeftOnViewerRight ? "PATIENT LEFT (L)" : "PATIENT RIGHT (R)";
      drawPillTag(ctx, leftCornerLabel, 12 * sAvg, 18 * sAvg, {
        align: "left",
        bg: "rgba(6, 11, 20, 0.88)",
        border: "rgba(148, 163, 184, 0.5)",
        color: "#e2e8f0",
        font: `700 ${Math.round(10.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
      });
      drawPillTag(ctx, rightCornerLabel, targetW - 12 * sAvg, 18 * sAvg, {
        align: "right",
        bg: "rgba(6, 11, 20, 0.88)",
        border: "rgba(148, 163, 184, 0.5)",
        color: "#e2e8f0",
        font: `700 ${Math.round(10.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
      });
    }

    // 3. De-overlapped Clinical ECG Markers with Exact Pinpoint Crosshairs
    const markers = metrics.rows.map(r => {
      const p = mapPt(r.pt);
      return { row: r, ax: p.x, ay: p.y, bx: p.x, by: p.y };
    });

    const minDist = 30 * sAvg;
    for (let iter = 0; iter < 6; iter++) {
      for (let i = 0; i < markers.length; i++) {
        for (let j = i + 1; j < markers.length; j++) {
          const dx = markers[j].bx - markers[i].bx;
          const dy = markers[j].by - markers[i].by;
          const d = Math.hypot(dx, dy) || 0.01;
          if (d < minDist) {
            const push = (minDist - d) * 0.5;
            const ux = dx / d, uy = dy / d;
            markers[i].bx -= ux * push;
            markers[i].by -= uy * push;
            markers[j].bx += ux * push;
            markers[j].by += uy * push;
          }
        }
      }
    }

    const pad = 20 * sAvg;
    for (const m of markers) {
      m.bx = Math.max(pad, Math.min(targetW - pad, m.bx));
      m.by = Math.max(pad + 22 * sAvg, Math.min(targetH - pad - 36 * sAvg, m.by));
    }

    for (const m of markers) {
      const col = m.row.color;
      const dist = Math.hypot(m.bx - m.ax, m.by - m.ay);
      const rad = 13.5 * sAvg;

      ctx.save();
      // Exact skin-contact crosshair dot
      ctx.fillStyle = col;
      ctx.strokeStyle = "#050912";
      ctx.lineWidth = Math.max(1.5, 1.8 * sAvg);
      ctx.beginPath();
      ctx.arc(m.ax, m.ay, 4.2 * sAvg, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      if (dist > 6 * sAvg) {
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(1.5, 1.7 * sAvg);
        ctx.beginPath();
        ctx.moveTo(m.ax, m.ay);
        ctx.lineTo(m.bx, m.by);
        ctx.stroke();
      }

      // Crisp Electrode Disc
      ctx.fillStyle = "rgba(6, 11, 20, 0.94)";
      ctx.beginPath();
      ctx.arc(m.bx, m.by, rad, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = col;
      ctx.lineWidth = Math.max(2.2, 2.5 * sAvg);
      ctx.stroke();

      ctx.font = `700 ${Math.round(11 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(m.row.code, m.bx, m.by + 0.5);
      ctx.restore();
    }

    // 4. Calibration Object Segment (if drawn)
    if (this.calibSegment) {
      this._drawCaliperSegment(
        ctx,
        mapPt(this.calibSegment.a),
        mapPt(this.calibSegment.b),
        `REF ${this.refObjCm.toFixed(2).replace(/\.00$/, "")} cm`,
        "#38bdf8",
        sAvg
      );
    }

    // 5. User Interactive 2-Point Ruler Measurements (cm + mm)
    for (const seg of this.measurements) {
      const a = mapPt(seg.a), b = mapPt(seg.b);
      const distCm = Math.hypot(b.x - a.x, b.y - a.y) / Math.max(0.5, pxPerCmScaled);
      const label = `${distCm.toFixed(1)} cm (${Math.round(distCm * 10)} mm)`;
      this._drawCaliperSegment(ctx, a, b, label, "#facc15", sAvg);
    }

    // Active drag preview
    if (this.draftSeg) {
      const a = mapPt(this.draftSeg.a), b = mapPt(this.draftSeg.b);
      const distPx = Math.hypot(b.x - a.x, b.y - a.y);
      if (distPx > 4) {
        const isCal = this.activeTool === "calibrate";
        const distCm = distPx / Math.max(0.5, pxPerCmScaled);
        const label = isCal
          ? `Set = ${this.refObjCm} cm`
          : `${distCm.toFixed(1)} cm (${Math.round(distCm * 10)} mm)`;
        this._drawCaliperSegment(ctx, a, b, label, isCal ? "#38bdf8" : "#fde047", sAvg);
      }
    }

    // 6. Real-World 10 cm Scale Bar at bottom-left
    if (this.showScaleBar) {
      const barCm = pxPerCmScaled * 10 > targetW * 0.48 ? 5 : 10;
      const barW = Math.max(48 * sAvg, Math.min(targetW * 0.52, barCm * pxPerCmScaled));
      const bx = 14 * sAvg;
      const by = targetH - 30 * sAvg;
      const bh = 8 * sAvg;

      ctx.save();
      drawRoundedRect(ctx, bx - 8 * sAvg, by - 18 * sAvg, barW + 24 * sAvg, 38 * sAvg, 7 * sAvg);
      ctx.fillStyle = "rgba(6, 11, 20, 0.88)";
      ctx.fill();
      ctx.strokeStyle = "rgba(103, 213, 255, 0.45)";
      ctx.lineWidth = 1;
      ctx.stroke();

      // Alternating 1 cm blocks
      const segW = barW / barCm;
      for (let i = 0; i < barCm; i++) {
        ctx.fillStyle = i % 2 === 0 ? "#67d5ff" : "#0f172a";
        ctx.fillRect(bx + i * segW, by, segW, bh);
      }
      ctx.strokeStyle = "#cbd5e1";
      ctx.lineWidth = 1;
      ctx.strokeRect(bx, by, barW, bh);

      ctx.font = `600 ${Math.round(10 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.fillStyle = "#e2e8f0";
      ctx.textBaseline = "bottom";
      ctx.textAlign = "left";
      ctx.fillText("0", bx, by - 3 * sAvg);
      if (barCm === 10) {
        ctx.textAlign = "center";
        ctx.fillText("5 cm", bx + barW * 0.5, by - 3 * sAvg);
      }
      ctx.textAlign = "right";
      ctx.fillText(`${barCm} cm`, bx + barW, by - 3 * sAvg);
      ctx.restore();
    }

    ctx.restore();
  }

  _drawCaliperSegment(ctx, a, b, label, color, sAvg) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * 6 * sAvg;
    const ny = (dx / len) * 6 * sAvg;

    ctx.save();
    // Dark outline for high visibility over any skin/shirt tone
    ctx.strokeStyle = "rgba(4, 8, 16, 0.9)";
    ctx.lineWidth = Math.max(4, 4.4 * sAvg);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, 2.2 * sAvg);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    // End T-ticks
    ctx.moveTo(a.x - nx, a.y - ny);
    ctx.lineTo(a.x + nx, a.y + ny);
    ctx.moveTo(b.x - nx, b.y - ny);
    ctx.lineTo(b.x + nx, b.y + ny);
    ctx.stroke();

    ctx.fillStyle = color;
    for (const p of [a, b]) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3.5 * sAvg, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    drawPillTag(ctx, label, (a.x + b.x) * 0.5, (a.y + b.y) * 0.5 - 14 * sAvg, {
      bg: "rgba(6, 11, 20, 0.94)",
      border: color,
      color,
      font: `700 ${Math.round(11 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
    });
  }

  render() {
    if (!this.snapshot) return;
    const metrics = this.computeMetrics();
    this.drawBlueprintToContext(this.ctx, this.snapshot.width, this.snapshot.height, metrics);

    // Update live scale & summary readouts
    this.scaleBadgeEl.textContent = `${metrics.pxPerCm.toFixed(1)} px/cm · ${this.snapshot.leadPreset}-Lead (${this.snapshot.colorStd.toUpperCase()})`;
    this.summaryEl.textContent = `Calibrated via ${metrics.basisLabel}. All measurements referenced from Suprasternal Notch (SN) & Midsternal Line.`;

    // Render clinical measurement table
    this.tableBody.innerHTML = "";
    for (const row of metrics.rows) {
      const tr = document.createElement("tr");

      const tdCode = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = "tbl-lead-badge";
      badge.style.background = row.color;
      badge.style.color = isLightHex(row.color) ? "#06111c" : "#ffffff";
      badge.textContent = row.code;
      tdCode.appendChild(badge);

      const tdDown = document.createElement("td");
      tdDown.className = "num";
      tdDown.textContent = `${row.downSnCm.toFixed(1)} cm`;

      const tdLat = document.createElement("td");
      tdLat.className = "num";
      tdLat.textContent = `${row.latCm.toFixed(1)} cm ${row.side}`;

      const tdStep = document.createElement("td");
      tdStep.className = "num";
      tdStep.textContent = row.stepText;

      const tdLand = document.createElement("td");
      tdLand.className = "landmark-cell";
      tdLand.textContent = row.landmark;

      tr.append(tdCode, tdDown, tdLat, tdStep, tdLand);
      this.tableBody.appendChild(tr);
    }
  }

  /**
   * Generate a complete high-resolution standalone clinical blueprint sheet (1800 x 1220 PNG)
   * combining the annotated patient chest image + full cm measurement table + placement checklist.
   */
  buildDetailedSheetCanvas() {
    const snap = this.snapshot;
    const metrics = this.computeMetrics();

    const sheetW = 1800;
    const sheetH = 1220;
    const out = document.createElement("canvas");
    out.width = sheetW;
    out.height = sheetH;
    const ctx = out.getContext("2d");

    // Clean clinical dark navy backdrop
    ctx.fillStyle = "#070c14";
    ctx.fillRect(0, 0, sheetW, sheetH);

    // Top Header Bar
    ctx.fillStyle = "#0e1624";
    ctx.fillRect(0, 0, sheetW, 92);
    ctx.fillStyle = "#1f2e45";
    ctx.fillRect(0, 91, sheetW, 1);

    ctx.fillStyle = "#67d5ff";
    ctx.font = '700 13px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("CARDIOX-RAY · MEASURABLE ECG ELECTRODE PLACEMENT BLUEPRINT", 36, 32);

    ctx.fillStyle = "#eef3fa";
    ctx.font = '700 26px "Inter", system-ui, sans-serif';
    ctx.fillText(`${snap.leadPreset}-Electrode Torso Placement Map (${snap.colorStd.toUpperCase()} Standard)`, 36, 68);

    const tsStr = snap.timestamp.toLocaleString(undefined, {
      year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    ctx.textAlign = "right";
    ctx.fillStyle = "#93a2bd";
    ctx.font = '500 14px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(`Captured: ${tsStr} · Posture: ${snap.posture === "supine" ? "Supine" : "Standing"}`, sheetW - 36, 38);
    ctx.fillStyle = "#67d5ff";
    ctx.fillText(`Scale: ${metrics.basisLabel}`, sheetW - 36, 66);
    ctx.textAlign = "left";

    // Left Panel: Annotated Patient Chest Image (preserves aspect ratio cleanly inside 920 x 1020 box)
    const imgBoxX = 36;
    const imgBoxY = 114;
    const imgBoxW = 920;
    const imgBoxH = 1020;

    drawRoundedRect(ctx, imgBoxX, imgBoxY, imgBoxW, imgBoxH, 16);
    ctx.fillStyle = "#0a101b";
    ctx.fill();
    ctx.strokeStyle = "#22324a";
    ctx.lineWidth = 2;
    ctx.stroke();

    const padIn = 14;
    const maxW = imgBoxW - padIn * 2;
    const maxH = imgBoxH - padIn * 2;
    const imgAr = snap.width / snap.height;
    let drawW = maxW;
    let drawH = drawW / imgAr;
    if (drawH > maxH) {
      drawH = maxH;
      drawW = drawH * imgAr;
    }
    const drawX = imgBoxX + (imgBoxW - drawW) * 0.5;
    const drawY = imgBoxY + (imgBoxH - drawH) * 0.5;

    const imgBuf = document.createElement("canvas");
    imgBuf.width = Math.round(drawW);
    imgBuf.height = Math.round(drawH);
    this.drawBlueprintToContext(imgBuf.getContext("2d"), imgBuf.width, imgBuf.height, metrics);

    ctx.save();
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 10);
    ctx.clip();
    ctx.drawImage(imgBuf, drawX, drawY, drawW, drawH);
    ctx.restore();

    // Right Panel: Step-by-Step Tape Guide + Complete Measurement Table
    const rX = 984;
    const rY = 114;
    const rW = sheetW - rX - 36;

    // 1. Quick Physical Measuring Guide Box
    drawRoundedRect(ctx, rX, rY, rW, 148, 14);
    ctx.fillStyle = "#0e1624";
    ctx.fill();
    ctx.strokeStyle = "#22324a";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#67d5ff";
    ctx.font = '700 13px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("HOW TO MEASURE & PLACE ON THE CHEST", rX + 20, rY + 28);

    const steps = [
      "1. Palpate the Suprasternal Notch (SN) — the hollow dip at top center of breastbone.",
      "2. Measure straight down the Midsternal Line (↓ SN) to locate the 4th & 5th spaces.",
      "3. Place V1 & V2 across the sternum, then follow curved chest-wall tape steps to V6.",
      "4. Confirm every precordial lead over its target rib / intercostal space by palpation.",
    ];
    ctx.fillStyle = "#dbe5f4";
    ctx.font = '500 14.5px "Inter", system-ui, sans-serif';
    steps.forEach((line, i) => {
      ctx.fillText(line, rX + 20, rY + 56 + i * 24);
    });

    // 2. Measurements Table Card
    const tblY = rY + 168;
    const tblH = 852;
    drawRoundedRect(ctx, rX, tblY, rW, tblH, 14);
    ctx.fillStyle = "#0e1624";
    ctx.fill();
    ctx.strokeStyle = "#22324a";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = "#93a2bd";
    ctx.font = '700 13px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("ELECTRODE COORDINATES (REAL-WORLD CM)", rX + 20, tblY + 30);

    // Table Header
    const headY = tblY + 62;
    ctx.fillStyle = "#132033";
    ctx.fillRect(rX + 12, headY - 20, rW - 24, 34);

    const cols = {
      lead: rX + 20,
      down: rX + 96,
      lat: rX + 194,
      step: rX + 310,
      land: rX + 510,
    };

    ctx.fillStyle = "#93a2bd";
    ctx.font = '700 12px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("LEAD", cols.lead, headY);
    ctx.fillText("↓ FROM SN", cols.down, headY);
    ctx.fillText("MIDLINE", cols.lat, headY);
    ctx.fillText("TAPE STEP", cols.step, headY);
    ctx.fillText("ANATOMICAL LANDMARK", cols.land, headY);

    const rowH = Math.min(72, Math.floor((tblH - 108) / Math.max(1, metrics.rows.length)));
    metrics.rows.forEach((row, idx) => {
      const yTop = headY + 18 + idx * rowH;
      const yMid = yTop + rowH * 0.5;

      if (idx % 2 === 1) {
        ctx.fillStyle = "rgba(255, 255, 255, 0.025)";
        ctx.fillRect(rX + 12, yTop, rW - 24, rowH);
      }

      // Colored Lead Pill
      drawRoundedRect(ctx, cols.lead, yMid - 14, 54, 28, 7);
      ctx.fillStyle = row.color;
      ctx.fill();
      ctx.fillStyle = isLightHex(row.color) ? "#06111c" : "#ffffff";
      ctx.font = '700 14px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(row.code, cols.lead + 27, yMid + 1);
      ctx.textAlign = "left";

      ctx.fillStyle = "#eef3fa";
      ctx.font = '600 15px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(`${row.downSnCm.toFixed(1)} cm`, cols.down, yMid);
      ctx.fillText(`${row.latCm.toFixed(1)} cm ${row.side}`, cols.lat, yMid);

      ctx.fillStyle = "#8be0ff";
      ctx.font = '500 13.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(row.stepText, cols.step, yMid);

      // Wrap landmark text cleanly without reordering words
      ctx.fillStyle = "#cbd5e1";
      ctx.font = '400 13px "Inter", system-ui, sans-serif';
      const maxLandW = rX + rW - 22 - cols.land;
      const words = row.landmark.split(" ");
      let line1 = "", line2 = "";
      for (const w of words) {
        const test = line1 ? `${line1} ${w}` : w;
        if (!line2 && ctx.measureText(test).width <= maxLandW) {
          line1 = test;
        } else {
          line2 = line2 ? `${line2} ${w}` : w;
        }
      }
      if (line2) {
        ctx.fillText(line1, cols.land, yMid - 8);
        ctx.fillText(line2, cols.land, yMid + 10);
      } else {
        ctx.fillText(line1, cols.land, yMid);
      }
      ctx.textBaseline = "alphabetic";
    });

    // Bottom Disclaimer Strip
    ctx.fillStyle = "#0b1220";
    ctx.fillRect(0, sheetH - 56, sheetW, 56);
    ctx.fillStyle = "#1f2e45";
    ctx.fillRect(0, sheetH - 56, sheetW, 1);

    ctx.fillStyle = "#93a2bd";
    ctx.font = '600 13px "Inter", system-ui, sans-serif';
    ctx.fillText(
      "EDUCATIONAL VISUALIZATION & PLACEMENT AID ONLY — Measurements are proportional estimates calibrated from the selected reference. Always verify real ECG electrode positions by manual rib and intercostal palpation.",
      36,
      sheetH - 23
    );

    return out;
  }

  downloadDetailedPng() {
    if (!this.snapshot) return;
    const sheet = this.buildDetailedSheetCanvas();
    const d = this.snapshot.timestamp;
    const pad2 = n => String(n).padStart(2, "0");
    const fname = `cardio-xray-ecg-guide-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}.png`;

    if (sheet.toBlob) {
      sheet.toBlob(blob => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = fname;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
      }, "image/png");
    } else {
      const a = document.createElement("a");
      a.href = sheet.toDataURL("image/png");
      a.download = fname;
      a.click();
    }
  }

  printSheet() {
    if (!this.snapshot) return;
    const sheet = this.buildDetailedSheetCanvas();
    const dataUrl = sheet.toDataURL("image/png");
    if (this.printImg) {
      this.printImg.onload = () => {
        window.print();
      };
      this.printImg.src = dataUrl;
    } else {
      window.print();
    }
  }
}
