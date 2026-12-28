// True 1:1 Scale Printable Skin-Marker Sticker Sheet Generator
// Fits both A4 (210x297 mm) and US Letter (215.9x279.4 mm) when printed at 100% Actual Size.
// Renders exact millimeter-scale Clinical 4x4 Fiducial Tags (#0, #1, #2) and High-Contrast Bullseye Dots.

import { CLINICAL_TAGS, getTagGrid6x6 } from "./marker_tracker.js";

function renderFiducialSvgGroup(tagId, cxMm, cyMm, tagSizeMm, labelTop, labelBot) {
  const grid = getTagGrid6x6(tagId);
  const cell = tagSizeMm / 6;
  const x0 = cxMm - tagSizeMm * 0.5;
  const y0 = cyMm - tagSizeMm * 0.5;
  const quiet = Math.max(5.0, tagSizeMm * 0.17);
  const cutW = tagSizeMm + quiet * 2;
  const cutX = cxMm - cutW * 0.5;
  const cutY = cyMm - cutW * 0.5;
  const fontSize = tagSizeMm <= 26 ? 2.05 : 2.3;

  let rects = "";
  // Solid white quiet zone background
  rects += `<rect x="${cutX.toFixed(2)}" y="${cutY.toFixed(2)}" width="${cutW.toFixed(2)}" height="${cutW.toFixed(2)}" rx="2.2" fill="#ffffff" stroke="#94a3b8" stroke-width="0.35" stroke-dasharray="1.6 1.2"/>`;
  // Solid black outer tag square (avoids hairline seams between adjacent black cells)
  rects += `<rect x="${x0.toFixed(2)}" y="${y0.toFixed(2)}" width="${tagSizeMm.toFixed(2)}" height="${tagSizeMm.toFixed(2)}" fill="#000000"/>`;
  // White data cells inside the 4x4 core
  for (let r = 1; r <= 4; r++) {
    for (let c = 1; c <= 4; c++) {
      if (grid[r][c] === 1) {
        const rx = x0 + c * cell;
        const ry = y0 + r * cell;
        rects += `<rect x="${rx.toFixed(3)}" y="${ry.toFixed(3)}" width="${cell.toFixed(3)}" height="${cell.toFixed(3)}" fill="#ffffff"/>`;
      }
    }
  }
  // Subtle orientation arrow & size metadata inside the quiet zone (kept outside the black border)
  rects += `<text x="${cxMm.toFixed(2)}" y="${(y0 - 1.5).toFixed(2)}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="${fontSize}" font-weight="700" fill="#0f172a">▲ TOP · ${labelTop}</text>`;
  rects += `<text x="${cxMm.toFixed(2)}" y="${(y0 + tagSizeMm + 3.2).toFixed(2)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="${fontSize}" font-weight="600" fill="#334155">${labelBot}</text>`;
  return `<g data-tag-id="${tagId}" data-size-mm="${tagSizeMm}">${rects}</g>`;
}

function renderBullseyeSvgGroup(cxMm, cyMm, outerMm, coreMm, label) {
  const outerR = outerMm * 0.5;
  const coreR = coreMm * 0.5;
  return `<g data-bullseye-core-mm="${coreMm}" data-bullseye-outer-mm="${outerMm}">
    <circle cx="${cxMm.toFixed(2)}" cy="${cyMm.toFixed(2)}" r="${outerR.toFixed(2)}" fill="#ffffff" stroke="#64748b" stroke-width="0.4" stroke-dasharray="1.5 1.1"/>
    <circle cx="${cxMm.toFixed(2)}" cy="${cyMm.toFixed(2)}" r="${coreR.toFixed(2)}" fill="#000000"/>
    <circle cx="${cxMm.toFixed(2)}" cy="${cyMm.toFixed(2)}" r="0.45" fill="#ffffff" opacity="0.65"/>
    <text x="${cxMm.toFixed(2)}" y="${(cyMm + outerR + 3.4).toFixed(2)}" text-anchor="middle" font-family="ui-monospace, monospace" font-size="2.3" font-weight="600" fill="#334155">${label}</text>
  </g>`;
}

/**
 * Generate a self-contained true 1:1 millimeter SVG sticker sheet (204 x 272 mm, fits both A4 and US Letter).
 */
