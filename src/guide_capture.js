// Detailed Measurable ECG Placement Blueprint Generator, 2-Point Sternum Anchor Tool,
// Bedside Step-by-Step Placement Checklist, Interactive Caliper, and Print/PNG Exporter.

import {
  SUPRASTERNAL_NOTCH_LOCAL,
  STERNAL_ANGLE_LOCAL,
  XIPHOID_LOCAL,
  MCL_TOP_LOCAL,
  MCL_BOT_LOCAL,
  DISTAL_LIMB_LEADS,
  getProtocolSpec,
  getClinicalLeadGuidance,
  getShoulderRatioForSex,
  buildSternumAnchorTransform,
  applySternumAnchorTransform,
  computePlacementMetrics,
} from "./placement.js";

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

function wrapTextLines(ctx, text, maxWidth, maxLines = 3) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    const test = cur ? `${cur} ${w}` : w;
    if (!cur || ctx.measureText(test).width <= maxWidth) {
      cur = test;
    } else {
      lines.push(cur);
      cur = w;
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (cur) {
    // Append remaining words onto last line if truncated
    const usedCount = lines.join(" ").split(/\s+/).filter(Boolean).length;
    const rem = words.slice(usedCount).join(" ");
    lines.push(rem || cur);
  }
  return lines;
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

    // Calibration controls
    this.calModeEl = dom.calModeEl;
    this.sexEl = dom.sexEl;
    this.heightRow = dom.heightRow;
    this.heightInput = dom.heightInput;
    this.shoulderRow = dom.shoulderRow;
    this.shoulderInput = dom.shoulderInput;
    this.refObjRow = dom.refObjRow;
    this.refPresetEl = dom.refPresetEl;
    this.refCmInput = dom.refCmInput;

    // Layer toggles
    this.chkXray = dom.chkXray;
    this.chkGuides = dom.chkGuides;
    this.chkScaleBar = dom.chkScaleBar;
    this.chkFlip = dom.chkFlip;
    this.chkLightPrint = dom.chkLightPrint;

    // Canvas tool buttons
    this.btnToolAnchor = dom.btnToolAnchor;
    this.btnToolMeasure = dom.btnToolMeasure;
    this.btnToolCalib = dom.btnToolCalib;
    this.btnResetAnchors = dom.btnResetAnchors;
    this.btnClearRuler = dom.btnClearRuler;

    // Guided bedside placement step card inside modal
    this.stepCardEl = dom.stepCardEl;
    this.stepProgressEl = dom.stepProgressEl;
    this.stepBadgeEl = dom.stepBadgeEl;
    this.stepTitleEl = dom.stepTitleEl;
    this.stepMetricsEl = dom.stepMetricsEl;
    this.stepPalpationEl = dom.stepPalpationEl;
    this.stepFemaleNoteEl = dom.stepFemaleNoteEl;
    this.stepCautionEl = dom.stepCautionEl;
    this.btnStepPrev = dom.btnStepPrev;
    this.btnStepPlaceNext = dom.btnStepPlaceNext;
    this.btnStepAll = dom.btnStepAll;
    this.btnStepSpeak = dom.btnStepSpeak;
    this.limbBannerEl = dom.limbBannerEl;

    // Action buttons
    this.btnDownloadPng = dom.btnDownloadPng;
    this.btnPrintPdf = dom.btnPrintPdf;
    this.btnVerifyOverlay = dom.btnVerifyOverlay;
    this.btnClose = dom.btnClose;
    this.btnCloseFoot = dom.btnCloseFoot;

    this.snapshot = null;
    this.calMode = "height"; // "height" | "shoulder" | "object"
    this.sex = "male";       // "male" | "female"
    this.heightCm = 172;
    this.shoulderCm = 36.5;
    this.refObjCm = 8.56;

    this.showXray = true;
    this.showGuides = true;
    this.showScaleBar = true;
    this.flipH = false;
    this.lightPrint = true;

    this.activeTool = "anchor"; // "anchor" | "measure" | "calibrate"
    this.customSn = null;       // { x, y } unflipped snapshot coords
    this.customXiph = null;     // { x, y } unflipped snapshot coords
    this.draggingPin = null;    // "sn" | "xiph" | null
    this.anchorsAdjusted = false;

    this.measurements = [];     // [{ a: {x, y}, b: {x, y} }]
    this.calibSegment = null;   // { a: {x, y}, b: {x, y} }
    this.draftSeg = null;
    this.dragging = false;

    // Bedside placement step state
    this.focusedLeadId = null;
    this.placedIds = new Set();
    this.voiceAuto = false;

    this.onCloseCallback = null;
    this.onSexChangeCallback = null;
    this.onVerifyCallback = null;

    this._bindEvents();
  }

  _speak(text) {
    try {
      if (!("speechSynthesis" in window) || !text) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 0.98;
      window.speechSynthesis.speak(u);
    } catch {
      /* ignore speech errors */
    }
  }

  _stopSpeech() {
    try {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    } catch { /* ignore */ }
  }

  _bindEvents() {
    // Fallback for browsers without native <dialog closedby="any"> support (e.g. Safari)
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      this.dialog.addEventListener("click", event => {
        if (event.target !== this.dialog) return;
        const rect = this.dialog.getBoundingClientRect();
        const inside = (
          rect.top <= event.clientY &&
          event.clientY <= rect.top + rect.height &&
          rect.left <= event.clientX &&
          event.clientX <= rect.left + rect.width
        );
        if (!inside) this.dialog.close();
      });
    }

    this.calModeEl.addEventListener("change", () => {
      this.calMode = this.calModeEl.value;
      if (this.calMode === "object") {
        this.activeTool = "calibrate";
      } else if (this.activeTool === "calibrate") {
        this.activeTool = "anchor";
      }
      this._syncControls();
      this.render();
    });

    if (this.sexEl) {
      this.sexEl.addEventListener("change", () => {
        this.sex = this.sexEl.value === "female" ? "female" : "male";
        this.shoulderCm = +(this.heightCm * getShoulderRatioForSex(this.sex)).toFixed(1);
        this.shoulderInput.value = String(this.shoulderCm);
        if (typeof this.onSexChangeCallback === "function") this.onSexChangeCallback(this.sex);
        this.render();
      });
    }

    this.heightInput.addEventListener("input", () => {
      const v = parseFloat(this.heightInput.value);
      if (Number.isFinite(v) && v >= 90 && v <= 240) {
        this.heightCm = v;
        this.shoulderCm = +(v * getShoulderRatioForSex(this.sex)).toFixed(1);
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
    this.chkFlip.addEventListener("change", () => { this.flipH = this.chkFlip.checked; this.render(); });
    if (this.chkLightPrint) {
      this.chkLightPrint.addEventListener("change", () => { this.lightPrint = this.chkLightPrint.checked; });
    }

    if (this.btnToolAnchor) {
      this.btnToolAnchor.addEventListener("click", () => {
        this.activeTool = "anchor";
        this._syncControls();
        this.render();
      });
    }

    this.btnToolMeasure.addEventListener("click", () => {
      this.activeTool = "measure";
      this._syncControls();
      this.render();
    });

    this.btnToolCalib.addEventListener("click", () => {
      this.calMode = "object";
      this.calModeEl.value = "object";
      this.activeTool = "calibrate";
      this._syncControls();
      this.render();
    });

    if (this.btnResetAnchors) {
      this.btnResetAnchors.addEventListener("click", () => {
        if (!this.snapshot) return;
        this.customSn = { ...this.snapshot.snPt };
        this.customXiph = { ...this.snapshot.xiphPt };
        this.anchorsAdjusted = false;
        this._syncControls();
        this.render();
      });
    }

    this.btnClearRuler.addEventListener("click", () => {
      this.measurements = [];
      this.draftSeg = null;
      this.render();
    });

    // Step-by-step bedside placement buttons
    if (this.btnStepPrev) {
      this.btnStepPrev.addEventListener("click", () => this._stepFocus(-1));
    }
    if (this.btnStepPlaceNext) {
      this.btnStepPlaceNext.addEventListener("click", () => this._markPlacedAndAdvance());
    }
    if (this.btnStepAll) {
      this.btnStepAll.addEventListener("click", () => {
        this.focusedLeadId = null;
        this._stopSpeech();
        this.render();
      });
    }
    if (this.btnStepSpeak) {
      this.btnStepSpeak.addEventListener("click", () => {
        if (!this.snapshot) return;
        const metrics = this.computeMetrics();
        const active = metrics.rows.find(r => r.id === this.focusedLeadId) || metrics.rows[0];
        if (!active) return;
        if (!this.focusedLeadId) this.focusedLeadId = active.id;
        const g = getClinicalLeadGuidance(active, { sex: this.sex, colorStd: this.snapshot.colorStd });
        const distCue = `Measure ${active.downSnCm.toFixed(1)} centimeters down from the suprasternal notch. ${active.stepText}.`;
        this._speak(`${g.voiceText} ${distCue}`);
        this.render();
      });
    }

    this.btnDownloadPng.addEventListener("click", () => this.downloadDetailedPng());
    this.btnPrintPdf.addEventListener("click", () => this.printSheet());

    if (this.btnVerifyOverlay) {
      this.btnVerifyOverlay.addEventListener("click", () => {
        this._stopSpeech();
        if (this.dialog.open) this.dialog.close();
        if (typeof this.onVerifyCallback === "function") this.onVerifyCallback();
      });
    }

    const closeHandler = () => {
      this._stopSpeech();
      if (this.dialog.open) this.dialog.close();
    };
    this.btnClose.addEventListener("click", closeHandler);
    this.btnCloseFoot.addEventListener("click", closeHandler);
    this.dialog.addEventListener("close", () => {
      this._stopSpeech();
      if (typeof this.onCloseCallback === "function") this.onCloseCallback();
    });

    // Pointer interaction on blueprint canvas (2-pt sternum anchor, 2-pt ruler, object calibration)
    const toCanvasPt = e => {
      const r = this.canvas.getBoundingClientRect();
      const scaleX = this.snapshot.width / Math.max(1, r.width);
      const scaleY = this.snapshot.height / Math.max(1, r.height);
      const dispX = Math.max(0, Math.min(this.snapshot.width, (e.clientX - r.left) * scaleX));
      const dispY = Math.max(0, Math.min(this.snapshot.height, (e.clientY - r.top) * scaleY));
      return {
        x: this.flipH ? this.snapshot.width - dispX : dispX,
        y: dispY,
      };
    };

    const hitSternumPin = pt => {
      if (!this.customSn || !this.customXiph) return null;
      const hitRad = Math.max(26, this.snapshot.width * 0.042);
      const dSn = Math.hypot(pt.x - this.customSn.x, pt.y - this.customSn.y);
      const dXp = Math.hypot(pt.x - this.customXiph.x, pt.y - this.customXiph.y);
      if (dSn <= hitRad && dSn <= dXp) return "sn";
      if (dXp <= hitRad) return "xiph";
      return null;
    };

    this.canvas.addEventListener("pointerdown", e => {
      if (!this.snapshot) return;
      e.preventDefault();
      const pt = toCanvasPt(e);

      if (this.activeTool === "anchor") {
        const pin = hitSternumPin(pt);
        if (pin) {
          this.draggingPin = pin;
          try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          this.render();
          return;
        }
        // Clicking near an electrode selects it for bedside guidance
        const metrics = this.computeMetrics();
        const xform = this._getAnchorTransform();
        let bestId = null, bestD = 28;
        for (const row of metrics.rows) {
          const p = applySternumAnchorTransform(row.pt, xform);
          const d = Math.hypot(pt.x - p.x, pt.y - p.y);
          if (d < bestD) { bestD = d; bestId = row.id; }
        }
        if (bestId) {
          this.focusedLeadId = this.focusedLeadId === bestId ? null : bestId;
          this.render();
        }
        return;
      }

      this.dragging = true;
      this.draftSeg = { a: pt, b: pt };
      try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      this.render();
    });

    this.canvas.addEventListener("pointermove", e => {
      if (!this.snapshot) return;
      const pt = toCanvasPt(e);

      if (this.draggingPin) {
        if (this.draggingPin === "sn") {
          // Keep SN at least 24px away from Xiphoid
          if (Math.hypot(pt.x - this.customXiph.x, pt.y - this.customXiph.y) >= 24) {
            this.customSn = pt;
            this.anchorsAdjusted = true;
          }
        } else if (this.draggingPin === "xiph") {
          if (Math.hypot(pt.x - this.customSn.x, pt.y - this.customSn.y) >= 24) {
            this.customXiph = pt;
            this.anchorsAdjusted = true;
          }
        }
        this._syncControls();
        this.render();
        return;
      }

      if (this.activeTool === "anchor") {
        const hoverPin = hitSternumPin(pt);
        this.canvas.style.cursor = hoverPin ? "grab" : "pointer";
        return;
      }

      this.canvas.style.cursor = "crosshair";
      if (!this.dragging || !this.draftSeg) return;
      this.draftSeg.b = pt;
      this.render();
    });

    const finishDrag = () => {
      if (this.draggingPin) {
        this.draggingPin = null;
        this.render();
        return;
      }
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
      this.draggingPin = null;
      this.dragging = false;
      this.draftSeg = null;
      this.render();
    });
  }

  _stepFocus(dir) {
    if (!this.snapshot) return;
    const rows = this.computeMetrics().rows;
    if (!rows.length) return;
    const idx = rows.findIndex(r => r.id === this.focusedLeadId);
    if (idx === -1) {
      this.focusedLeadId = dir > 0 ? rows[0].id : rows[rows.length - 1].id;
    } else {
      this.focusedLeadId = rows[(idx + dir + rows.length) % rows.length].id;
    }
    this.render();
  }

  _markPlacedAndAdvance() {
    if (!this.snapshot) return;
    const rows = this.computeMetrics().rows;
    if (!rows.length) return;
    if (!this.focusedLeadId) {
      this.focusedLeadId = rows[0].id;
      this.render();
      return;
    }
    this.placedIds.add(this.focusedLeadId);
    // Find next unplaced lead in bedside placement sequence
    const curIdx = rows.findIndex(r => r.id === this.focusedLeadId);
    let nextLead = null;
    for (let offset = 1; offset <= rows.length; offset++) {
      const cand = rows[(curIdx + offset) % rows.length];
      if (!this.placedIds.has(cand.id)) {
        nextLead = cand;
        break;
      }
    }
    this.focusedLeadId = nextLead ? nextLead.id : null;
    this.render();
  }

  _getAnchorTransform() {
    if (!this.snapshot || !this.customSn || !this.customXiph) {
      return { scale: 1, cos: 1, sin: 0, valid: false };
    }
    return buildSternumAnchorTransform(
      this.snapshot.snPt,
      this.snapshot.xiphPt,
      this.customSn,
      this.customXiph
    );
  }

  _syncControls() {
    this.heightRow.hidden = this.calMode !== "height";
    this.shoulderRow.hidden = this.calMode !== "shoulder";
    this.refObjRow.hidden = this.calMode !== "object";
    if (this.btnToolAnchor) this.btnToolAnchor.setAttribute("aria-pressed", String(this.activeTool === "anchor"));
    this.btnToolMeasure.setAttribute("aria-pressed", String(this.activeTool === "measure"));
    this.btnToolCalib.setAttribute("aria-pressed", String(this.activeTool === "calibrate"));
    if (this.btnResetAnchors) this.btnResetAnchors.disabled = !this.anchorsAdjusted;
    this.chkXray.checked = this.showXray;
    this.chkGuides.checked = this.showGuides;
    this.chkScaleBar.checked = this.showScaleBar;
    this.chkFlip.checked = this.flipH;
    if (this.chkLightPrint) this.chkLightPrint.checked = this.lightPrint;
    this.calModeEl.value = this.calMode;
    if (this.sexEl) this.sexEl.value = this.sex;
    this.heightInput.value = String(this.heightCm);
    this.shoulderInput.value = String(this.shoulderCm);
    this.refCmInput.value = String(this.refObjCm);

    if (this.activeTool === "anchor") {
      this.toolHintEl.textContent =
        "Drag the cyan SN (top of breastbone) & Xiphoid pins onto the patient's visible sternum to lock electrode accuracy. Click any lead disc to focus it.";
    } else if (this.activeTool === "calibrate") {
      this.toolHintEl.textContent =
        `Drag across a known object (e.g. ${this.refObjCm} cm card or ruler held flat on the chest) to lock exact cm scale.`;
    } else {
      this.toolHintEl.textContent = "Drag anywhere on the chest photo to measure real distance in cm & mm.";
    }
  }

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
      ecgMode,
      colorStd,
      posture,
      sex,
      scaleX,
      scaleY,
      scaleZ,
      anchors,
      onClose,
      onSexChange,
      onVerify,
    } = ctx;

    this.onCloseCallback = onClose || null;
    this.onSexChangeCallback = onSexChange || null;
    this.onVerifyCallback = onVerify || null;
    if (sex === "male" || sex === "female") {
      this.sex = sex;
      this.shoulderCm = +(this.heightCm * getShoulderRatioForSex(this.sex)).toFixed(1);
    }

    const maxDim = 1120;
    const scaleRatio = Math.min(1.5, maxDim / Math.max(width, height));
    const capW = Math.max(320, Math.round(width * scaleRatio));
    const capH = Math.max(240, Math.round(height * scaleRatio));
    const ptScaleX = capW / width;
    const ptScaleY = capH / height;

    // 1. Clean patient photo / video frame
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

    // 2. Clean 3D thoracic X-ray layer (without 3D electrode pads to prevent doubling)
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

    const snPt = projScaled(SUPRASTERNAL_NOTCH_LOCAL);
    const aolPt = projScaled(STERNAL_ANGLE_LOCAL);
    const xiphPt = projScaled(XIPHOID_LOCAL);
    const sh11Pt = projScaled(anchors[11]); // Patient Left shoulder
    const sh12Pt = projScaled(anchors[12]); // Patient Right shoulder
    const mclTop = projScaled(MCL_TOP_LOCAL);
    const mclBot = projScaled(MCL_BOT_LOCAL);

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
      ecgMode: ecgMode || "12-std",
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
      aolPt,
      xiphPt,
      sh11Pt,
      sh12Pt,
      mclTop,
      mclBot,
      leads: capturedLeads,
    };

    // Reset transient state for fresh capture
    this.customSn = { ...snPt };
    this.customXiph = { ...xiphPt };
    this.anchorsAdjusted = false;
    this.measurements = [];
    this.calibSegment = null;
    this.draftSeg = null;
    this.flipH = false;
    this.placedIds = new Set();
    this.focusedLeadId = "V1";
    this.activeTool = "anchor";
    if (this.calMode === "object") {
      this.calMode = "height";
    }

    if (this.btnVerifyOverlay) {
      this.btnVerifyOverlay.hidden = mode !== "live";
    }

    this.canvas.width = capW;
    this.canvas.height = capH;
    this._syncControls();
    this.render();

    if (!this.dialog.open) {
      this.dialog.showModal();
    }
  }

  computeMetrics() {
    const snap = this.snapshot;
    const xform = this._getAnchorTransform();
    const calibSegmentPx = this.calibSegment
      ? Math.hypot(this.calibSegment.b.x - this.calibSegment.a.x, this.calibSegment.b.y - this.calibSegment.a.y)
      : 0;

    return computePlacementMetrics({
      leads: snap.leads,
      ecgMode: snap.ecgMode,
      sex: this.sex,
      calMode: this.calMode,
      heightCm: this.heightCm,
      shoulderCm: this.shoulderCm,
      refObjCm: this.refObjCm,
      calibSegmentPx,
      rawPxPerModelCm: snap.rawPxPerModelCm,
      scaleX: snap.scaleX,
      scaleY: snap.scaleY,
      scaleZ: snap.scaleZ,
      anchorScale: xform.valid ? xform.scale : 1,
    });
  }

  /**
   * Draw the annotated chest photo onto any 2D canvas context.
   * @param {object} opts { exportMode: boolean }
   */
  drawBlueprintToContext(ctx, targetW, targetH, metrics, opts = {}) {
    const { exportMode = false } = opts;
    const snap = this.snapshot;
    const sx = targetW / snap.width;
    const sy = targetH / snap.height;
    const sAvg = (sx + sy) * 0.5;
    const pxPerCmScaled = metrics.pxPerCm * sAvg;
    const xform = this._getAnchorTransform();

    const mapAnchoredPt = p => {
      const a = applySternumAnchorTransform(p, xform);
      return {
        x: (this.flipH ? snap.width - a.x : a.x) * sx,
        y: a.y * sy,
      };
    };

    const mapRawPt = p => ({
      x: (this.flipH ? snap.width - p.x : p.x) * sx,
      y: p.y * sy,
    });

    ctx.save();
    ctx.clearRect(0, 0, targetW, targetH);

    // 1. Background patient photo / frame
    ctx.save();
    if (this.flipH) {
      ctx.translate(targetW, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(snap.bgCanvas, 0, 0, targetW, targetH);

    // Draw X-ray anatomy layer transformed cleanly with the 2-point sternum anchor
    if (this.showXray) {
      ctx.save();
      if (xform.valid && this.anchorsAdjusted) {
        const oSnX = xform.origSn.x * sx;
        const oSnY = xform.origSn.y * sy;
        const nSnX = xform.newSn.x * sx;
        const nSnY = xform.newSn.y * sy;
        ctx.translate(nSnX, nSnY);
        ctx.rotate(Math.atan2(xform.sin, xform.cos));
        ctx.scale(xform.scale, xform.scale);
        ctx.translate(-oSnX, -oSnY);
      }
      ctx.drawImage(snap.xrayCanvas, 0, 0, targetW, targetH);
      ctx.restore();
    }
    ctx.restore();

    const sn = mapAnchoredPt(snap.snPt);
    const aol = mapAnchoredPt(snap.aolPt);
    const xiph = mapAnchoredPt(snap.xiphPt);
    const sh11 = mapAnchoredPt(snap.sh11Pt); // Patient Left
    const sh12 = mapAnchoredPt(snap.sh12Pt); // Patient Right
    const mclTop = mapAnchoredPt(snap.mclTop);
    const mclBot = mapAnchoredPt(snap.mclBot);

    const patientLeftOnViewerRight = sh11.x >= sh12.x;

    // 2. Anatomical Reference Lines & Palpation Landmarks
    if (this.showGuides) {
      const dxM = xiph.x - sn.x;
      const dyM = xiph.y - sn.y;
      const lenM = Math.hypot(dxM, dyM) || 1;
      const uxM = dxM / lenM, uyM = dyM / lenM;
      const pxM = -uyM, pyM = uxM; // perpendicular to sternum

      ctx.save();
      // Midsternal Line (MSL)
      ctx.setLineDash([6 * sAvg, 5 * sAvg]);
      ctx.strokeStyle = "rgba(103, 213, 255, 0.78)";
      ctx.lineWidth = Math.max(1.4, 1.6 * sAvg);
      ctx.beginPath();
      ctx.moveTo(sn.x - uxM * 20 * sAvg, sn.y - uyM * 20 * sAvg);
      ctx.lineTo(xiph.x + uxM * 70 * sAvg, xiph.y + uyM * 70 * sAvg);
      ctx.stroke();

      // Left Midclavicular Line (L-MCL)
      ctx.strokeStyle = "rgba(95, 224, 192, 0.66)";
      ctx.beginPath();
      ctx.moveTo(mclTop.x, mclTop.y);
      ctx.lineTo(mclBot.x, mclBot.y);
      ctx.stroke();

      // Precordial connecting guide path (V1 -> V2 -> V3 -> V4 -> V5 -> V6)
      const byId = Object.fromEntries(metrics.rows.map(r => [r.id, r]));
      const chain = ["V1", "V2", "V3", "V4", "V5", "V6"].filter(k => byId[k]);
      if (chain.length >= 2) {
        ctx.setLineDash([3 * sAvg, 3 * sAvg]);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.45)";
        ctx.lineWidth = Math.max(1.2, 1.3 * sAvg);
        ctx.beginPath();
        chain.forEach((k, idx) => {
          const p = mapAnchoredPt(byId[k].pt);
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.stroke();
      }
      ctx.restore();

      // Angle of Louis (Sternal Angle / 2nd Rib) tick mark
      ctx.save();
      ctx.strokeStyle = "#facc15";
      ctx.lineWidth = Math.max(1.8, 2.0 * sAvg);
      ctx.beginPath();
      ctx.moveTo(aol.x - pxM * 10 * sAvg, aol.y - pyM * 10 * sAvg);
      ctx.lineTo(aol.x + pxM * 10 * sAvg, aol.y + pyM * 10 * sAvg);
      ctx.stroke();
      ctx.restore();

      const aolSide = patientLeftOnViewerRight ? -1 : 1;
      drawPillTag(
        ctx,
        `AoL 2nd Rib (↓${metrics.sternalAngleDownCm.toFixed(1)} cm)`,
        aol.x + aolSide * 14 * sAvg,
        aol.y,
        {
          align: aolSide < 0 ? "right" : "left",
          bg: "rgba(24, 18, 4, 0.88)",
          border: "rgba(250, 204, 21, 0.7)",
          color: "#fef08a",
          font: `600 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
        }
      );

      // Suprasternal Notch (SN) Origin Crosshair (+ draggable handle highlight when Anchor tool active)
      const isAnchorUI = !exportMode && this.activeTool === "anchor";
      this._drawSternumPin(ctx, sn, "SN (0 cm)", "#67d5ff", sAvg, isAnchorUI, this.draggingPin === "sn");
      this._drawSternumPin(ctx, xiph, "Xiphoid", "#38bdf8", sAvg, isAnchorUI, this.draggingPin === "xiph");

      // MCL label
      drawPillTag(ctx, "L-MCL", mclTop.x, Math.max(18 * sAvg, mclTop.y - 12 * sAvg), {
        bg: "rgba(6, 18, 22, 0.86)",
        border: "rgba(95, 224, 192, 0.7)",
        color: "#86f5db",
        font: `600 ${Math.round(10 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
      });

      // Key distance callouts (V1/V2 4th ICS & V4 5th ICS)
      if (byId.V1 && byId.V2) {
        const p1 = mapAnchoredPt(byId.V1.pt);
        const p2 = mapAnchoredPt(byId.V2.pt);
        const mid12 = { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
        drawPillTag(ctx, `4th ICS · ↓${byId.V1.downSnCm.toFixed(1)} cm`, mid12.x, mid12.y - 20 * sAvg, {
          bg: "rgba(6, 11, 20, 0.88)",
          border: "rgba(103, 213, 255, 0.6)",
          color: "#dbeafe",
          font: `600 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
        });
      }

      if (byId.V4) {
        const p4 = mapAnchoredPt(byId.V4.pt);
        drawPillTag(ctx, `5th ICS · ↓${byId.V4.downSnCm.toFixed(1)} cm`, p4.x, Math.min(targetH - 44 * sAvg, p4.y + 26 * sAvg), {
          bg: "rgba(6, 11, 20, 0.88)",
          border: "rgba(95, 224, 192, 0.65)",
          color: "#a7f3d0",
          font: `600 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
        });
      }

      // Patient Anatomical Orientation Corner Badges
      const leftCornerLabel = patientLeftOnViewerRight ? "PATIENT RIGHT (R)" : "PATIENT LEFT (L)";
      const rightCornerLabel = patientLeftOnViewerRight ? "PATIENT LEFT (L)" : "PATIENT RIGHT (R)";
      drawPillTag(ctx, leftCornerLabel, 12 * sAvg, 18 * sAvg, {
        align: "left",
        bg: "rgba(6, 11, 20, 0.9)",
        border: "rgba(148, 163, 184, 0.55)",
        color: "#e2e8f0",
        font: `700 ${Math.round(10.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
      });
      drawPillTag(ctx, rightCornerLabel, targetW - 12 * sAvg, 18 * sAvg, {
        align: "right",
        bg: "rgba(6, 11, 20, 0.9)",
        border: "rgba(148, 163, 184, 0.55)",
        color: "#e2e8f0",
        font: `700 ${Math.round(10.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
      });
    }

    // 3. De-overlapped Clinical ECG Markers
    const markers = metrics.rows.map(r => {
      const p = mapAnchoredPt(r.pt);
      return {
        row: r,
        ax: p.x,
        ay: p.y,
        bx: p.x,
        by: p.y,
        focused: !exportMode && this.focusedLeadId === r.id,
        placed: !exportMode && this.placedIds.has(r.id),
      };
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

    // Draw focused marker on top
    markers.sort((a, b) => (a.focused ? 1 : 0) - (b.focused ? 1 : 0));

    for (const m of markers) {
      const col = m.row.color;
      const dist = Math.hypot(m.bx - m.ax, m.by - m.ay);
      const rad = (m.focused ? 16 : 13.5) * sAvg;
      const dimmed = !exportMode && this.focusedLeadId && !m.focused && !m.placed;

      ctx.save();
      ctx.globalAlpha = dimmed ? 0.45 : 1.0;

      // Skin-contact crosshair dot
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

      // Highlight halo for currently focused bedside placement step
      if (m.focused) {
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(2.2, 2.5 * sAvg);
        ctx.beginPath();
        ctx.arc(m.bx, m.by, rad + 6 * sAvg, 0, Math.PI * 2);
        ctx.stroke();
      }

      // Crisp Electrode Disc
      ctx.fillStyle = m.placed ? "rgba(6, 40, 22, 0.94)" : "rgba(6, 11, 20, 0.94)";
      ctx.beginPath();
      ctx.arc(m.bx, m.by, rad, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = m.placed ? "#4ade80" : col;
      ctx.lineWidth = Math.max(2.2, (m.focused ? 3.2 : 2.5) * sAvg);
      ctx.stroke();

      ctx.font = `700 ${Math.round((m.focused ? 12 : 11) * sAvg)}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.fillStyle = m.placed ? "#bbf7d0" : "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(m.placed ? `✓${m.row.code}` : m.row.code, m.bx, m.by + 0.5);
      ctx.restore();
    }

    // 4. Calibration Object Segment (unanchored physical pixels)
    if (this.calibSegment) {
      this._drawCaliperSegment(
        ctx,
        mapRawPt(this.calibSegment.a),
        mapRawPt(this.calibSegment.b),
        `REF ${this.refObjCm.toFixed(2).replace(/\.00$/, "")} cm`,
        "#38bdf8",
        sAvg
      );
    }

    // 5. User Interactive 2-Point Ruler Measurements
    for (const seg of this.measurements) {
      const a = mapRawPt(seg.a), b = mapRawPt(seg.b);
      const distCm = Math.hypot(b.x - a.x, b.y - a.y) / Math.max(0.5, pxPerCmScaled);
      const label = `${distCm.toFixed(1)} cm (${Math.round(distCm * 10)} mm)`;
      this._drawCaliperSegment(ctx, a, b, label, "#facc15", sAvg);
    }

    if (this.draftSeg) {
      const a = mapRawPt(this.draftSeg.a), b = mapRawPt(this.draftSeg.b);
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

    // 6. Real-World 10 cm Scale Bar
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

  _drawSternumPin(ctx, pt, label, color, sAvg, interactive, activeDrag) {
    const cr = (interactive ? 11 : 8) * sAvg;
    ctx.save();
    if (interactive) {
      ctx.fillStyle = activeDrag ? "rgba(103, 213, 255, 0.38)" : "rgba(103, 213, 255, 0.2)";
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, cr * 1.45, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.strokeStyle = activeDrag ? "#ffffff" : color;
    ctx.lineWidth = Math.max(1.8, (activeDrag ? 2.8 : 2.1) * sAvg);
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, cr * 0.72, 0, Math.PI * 2);
    ctx.moveTo(pt.x - cr * 1.3, pt.y);
    ctx.lineTo(pt.x + cr * 1.3, pt.y);
    ctx.moveTo(pt.x, pt.y - cr * 1.3);
    ctx.lineTo(pt.x, pt.y + cr * 1.3);
    ctx.stroke();
    ctx.restore();

    const tagY = label.startsWith("SN")
      ? Math.max(20 * sAvg, pt.y - 22 * sAvg)
      : pt.y + 22 * sAvg;
    drawPillTag(ctx, interactive ? `✥ ${label}` : label, pt.x, tagY, {
      bg: activeDrag ? "rgba(8, 38, 56, 0.96)" : "rgba(4, 19, 29, 0.92)",
      border: activeDrag ? "#ffffff" : color,
      color: activeDrag ? "#ffffff" : "#8be0ff",
      font: `700 ${Math.round(10 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
    });
  }

  _drawCaliperSegment(ctx, a, b, label, color, sAvg) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * 6 * sAvg;
    const ny = (dx / len) * 6 * sAvg;

    ctx.save();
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

  _renderStepCard(metrics) {
    if (!this.stepCardEl) return;
    const rows = metrics.rows;
    const total = rows.length;
    const placedCount = rows.filter(r => this.placedIds.has(r.id)).length;
    const proto = getProtocolSpec(this.snapshot.ecgMode);

    if (this.stepProgressEl) {
      this.stepProgressEl.textContent = `${placedCount} / ${total} Placed`;
    }

    if (this.limbBannerEl) {
      const summary = this.snapshot.colorStd === "iec" ? proto.limbSummaryIec : proto.limbSummaryAha;
      this.limbBannerEl.textContent = summary;
      this.limbBannerEl.className = "limb-protocol-note" + (proto.limbMode === "distal" ? " distal" : " torso");
    }

    const active = rows.find(r => r.id === this.focusedLeadId) || null;
    if (!active) {
      const allDone = placedCount === total && total > 0;
      this.stepBadgeEl.textContent = allDone ? "DONE" : "ALL";
      this.stepBadgeEl.style.background = allDone ? "#22c55e" : "var(--accent)";
      this.stepBadgeEl.style.color = "#04131d";
      this.stepTitleEl.textContent = allDone
        ? `All ${total} Chest Electrodes Placed`
        : `Overview · Clinical Order: ${rows.map(r => r.code).join(" → ")}`;
      this.stepMetricsEl.textContent = `Angle of Louis (2nd Rib): ↓ ${metrics.sternalAngleDownCm.toFixed(1)} cm below SN · Sternum: ${metrics.sternumLenCm.toFixed(1)} cm`;
      this.stepPalpationEl.textContent = allDone
        ? "Confirm V1/V2 are in the 4th ICS (not 2nd/3rd) and V4–V6 form a horizontal line, then verify limb leads before recording."
        : "Click any lead row below—or click a marker on the chest photo—to step through placement in bedside order.";
      this.stepFemaleNoteEl.hidden = true;
      this.stepCautionEl.hidden = true;
      if (this.btnStepPlaceNext) {
        this.btnStepPlaceNext.textContent = allDone ? "Restart Checklist" : "Start Step 1 (V1)";
      }
      return;
    }

    const g = getClinicalLeadGuidance(active, { sex: this.sex, colorStd: this.snapshot.colorStd });
    this.stepBadgeEl.textContent = `#${active.stepNumber} ${active.code}`;
    this.stepBadgeEl.style.background = active.color;
    this.stepBadgeEl.style.color = isLightHex(active.color) ? "#06111c" : "#ffffff";
    this.stepTitleEl.textContent = `${active.name.split("—")[1]?.trim() || active.id} (${this.snapshot.colorStd === "iec" ? "AHA" : "IEC"}: ${g.altCode})`;
    this.stepMetricsEl.textContent = `↓ SN: ${active.downSnCm.toFixed(1)} cm · Midline: ${active.latCm.toFixed(1)} cm ${active.side} · ${active.stepText}`;
    this.stepPalpationEl.textContent = g.palpation;

    if (g.femaleNote) {
      this.stepFemaleNoteEl.hidden = false;
      this.stepFemaleNoteEl.textContent = `Female Placement: ${g.femaleNote}`;
    } else {
      this.stepFemaleNoteEl.hidden = true;
    }

    this.stepCautionEl.hidden = false;
    this.stepCautionEl.textContent = `Avoid: ${g.caution}`;

    if (this.btnStepPlaceNext) {
      const isLastUnplaced = placedCount >= total - 1 && !this.placedIds.has(active.id);
      this.btnStepPlaceNext.textContent = isLastUnplaced ? `✓ Finish ${active.code}` : `✓ Placed ${active.code} → Next`;
    }
  }

  render() {
    if (!this.snapshot) return;
    const metrics = this.computeMetrics();
    this.drawBlueprintToContext(this.ctx, this.snapshot.width, this.snapshot.height, metrics, { exportMode: false });

    const proto = getProtocolSpec(this.snapshot.ecgMode);
    const anchorTag = this.anchorsAdjusted ? " · Sternum Anchored" : "";
    this.scaleBadgeEl.textContent = `${metrics.pxPerCm.toFixed(1)} px/cm · ${proto.badge} (${this.snapshot.colorStd.toUpperCase()})${anchorTag}`;
    this.summaryEl.textContent = `Calibrated via ${metrics.basisLabel}. Angle of Louis (2nd rib) ≈ ${metrics.sternalAngleDownCm.toFixed(1)} cm below SN.`;

    this._renderStepCard(metrics);

    // Render clinical measurement table in bedside sequence
    this.tableBody.innerHTML = "";
    for (const row of metrics.rows) {
      const tr = document.createElement("tr");
      const isFocused = this.focusedLeadId === row.id;
      const isPlaced = this.placedIds.has(row.id);
      if (isFocused) tr.classList.add("is-focused");
      if (isPlaced) tr.classList.add("is-placed");

      const tdCode = document.createElement("td");
      const chk = document.createElement("input");
      chk.type = "checkbox";
      chk.className = "tbl-place-chk";
      chk.checked = isPlaced;
      chk.title = `Mark ${row.code} placed`;
      chk.addEventListener("click", e => {
        e.stopPropagation();
        if (chk.checked) this.placedIds.add(row.id);
        else this.placedIds.delete(row.id);
        this.render();
      });

      const badge = document.createElement("span");
      badge.className = "tbl-lead-badge";
      badge.style.background = row.color;
      badge.style.color = isLightHex(row.color) ? "#06111c" : "#ffffff";
      badge.textContent = `${row.stepNumber}. ${row.code}`;
      tdCode.className = "lead-code-cell";
      tdCode.append(chk, badge);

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
      tr.addEventListener("click", () => {
        this.focusedLeadId = this.focusedLeadId === row.id ? null : row.id;
        this.render();
      });
      this.tableBody.appendChild(tr);
    }
  }

  /**
   * Generate a high-resolution standalone clinical blueprint sheet (1800 x 1220 PNG)
   * in either ink-saving light theme (ideal for clinical printing) or dark screen theme.
   */
  buildDetailedSheetCanvas(opts = {}) {
    const light = opts.light ?? false;
    const snap = this.snapshot;
    const metrics = this.computeMetrics();
    const proto = getProtocolSpec(snap.ecgMode);

    const pal = light
      ? {
          bg: "#ffffff",
          headerBg: "#f1f5f9",
          cardBg: "#f8fafc",
          tblHeadBg: "#e2e8f0",
          stripeBg: "rgba(15, 23, 42, 0.035)",
          border: "#cbd5e1",
          ink: "#0f172a",
          muted: "#475569",
          accent: "#0369a1",
          stepInk: "#0369a1",
          footBg: "#f1f5f9",
          imgBg: "#0a101b",
        }
      : {
          bg: "#070c14",
          headerBg: "#0e1624",
          cardBg: "#0e1624",
          tblHeadBg: "#132033",
          stripeBg: "rgba(255, 255, 255, 0.025)",
          border: "#22324a",
          ink: "#eef3fa",
          muted: "#93a2bd",
          accent: "#67d5ff",
          stepInk: "#8be0ff",
          footBg: "#0b1220",
          imgBg: "#0a101b",
        };

    const sheetW = 1800;
    const sheetH = 1220;
    const out = document.createElement("canvas");
    out.width = sheetW;
    out.height = sheetH;
    const ctx = out.getContext("2d");

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, sheetW, sheetH);

    // Header Bar
    ctx.fillStyle = pal.headerBg;
    ctx.fillRect(0, 0, sheetW, 92);
    ctx.fillStyle = pal.border;
    ctx.fillRect(0, 91, sheetW, 1);

    ctx.fillStyle = pal.accent;
    ctx.font = '700 13px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("CARDIOX-RAY · BEDSIDE ECG ELECTRODE PLACEMENT SHEET", 36, 32);

    ctx.fillStyle = pal.ink;
    ctx.font = '700 24px "Inter", system-ui, sans-serif';
    ctx.fillText(`${proto.title} (${snap.colorStd.toUpperCase()})`, 36, 68);

    const tsStr = snap.timestamp.toLocaleString(undefined, {
      year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    ctx.textAlign = "right";
    ctx.fillStyle = pal.muted;
    ctx.font = '500 13.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(
      `Captured: ${tsStr} · ${snap.posture === "supine" ? "Supine" : "Standing"} · ${this.sex === "female" ? "Female" : "Male"}${this.anchorsAdjusted ? " · Sternum Anchored" : ""}`,
      sheetW - 36,
      36
    );
    ctx.fillStyle = pal.accent;
    ctx.fillText(`Scale: ${metrics.basisLabel}`, sheetW - 36, 66);
    ctx.textAlign = "left";

    // Left Panel: Annotated Patient Chest Image
    const imgBoxX = 36;
    const imgBoxY = 112;
    const imgBoxW = 900;
    const imgBoxH = 1024;

    drawRoundedRect(ctx, imgBoxX, imgBoxY, imgBoxW, imgBoxH, 14);
    ctx.fillStyle = pal.imgBg;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 2;
    ctx.stroke();

    const padIn = 12;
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
    this.drawBlueprintToContext(imgBuf.getContext("2d"), imgBuf.width, imgBuf.height, metrics, { exportMode: true });

    ctx.save();
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 10);
    ctx.clip();
    ctx.drawImage(imgBuf, drawX, drawY, drawW, drawH);
    ctx.restore();

    // Right Panel
    const rX = 964;
    const rY = 112;
    const rW = sheetW - rX - 36;

    // 1. Clinical Bedside Steps Card
    const guideH = this.sex === "female" ? 176 : 152;
    drawRoundedRect(ctx, rX, rY, rW, guideH, 14);
    ctx.fillStyle = pal.cardBg;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = pal.accent;
    ctx.font = '700 13px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("BEDSIDE PLACEMENT PROTOCOL (FOLLOW STEP ORDER)", rX + 20, rY + 28);

    const steps = [
      `1. Palpate Suprasternal Notch (SN), then slide ↓${metrics.sternalAngleDownCm.toFixed(1)} cm to Angle of Louis (2nd rib).`,
      "2. Count down 2 spaces to 4th ICS for V1 (R sternal edge) & V2 (L sternal edge).",
      "3. Place V4 FIRST (5th ICS on L-MCL), then place V3 strictly midway between V2 and V4.",
      "4. Place V6 horizontal with V4 at mid-axillary line, then V5 midway between V4 & V6.",
    ];
    if (this.sex === "female") {
      steps.push("5. Female patient: lift left breast gently—place V4–V6 on chest wall in inframammary crease.");
    }
    ctx.fillStyle = pal.ink;
    ctx.font = '500 14px "Inter", system-ui, sans-serif';
    steps.forEach((line, i) => {
      ctx.fillText(line, rX + 20, rY + 56 + i * 24);
    });

    // 2. Measurements Table Card
    const hasDistalLimbBox = proto.limbMode === "distal";
    const limbBoxH = hasDistalLimbBox ? 112 : 0;
    const tblY = rY + guideH + 14;
    const tblH = 1024 - guideH - 14 - (hasDistalLimbBox ? limbBoxH + 14 : 0);

    drawRoundedRect(ctx, rX, tblY, rW, tblH, 14);
    ctx.fillStyle = pal.cardBg;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = pal.muted;
    ctx.font = '700 13px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("CHEST ELECTRODE COORDINATES (CLINICAL ORDER · REAL CM)", rX + 20, tblY + 28);

    const headY = tblY + 58;
    ctx.fillStyle = pal.tblHeadBg;
    ctx.fillRect(rX + 12, headY - 19, rW - 24, 32);

    const cols = {
      lead: rX + 20,
      down: rX + 114,
      lat: rX + 210,
      step: rX + 324,
      land: rX + 528,
    };

    ctx.fillStyle = pal.muted;
    ctx.font = '700 12px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("STEP / LEAD", cols.lead, headY);
    ctx.fillText("↓ FROM SN", cols.down, headY);
    ctx.fillText("MIDLINE", cols.lat, headY);
    ctx.fillText("TAPE STEP", cols.step, headY);
    ctx.fillText("PALPATION LANDMARK", cols.land, headY);

    const rowH = Math.min(78, Math.floor((tblH - 96) / Math.max(1, metrics.rows.length)));
    metrics.rows.forEach((row, idx) => {
      const yTop = headY + 16 + idx * rowH;
      const yMid = yTop + rowH * 0.5;

      if (idx % 2 === 1) {
        ctx.fillStyle = pal.stripeBg;
        ctx.fillRect(rX + 12, yTop, rW - 24, rowH);
      }

      drawRoundedRect(ctx, cols.lead, yMid - 14, 76, 28, 7);
      ctx.fillStyle = row.color;
      ctx.fill();
      ctx.fillStyle = isLightHex(row.color) ? "#06111c" : "#ffffff";
      ctx.font = '700 13.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`${row.stepNumber}. ${row.code}`, cols.lead + 38, yMid + 1);
      ctx.textAlign = "left";

      ctx.fillStyle = pal.ink;
      ctx.font = '600 14.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(`${row.downSnCm.toFixed(1)} cm`, cols.down, yMid);
      ctx.fillText(`${row.latCm.toFixed(1)} cm ${row.side}`, cols.lat, yMid);

      ctx.fillStyle = pal.stepInk;
      ctx.font = '500 13px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(row.stepText, cols.step, yMid);

      ctx.fillStyle = pal.muted;
      ctx.font = '400 12.5px "Inter", system-ui, sans-serif';
      const maxLandW = rX + rW - 22 - cols.land;
      const lines = wrapTextLines(ctx, row.landmark, maxLandW, 2);
      if (lines.length === 2) {
        ctx.fillText(lines[0], cols.land, yMid - 8);
        ctx.fillText(lines[1], cols.land, yMid + 10);
      } else {
        ctx.fillText(lines[0] || "", cols.land, yMid);
      }
      ctx.textBaseline = "alphabetic";
    });

    // 3. Standard Resting 12-Lead Distal Limb Electrodes Card
    if (hasDistalLimbBox) {
      const lY = tblY + tblH + 14;
      drawRoundedRect(ctx, rX, lY, rW, limbBoxH, 14);
      ctx.fillStyle = pal.cardBg;
      ctx.fill();
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = pal.accent;
      ctx.font = '700 12.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText("STANDARD 12-LEAD DISTAL LIMB ELECTRODES (DO NOT PLACE ON TORSO)", rX + 20, lY + 26);

      const halfW = (rW - 48) * 0.5;
      DISTAL_LIMB_LEADS.forEach((limb, idx) => {
        const colX = rX + 20 + (idx % 2) * (halfW + 12);
        const rowY = lY + 56 + Math.floor(idx / 2) * 32;
        const code = snap.colorStd === "iec" ? limb.iec : limb.id;
        const color = snap.colorStd === "iec" ? limb.iecColor : limb.ahaColor;

        drawRoundedRect(ctx, colX, rowY - 12, 38, 22, 5);
        ctx.fillStyle = color;
        ctx.fill();
        ctx.strokeStyle = pal.border;
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.fillStyle = isLightHex(color) ? "#06111c" : "#ffffff";
        ctx.font = '700 12px "JetBrains Mono", ui-monospace, monospace';
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(code, colX + 19, rowY);
        ctx.textAlign = "left";

        ctx.fillStyle = pal.ink;
        ctx.font = '400 12.5px "Inter", system-ui, sans-serif';
        ctx.fillText(limb.site, colX + 46, rowY);
        ctx.textBaseline = "alphabetic";
      });
    }

    // Bottom Disclaimer Strip
    ctx.fillStyle = pal.footBg;
    ctx.fillRect(0, sheetH - 56, sheetW, 56);
    ctx.fillStyle = pal.border;
    ctx.fillRect(0, sheetH - 56, sheetW, 1);

    ctx.fillStyle = pal.muted;
    ctx.font = '600 12.5px "Inter", system-ui, sans-serif';
    ctx.fillText(
      "PLACEMENT AID ONLY — Measurements are calibrated estimates. Always confirm the 4th & 5th intercostal spaces by manual rib palpation (Angle of Louis = 2nd rib) before clinical ECG recording.",
      36,
      sheetH - 23
    );

    return out;
  }

  downloadDetailedPng() {
    if (!this.snapshot) return;
    const sheet = this.buildDetailedSheetCanvas({ light: this.lightPrint });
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
    const sheet = this.buildDetailedSheetCanvas({ light: this.lightPrint });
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
