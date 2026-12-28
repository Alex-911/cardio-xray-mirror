// Unified Bedside Multi-Angle Measurable ECG Placement Blueprint Studio:
// - 3 Clinical Camera Angles: Front (0°), Front-Side Oblique (45°), Left Side Lateral (90°)
// - 2-Point Draggable Sternum Anchoring (SN + Xiphoid similarity transform)
// - Custom User Reference Point of Interest (e.g. Left/Right Nipple, Armpit Fold, Skin Landmark)
// - Selectable Origin: Suprasternal Notch (SN), Angle of Louis (2nd Rib), or Custom Photo Point
// - Bedside Clinical Sequence Checklist (V1 -> V2 -> V4 -> V3 -> V6 -> V5) + Voice Readout
// - Interactive 2-Point cm/mm Caliper Ruler & 2-Point Reference Object Scale Calibration
// - Single-Angle (1800x1220) & Multi-Angle (2160x1520) Ink-Saver Light or Dark PNG / Print Sheet.

import {
  SUPRASTERNAL_NOTCH_LOCAL,
  STERNAL_ANGLE_LOCAL,
  XIPHOID_LOCAL,
  MCL_TOP_LOCAL,
  MCL_BOT_LOCAL,
  AAL_TOP_LOCAL,
  AAL_BOT_LOCAL,
  MAL_TOP_LOCAL,
  MAL_BOT_LOCAL,
  ANGLE_SPECS,
  DISTAL_LIMB_LEADS,
  getProtocolSpec,
  getClinicalLeadGuidance,
  getShoulderRatioForSex,
  buildSternumAnchorTransform,
  applySternumAnchorTransform,
  computePlacementMetrics,
} from "./placement.js";

const ANGLE_ORDER = ["front", "oblique", "side"];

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