export function buildStickerSheetSvg() {
  const W = 204;
  const H = 272;

  // 100 mm (10 cm) verification ruler at top
  let rulerTicks = "";
  const rx0 = 14, ry0 = 25;
  rulerTicks += `<rect x="${rx0}" y="${ry0}" width="100" height="8.8" fill="#f8fafc" stroke="#0f172a" stroke-width="0.45"/>`;
  for (let mm = 0; mm <= 100; mm++) {
    const x = rx0 + mm;
    const isCm = mm % 10 === 0;
    const isHalf = mm % 5 === 0;
    const tickH = isCm ? 4.6 : isHalf ? 3.0 : 1.8;
    rulerTicks += `<line x1="${x}" y1="${ry0}" x2="${x}" y2="${ry0 + tickH}" stroke="#0f172a" stroke-width="${isCm ? 0.45 : 0.25}"/>`;
    if (isCm) {
      const anchor = mm === 0 ? "start" : mm === 100 ? "end" : "middle";
      const tx = mm === 0 ? x + 0.8 : mm === 100 ? x - 0.8 : x;
      rulerTicks += `<text x="${tx}" y="${ry0 + 7.7}" text-anchor="${anchor}" font-family="ui-monospace, monospace" font-size="2.2" font-weight="700" fill="#0f172a">${mm / 10}</text>`;
    }
  }
  rulerTicks += `<text x="${rx0 + 103.5}" y="${ry0 + 3.5}" font-family="system-ui, sans-serif" font-size="2.8" font-weight="700" fill="#0f172a">10.0 cm (100 mm) Scale Verification Bar</text>`;
  rulerTicks += `<text x="${rx0 + 103.5}" y="${ry0 + 7.4}" font-family="system-ui, sans-serif" font-size="2.35" fill="#475569">Verify with a real ruler · Print at 100% Actual Size.</text>`;

  // Section 1: 30 mm Clinical AprilTag / Fiducial Stickers (2 full sets of #0, #1, #2)
  const tag30Meta = [
    { id: 0, top: "TAG #0 · 30 mm", bot: "Upper Sternum (AoL / SN)" },
    { id: 1, top: "TAG #1 · 30 mm", bot: "Lower Sternum (Xiphoid)" },
    { id: 2, top: "TAG #2 · 30 mm", bot: "Left Side (90° Mid-Axillary)" },
  ];
  let sec1 = "";
  const cols30 = [42, 102, 162];
  for (let row = 0; row < 2; row++) {
    const cy = 67 + row * 46;
    tag30Meta.forEach((t, i) => {
      sec1 += renderFiducialSvgGroup(t.id, cols30[i], cy, 30, t.top, t.bot);
    });
  }

  // Section 2: 25 mm Compact Fiducial Stickers (1 full set of #0, #1, #2)
  let sec2 = "";
  const tag25Meta = [
    { id: 0, top: "TAG #0 · 25 mm", bot: "Sternum (AoL / SN)" },
    { id: 1, top: "TAG #1 · 25 mm", bot: "Lower Sternum (Xiph)" },
    { id: 2, top: "TAG #2 · 25 mm", bot: "Left Side (90° MAL)" },
  ];
  tag25Meta.forEach((t, i) => {
    sec2 += renderFiducialSvgGroup(t.id, cols30[i], 160, 25, t.top, t.bot);
  });

  // Section 3: High-Contrast Concentric Bullseye Dot Stickers (Black core + White ring)
  let sec3 = "";
  // Row A: 6 × (20 mm outer white ring / 10 mm matte black core)
  for (let i = 0; i < 6; i++) {
    const cx = 27 + i * 30;
    sec3 += renderBullseyeSvgGroup(cx, 202, 20, 10, "10mm core");
  }
  // Row B: 5 × (26 mm outer white ring / 15 mm matte black core)
  for (let i = 0; i < 5; i++) {
    const cx = 32 + i * 35;
    sec3 += renderBullseyeSvgGroup(cx, 232, 26, 15, "15mm core");
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${W}mm" height="${H}mm" viewBox="0 0 ${W} ${H}">
  <rect x="0" y="0" width="${W}" height="${H}" fill="#ffffff"/>

  <!-- Header -->
  <text x="14" y="12.5" font-family="ui-monospace, monospace" font-size="3.0" font-weight="700" fill="#0284c7" letter-spacing="0.4">CARDIOX-RAY · 1:1 TRUE-SCALE OPTICAL SKIN MARKERS</text>
  <text x="190" y="12.5" text-anchor="end" font-family="ui-monospace, monospace" font-size="2.45" fill="#475569">Use matte paper / matte labels to avoid glare</text>
  <text x="14" y="19.8" font-family="system-ui, -apple-system, sans-serif" font-size="5.0" font-weight="700" fill="#0f172a">Printable Fiducial &amp; Bullseye ECG Tracking Stickers</text>

  <!-- 10 cm Printer Verification Ruler -->
  ${rulerTicks}

  <!-- Section 1 -->
  <line x1="14" y1="38.5" x2="190" y2="38.5" stroke="#cbd5e1" stroke-width="0.35"/>
  <text x="14" y="43" font-family="ui-monospace, monospace" font-size="2.9" font-weight="700" fill="#0f172a">1. 30 mm CLINICAL FIDUCIAL TAGS (RECOMMENDED · 6-DoF 3D POSE + AUTO CM SCALE)</text>
  ${sec1}

  <!-- Section 2 -->
  <line x1="14" y1="137.5" x2="190" y2="137.5" stroke="#cbd5e1" stroke-width="0.35"/>
  <text x="14" y="142" font-family="ui-monospace, monospace" font-size="2.9" font-weight="700" fill="#0f172a">2. 25 mm COMPACT FIDUCIAL TAGS (SET TAG SIZE TO 25 mm IN APP)</text>
  ${sec2}

  <!-- Section 3 -->
  <line x1="14" y1="183.5" x2="190" y2="183.5" stroke="#cbd5e1" stroke-width="0.35"/>
  <text x="14" y="188" font-family="ui-monospace, monospace" font-size="2.9" font-weight="700" fill="#0f172a">3. HIGH-CONTRAST BULLSEYE DOTS (ALL SKIN TONES · AUTO-DETECTABLE IN DOT / BULLSEYE MODE)</text>
  ${sec3}

  <!-- Placement Footer -->
  <rect x="14" y="251.5" width="176" height="16.5" rx="2" fill="#f8fafc" stroke="#cbd5e1" stroke-width="0.35"/>
  <text x="18" y="256.8" font-family="system-ui, sans-serif" font-size="2.45" fill="#334155"><tspan font-weight="700" fill="#0f172a">Quick Bedside Placement: </tspan>Stick Tag #0 (▲ pointing UP toward chin) flat on the Angle of Louis (2nd rib) or Suprasternal Notch.</text>
  <text x="18" y="261.2" font-family="system-ui, sans-serif" font-size="2.45" fill="#334155"><tspan font-weight="700" fill="#0f172a">Optional Multi-Tag: </tspan>Tag #1 on Xiphoid (locks sternum length) · Tag #2 on Left Mid-Axillary Line (locks 90° side view for V5–V6).</text>
  <text x="18" y="265.6" font-family="system-ui, sans-serif" font-size="2.45" fill="#475569">Keep the full white border around every tag and bullseye intact when cutting — contrast borders are required for optical lock.</text>
</svg>`;
}

/**
 * Download the 1:1 true-scale sticker sheet as a clean millimeter SVG file.
 */
export function downloadStickerSheetSvg() {
  const svg = buildStickerSheetSvg();
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "cardio-xray-1to1-skin-stickers.svg";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/**
 * Print the 1:1 true-scale sticker sheet cleanly via a hidden print iframe (popup-safe on mobile & desktop).
 */
export function printStickerSheet() {
  const svg = buildStickerSheetSvg();
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>CardioX-Ray — 1:1 True-Scale Skin Marker Stickers</title>
  <style>
    @page { margin: 4mm; size: auto; }
    html, body { margin: 0; padding: 0; background: #ffffff; }
    svg { display: block; margin: 0 auto; width: 204mm; height: 272mm; }
  </style>
</head>
<body>${svg}</body>
</html>`;

  // Use a hidden iframe so popup blockers never block printing
  let iframe = document.getElementById("stickerPrintFrame");
  if (!iframe) {
    iframe = document.createElement("iframe");
    iframe.id = "stickerPrintFrame";
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    iframe.setAttribute("aria-hidden", "true");
    document.body.appendChild(iframe);
  }
  const doc = iframe.contentWindow?.document;
  if (!doc) {
    downloadStickerSheetSvg();
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } catch {
      downloadStickerSheetSvg();
    }
  }, 120);
}

export { CLINICAL_TAGS };