function wrapTextLines(ctx, text, maxWidth, maxLines = 2) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const test = cur ? `${cur} ${w}` : w;
    if (!cur || ctx.measureText(test).width <= maxWidth) {
      cur = test;
    } else {
      lines.push(cur);
      if (lines.length >= maxLines - 1) {
        lines.push(words.slice(i).join(" "));
        return lines;
      }
      cur = w;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

export class GuideCaptureController {
  constructor(dom, callbacks = {}) {
    this.dialog = dom.dialog;
    this.canvas = dom.canvas;
    this.ctx = dom.canvas.getContext("2d");
    this.tableBody = dom.tableBody;
    this.tableHeadRow = dom.tableHeadRow;
    this.summaryEl = dom.summaryEl;
    this.scaleBadgeEl = dom.scaleBadgeEl;
    this.toolHintEl = dom.toolHintEl;
    this.printImg = dom.printImg;

    // Multi-angle studio bar
    this.angleTabs = {
      front: dom.btnAngleFront,
      oblique: dom.btnAngleOblique,
      side: dom.btnAngleSide,
    };
    this.btnCaptureAngleAction = dom.btnCaptureAngleAction;
    this.btnUploadAnglePhoto = dom.btnUploadAnglePhoto;
    this.anglePhotoInput = dom.anglePhotoInput;
    this.btnAutoAll3 = dom.btnAutoAll3;
    this.angleFocusHintEl = dom.angleFocusHintEl;

    // Calibration & Reference Origin controls
    this.calModeEl = dom.calModeEl;
    this.sexEl = dom.sexEl;
    this.heightRow = dom.heightRow;
    this.heightInput = dom.heightInput;
    this.shoulderRow = dom.shoulderRow;
    this.shoulderInput = dom.shoulderInput;
    this.refObjRow = dom.refObjRow;
    this.refPresetEl = dom.refPresetEl;
    this.refCmInput = dom.refCmInput;

    this.refOriginEl = dom.refOriginEl;
    this.customRefRow = dom.customRefRow;
    this.customRefLabelEl = dom.customRefLabelEl;
    this.btnClearCustomRef = dom.btnClearCustomRef;

    // Layer toggles
    this.chkXray = dom.chkXray;
    this.chkGuides = dom.chkGuides;
    this.chkScaleBar = dom.chkScaleBar;
    this.chkFlip = dom.chkFlip;
    this.chkLightPrint = dom.chkLightPrint;

    // Canvas tool buttons
    this.btnToolAnchor = dom.btnToolAnchor;
    this.btnToolRefPt = dom.btnToolRefPt;
    this.btnToolMeasure = dom.btnToolMeasure;
    this.btnToolCalib = dom.btnToolCalib;
    this.btnResetAnchors = dom.btnResetAnchors;
    this.btnClearRuler = dom.btnClearRuler;

    // Bedside step card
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
    this.btnDownloadSinglePng = dom.btnDownloadSinglePng;
    this.btnPrintPdf = dom.btnPrintPdf;
    this.btnVerifyOverlay = dom.btnVerifyOverlay;
    this.btnClose = dom.btnClose;
    this.btnCloseFoot = dom.btnCloseFoot;

    this.callbacks = callbacks;

    // Multi-angle slots
    this.angles = { front: null, oblique: null, side: null };
    this.activeAngle = "front";

    // Shared real-world calibration & reference settings
    this.calMode = "height"; // "height" | "shoulder" | "object"
    this.sex = "male";
    this.heightCm = 172;
    this.shoulderCm = 36.5;
    this.refObjCm = 8.56;
    this.refOrigin = "sn"; // "sn" | "louis" | "custom"
    this.customRefLabel = "Left Nipple";

    this.showXray = true;
    this.showGuides = true;
    this.showScaleBar = true;
    this.lightPrint = true;

    this.activeTool = "anchor"; // "anchor" | "refpoint" | "measure" | "calibrate"
    this.draggingPin = null;    // "sn" | "xiph" | null
    this.draftSeg = null;
    this.dragging = false;

    // Bedside placement step state
    this.focusedLeadId = "V1";
    this.placedIds = new Set();

    this.onCloseCallback = null;
    this.onSexChangeCallback = null;
    this.onVerifyCallback = null;

    this._bindEvents();
  }

  get snapshot() {
    return this.angles[this.activeAngle] || null;
  }

  getCapturedAngleKeys() {
    return ANGLE_ORDER.filter(k => Boolean(this.angles[k]));
  }

  clearAllAngles() {
    this.angles = { front: null, oblique: null, side: null };
    this.activeAngle = "front";
  }

  _speak(text) {
    try {
      if (!("speechSynthesis" in window) || !text) return;
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 0.98;
      window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
  }

  _stopSpeech() {
    try {
      if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    } catch { /* ignore */ }
  }

  _bindEvents() {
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

    // Multi-angle tab switcher
    for (const key of ANGLE_ORDER) {
      const btn = this.angleTabs[key];
      if (!btn) continue;
      btn.addEventListener("click", () => {
        if (this.angles[key]) {
          this.activeAngle = key;
          this._syncCanvasSizeToActive();
          this._syncControls();
          this.render();
        } else if (typeof this.callbacks.onRequestAngleCapture === "function") {
          this.callbacks.onRequestAngleCapture(key);
        }
      });
    }

    if (this.btnCaptureAngleAction) {
      this.btnCaptureAngleAction.addEventListener("click", () => {
        if (typeof this.callbacks.onRequestAngleCapture === "function") {
          this.callbacks.onRequestAngleCapture(this.activeAngle);
        }
      });
    }

    if (this.btnUploadAnglePhoto && this.anglePhotoInput) {
      this.btnUploadAnglePhoto.addEventListener("click", () => this.anglePhotoInput.click());
      this.anglePhotoInput.addEventListener("change", e => {
        const file = e.target.files && e.target.files[0];
        e.target.value = "";
        if (file && typeof this.callbacks.onUploadAnglePhoto === "function") {
          this.callbacks.onUploadAnglePhoto(this.activeAngle, file);
        }
      });
    }

    if (this.btnAutoAll3) {
      this.btnAutoAll3.addEventListener("click", () => {
        if (typeof this.callbacks.onAutoCaptureDemoAngles === "function") {
          this.callbacks.onAutoCaptureDemoAngles();
        }
      });
    }

    // Reference Origin controls (SN / Angle of Louis / Custom Point like Nipple)
    if (this.refOriginEl) {
      this.refOriginEl.addEventListener("change", () => {
        this.refOrigin = this.refOriginEl.value;
        if (this.refOrigin === "custom") this.activeTool = "refpoint";
        else if (this.activeTool === "refpoint") this.activeTool = "anchor";
        this._syncControls();
        this.render();
      });
    }

    if (this.customRefLabelEl) {
      this.customRefLabelEl.addEventListener("change", () => {
        this.customRefLabel = this.customRefLabelEl.value;
        const snap = this.snapshot;
        if (snap && snap.customRef) snap.customRef.label = this.customRefLabel;
        this._syncControls();
        this.render();
      });
    }

    if (this.btnClearCustomRef) {
      this.btnClearCustomRef.addEventListener("click", () => {
        const snap = this.snapshot;
        if (snap) snap.customRef = null;
        this.render();
      });
    }

    // Calibration controls
    this.calModeEl.addEventListener("change", () => {
      this.calMode = this.calModeEl.value;
      if (this.calMode === "object") this.activeTool = "calibrate";
      else if (this.activeTool === "calibrate") this.activeTool = "anchor";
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

    // Layer toggles
    this.chkXray.addEventListener("change", () => { this.showXray = this.chkXray.checked; this.render(); });
    this.chkGuides.addEventListener("change", () => { this.showGuides = this.chkGuides.checked; this.render(); });
    this.chkScaleBar.addEventListener("change", () => { this.showScaleBar = this.chkScaleBar.checked; this.render(); });
    this.chkFlip.addEventListener("change", () => {
      const snap = this.snapshot;
      if (snap) snap.flipH = this.chkFlip.checked;
      this.render();
    });
    if (this.chkLightPrint) {
      this.chkLightPrint.addEventListener("change", () => { this.lightPrint = this.chkLightPrint.checked; });
    }

    // Tool switches
    if (this.btnToolAnchor) {
      this.btnToolAnchor.addEventListener("click", () => {
        this.activeTool = "anchor";
        this._syncControls();
        this.render();
      });
    }

    if (this.btnToolRefPt) {
      this.btnToolRefPt.addEventListener("click", () => {
        this.refOrigin = "custom";
        if (this.refOriginEl) this.refOriginEl.value = "custom";
        this.activeTool = "refpoint";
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
        const snap = this.snapshot;
        if (!snap) return;
        snap.customSn = { ...snap.snPt };
        snap.customXiph = { ...snap.xiphPt };
        snap.anchorsAdjusted = false;
        this._syncControls();
        this.render();
      });
    }

    this.btnClearRuler.addEventListener("click", () => {
      const snap = this.snapshot;
      if (snap) snap.measurements = [];
      this.draftSeg = null;
      this.render();
    });

    // Step-by-step bedside checklist controls
    if (this.btnStepPrev) this.btnStepPrev.addEventListener("click", () => this._stepFocus(-1));
    if (this.btnStepPlaceNext) this.btnStepPlaceNext.addEventListener("click", () => this._markPlacedAndAdvance());
    if (this.btnStepAll) {
      this.btnStepAll.addEventListener("click", () => {
        this.focusedLeadId = null;
        this._stopSpeech();
        this.render();
      });
    }
    if (this.btnStepSpeak) {
      this.btnStepSpeak.addEventListener("click", () => {
        const snap = this.snapshot;
        if (!snap) return;
        const metrics = this.computeMetrics(snap);
        const active = metrics.rows.find(r => r.id === this.focusedLeadId) || metrics.rows[0];
        if (!active) return;
        if (!this.focusedLeadId) this.focusedLeadId = active.id;
        const g = getClinicalLeadGuidance(active, { sex: this.sex, colorStd: snap.colorStd });
        const distCue = metrics.useCustomRef
          ? `From ${metrics.originName}: ${active.vertText}, ${active.horizText}, ${active.displayStepText}.`
          : `Measure ${active.downSnCm.toFixed(1)} centimeters down from the suprasternal notch. ${active.stepText}.`;
        this._speak(`${g.voiceText} ${distCue}`);
        this.render();
      });
    }

    this.btnDownloadPng.addEventListener("click", () => this.downloadDetailedPng(true));
    if (this.btnDownloadSinglePng) {
      this.btnDownloadSinglePng.addEventListener("click", () => this.downloadDetailedPng(false));
    }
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
      if (typeof this.onCloseCallback === "function") {
        const cb = this.onCloseCallback;
        this.onCloseCallback = null;
        cb();
      }
    });

    // Pointer interaction on blueprint canvas (Anchor Pins, Custom Ref Point, Ruler, Object Calib)
    const toCanvasPt = e => {
      const snap = this.snapshot;
      const r = this.canvas.getBoundingClientRect();
      const scaleX = snap.width / Math.max(1, r.width);
      const scaleY = snap.height / Math.max(1, r.height);
      const dispX = Math.max(0, Math.min(snap.width, (e.clientX - r.left) * scaleX));
      const dispY = Math.max(0, Math.min(snap.height, (e.clientY - r.top) * scaleY));
      return {
        x: snap.flipH ? snap.width - dispX : dispX,
        y: dispY,
      };
    };

    const hitSternumPin = (snap, pt) => {
      if (!snap || snap.angleKey === "side" || !snap.customSn || !snap.customXiph) return null;
      const hitRad = Math.max(26, snap.width * 0.042);
      const dSn = Math.hypot(pt.x - snap.customSn.x, pt.y - snap.customSn.y);
      const dXp = Math.hypot(pt.x - snap.customXiph.x, pt.y - snap.customXiph.y);
      if (dSn <= hitRad && dSn <= dXp) return "sn";
      if (dXp <= hitRad) return "xiph";
      return null;
    };

    this.canvas.addEventListener("pointerdown", e => {
      const snap = this.snapshot;
      if (!snap) return;
      e.preventDefault();
      const pt = toCanvasPt(e);

      if (this.activeTool === "refpoint") {
        snap.customRef = { x: pt.x, y: pt.y, label: this.customRefLabel };
        this.refOrigin = "custom";
        if (this.refOriginEl) this.refOriginEl.value = "custom";
        this.dragging = true;
        try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
        this._syncControls();
        this.render();
        return;
      }

      if (this.activeTool === "anchor") {
        const pin = hitSternumPin(snap, pt);
        if (pin) {
          this.draggingPin = pin;
          try { this.canvas.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          this.render();
          return;
        }
        const metrics = this.computeMetrics(snap);
        const xform = this._getAnchorTransform(snap);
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
      const snap = this.snapshot;
      if (!snap) return;
      const pt = toCanvasPt(e);

      if (this.dragging && this.activeTool === "refpoint") {
        snap.customRef = { x: pt.x, y: pt.y, label: this.customRefLabel };
        this.render();
        return;
      }

      if (this.draggingPin) {
        if (this.draggingPin === "sn") {
          if (Math.hypot(pt.x - snap.customXiph.x, pt.y - snap.customXiph.y) >= 24) {
            snap.customSn = pt;
            snap.anchorsAdjusted = true;
          }
        } else if (this.draggingPin === "xiph") {
          if (Math.hypot(pt.x - snap.customSn.x, pt.y - snap.customSn.y) >= 24) {
            snap.customXiph = pt;
            snap.anchorsAdjusted = true;
          }
        }
        this._syncControls();
        this.render();
        return;
      }

      if (this.activeTool === "anchor") {
        const hoverPin = hitSternumPin(snap, pt);
        this.canvas.style.cursor = hoverPin ? "grab" : "pointer";
        return;
      }

      this.canvas.style.cursor = "crosshair";
      if (!this.dragging || !this.draftSeg) return;
      this.draftSeg.b = pt;
      this.render();
    });

    const finishDrag = () => {
      const snap = this.snapshot;
      if (this.draggingPin) {
        this.draggingPin = null;
        this.render();
        return;
      }
      if (!this.dragging || !snap) return;
      this.dragging = false;
      if (this.activeTool === "refpoint") {
        this.render();
        return;
      }
      if (!this.draftSeg) return;
      const seg = this.draftSeg;
      this.draftSeg = null;
      const len = Math.hypot(seg.b.x - seg.a.x, seg.b.y - seg.a.y);
      if (len >= 8) {
        if (this.activeTool === "calibrate") {
          snap.calibSegment = seg;
          this.calMode = "object";
          this.calModeEl.value = "object";
          this.activeTool = "measure";
          this._syncControls();
        } else {
          if (snap.measurements.length >= 6) snap.measurements.shift();
          snap.measurements.push(seg);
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
    const snap = this.snapshot;
    if (!snap) return;
    const rows = this.computeMetrics(snap).rows;
    if (!rows.length) return;
    const idx = rows.findIndex(r => r.id === this.focusedLeadId);
    if (idx === -1) this.focusedLeadId = dir > 0 ? rows[0].id : rows[rows.length - 1].id;
    else this.focusedLeadId = rows[(idx + dir + rows.length) % rows.length].id;
    this.render();
  }

  _markPlacedAndAdvance() {
    const snap = this.snapshot;
    if (!snap) return;
    const rows = this.computeMetrics(snap).rows;
    if (!rows.length) return;
    if (!this.focusedLeadId) {
      this.focusedLeadId = rows[0].id;
      this.render();
      return;
    }
    this.placedIds.add(this.focusedLeadId);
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

  _getAnchorTransform(snap = this.snapshot) {
    if (!snap || snap.angleKey === "side" || !snap.customSn || !snap.customXiph) {
      return { scale: 1, cos: 1, sin: 0, valid: false };
    }
    return buildSternumAnchorTransform(snap.snPt, snap.xiphPt, snap.customSn, snap.customXiph);
  }

  _syncCanvasSizeToActive() {
    const snap = this.snapshot;
    if (!snap) return;
    this.canvas.width = snap.width;
    this.canvas.height = snap.height;
  }

  _syncControls() {
    const snap = this.snapshot;
    const capturedKeys = this.getCapturedAngleKeys();

    for (const key of ANGLE_ORDER) {
      const btn = this.angleTabs[key];
      if (!btn) continue;
      const hasIt = Boolean(this.angles[key]);
      const spec = ANGLE_SPECS[key];
      btn.setAttribute("aria-pressed", String(this.activeAngle === key));
      btn.classList.toggle("captured", hasIt);
      btn.textContent = `${hasIt ? "✓" : "+"} ${spec.shortLabel}`;
    }

    if (this.angleFocusHintEl) {
      const spec = ANGLE_SPECS[this.activeAngle];
      const yawInfo = snap && typeof snap.yawDeg === "number" ? ` · Yaw ${Math.round(snap.yawDeg)}°` : "";
      this.angleFocusHintEl.textContent = `${spec.title} — ${spec.focusText}${yawInfo}`;
    }

    if (this.btnCaptureAngleAction) {
      const spec = ANGLE_SPECS[this.activeAngle];
      this.btnCaptureAngleAction.textContent = snap ? `Retake ${spec.shortLabel}` : `Capture ${spec.shortLabel}`;
    }

    if (this.btnAutoAll3) {
      this.btnAutoAll3.hidden = !snap || snap.mode !== "demo";
    }

    this.heightRow.hidden = this.calMode !== "height";
    this.shoulderRow.hidden = this.calMode !== "shoulder";
    this.refObjRow.hidden = this.calMode !== "object";
    if (this.customRefRow) this.customRefRow.hidden = this.refOrigin !== "custom";

    if (this.btnToolAnchor) this.btnToolAnchor.setAttribute("aria-pressed", String(this.activeTool === "anchor"));
    if (this.btnToolRefPt) this.btnToolRefPt.setAttribute("aria-pressed", String(this.activeTool === "refpoint"));
    this.btnToolMeasure.setAttribute("aria-pressed", String(this.activeTool === "measure"));
    this.btnToolCalib.setAttribute("aria-pressed", String(this.activeTool === "calibrate"));
    if (this.btnResetAnchors) this.btnResetAnchors.disabled = !(snap && snap.anchorsAdjusted);

    this.chkXray.checked = this.showXray;
    this.chkGuides.checked = this.showGuides;
    this.chkScaleBar.checked = this.showScaleBar;
    this.chkFlip.checked = snap ? Boolean(snap.flipH) : false;
    if (this.chkLightPrint) this.chkLightPrint.checked = this.lightPrint;

    this.calModeEl.value = this.calMode;
    if (this.refOriginEl) this.refOriginEl.value = this.refOrigin;
    if (this.customRefLabelEl) this.customRefLabelEl.value = this.customRefLabel;
    if (this.sexEl) this.sexEl.value = this.sex;
    this.heightInput.value = String(this.heightCm);
    this.shoulderInput.value = String(this.shoulderCm);
    this.refCmInput.value = String(this.refObjCm);

    if (capturedKeys.length >= 2) {
      this.btnDownloadPng.textContent = `Download Multi-Angle PNG (${capturedKeys.length} Views)`;
      if (this.btnDownloadSinglePng) this.btnDownloadSinglePng.hidden = false;
    } else {
      this.btnDownloadPng.textContent = "Download Blueprint PNG";
      if (this.btnDownloadSinglePng) this.btnDownloadSinglePng.hidden = true;
    }

    if (this.activeTool === "anchor") {
      this.toolHintEl.textContent = snap && snap.angleKey === "side"
        ? "Left Side (90°) view: use V4–V6 horizontal alignment & armpit mid-axillary line, or click a marker to focus."
        : "Drag the cyan SN & Xiphoid pins onto the patient's visible sternum to lock accuracy. Click any lead disc to focus.";
    } else if (this.activeTool === "refpoint") {
      this.toolHintEl.textContent = `Click or drag directly on the patient's "${this.customRefLabel}" (or any visible landmark) to measure every ECG electrode from that spot.`;
    } else if (this.activeTool === "calibrate") {
      this.toolHintEl.textContent = `Drag across a known object (e.g. ${this.refObjCm} cm card or ruler held flat on the chest) to lock exact cm scale.`;
    } else {
      this.toolHintEl.textContent = "Drag anywhere on the chest photo to measure real distance in cm & mm.";
    }
  }

  /**
   * Capture a single angle slot (front | oblique | side) without clearing other slots.
   */
  captureSlot(ctx, angleKey = "front") {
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
      landmarks,
      yawDeg,
    } = ctx;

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

    // 2. Clean 3D thoracic X-ray layer (without 3D electrode pads)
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

    const lm = landmarks || {};
    const snPt = projScaled(lm.suprasternalNotch || SUPRASTERNAL_NOTCH_LOCAL);
    const aolPt = projScaled(lm.angleOfLouis || STERNAL_ANGLE_LOCAL);
    const xiphPt = projScaled(lm.xiphoid || XIPHOID_LOCAL);
    const sh11Pt = projScaled(anchors[11]);
    const sh12Pt = projScaled(anchors[12]);
    const mclTop = projScaled(lm.leftMclTop || MCL_TOP_LOCAL);
    const mclBot = projScaled(lm.leftMclBot || MCL_BOT_LOCAL);
    const aalTop = projScaled(lm.leftAalTop || AAL_TOP_LOCAL);
    const aalBot = projScaled(lm.leftAalBot || AAL_BOT_LOCAL);
    const malTop = projScaled(lm.leftMalTop || MAL_TOP_LOCAL);
    const malBot = projScaled(lm.leftMalBot || MAL_BOT_LOCAL);

    // Measure px per model cm on the plane facing the camera at this angle
    const planeAnchor = angleKey === "side" ? [16.0, 0, 0.0] : angleKey === "oblique" ? [10.0, 0, 10.0] : [0, 0, 12.5];
    const c0 = projScaled(planeAnchor);
    const cY10 = projScaled([planeAnchor[0], planeAnchor[1] + 10 / Math.max(0.1, scaleY), planeAnchor[2]]);
    const rawPxPerModelCmY = Math.hypot(cY10.x - c0.x, cY10.y - c0.y) / 10;

    let rawPxPerModelCm = rawPxPerModelCmY;
    if (angleKey === "front") {
      const cX10 = projScaled([10 / Math.max(0.1, scaleX), 0, 12.5]);
      rawPxPerModelCm = (Math.hypot(cX10.x - c0.x, cX10.y - c0.y) / 10 + rawPxPerModelCmY) * 0.5;
    } else if (angleKey === "side") {
      const cZ10 = projScaled([16.0, 0, 10 / Math.max(0.1, scaleZ)]);
      rawPxPerModelCm = (Math.hypot(cZ10.x - c0.x, cZ10.y - c0.y) / 10 + rawPxPerModelCmY) * 0.5;
    }
    rawPxPerModelCm = Math.max(1, rawPxPerModelCm);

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

    const markerCalibRaw = ctx.markerCalib || null;
    const scaleStagePt = p => (p ? { x: p.x * ptScaleX, y: p.y * ptScaleY } : null);
    const markerCalib = markerCalibRaw ? {
      pxPerCm: markerCalibRaw.pxPerCm ? markerCalibRaw.pxPerCm * ((ptScaleX + ptScaleY) * 0.5) : 0,
      label: markerCalibRaw.label || "Skin Marker",
      snPt: scaleStagePt(markerCalibRaw.snPt),
      xiphPt: scaleStagePt(markerCalibRaw.xiphPt),
      customRefPt: scaleStagePt(markerCalibRaw.customRefPt),
      customRefLabel: markerCalibRaw.customRefLabel || null,
    } : null;

    let initCustomSn = { ...snPt };
    let initCustomXiph = { ...xiphPt };
    let initAnchorsAdjusted = false;
    if (markerCalib && angleKey !== "side") {
      if (markerCalib.snPt && markerCalib.xiphPt) {
        if (Math.hypot(markerCalib.xiphPt.x - markerCalib.snPt.x, markerCalib.xiphPt.y - markerCalib.snPt.y) >= 20) {
          initCustomSn = markerCalib.snPt;
          initCustomXiph = markerCalib.xiphPt;
          initAnchorsAdjusted = true;
        }
      } else if (markerCalib.snPt) {
        const dx = markerCalib.snPt.x - snPt.x;
        const dy = markerCalib.snPt.y - snPt.y;
        initCustomSn = markerCalib.snPt;
        initCustomXiph = { x: xiphPt.x + dx, y: xiphPt.y + dy };
        initAnchorsAdjusted = Math.hypot(dx, dy) > 1.5;
      }
    }

    let initCustomRef = null;
    if (markerCalib && markerCalib.customRefPt) {
      initCustomRef = {
        x: markerCalib.customRefPt.x,
        y: markerCalib.customRefPt.y,
        label: markerCalib.customRefLabel || this.customRefLabel || "Skin Dot Ref",
      };
    }

    const slot = {
      angleKey,
      width: capW,
      height: capH,
      mode,
      mirrored,
      flipH: false,
      ecgMode: ecgMode || "12-std",
      colorStd,
      posture,
      timestamp: new Date(),
      bgCanvas,
      xrayCanvas,
      scaleX,
      scaleY,
      scaleZ,
      yawDeg: typeof yawDeg === "number" ? yawDeg : 0,
      rawPxPerModelCm,
      snPt,
      aolPt,
      xiphPt,
      sh11Pt,
      sh12Pt,
      mclTop,
      mclBot,
      aalTop,
      aalBot,
      malTop,
      malBot,
      leads: capturedLeads,
      customSn: initCustomSn,
      customXiph: initCustomXiph,
      anchorsAdjusted: initAnchorsAdjusted,
      markerCalib,
      measurements: [],
      calibSegment: null,
      customRef: initCustomRef,
    };

    this.angles[angleKey] = slot;
    this.activeAngle = angleKey;
    return slot;
  }

  captureAndOpen(ctx, angleKey = "front") {
    this.onCloseCallback = ctx.onClose || null;
    this.onSexChangeCallback = ctx.onSexChange || null;
    this.onVerifyCallback = ctx.onVerify || null;

    const firstCapture = this.getCapturedAngleKeys().length === 0;
    const slot = this.captureSlot(ctx, angleKey);
    if (firstCapture) {
      this.placedIds = new Set();
      this.focusedLeadId = "V1";
      this.activeTool = "anchor";
    }
    if (slot.markerCalib && slot.markerCalib.pxPerCm > 0.5) {
      this.calMode = "marker";
    }
    if (slot.customRef) {
      this.refOrigin = "custom";
      if (slot.customRef.label) this.customRefLabel = slot.customRef.label;
    }
    if (this.btnVerifyOverlay) {
      this.btnVerifyOverlay.hidden = ctx.mode !== "live";
    }

    this._syncCanvasSizeToActive();
    this._syncControls();
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
  }

  openExisting(angleKey) {
    if (angleKey && this.angles[angleKey]) this.activeAngle = angleKey;
    if (!this.snapshot) return;
    this._syncCanvasSizeToActive();
    this._syncControls();
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
  }

  computeMetrics(snap = this.snapshot) {
    if (!snap) return null;
    const xform = this._getAnchorTransform(snap);
    const calibSegmentPx = snap.calibSegment
      ? Math.hypot(snap.calibSegment.b.x - snap.calibSegment.a.x, snap.calibSegment.b.y - snap.calibSegment.a.y)
      : 0;

    const mapDispX = pt => {
      const a = applySternumAnchorTransform(pt, xform);
      return snap.flipH ? snap.width - a.x : a.x;
    };
    const patientLeftOnViewerRight = mapDispX(snap.sh11Pt) >= mapDispX(snap.sh12Pt);
    const frontIsLeftOnSide = mapDispX(snap.snPt) < mapDispX(snap.malTop);

    return computePlacementMetrics({
      leads: snap.leads,
      ecgMode: snap.ecgMode,
      sex: this.sex,
      calMode: this.calMode,
      heightCm: this.heightCm,
      shoulderCm: this.shoulderCm,
      refObjCm: this.refObjCm,
      calibSegmentPx,
      markerPxPerCm: snap.markerCalib ? snap.markerCalib.pxPerCm : 0,
      markerLabel: snap.markerCalib ? snap.markerCalib.label : "",
      rawPxPerModelCm: snap.rawPxPerModelCm,
      scaleX: snap.scaleX,
      scaleY: snap.scaleY,
      scaleZ: snap.scaleZ,
      anchorScale: xform.valid ? xform.scale : 1,
      refOrigin: this.refOrigin,
      customRef: snap.customRef,
      angleKey: snap.angleKey,
      anchorXform: xform,
      patientLeftOnViewerRight,
      frontIsLeftOnSide,
      flipH: snap.flipH,
      width: snap.width,
    });
  }

  drawBlueprintToContext(ctx, targetW, targetH, snap, metrics, opts = {}) {
    const { exportMode = false } = opts;
    const sx = targetW / snap.width;
    const sy = targetH / snap.height;
    const sAvg = (sx + sy) * 0.5;
    const pxPerCmScaled = metrics.pxPerCm * sAvg;
    const xform = this._getAnchorTransform(snap);

    const mapAnchoredPt = p => {
      const a = applySternumAnchorTransform(p, xform);
      return {
        x: (snap.flipH ? snap.width - a.x : a.x) * sx,
        y: a.y * sy,
      };
    };

    const mapRawPt = p => ({
      x: (snap.flipH ? snap.width - p.x : p.x) * sx,
      y: p.y * sy,
    });

    ctx.save();
    ctx.clearRect(0, 0, targetW, targetH);

    // 1. Background patient photo / frame + anchored X-ray anatomy
    ctx.save();
    if (snap.flipH) {
      ctx.translate(targetW, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(snap.bgCanvas, 0, 0, targetW, targetH);

    if (this.showXray) {
      ctx.save();
      if (xform.valid && snap.anchorsAdjusted) {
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
    const sh11 = mapAnchoredPt(snap.sh11Pt);
    const sh12 = mapAnchoredPt(snap.sh12Pt);
    const mclTop = mapAnchoredPt(snap.mclTop);
    const mclBot = mapAnchoredPt(snap.mclBot);
    const aalTop = mapAnchoredPt(snap.aalTop);
    const aalBot = mapAnchoredPt(snap.aalBot);
    const malTop = mapAnchoredPt(snap.malTop);
    const malBot = mapAnchoredPt(snap.malBot);

    const byId = Object.fromEntries(metrics.rows.map(r => [r.id, r]));
    const patientLeftOnViewerRight = sh11.x >= sh12.x;
    const isSide = snap.angleKey === "side";
    const isOblique = snap.angleKey === "oblique";

    // 2. Angle-Appropriate Anatomical Reference Lines & Palpation Landmarks
    if (this.showGuides) {
      const dxM = xiph.x - sn.x;
      const dyM = xiph.y - sn.y;
      const lenM = Math.hypot(dxM, dyM) || 1;
      const uxM = dxM / lenM, uyM = dyM / lenM;
      const pxM = -uyM, pyM = uxM;

      ctx.save();
      ctx.setLineDash([6 * sAvg, 5 * sAvg]);
      ctx.lineWidth = Math.max(1.4, 1.6 * sAvg);

      if (!isSide) {
        // Midsternal Line (MSL)
        ctx.strokeStyle = "rgba(103, 213, 255, 0.76)";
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
      }

      if (isOblique || isSide) {
        // Left Anterior Axillary Line (AAL — V5)
        ctx.strokeStyle = "rgba(251, 146, 60, 0.74)";
        ctx.beginPath();
        ctx.moveTo(aalTop.x, aalTop.y);
        ctx.lineTo(aalBot.x, aalBot.y);
        ctx.stroke();
      }

      if (isSide) {
        // Left Mid-Axillary Line (MAL — V6)
        ctx.strokeStyle = "rgba(192, 132, 252, 0.80)";
        ctx.beginPath();
        ctx.moveTo(malTop.x, malTop.y);
        ctx.lineTo(malBot.x, malBot.y);
        ctx.stroke();

        // 5th ICS Horizontal Band across V4 -> V5 -> V6
        if (byId.V4 && byId.V6) {
          const p4 = mapAnchoredPt(byId.V4.pt);
          const p6 = mapAnchoredPt(byId.V6.pt);
          ctx.setLineDash([4 * sAvg, 4 * sAvg]);
          ctx.strokeStyle = "rgba(95, 224, 192, 0.88)";
          ctx.beginPath();
          ctx.moveTo(p4.x - 24 * sAvg, p4.y);
          ctx.lineTo(p6.x + 28 * sAvg, p6.y);
          ctx.stroke();
        }
      }

      // Precordial guide curve
      const chainKeys = isSide
        ? ["V4", "V5", "V6"]
        : isOblique
          ? ["V2", "V3", "V4", "V5", "V6"]
          : ["V1", "V2", "V3", "V4", "V5", "V6"];
      const chain = chainKeys.filter(k => byId[k]);
      if (chain.length >= 2) {
        ctx.setLineDash([3 * sAvg, 3 * sAvg]);
        ctx.strokeStyle = "rgba(255, 255, 255, 0.46)";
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

      if (!isSide) {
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
          this.refOrigin === "louis"
            ? "AoL 2nd Rib (0 cm Origin)"
            : `AoL 2nd Rib (↓${metrics.sternalAngleDownCm.toFixed(1)} cm)`,
          aol.x + aolSide * 14 * sAvg,
          aol.y,
          {
            align: aolSide < 0 ? "right" : "left",
            bg: "rgba(24, 18, 4, 0.90)",
            border: "rgba(250, 204, 21, 0.72)",
            color: "#fef08a",
            font: `600 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
          }
        );

        // Draggable 2-point sternum pins (SN & Xiphoid)
        const isAnchorUI = !exportMode && this.activeTool === "anchor" && snap === this.snapshot;
        this._drawSternumPin(ctx, sn, this.refOrigin === "sn" ? "SN (0 cm)" : "SN", "#67d5ff", sAvg, isAnchorUI, this.draggingPin === "sn");
        this._drawSternumPin(ctx, xiph, "Xiphoid", "#38bdf8", sAvg, isAnchorUI, this.draggingPin === "xiph");

        drawPillTag(ctx, "L-MCL", mclTop.x, Math.max(18 * sAvg, mclTop.y - 12 * sAvg), {
          bg: "rgba(6, 18, 22, 0.86)",
          border: "rgba(95, 224, 192, 0.7)",
          color: "#86f5db",
          font: `600 ${Math.round(10 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
        });

        if (byId.V1 && byId.V2 && !metrics.useCustomRef && !isOblique) {
          const p1 = mapAnchoredPt(byId.V1.pt);
          const p2 = mapAnchoredPt(byId.V2.pt);
          const mid12 = { x: (p1.x + p2.x) * 0.5, y: (p1.y + p2.y) * 0.5 };
          const drop1 = this.refOrigin === "louis" ? byId.V1.downAolCm : byId.V1.downSnCm;
          drawPillTag(ctx, `4th ICS · ↓${drop1.toFixed(1)} cm`, mid12.x, mid12.y - 20 * sAvg, {
            bg: "rgba(6, 11, 20, 0.88)",
            border: "rgba(103, 213, 255, 0.6)",
            color: "#dbeafe",
            font: `600 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
          });
        }

        if (byId.V4 && !metrics.useCustomRef) {
          const p4 = mapAnchoredPt(byId.V4.pt);
          const drop4 = this.refOrigin === "louis" ? byId.V4.downAolCm : byId.V4.downSnCm;
          drawPillTag(ctx, `5th ICS · ↓${drop4.toFixed(1)} cm`, p4.x, Math.min(targetH - 44 * sAvg, p4.y + 26 * sAvg), {
            bg: "rgba(6, 11, 20, 0.88)",
            border: "rgba(95, 224, 192, 0.65)",
            color: "#a7f3d0",
            font: `600 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
          });
        }
      }

      if (isOblique || isSide) {
        drawPillTag(ctx, "AAL (V5)", aalTop.x, Math.max(18 * sAvg, aalTop.y - 12 * sAvg), {
          bg: "rgba(24, 12, 4, 0.88)",
          border: "#fb923c",
          color: "#fed7aa",
          font: `600 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
        });
      }

      if (isSide) {
        this._drawCrosshair(ctx, malTop.x, malTop.y, 7.5 * sAvg, "#c084fc", sAvg);
        drawPillTag(ctx, "MAL · Armpit Center", malTop.x, Math.max(18 * sAvg, malTop.y - 16 * sAvg), {
          bg: "rgba(18, 8, 28, 0.90)",
          border: "#c084fc",
          color: "#e9d5ff",
          font: `700 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
        });
        if (byId.V6) {
          const p6 = mapAnchoredPt(byId.V6.pt);
          drawPillTag(ctx, `↓ ${byId.V6.downArmpitCm.toFixed(1)} cm`, (malTop.x + p6.x) * 0.5 + 34 * sAvg, (malTop.y + p6.y) * 0.5, {
            bg: "rgba(18, 8, 28, 0.88)",
            border: "#c084fc",
            color: "#f3e8ff",
            font: `600 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
          });
        }
        if (byId.V4 && byId.V6) {
          const p4 = mapAnchoredPt(byId.V4.pt);
          const p6 = mapAnchoredPt(byId.V6.pt);
          drawPillTag(ctx, `5th ICS Horizontal Level · V4→V6 ${byId.V6.stepCm.toFixed(1)} cm`, (p4.x + p6.x) * 0.5, p6.y + 28 * sAvg, {
            bg: "rgba(6, 18, 22, 0.90)",
            border: "rgba(95, 224, 192, 0.72)",
            color: "#a7f3d0",
            font: `600 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
          });
        }
      }

      // Corner Anatomical Orientation Badges
      let leftCornerLabel, rightCornerLabel;
      if (isSide) {
        const frontIsLeft = sn.x < malTop.x;
        leftCornerLabel = frontIsLeft ? "ANTERIOR (CHEST FRONT)" : "POSTERIOR (BACK)";
        rightCornerLabel = frontIsLeft ? "POSTERIOR (BACK)" : "ANTERIOR (CHEST FRONT)";
      } else {
        leftCornerLabel = patientLeftOnViewerRight ? "PATIENT RIGHT (R)" : "PATIENT LEFT (L)";
        rightCornerLabel = patientLeftOnViewerRight ? "PATIENT LEFT (L)" : "PATIENT RIGHT (R)";
      }
      drawPillTag(ctx, leftCornerLabel, 12 * sAvg, 18 * sAvg, {
        align: "left",
        bg: "rgba(6, 11, 20, 0.90)",
        border: "rgba(148, 163, 184, 0.55)",
        color: "#e2e8f0",
        font: `700 ${Math.round(10 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
      });
      drawPillTag(ctx, rightCornerLabel, targetW - 12 * sAvg, 18 * sAvg, {
        align: "right",
        bg: "rgba(6, 11, 20, 0.90)",
        border: "rgba(148, 163, 184, 0.55)",
        color: "#e2e8f0",
        font: `700 ${Math.round(10 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
      });
    }

    // 3. Custom User Reference Point (e.g. Left Nipple / Landmark) & Vector Distances
    if (snap.customRef && this.refOrigin === "custom") {
      const rp = mapRawPt(snap.customRef);
      const vectorLeads = isSide
        ? ["V5", "V6"]
        : isOblique
          ? ["V3", "V4", "V5"]
          : ["V1", "V2", "V4"];

      ctx.save();
      ctx.setLineDash([4 * sAvg, 4 * sAvg]);
      ctx.strokeStyle = "rgba(244, 114, 182, 0.88)";
      ctx.lineWidth = Math.max(1.4, 1.6 * sAvg);
      for (const lid of vectorLeads) {
        const row = byId[lid];
        if (!row) continue;
        const lp = mapAnchoredPt(row.pt);
        ctx.beginPath();
        ctx.moveTo(rp.x, rp.y);
        ctx.lineTo(lp.x, lp.y);
        ctx.stroke();

        drawPillTag(ctx, `${row.customDistCm.toFixed(1)} cm`, (rp.x + lp.x) * 0.5, (rp.y + lp.y) * 0.5, {
          bg: "rgba(32, 8, 22, 0.92)",
          border: "#f472b6",
          color: "#fbcfe8",
          font: `700 ${Math.round(9.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
        });
      }
      ctx.restore();

      this._drawCrosshair(ctx, rp.x, rp.y, 10 * sAvg, "#f472b6", sAvg);
      drawPillTag(ctx, `REF: ${snap.customRef.label}`, rp.x, Math.max(36 * sAvg, rp.y - 21 * sAvg), {
        bg: "rgba(42, 8, 28, 0.95)",
        border: "#f472b6",
        color: "#fdf2f8",
        font: `700 ${Math.round(10.5 * sAvg)}px "JetBrains Mono", ui-monospace, monospace`,
      });
    }

    // 4. De-overlapped Clinical ECG Markers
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

    markers.sort((a, b) => ((a.focused ? 2 : 0) + (a.row.isPrimaryForAngle ? 1 : 0)) - ((b.focused ? 2 : 0) + (b.row.isPrimaryForAngle ? 1 : 0)));

    for (const m of markers) {
      const col = m.row.color;
      const dist = Math.hypot(m.bx - m.ax, m.by - m.ay);
      const isPrim = m.row.isPrimaryForAngle;
      const rad = (m.focused ? 16 : isPrim ? 13.5 : 10.5) * sAvg;
      const focusDim = !exportMode && this.focusedLeadId && !m.focused && !m.placed;
      const angleDim = !isPrim;

      ctx.save();
      ctx.globalAlpha = m.focused ? 1.0 : angleDim ? 0.36 : focusDim ? 0.45 : 1.0;

      ctx.fillStyle = col;
      ctx.strokeStyle = "#050912";
      ctx.lineWidth = Math.max(1.5, 1.8 * sAvg);
      ctx.beginPath();
      ctx.arc(m.ax, m.ay, (isPrim ? 4.2 : 3.0) * sAvg, 0, Math.PI * 2);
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

      if (m.focused) {
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(2.2, 2.5 * sAvg);
        ctx.beginPath();
        ctx.arc(m.bx, m.by, rad + 6 * sAvg, 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.fillStyle = m.placed ? "rgba(6, 40, 22, 0.94)" : "rgba(6, 11, 20, 0.94)";
      ctx.beginPath();
      ctx.arc(m.bx, m.by, rad, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = m.placed ? "#4ade80" : col;
      ctx.lineWidth = Math.max(2.0, (m.focused ? 3.2 : isPrim ? 2.5 : 1.8) * sAvg);
      ctx.stroke();

      ctx.font = `700 ${Math.round((m.focused ? 12 : isPrim ? 11 : 9.5) * sAvg)}px "JetBrains Mono", ui-monospace, monospace`;
      ctx.fillStyle = m.placed ? "#bbf7d0" : "#ffffff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(m.placed ? `✓${m.row.code}` : m.row.code, m.bx, m.by + 0.5);
      ctx.restore();
    }

    // 5. Calibration Object Segment
    if (snap.calibSegment) {
      this._drawCaliperSegment(
        ctx,
        mapRawPt(snap.calibSegment.a),
        mapRawPt(snap.calibSegment.b),
        `REF ${this.refObjCm.toFixed(2).replace(/\.00$/, "")} cm`,
        "#38bdf8",
        sAvg
      );
    }

    // 6. Interactive 2-Point Ruler Measurements
    for (const seg of snap.measurements) {
      const a = mapRawPt(seg.a), b = mapRawPt(seg.b);
      const distCm = Math.hypot(b.x - a.x, b.y - a.y) / Math.max(0.5, pxPerCmScaled);
      const label = `${distCm.toFixed(1)} cm (${Math.round(distCm * 10)} mm)`;
      this._drawCaliperSegment(ctx, a, b, label, "#facc15", sAvg);
    }

    if (this.draftSeg && snap === this.snapshot) {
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

    // 7. Real-World 10 cm Scale Bar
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

  _drawCrosshair(ctx, x, y, r, color, sAvg) {
    ctx.save();
    ctx.strokeStyle = "rgba(4, 8, 16, 0.9)";
    ctx.lineWidth = Math.max(3.4, 3.8 * sAvg);
    ctx.beginPath();
    ctx.arc(x, y, r * 0.72, 0, Math.PI * 2);
    ctx.moveTo(x - r * 1.4, y);
    ctx.lineTo(x + r * 1.4, y);
    ctx.moveTo(x, y - r * 1.4);
    ctx.lineTo(x, y + r * 1.4);
    ctx.stroke();

    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.8, 2.0 * sAvg);
    ctx.beginPath();
    ctx.arc(x, y, r * 0.72, 0, Math.PI * 2);
    ctx.moveTo(x - r * 1.4, y);
    ctx.lineTo(x + r * 1.4, y);
    ctx.moveTo(x, y - r * 1.4);
    ctx.lineTo(x, y + r * 1.4);
    ctx.stroke();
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

    const tagY = label.startsWith("SN") ? Math.max(20 * sAvg, pt.y - 22 * sAvg) : pt.y + 22 * sAvg;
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

  _renderStepCard(snap, metrics) {
    if (!this.stepCardEl) return;
    const rows = metrics.rows;
    const total = rows.length;
    const placedCount = rows.filter(r => this.placedIds.has(r.id)).length;
    const proto = getProtocolSpec(snap.ecgMode);

    if (this.stepProgressEl) {
      this.stepProgressEl.textContent = `${placedCount} / ${total} Placed`;
    }

    if (this.limbBannerEl) {
      const summary = snap.colorStd === "iec" ? proto.limbSummaryIec : proto.limbSummaryAha;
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
      this.stepMetricsEl.textContent = `Origin: ${metrics.originName} · Angle of Louis (2nd Rib): ↓ ${metrics.sternalAngleDownCm.toFixed(1)} cm below SN`;
      this.stepPalpationEl.textContent = allDone
        ? "Confirm V1/V2 are in the 4th ICS (not 2nd/3rd) and V4–V6 form a horizontal band, then verify limb leads."
        : "Click any lead row below—or click a marker on the chest photo—to step through placement in clinical order.";
      this.stepFemaleNoteEl.hidden = true;
      this.stepCautionEl.hidden = true;
      if (this.btnStepPlaceNext) {
        this.btnStepPlaceNext.textContent = allDone ? "Restart Checklist" : "Start Step 1 (V1)";
      }
      return;
    }

    const g = getClinicalLeadGuidance(active, { sex: this.sex, colorStd: snap.colorStd });
    this.stepBadgeEl.textContent = `#${active.stepNumber} ${active.code}`;
    this.stepBadgeEl.style.background = active.color;
    this.stepBadgeEl.style.color = isLightHex(active.color) ? "#06111c" : "#ffffff";
    this.stepTitleEl.textContent = `${active.name.split("—")[1]?.trim() || active.id} (${snap.colorStd === "iec" ? "AHA" : "IEC"}: ${g.altCode})`;
    this.stepMetricsEl.textContent = metrics.useCustomRef
      ? `From ${metrics.originShort}: ${active.vertText} · ${active.horizText} · ${active.displayStepText} · Best View: ${active.bestView}`
      : `↓ ${metrics.originShort}: ${active.vertText} · Midline: ${active.horizText} · ${active.stepText} · Best View: ${active.bestView}`;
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
    const snap = this.snapshot;
    if (!snap) return;
    const metrics = this.computeMetrics(snap);
    this.drawBlueprintToContext(this.ctx, snap.width, snap.height, snap, metrics, { exportMode: false });

    const proto = getProtocolSpec(snap.ecgMode);
    const capturedCount = this.getCapturedAngleKeys().length;
    const anchorTag = snap.anchorsAdjusted ? " · Anchored" : "";
    this.scaleBadgeEl.textContent = `${metrics.pxPerCm.toFixed(1)} px/cm · ${capturedCount}/3 Angles · ${proto.badge}${anchorTag}`;

    if (this.refOrigin === "custom" && !snap.customRef) {
      this.summaryEl.textContent = `Tap directly on the patient's "${this.customRefLabel}" (or any visible landmark) on the photo to calculate cm offsets from that point.`;
    } else {
      this.summaryEl.textContent = `Scale: ${metrics.basisLabel}. Origin: ${metrics.originName}.`;
    }

    if (this.tableHeadRow) {
      const ths = this.tableHeadRow.querySelectorAll("th");
      if (ths.length >= 5) {
        ths[1].textContent = metrics.useCustomRef ? "Vert vs Ref" : this.refOrigin === "louis" ? "↓ 2nd Rib" : "↓ SN";
        ths[2].textContent = metrics.useCustomRef ? (snap.angleKey === "side" ? "Ant / Post" : "Horiz vs Ref") : "Midline";
        ths[3].textContent = metrics.useCustomRef ? "Direct Dist" : "Tape Step";
      }
    }

    this._renderStepCard(snap, metrics);

    this.tableBody.innerHTML = "";
    for (const row of metrics.rows) {
      const tr = document.createElement("tr");
      const isFocused = this.focusedLeadId === row.id;
      const isPlaced = this.placedIds.has(row.id);
      if (isFocused) tr.classList.add("is-focused");
      if (isPlaced) tr.classList.add("is-placed");
      if (!row.isPrimaryForAngle) tr.classList.add("row-dimmed");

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

      const tdVert = document.createElement("td");
      tdVert.className = "num";
      tdVert.textContent = row.vertText;

      const tdHoriz = document.createElement("td");
      tdHoriz.className = "num";
      tdHoriz.textContent = row.horizText;

      const tdStep = document.createElement("td");
      tdStep.className = "num";
      tdStep.textContent = row.displayStepText;

      const tdLand = document.createElement("td");
      tdLand.className = "landmark-cell";
      const tag = document.createElement("span");
      tag.className = "angle-mini-tag";
      tag.textContent = row.bestView;
      tdLand.append(tag, document.createTextNode(" " + row.landmark));

      tr.append(tdCode, tdVert, tdHoriz, tdStep, tdLand);
      tr.addEventListener("click", () => {
        this.focusedLeadId = this.focusedLeadId === row.id ? null : row.id;
        this.render();
      });
      this.tableBody.appendChild(tr);
    }
  }

  _getSheetPalette(light) {
    return light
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
          bestInk: "#047857",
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
          bestInk: "#a7f3d0",
          footBg: "#0b1220",
          imgBg: "#0a101b",
        };
  }

  buildDetailedSheetCanvas(opts = {}) {
    const light = opts.light ?? false;
    const combineAllAngles = opts.combineAllAngles !== false;
    const keys = combineAllAngles ? this.getCapturedAngleKeys() : [this.activeAngle].filter(k => this.angles[k]);
    if (keys.length >= 2) {
      return this._buildMultiAngleSheetCanvas(keys, light);
    }
    return this._buildSingleAngleSheetCanvas(this.angles[keys[0]] || this.snapshot, light);
  }

  _buildSingleAngleSheetCanvas(snap, light) {
    const metrics = this.computeMetrics(snap);
    const proto = getProtocolSpec(snap.ecgMode);
    const spec = ANGLE_SPECS[snap.angleKey] || ANGLE_SPECS.front;
    const pal = this._getSheetPalette(light);

    const sheetW = 1800;
    const sheetH = 1220;
    const out = document.createElement("canvas");
    out.width = sheetW;
    out.height = sheetH;
    const ctx = out.getContext("2d");

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, sheetW, sheetH);

    // Header
    ctx.fillStyle = pal.headerBg;
    ctx.fillRect(0, 0, sheetW, 92);
    ctx.fillStyle = pal.border;
    ctx.fillRect(0, 91, sheetW, 1);

    ctx.fillStyle = pal.accent;
    ctx.font = '700 13px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(`CARDIOX-RAY · BEDSIDE ECG PLACEMENT SHEET · ${spec.title}`, 36, 32);

    ctx.fillStyle = pal.ink;
    ctx.font = '700 23px "Inter", system-ui, sans-serif';
    ctx.fillText(`${proto.title} (${snap.colorStd.toUpperCase()}) · Origin: ${metrics.originName}`, 36, 68);

    const tsStr = snap.timestamp.toLocaleString(undefined, {
      year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    ctx.textAlign = "right";
    ctx.fillStyle = pal.muted;
    ctx.font = '500 13.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(
      `Captured: ${tsStr} · ${snap.posture === "supine" ? "Supine" : "Standing"} · ${this.sex === "female" ? "Female" : "Male"}${snap.anchorsAdjusted ? " · Sternum Anchored" : ""}`,
      sheetW - 36,
      36
    );
    ctx.fillStyle = pal.accent;
    ctx.fillText(`Scale: ${metrics.basisLabel}`, sheetW - 36, 66);
    ctx.textAlign = "left";

    // Left Image Panel
    const imgBoxX = 36, imgBoxY = 112, imgBoxW = 900, imgBoxH = 1024;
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
    let drawW = maxW, drawH = drawW / imgAr;
    if (drawH > maxH) { drawH = maxH; drawW = drawH * imgAr; }
    const drawX = imgBoxX + (imgBoxW - drawW) * 0.5;
    const drawY = imgBoxY + (imgBoxH - drawH) * 0.5;

    const imgBuf = document.createElement("canvas");
    imgBuf.width = Math.round(drawW);
    imgBuf.height = Math.round(drawH);
    this.drawBlueprintToContext(imgBuf.getContext("2d"), imgBuf.width, imgBuf.height, snap, metrics, { exportMode: true });

    ctx.save();
    drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 10);
    ctx.clip();
    ctx.drawImage(imgBuf, drawX, drawY, drawW, drawH);
    ctx.restore();

    // Right Panel: Bedside Steps + Coordinates Table + Distal Limbs
    const rX = 964, rY = 112, rW = sheetW - rX - 36;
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
      `1. Palpate Suprasternal Notch (SN), slide ↓${metrics.sternalAngleDownCm.toFixed(1)} cm to Angle of Louis (2nd rib).`,
      "2. Count down 2 spaces to 4th ICS for V1 (R sternal edge) & V2 (L sternal edge).",
      "3. Place V4 FIRST (5th ICS on L-MCL), then place V3 strictly midway between V2 and V4.",
      "4. Place V6 horizontal with V4 at mid-axillary line, then V5 midway between V4 & V6.",
    ];
    if (this.sex === "female") {
      steps.push("5. Female patient: lift left breast gently—place V4–V6 on chest wall in inframammary crease.");
    }
    ctx.fillStyle = pal.ink;
    ctx.font = '500 14px "Inter", system-ui, sans-serif';
    steps.forEach((line, i) => ctx.fillText(line, rX + 20, rY + 56 + i * 24));

    const hasDistalLimbBox = proto.limbMode === "distal";
    const limbBoxH = hasDistalLimbBox ? 112 : 0;
    const tblY = rY + guideH + 14;
    const tblH = 1024 - guideH - 14 - (hasDistalLimbBox ? limbBoxH + 14 : 0);
    this._drawSheetTable(ctx, rX, tblY, rW, tblH, metrics, snap.angleKey, pal);

    if (hasDistalLimbBox) {
      this._drawDistalLimbBox(ctx, rX, tblY + tblH + 14, rW, limbBoxH, snap.colorStd, pal);
    }

    this._drawSheetFooter(ctx, sheetW, sheetH, pal);
    return out;
  }

  _buildMultiAngleSheetCanvas(keys, light) {
    const primarySnap = this.angles.front || this.angles[keys[0]];
    const primaryMetrics = this.computeMetrics(primarySnap);
    const proto = getProtocolSpec(primarySnap.ecgMode);
    const pal = this._getSheetPalette(light);

    const sheetW = 2160;
    const sheetH = 1520;
    const out = document.createElement("canvas");
    out.width = sheetW;
    out.height = sheetH;
    const ctx = out.getContext("2d");

    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, sheetW, sheetH);

    // Header
    ctx.fillStyle = pal.headerBg;
    ctx.fillRect(0, 0, sheetW, 96);
    ctx.fillStyle = pal.border;
    ctx.fillRect(0, 95, sheetW, 1);

    ctx.fillStyle = pal.accent;
    ctx.font = '700 14px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(`CARDIOX-RAY · MULTI-ANGLE BEDSIDE ECG PLACEMENT SHEET (${keys.length} ANGLES)`, 36, 33);

    ctx.fillStyle = pal.ink;
    ctx.font = '700 26px "Inter", system-ui, sans-serif';
    ctx.fillText(`${proto.title} (${primarySnap.colorStd.toUpperCase()})`, 36, 72);

    const tsStr = primarySnap.timestamp.toLocaleString(undefined, {
      year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    ctx.textAlign = "right";
    ctx.fillStyle = pal.muted;
    ctx.font = '500 14px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(`Captured: ${tsStr} · Origin: ${primaryMetrics.originName} · ${this.sex === "female" ? "Female" : "Male"}`, sheetW - 36, 38);
    ctx.fillStyle = pal.accent;
    ctx.fillText(`Scale: ${primaryMetrics.basisLabel}`, sheetW - 36, 68);
    ctx.textAlign = "left";

    // Top Row: 2 or 3 Side-by-Side Angle Panels
    const margin = 36, gap = 22, topY = 114, cardH = 720;
    const cardW = Math.floor((sheetW - margin * 2 - gap * (keys.length - 1)) / keys.length);

    keys.forEach((k, idx) => {
      const snap = this.angles[k];
      const m = this.computeMetrics(snap);
      const spec = ANGLE_SPECS[k];
      const x = margin + idx * (cardW + gap);

      drawRoundedRect(ctx, x, topY, cardW, cardH, 16);
      ctx.fillStyle = pal.cardBg;
      ctx.fill();
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.fillStyle = pal.accent;
      ctx.font = '700 13.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(spec.title, x + 16, topY + 28);

      ctx.textAlign = "right";
      ctx.fillStyle = pal.muted;
      ctx.font = '600 12.5px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(`${spec.focusText} · ${m.pxPerCm.toFixed(1)} px/cm`, x + cardW - 16, topY + 28);
      ctx.textAlign = "left";

      const maxW = cardW - 24;
      const maxH = cardH - 54;
      const imgAr = snap.width / snap.height;
      let drawW = maxW, drawH = drawW / imgAr;
      if (drawH > maxH) { drawH = maxH; drawW = drawH * imgAr; }
      const drawX = x + (cardW - drawW) * 0.5;
      const drawY = topY + 42 + (maxH - drawH) * 0.5;

      const buf = document.createElement("canvas");
      buf.width = Math.round(drawW);
      buf.height = Math.round(drawH);
      this.drawBlueprintToContext(buf.getContext("2d"), buf.width, buf.height, snap, m, { exportMode: true });

      ctx.save();
      drawRoundedRect(ctx, drawX, drawY, drawW, drawH, 10);
      ctx.clip();
      ctx.drawImage(buf, drawX, drawY, drawW, drawH);
      ctx.restore();
    });

    // Bottom Row: Clinical Order Table (left) + Bedside Protocol & Distal Limbs (right)
    const botY = topY + cardH + 18;
    const botH = sheetH - botY - 68;
    const tblW = 1360;
    this._drawSheetTable(ctx, margin, botY, tblW, botH, primaryMetrics, primarySnap.angleKey, pal);

    const rightX = margin + tblW + 22;
    const rightW = sheetW - rightX - margin;
    const hasDistal = proto.limbMode === "distal";
    const limbH = hasDistal ? 116 : 0;
    const protoH = botH - (hasDistal ? limbH + 14 : 0);

    drawRoundedRect(ctx, rightX, botY, rightW, protoH, 14);
    ctx.fillStyle = pal.cardBg;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = pal.accent;
    ctx.font = '700 13.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("MULTI-ANGLE BEDSIDE PLACEMENT ORDER", rightX + 20, botY + 30);

    const notes = [
      `1. FRONT (0°) — V1, V2, V4, V3:`,
      `   Slide ↓${primaryMetrics.sternalAngleDownCm.toFixed(1)} cm below SN to Angle of Louis (2nd rib).`,
      "   Walk down 2 spaces to 4th ICS → V1 (R) & V2 (L sternal edge).",
      "   Drop to 5th ICS on Left Midclavicular Line → V4, then V3 midway.",
      "",
      "2. FRONT-SIDE (45°) & LEFT SIDE (90°) — V6, V5:",
      "   Follow a strict horizontal plane from V4 (never angle upward).",
      "   V6 sits straight down from armpit center (Mid-Axillary Line).",
      "   V5 sits midway V4–V6 on front armpit crease (Anterior Axillary).",
      "",
      this.sex === "female"
        ? "3. FEMALE PLACEMENT: Lift left breast gently — place V4–V6 on chest wall along the inframammary crease."
        : "3. VERIFICATION: Confirm rib spaces by palpation & verify limb placement.",
    ];
    notes.forEach((line, i) => {
      const isHead = /^[123]\./.test(line);
      ctx.fillStyle = isHead ? pal.accent : pal.ink;
      ctx.font = isHead ? '700 14px "Inter", system-ui, sans-serif' : '400 13.5px "Inter", system-ui, sans-serif';
      ctx.fillText(line, rightX + 20, botY + 62 + i * 28);
    });

    if (hasDistal) {
      this._drawDistalLimbBox(ctx, rightX, botY + protoH + 14, rightW, limbH, primarySnap.colorStd, pal);
    }

    this._drawSheetFooter(ctx, sheetW, sheetH, pal);
    return out;
  }

  _drawSheetTable(ctx, x, y, w, h, metrics, angleKey, pal) {
    drawRoundedRect(ctx, x, y, w, h, 14);
    ctx.fillStyle = pal.cardBg;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = pal.muted;
    ctx.font = '700 13px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText(`CHEST ELECTRODE COORDINATES (CLINICAL ORDER · ORIGIN: ${metrics.originShort.toUpperCase()})`, x + 20, y + 28);

    const headY = y + 58;
    ctx.fillStyle = pal.tblHeadBg;
    ctx.fillRect(x + 12, headY - 19, w - 24, 32);

    const isWide = w > 1100;
    const cols = isWide
      ? { lead: x + 22, vert: x + 126, horiz: x + 246, step: x + 382, best: x + 620, land: x + 748 }
      : { lead: x + 18, vert: x + 112, horiz: x + 208, step: x + 320, best: null, land: x + 524 };

    const vertColLbl = metrics.useCustomRef ? "VERT VS REF" : this.refOrigin === "louis" ? "↓ 2ND RIB" : "↓ FROM SN";
    const horizColLbl = metrics.useCustomRef ? (angleKey === "side" ? "ANT/POST" : "HORIZ REF") : "MIDLINE";
    const stepColLbl = metrics.useCustomRef ? "DIRECT DIST" : "TAPE STEP";

    ctx.fillStyle = pal.muted;
    ctx.font = '700 12px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("STEP / LEAD", cols.lead, headY);
    ctx.fillText(vertColLbl, cols.vert, headY);
    ctx.fillText(horizColLbl, cols.horiz, headY);
    ctx.fillText(stepColLbl, cols.step, headY);
    if (cols.best) ctx.fillText("BEST ANGLE", cols.best, headY);
    ctx.fillText("PALPATION LANDMARK", cols.land, headY);

    const rowH = Math.min(isWide ? 56 : 74, Math.floor((h - 92) / Math.max(1, metrics.rows.length)));
    metrics.rows.forEach((row, idx) => {
      const yTop = headY + 16 + idx * rowH;
      const yMid = yTop + rowH * 0.5;

      if (idx % 2 === 1) {
        ctx.fillStyle = pal.stripeBg;
        ctx.fillRect(x + 12, yTop, w - 24, rowH);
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
      ctx.font = '600 14px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(row.vertText, cols.vert, yMid);
      ctx.fillText(row.horizText, cols.horiz, yMid);

      ctx.fillStyle = pal.stepInk;
      ctx.font = '500 13px "JetBrains Mono", ui-monospace, monospace';
      ctx.fillText(row.displayStepText, cols.step, yMid);

      if (cols.best) {
        ctx.fillStyle = pal.bestInk;
        ctx.font = '600 12.5px "JetBrains Mono", ui-monospace, monospace';
        ctx.fillText(row.bestView, cols.best, yMid);
      }

      ctx.fillStyle = pal.muted;
      ctx.font = '400 12.5px "Inter", system-ui, sans-serif';
      const maxLandW = x + w - 22 - cols.land;
      const lines = wrapTextLines(ctx, row.landmark, maxLandW, 2);
      if (lines.length === 2) {
        ctx.fillText(lines[0], cols.land, yMid - 8);
        ctx.fillText(lines[1], cols.land, yMid + 10);
      } else {
        ctx.fillText(lines[0] || "", cols.land, yMid);
      }
      ctx.textBaseline = "alphabetic";
    });
  }

  _drawDistalLimbBox(ctx, x, y, w, h, colorStd, pal) {
    drawRoundedRect(ctx, x, y, w, h, 14);
    ctx.fillStyle = pal.cardBg;
    ctx.fill();
    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.fillStyle = pal.accent;
    ctx.font = '700 12.5px "JetBrains Mono", ui-monospace, monospace';
    ctx.fillText("STANDARD 12-LEAD DISTAL LIMB ELECTRODES (WRISTS & ANKLES)", x + 20, y + 26);

    const halfW = (w - 48) * 0.5;
    const textMaxW = Math.max(80, halfW - 54);
    DISTAL_LIMB_LEADS.forEach((limb, idx) => {
      const colX = x + 20 + (idx % 2) * (halfW + 12);
      const rowY = y + 56 + Math.floor(idx / 2) * 32;
      const code = colorStd === "iec" ? limb.iec : limb.id;
      const color = colorStd === "iec" ? limb.iecColor : limb.ahaColor;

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
      ctx.fillText(code, colX + 19, rowY - 1);
      ctx.textAlign = "left";
      ctx.fillStyle = pal.ink;
      ctx.font = '400 11.2px "Inter", system-ui, sans-serif';
      ctx.fillText(limb.site, colX + 46, rowY - 1, textMaxW);
      ctx.textBaseline = "alphabetic";
    });
  }

  _drawSheetFooter(ctx, sheetW, sheetH, pal) {
    ctx.fillStyle = pal.footBg;
    ctx.fillRect(0, sheetH - 54, sheetW, 54);
    ctx.fillStyle = pal.border;
    ctx.fillRect(0, sheetH - 54, sheetW, 1);

    ctx.fillStyle = pal.muted;
    ctx.font = '600 12.5px "Inter", system-ui, sans-serif';
    ctx.fillText(
      "PLACEMENT AID ONLY — Measurements are calibrated estimates. Always verify the 4th & 5th intercostal spaces by manual rib palpation (Angle of Louis = 2nd rib) before clinical ECG recording.",
      36,
      sheetH - 22,
      sheetW - 72
    );
  }

  downloadDetailedPng(combineAllAngles = true) {
    if (!this.snapshot) return;
    const sheet = this.buildDetailedSheetCanvas({ light: this.lightPrint, combineAllAngles });
    const d = this.snapshot.timestamp;
    const pad2 = n => String(n).padStart(2, "0");
    const keys = combineAllAngles ? this.getCapturedAngleKeys() : [this.activeAngle];
    const tag = keys.length >= 2 ? `multi-${keys.length}angles` : this.activeAngle;
    const fname = `cardio-xray-ecg-${this.snapshot.ecgMode}-${tag}-${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}.png`;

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
    const sheet = this.buildDetailedSheetCanvas({ light: this.lightPrint, combineAllAngles: true });
    const dataUrl = sheet.toDataURL("image/png");
    if (this.printImg) {
      this.printImg.onload = () => { window.print(); };
      this.printImg.src = dataUrl;
    } else {
      window.print();
    }
  }
}
