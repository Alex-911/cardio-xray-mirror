// On-Device Optical Skin-Marker Tracker (Zero External Dependencies):
// 1. Clinical 4x4 Binary Fiducial Stickers (AprilTag / ArUco-style):
//    - Tag #0: Upper Sternum (Angle of Louis / Suprasternal Notch)
//    - Tag #1: Lower Sternum (Xiphoid)
//    - Tag #2: Left Lateral Chest (Mid-Axillary Line for 90° Side View)
//    Provides sub-pixel quad corners, 1-bit error-corrected decoding, full 6-DoF planar 3D pose,
//    and automatic millimeter-calibrated px/cm scale even in close-up shots without shoulders visible.
// 2. Round Matte Black Dot & Concentric Bullseye (Black Core + White Ring) Tracker:
//    - Supports 1 or 2 skin dots (tap-to-lock for plain black dots, plus automatic detection for bullseyes)
//    - Fast local ROI sub-pixel centroid tracking + One-Euro smoothing + automatic px/cm scale.

import { OneEuroFilter } from "./stabilizer.js";

// Three high-distance asymmetric 4x4 binary codewords (min self-rotation Hamming >= 6, min cross Hamming >= 5).
// Bit layout: row-major 4x4 inside a 6x6 black border (1 = white cell, 0 = black cell).
export const CLINICAL_TAGS = Object.freeze([
  {
    id: 0,
    code: "TAG #0",
    shortLabel: "Upper Sternum (AoL / SN)",
    role: "sternum_top",
    color: "#38bdf8",
    bits: [
      1, 0, 1, 1,
      0, 1, 0, 1,
      0, 0, 1, 1,
      0, 0, 1, 0,
    ],
  },
  {
    id: 1,
    code: "TAG #1",
    shortLabel: "Lower Sternum (Xiphoid)",
    role: "sternum_bot",
    color: "#34d399",
    bits: [
      0, 1, 1, 0,
      1, 0, 1, 1,
      1, 1, 0, 0,
      0, 1, 0, 1,
    ],
  },
  {
    id: 2,
    code: "TAG #2",
    shortLabel: "Left Side (Mid-Axillary 90°)",
    role: "lateral_left",
    color: "#c084fc",
    bits: [
      1, 1, 0, 1,
      1, 0, 0, 0,
      0, 1, 1, 0,
      1, 0, 1, 1,
    ],
  },
]);

function rotateBitsCW(bits) {
  const out = new Array(16);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      out[c * 4 + (3 - r)] = bits[r * 4 + c];
    }
  }
  return out;
}

// Precompute all 4 CW rotations for each clinical tag
const TAG_ROTATIONS = CLINICAL_TAGS.map(tag => {
  const rots = [tag.bits];
  for (let k = 1; k < 4; k++) rots.push(rotateBitsCW(rots[k - 1]));
  return { tag, rots };
});

/**
 * Returns the 6x6 grid (0 = black, 1 = white) for a clinical tag id (0, 1, or 2).
 */
export function getTagGrid6x6(tagId) {
  const spec = CLINICAL_TAGS.find(t => t.id === tagId) || CLINICAL_TAGS[0];
  const grid = Array.from({ length: 6 }, () => new Array(6).fill(0));
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      grid[r + 1][c + 1] = spec.bits[r * 4 + c];
    }
  }
  return grid;
}

/**
 * Convert an RGBA Uint8ClampedArray / Uint8Array buffer into luma grayscale Uint8Array.
 */
export function rgbaToGray(rgba, width, height) {
  const n = width * height;
  const gray = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    gray[i] = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
  }
  return gray;
}

/**
 * Compute summed-area integral image (Int32Array of size (w+1)*(h+1)).
 */
function buildIntegralImage(gray, w, h) {
  const stride = w + 1;
  const integ = new Int32Array(stride * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const gOff = y * w;
    const iCur = (y + 1) * stride;
    const iPrev = y * stride;
    for (let x = 0; x < w; x++) {
      rowSum += gray[gOff + x];
      integ[iCur + x + 1] = integ[iPrev + x + 1] + rowSum;
    }
  }
  return integ;
}

/**
 * Adaptive mean threshold producing binary Uint8Array (1 = dark pixel, 0 = light pixel).
 */
function adaptiveThresholdDark(gray, w, h, radius, bias) {
  const integ = buildIntegralImage(gray, w, h);
  const stride = w + 1;
  const bin = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - radius);
    const y1 = Math.min(h - 1, y + radius);
    const r0 = y0 * stride;
    const r1 = (y1 + 1) * stride;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - radius);
      const x1 = Math.min(w - 1, x + radius);
      const area = (x1 - x0 + 1) * (y1 - y0 + 1);
      const sum = integ[r1 + x1 + 1] - integ[r0 + x1 + 1] - integ[r1 + x0] + integ[r0 + x0];
      if (gray[rowOff + x] * area < sum - bias * area) {
        bin[rowOff + x] = 1;
      }
    }
  }
  return bin;
}

/**
 * Exact 3x3 planar homography mapping 4 source points -> 4 destination points.
 * Returns flat 9-element array [h0..h7, 1] or null if degenerate.
 */
export function solveHomography(srcPts, dstPts) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const x = srcPts[i][0], y = srcPts[i][1];
    const u = dstPts[i][0], v = dstPts[i][1];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  // Gaussian elimination with partial pivoting (8x8)
  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    let maxVal = Math.abs(A[col][col]);
    for (let row = col + 1; row < n; row++) {
      const v = Math.abs(A[row][col]);
      if (v > maxVal) { maxVal = v; pivot = row; }
    }
    if (maxVal < 1e-11) return null;
    if (pivot !== col) {
      const tmpRow = A[col]; A[col] = A[pivot]; A[pivot] = tmpRow;
      const tmpB = b[col]; b[col] = b[pivot]; b[pivot] = tmpB;
    }
    const diag = A[col][col];
    for (let row = col + 1; row < n; row++) {
      const f = A[row][col] / diag;
      if (f === 0) continue;
      for (let k = col; k < n; k++) A[row][k] -= f * A[col][k];
      b[row] -= f * b[col];
    }
  }

  const h = new Array(9);
  h[8] = 1;
  for (let row = n - 1; row >= 0; row--) {
    let s = b[row];
    for (let k = row + 1; k < n; k++) s -= A[row][k] * h[k];
    h[row] = s / A[row][row];
    if (!Number.isFinite(h[row])) return null;
  }
  return h;
}

export function applyHomography(H, x, y) {
  const denom = H[6] * x + H[7] * y + H[8];
  if (Math.abs(denom) < 1e-9) return { x: 0, y: 0 };
  return {
    x: (H[0] * x + H[1] * y + H[2]) / denom,
    y: (H[3] * x + H[4] * y + H[5]) / denom,
  };
}

function cross2(o, a, b) {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function convexHull(pts) {
  if (pts.length <= 3) return pts.slice();
  const sorted = pts.slice().sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Fit orthogonal least-squares line ax + by + c = 0 (a^2 + b^2 = 1) to 2D points.
 */
function fitLineOLS(pts) {
  const n = pts.length;
  if (n < 3) return null;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += pts[i][0]; my += pts[i][1]; }
  mx /= n; my /= n;
  let sxx = 0, sxy = 0, syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = pts[i][0] - mx;
    const dy = pts[i][1] - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  // Eigenvector of smallest eigenvalue of 2x2 covariance gives line normal (a, b)
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  const a = -Math.sin(theta);
  const b = Math.cos(theta);
  // Pick the normal direction with smaller variance
  const var1 = a * a * sxx + 2 * a * b * sxy + b * b * syy;
  const a2 = Math.cos(theta), b2 = Math.sin(theta);
  const var2 = a2 * a2 * sxx + 2 * a2 * b2 * sxy + b2 * b2 * syy;
  const na = var1 <= var2 ? a : a2;
  const nb = var1 <= var2 ? b : b2;
  return { a: na, b: nb, c: -(na * mx + nb * my) };
}

function intersectLines(L1, L2) {
  if (!L1 || !L2) return null;
  const det = L1.a * L2.b - L2.a * L1.b;
  if (Math.abs(det) < 1e-6) return null;
  return [
    (L1.b * L2.c - L2.b * L1.c) / det,
    (L2.a * L1.c - L1.a * L2.c) / det,
  ];
}

/**
 * Extract 4 sub-pixel clockwise quad corners from a dark blob's outer boundary pixels.
 */
function extractRefinedQuad(boundaryPts) {
  if (boundaryPts.length < 16) return null;
  const hull = convexHull(boundaryPts);
  const m = hull.length;
  if (m < 4) return null;

  // 1. Pick farthest pair on convex hull as initial diagonal (i0, i2)
  let i0 = 0, i2 = Math.floor(m / 2), bestD2 = -1;
  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) {
      const dx = hull[j][0] - hull[i][0];
      const dy = hull[j][1] - hull[i][1];
      const d2 = dx * dx + dy * dy;
      if (d2 > bestD2) { bestD2 = d2; i0 = i; i2 = j; }
    }
  }
  if (bestD2 < 144) return null;

  // 2. Pick i1 on arc (i0 -> i2) and i3 on arc (i2 -> i0) maximizing triangle areas
  const triArea = (a, b, c) => Math.abs(cross2(hull[a], hull[b], hull[c]));
  let i1 = (i0 + 1) % m, bestA1 = -1;
  for (let k = (i0 + 1) % m; k !== i2; k = (k + 1) % m) {
    const a = triArea(i0, k, i2);
    if (a > bestA1) { bestA1 = a; i1 = k; }
  }
  let i3 = (i2 + 1) % m, bestA3 = -1;
  for (let k = (i2 + 1) % m; k !== i0; k = (k + 1) % m) {
    const a = triArea(i2, k, i0);
    if (a > bestA3) { bestA3 = a; i3 = k; }
  }
  const idx = [i0, i1, i2, i3];

  // 3. Coordinate-ascent refinement along hull arcs to maximize inscribed quad area
  for (let pass = 0; pass < 2; pass++) {
    for (let q = 0; q < 4; q++) {
      const prev = idx[(q + 3) % 4];
      const next = idx[(q + 1) % 4];
      let bestK = idx[q];
      let bestA = triArea(prev, bestK, next);
      for (let k = (prev + 1) % m; k !== next; k = (k + 1) % m) {
        const a = triArea(prev, k, next);
        if (a > bestA) { bestA = a; bestK = k; }
      }
      idx[q] = bestK;
    }
  }

  let corners = idx.map(k => [hull[k][0], hull[k][1]]);

  // Ensure clockwise order in screen space (+X right, +Y down => signed area > 0)
  const signedArea =
    (corners[1][0] - corners[0][0]) * (corners[2][1] - corners[0][1]) -
    (corners[1][1] - corners[0][1]) * (corners[2][0] - corners[0][0]);
  if (signedArea < 0) {
    corners = [corners[0], corners[3], corners[2], corners[1]];
  }

  // Validate minimum edge lengths & aspect ratio
  const edges = [];
  let minE = Infinity, maxE = 0;
  for (let i = 0; i < 4; i++) {
    const a = corners[i], b = corners[(i + 1) % 4];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    edges.push(len);
    if (len < minE) minE = len;
    if (len > maxE) maxE = len;
  }
  if (minE < 10 || maxE / minE > 3.6) return null;

  // Verify quad fills at least 75% of convex hull area (rejects triangles/circles/L-shapes)
  let hullArea2 = 0;
  for (let i = 1; i < m - 1; i++) hullArea2 += Math.abs(cross2(hull[0], hull[i], hull[i + 1]));
  const quadArea2 = Math.abs(cross2(corners[0], corners[1], corners[2])) + Math.abs(cross2(corners[0], corners[2], corners[3]));
  if (hullArea2 > 1e-3 && quadArea2 / hullArea2 < 0.80) return null;

  // 4. Sub-pixel line fitting on each of the 4 edges (excluding corner neighborhoods)
  const edgeBuckets = [[], [], [], []];
  const distTol = Math.max(2.2, minE * 0.09);
  for (let i = 0; i < boundaryPts.length; i++) {
    const p = boundaryPts[i];
    let bestEdge = -1, bestDist = distTol;
    for (let e = 0; e < 4; e++) {
      const a = corners[e], b = corners[(e + 1) % 4];
      const vx = b[0] - a[0], vy = b[1] - a[1];
      const len2 = vx * vx + vy * vy;
      if (len2 < 1) continue;
      const t = ((p[0] - a[0]) * vx + (p[1] - a[1]) * vy) / len2;
      if (t < 0.14 || t > 0.86) continue; // ignore rounded corners
      const px = a[0] + t * vx, py = a[1] + t * vy;
      const d = Math.hypot(p[0] - px, p[1] - py);
      if (d < bestDist) { bestDist = d; bestEdge = e; }
    }
    if (bestEdge >= 0) edgeBuckets[bestEdge].push(p);
  }

  const lines = edgeBuckets.map(pts => (pts.length >= 4 ? fitLineOLS(pts) : null));
  const refined = corners.map((c, i) => {
    const inter = intersectLines(lines[(i + 3) % 4], lines[i]);
    if (inter && Math.hypot(inter[0] - c[0], inter[1] - c[1]) <= Math.max(4.5, minE * 0.16)) {
      return inter;
    }
    return c;
  });

  return refined;
}

/**
 * Sample bilinear grayscale value at floating point (x, y).
 */
function sampleGrayBilinear(gray, w, h, x, y) {
  if (x < 0 || y < 0 || x >= w - 1 || y >= h - 1) return -1;
  const x0 = x | 0, y0 = y | 0;
  const fx = x - x0, fy = y - y0;
  const i00 = y0 * w + x0;
  const v00 = gray[i00], v10 = gray[i00 + 1];
  const v01 = gray[i00 + w], v11 = gray[i00 + w + 1];
  return (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
}

/**
 * Decode a candidate quad against the 6x6 clinical fiducial tag dictionary.
 * Returns { tag, corners (canonically ordered TL, TR, BR, BL), hamming, contrast } or null.
 */
function decodeQuadAsClinicalTag(gray, w, h, corners) {
  const H = solveHomography([[0, 0], [6, 0], [6, 6], [0, 6]], corners);
  if (!H) return null;

  // Sample 36 cells using a 3x3 sub-patch around each cell center
  const cells = new Float32Array(36);
  let minVal = 255, maxVal = 0;
  const offsets = [-0.22, 0, 0.22];
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 6; c++) {
      let sum = 0, cnt = 0;
      for (let oy = 0; oy < 3; oy++) {
        for (let ox = 0; ox < 3; ox++) {
          const pt = applyHomography(H, c + 0.5 + offsets[ox], r + 0.5 + offsets[oy]);
          const v = sampleGrayBilinear(gray, w, h, pt.x, pt.y);
          if (v >= 0) { sum += v; cnt++; }
        }
      }
      if (cnt === 0) return null;
      const mean = sum / cnt;
      cells[r * 6 + c] = mean;
      if (mean < minVal) minVal = mean;
      if (mean > maxVal) maxVal = mean;
    }
  }

  const contrast = maxVal - minVal;
  if (contrast < 28) return null;
  const thresh = (minVal + maxVal) * 0.5;

  // Verify outer 1-cell black border (20 cells); allow at most 1 noisy border cell
  let borderErrors = 0;
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 6; c++) {
      if (r === 0 || r === 5 || c === 0 || c === 5) {
        if (cells[r * 6 + c] >= thresh) borderErrors++;
      }
    }
  }
  if (borderErrors > 1) return null;

  // Extract inner 4x4 bits
  const sampled = new Array(16);
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 4; c++) {
      sampled[r * 4 + c] = cells[(r + 1) * 6 + (c + 1)] >= thresh ? 1 : 0;
    }
  }

  // Match against all 4 rotations of every clinical tag
  let best = null;
  let secondDist = 99;
  for (const entry of TAG_ROTATIONS) {
    for (let rot = 0; rot < 4; rot++) {
      const target = entry.rots[rot];
      let d = 0;
      for (let i = 0; i < 16; i++) {
        if (sampled[i] !== target[i]) d++;
      }
      if (!best || d < best.hamming) {
        if (best) secondDist = Math.min(secondDist, best.hamming);
        best = { tag: entry.tag, rot, hamming: d };
      } else if (d < secondDist) {
        secondDist = d;
      }
    }
  }

  if (!best || best.hamming > 1 || (secondDist - best.hamming) < 3) {
    return null;
  }

  // Reorder corners canonically so [0]=TL, [1]=TR, [2]=BR, [3]=BL of the tag's true anatomy orientation
  const k = best.rot;
  const ordered = [
    corners[k],
    corners[(k + 1) % 4],
    corners[(k + 2) % 4],
    corners[(k + 3) % 4],
  ];

  // Quick white quiet-zone contrast check right outside the 4 edges (rejects spurious dark textures)
  let qSum = 0, qCnt = 0;
  const qSamples = [[-0.45, 3], [6.45, 3], [3, -0.45], [3, 6.45]];
  for (const [qx, qy] of qSamples) {
    const pt = applyHomography(H, qx, qy);
    const v = sampleGrayBilinear(gray, w, h, pt.x, pt.y);
    if (v >= 0) { qSum += v; qCnt++; }
  }
  const quietMean = qCnt > 0 ? qSum / qCnt : maxVal;
  if (quietMean < minVal + contrast * 0.35) return null;

  return {
    tag: best.tag,
    corners: ordered,
    hamming: best.hamming,
    contrast,
  };
}

/**
 * Estimate full 6-DoF planar 3D pose (Three.js right-handed camera space: +X right, +Y up, -Z forward)
 * and exact local px/cm scale from 4 canonical tag corners [TL, TR, BR, BL].
 */
export function estimateMarkerPose(corners, sizeCm, imgW, imgH, fovDeg = 56) {
  const half = sizeCm * 0.5;
  const f = (imgH * 0.5) / Math.tan(((fovDeg * Math.PI) / 180) * 0.5);
  const cx = imgW * 0.5;
  const cy = imgH * 0.5;

  // Tag local 3D square (cm): TL(-h,+h), TR(+h,+h), BR(+h,-h), BL(-h,-h)
  const localSq = [
    [-half, half],
    [half, half],
    [half, -half],
    [-half, -half],
  ];
  const rayPts = corners.map(([u, v]) => [(u - cx) / f, (cy - v) / f]);

  const H = solveHomography(localSq, rayPts);
  if (!H) return null;

  // Homography columns map to [r1, r2, t] with Z negated because camera looks down -Z
  const sign = H[8] >= 0 ? 1 : -1;
  const c1 = [sign * H[0], sign * H[3], -sign * H[6]];
  const c2 = [sign * H[1], sign * H[4], -sign * H[7]];
  const ct = [sign * H[2], sign * H[5], -sign * H[8]];

  const s1 = Math.hypot(c1[0], c1[1], c1[2]);
  const s2 = Math.hypot(c2[0], c2[1], c2[2]);
  if (s1 < 1e-8 || s2 < 1e-8) return null;

  const scale = Math.sqrt(s1 * s2);
  let r1 = [c1[0] / s1, c1[1] / s1, c1[2] / s1];
  const r2Raw = [c2[0] / s2, c2[1] / s2, c2[2] / s2];

  const cross3 = (a, b) => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
  const norm3 = a => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };

  let r3 = norm3(cross3(r1, r2Raw));
  // Ensure tag outward normal faces camera (+Z)
  if (r3[2] < 0) {
    r3 = [-r3[0], -r3[1], -r3[2]];
  }
  // Symmetrized polar orthonormalization so noise is split evenly between r1 and r2
  const r1Sym = norm3([
    r1[0] + cross3(r2Raw, r3)[0],
    r1[1] + cross3(r2Raw, r3)[1],
    r1[2] + cross3(r2Raw, r3)[2],
  ]);
  r1 = r1Sym;
  const r2 = norm3(cross3(r3, r1));

  let tx = ct[0] / scale;
  let ty = ct[1] / scale;
  let tz = ct[2] / scale;
  if (tz > -5) {
    tx = -tx; ty = -ty; tz = -tz;
  }
  if (!Number.isFinite(tz) || tz > -8 || tz < -400) return null;

  // Rotation matrix columns [r1, r2, r3] in column-major order for Three.js Matrix4
  const yawRad = Math.atan2(r3[0], r3[2]);
  const pitchRad = Math.atan2(-r3[1], Math.hypot(r3[0], r3[2]));
  const rollRad = Math.atan2(r1[1], r1[0]);

  const e0 = Math.hypot(corners[1][0] - corners[0][0], corners[1][1] - corners[0][1]);
  const e1 = Math.hypot(corners[2][0] - corners[1][0], corners[2][1] - corners[1][1]);
  const e2 = Math.hypot(corners[3][0] - corners[2][0], corners[3][1] - corners[2][1]);
  const e3 = Math.hypot(corners[0][0] - corners[3][0], corners[0][1] - corners[3][1]);
  const avgEdgePx = (e0 + e1 + e2 + e3) * 0.25;
  const pxPerCm = f / Math.max(8, -tz);

  return {
    pos: [tx, ty, tz],
    rotCols: [r1, r2, r3],
    yawDeg: (yawRad * 180) / Math.PI,
    pitchDeg: (pitchRad * 180) / Math.PI,
    rollDeg: (rollRad * 180) / Math.PI,
    distanceCm: -tz,
    avgEdgePx,
    pxPerCm,
  };
}

/**
 * Detect all visible clinical 4x4 fiducial markers in a grayscale or RGBA image buffer.
 * Returns array of { id, code, shortLabel, role, color, corners, center, areaPx, hamming, contrast, pose }.
 */
export function detectFiducialMarkers(grayOrRgba, width, height, opts = {}) {
  const {
    isGray = false,
    tagSizeMm = 30,
    fovDeg = 56,
  } = opts;

  const gray = isGray ? grayOrRgba : rgbaToGray(grayOrRgba, width, height);
  const radius = Math.max(6, Math.min(24, Math.round(Math.min(width, height) * 0.032)));
  const bin = adaptiveThresholdDark(gray, width, height, radius, 8);

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const minArea = Math.max(64, Math.round(width * height * 0.00045));
  const maxArea = Math.round(width * height * 0.42);
  const sizeCm = Math.max(1.0, tagSizeMm / 10);

  const foundById = new Map();

  for (let y = 1; y < height - 1; y++) {
    const rowOff = y * width;
    for (let x = 1; x < width - 1; x++) {
      const idx = rowOff + x;
      if (!bin[idx] || visited[idx]) continue;

      // Fast 4-connected BFS flood fill
      let head = 0, tail = 0;
      queue[tail++] = idx;
      visited[idx] = 1;

      let minX = x, maxX = x, minY = y, maxY = y;
      let area = 0;
      const boundary = [];

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % width;
        const cy = (cur - cx) / width;
        area++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        let isEdge = false;
        // 4 neighbors
        if (cx > 0) {
          const n = cur - 1;
          if (!bin[n]) isEdge = true;
          else if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
        } else isEdge = true;
        if (cx + 1 < width) {
          const n = cur + 1;
          if (!bin[n]) isEdge = true;
          else if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
        } else isEdge = true;
        if (cy > 0) {
          const n = cur - width;
          if (!bin[n]) isEdge = true;
          else if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
        } else isEdge = true;
        if (cy + 1 < height) {
          const n = cur + width;
          if (!bin[n]) isEdge = true;
          else if (!visited[n]) { visited[n] = 1; queue[tail++] = n; }
        } else isEdge = true;

        if (isEdge && boundary.length < 4000) {
          boundary.push([cx, cy]);
        }
      }

      if (area < minArea || area > maxArea) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw < 14 || bh < 14) continue;
      if (Math.max(bw, bh) / Math.min(bw, bh) > 3.6) continue;

      const corners = extractRefinedQuad(boundary);
      if (!corners) continue;

      const decoded = decodeQuadAsClinicalTag(gray, width, height, corners);
      if (!decoded) continue;

      const center = [
        (decoded.corners[0][0] + decoded.corners[1][0] + decoded.corners[2][0] + decoded.corners[3][0]) * 0.25,
        (decoded.corners[0][1] + decoded.corners[1][1] + decoded.corners[2][1] + decoded.corners[3][1]) * 0.25,
      ];
      const pose = estimateMarkerPose(decoded.corners, sizeCm, width, height, fovDeg);
      const quadArea =
        0.5 * (
          Math.abs(cross2(decoded.corners[0], decoded.corners[1], decoded.corners[2])) +
          Math.abs(cross2(decoded.corners[0], decoded.corners[2], decoded.corners[3]))
        );

      const prev = foundById.get(decoded.tag.id);
      if (!prev || decoded.contrast > prev.contrast) {
        foundById.set(decoded.tag.id, {
          id: decoded.tag.id,
          code: decoded.tag.code,
          shortLabel: decoded.tag.shortLabel,
          role: decoded.tag.role,
          color: decoded.tag.color,
          corners: decoded.corners,
          center,
          areaPx: quadArea,
          hamming: decoded.hamming,
          contrast: decoded.contrast,
          pose,
        });
      }
    }
  }

  return Array.from(foundById.values()).sort((a, b) => a.id - b.id);
}

/**
 * Evaluate whether a dark blob centered at (cx, cy) with radius r has a concentric bright white ring.
 */
function checkWhiteRingAroundDot(gray, w, h, cx, cy, coreR, coreMean) {
  const ringR = Math.max(coreR * 1.48, coreR + 3.0);
  const samples = 16;
  let sum = 0, brightCnt = 0, validCnt = 0;
  for (let i = 0; i < samples; i++) {
    const ang = (i / samples) * Math.PI * 2;
    const sx = cx + Math.cos(ang) * ringR;
    const sy = cy + Math.sin(ang) * ringR;
    const v = sampleGrayBilinear(gray, w, h, sx, sy);
    if (v < 0) continue;
    validCnt++;
    sum += v;
    if (v - coreMean >= 42) brightCnt++;
  }
  if (validCnt < 12) return { isBullseye: false, ringMean: 0, uniformity: 0 };
  const ringMean = sum / validCnt;
  const uniformity = brightCnt / validCnt;
  const isBullseye = (ringMean - coreMean >= 46) && uniformity >= 0.75;
  return { isBullseye, ringMean, uniformity };
}

/**
 * Detect a matte black dot (or concentric bullseye dot) near (seedX, seedY) inside a local ROI.
 * Returns { x, y, diamPx, areaPx, contrast, circularity, isBullseye } or null.
 */
export function detectDarkDotInRoi(gray, w, h, seedX, seedY, searchR = 30, opts = {}) {
  const minDiam = opts.minDiamPx || 4.5;
  const maxDiam = opts.maxDiamPx || Math.max(24, searchR * 1.45);
  const x0 = Math.max(1, Math.floor(seedX - searchR));
  const x1 = Math.min(w - 2, Math.ceil(seedX + searchR));
  const y0 = Math.max(1, Math.floor(seedY - searchR));
  const y1 = Math.min(h - 2, Math.ceil(seedY + searchR));
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;
  if (rw < 8 || rh < 8) return null;

  // Sample perimeter for local skin/ring background brightness
  const borderVals = [];
  for (let x = x0; x <= x1; x++) {
    borderVals.push(gray[y0 * w + x], gray[y1 * w + x]);
  }
  for (let y = y0 + 1; y < y1; y++) {
    borderVals.push(gray[y * w + x0], gray[y * w + x1]);
  }
  borderVals.sort((a, b) => a - b);
  const bgVal = borderVals[Math.floor(borderVals.length * 0.72)] || 160;

  // Find darkest pixel within inner search radius around seed
  const innerR2 = (searchR * 0.78) * (searchR * 0.78);
  let darkX = -1, darkY = -1, minVal = 255;
  for (let y = y0; y <= y1; y++) {
    const dy = y - seedY;
    const rowOff = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - seedX;
      if (dx * dx + dy * dy > innerR2) continue;
      const v = gray[rowOff + x];
      if (v < minVal) { minVal = v; darkX = x; darkY = y; }
    }
  }
  if (darkX < 0) return null;

  const contrast = bgVal - minVal;
  if (contrast < 22) return null;
  const thresh = minVal + contrast * 0.44;

  // 4-connected BFS around darkest pixel inside ROI
  const vis = new Uint8Array(rw * rh);
  const q = new Int32Array(rw * rh);
  let head = 0, tail = 0;
  const startLocal = (darkY - y0) * rw + (darkX - x0);
  vis[startLocal] = 1;
  q[tail++] = startLocal;

  let area = 0, wSum = 0, wx = 0, wy = 0, coreSum = 0;
  let bMinX = darkX, bMaxX = darkX, bMinY = darkY, bMaxY = darkY;

  while (head < tail) {
    const loc = q[head++];
    const lx = loc % rw;
    const ly = (loc - lx) / rw;
    const gx = x0 + lx;
    const gy = y0 + ly;
    const val = gray[gy * w + gx];
    const weight = Math.max(1, thresh - val + 1);
    area++;
    wSum += weight;
    wx += gx * weight;
    wy += gy * weight;
    coreSum += val;
    if (gx < bMinX) bMinX = gx;
    if (gx > bMaxX) bMaxX = gx;
    if (gy < bMinY) bMinY = gy;
    if (gy > bMaxY) bMaxY = gy;

    const pushIfDark = (nlx, nly) => {
      if (nlx < 0 || nlx >= rw || nly < 0 || nly >= rh) return;
      const nl = nly * rw + nlx;
      if (vis[nl]) return;
      if (gray[(y0 + nly) * w + (x0 + nlx)] <= thresh) {
        vis[nl] = 1;
        q[tail++] = nl;
      }
    };
    pushIfDark(lx - 1, ly);
    pushIfDark(lx + 1, ly);
    pushIfDark(lx, ly - 1);
    pushIfDark(lx, ly + 1);
  }

  const bw = bMaxX - bMinX + 1;
  const bh = bMaxY - bMinY + 1;
  const diamPx = 2 * Math.sqrt(area / Math.PI);
  if (diamPx < minDiam || diamPx > maxDiam) return null;

  const aspect = Math.min(bw, bh) / Math.max(1, Math.max(bw, bh));
  const fillRatio = area / Math.max(1, bw * bh); // Ideal circle = pi/4 = 0.785
  if (aspect < 0.48 || fillRatio < 0.42) return null;

  const cx = wx / wSum;
  const cy = wy / wSum;
  const coreMean = coreSum / area;
  const ring = checkWhiteRingAroundDot(gray, w, h, cx, cy, diamPx * 0.5, coreMean);
  const circularity = Math.min(1, aspect * (1 - Math.abs(fillRatio - 0.785) * 1.4));

  return {
    x: cx,
    y: cy,
    diamPx,
    areaPx: area,
    contrast: ring.isBullseye ? Math.max(contrast, ring.ringMean - coreMean) : contrast,
    circularity,
    isBullseye: ring.isBullseye,
  };
}

/**
 * Automatically detect high-contrast concentric bullseye dots (black circle surrounded by bright white ring)
 * inside searchBox { x0, y0, x1, y1 } (defaults to central chest area).
 * Returns up to maxDots candidates sorted top-to-bottom.
 */
export function autoDetectBullseyeDots(grayOrRgba, width, height, opts = {}) {
  const { isGray = false, searchBox = null, maxDots = 2 } = opts;
  const gray = isGray ? grayOrRgba : rgbaToGray(grayOrRgba, width, height);

  const sx0 = searchBox ? Math.max(2, Math.floor(searchBox.x0)) : Math.floor(width * 0.12);
  const sy0 = searchBox ? Math.max(2, Math.floor(searchBox.y0)) : Math.floor(height * 0.12);
  const sx1 = searchBox ? Math.min(width - 3, Math.ceil(searchBox.x1)) : Math.ceil(width * 0.88);
  const sy1 = searchBox ? Math.min(height - 3, Math.ceil(searchBox.y1)) : Math.ceil(height * 0.88);

  const radius = Math.max(6, Math.min(20, Math.round(Math.min(width, height) * 0.028)));
  const bin = adaptiveThresholdDark(gray, width, height, radius, 14);
  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  const candidates = [];

  for (let y = sy0; y <= sy1; y++) {
    const rowOff = y * width;
    for (let x = sx0; x <= sx1; x++) {
      const idx = rowOff + x;
      if (!bin[idx] || visited[idx]) continue;

      let head = 0, tail = 0;
      visited[idx] = 1;
      queue[tail++] = idx;
      let area = 0, sumX = 0, sumY = 0, coreSum = 0;
      let minX = x, maxX = x, minY = y, maxY = y;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % width;
        const cy = (cur - cx) / width;
        area++;
        sumX += cx;
        sumY += cy;
        coreSum += gray[cur];
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;
        if (area > 4500) break;

        if (cx > sx0 && bin[cur - 1] && !visited[cur - 1]) { visited[cur - 1] = 1; queue[tail++] = cur - 1; }
        if (cx < sx1 && bin[cur + 1] && !visited[cur + 1]) { visited[cur + 1] = 1; queue[tail++] = cur + 1; }
        if (cy > sy0 && bin[cur - width] && !visited[cur - width]) { visited[cur - width] = 1; queue[tail++] = cur - width; }
        if (cy < sy1 && bin[cur + width] && !visited[cur + width]) { visited[cur + width] = 1; queue[tail++] = cur + width; }
      }

      if (area < 20 || area > 4000) continue;
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      const diamPx = 2 * Math.sqrt(area / Math.PI);
      if (diamPx < 5.5 || diamPx > Math.min(width, height) * 0.22) continue;

      const aspect = Math.min(bw, bh) / Math.max(1, Math.max(bw, bh));
      const fillRatio = area / Math.max(1, bw * bh);
      if (aspect < 0.62 || fillRatio < 0.54 || fillRatio > 0.94) continue;

      const cx = sumX / area;
      const cy = sumY / area;
      const coreMean = coreSum / area;
      const ring = checkWhiteRingAroundDot(gray, width, height, cx, cy, diamPx * 0.5, coreMean);
      if (!ring.isBullseye) continue;

      // Refine sub-pixel center with dark-weighted ROI tracker
      const refined = detectDarkDotInRoi(gray, width, height, cx, cy, Math.max(14, Math.ceil(diamPx * 1.15)));
      if (!refined || !refined.isBullseye) continue;

      const score = refined.contrast * refined.circularity * ring.uniformity;
      candidates.push({ ...refined, score });
    }
  }

  // Deduplicate close detections and take top scoring bullseyes, then sort top-to-bottom
  candidates.sort((a, b) => b.score - a.score);
  const picked = [];
  for (const c of candidates) {
    if (picked.some(p => Math.hypot(p.x - c.x, p.y - c.y) < Math.max(16, c.diamPx * 1.5))) continue;
    picked.push(c);
    if (picked.length >= maxDots) break;
  }
  picked.sort((a, b) => a.y - b.y);
  return picked;
}

/**
 * Stateful frame-to-frame optical tracker for 1 or 2 round skin dot / bullseye stickers.
 * Coordinates are stored in analysis-frame normalized units (0..1) and mapped cleanly to stage pixels.
 */
export class RoundDotTracker {
  constructor() {
    this.slots = {
      primary: null,
      secondary: null,
    };
  }

  reset() {
    this.slots.primary = null;
    this.slots.secondary = null;
  }

  clearSlot(slotName) {
    if (slotName in this.slots) this.slots[slotName] = null;
  }

  _makeSlotState(det, w, h, nowSec) {
    const fx = new OneEuroFilter(1.8, 3.0);
    const fy = new OneEuroFilter(1.8, 3.0);
    const fd = new OneEuroFilter(0.9, 0.8);
    const nx = fx.filter(det.x / w, nowSec);
    const ny = fy.filter(det.y / h, nowSec);
    const nd = fd.filter(det.diamPx / h, nowSec);
    return {
      x: nx,
      y: ny,
      rawX: det.x / w,
      rawY: det.y / h,
      diamNormH: nd,
      diamPx: det.diamPx,
      isBullseye: det.isBullseye,
      contrast: det.contrast,
      circularity: det.circularity,
      vx: 0,
      vy: 0,
      lostFrames: 0,
      fx,
      fy,
      fd,
      lastSec: nowSec,
    };
  }

  /**
   * Lock slot ("primary" or "secondary") onto the dark dot / bullseye nearest (normX, normY) in [0..1].
   */
  lockAtNormalizedPoint(slotName, gray, w, h, normX, normY, nowMs = performance.now()) {
    const px = normX * w;
    const py = normY * h;
    const searchR = Math.max(24, Math.round(Math.min(w, h) * 0.085));
    const det = detectDarkDotInRoi(gray, w, h, px, py, searchR);
    if (!det) return null;
    const st = this._makeSlotState(det, w, h, nowMs * 0.001);
    this.slots[slotName] = st;
    return st;
  }

  /**
   * Update locked dot positions on the new frame, and optionally auto-detect bullseye stickers.
   */
  update(gray, w, h, nowMs, opts = {}) {
    const {
      autoBullseye = true,
      searchBox = null,
      maxLostFrames = 14,
    } = opts;
    const nowSec = nowMs * 0.001;

    for (const key of ["primary", "secondary"]) {
      const st = this.slots[key];
      if (!st) continue;
      const predX = (st.rawX + st.vx * 0.45) * w;
      const predY = (st.rawY + st.vy * 0.45) * h;
      const searchR = Math.max(20, Math.min(54, Math.round(Math.max(st.diamPx * 1.9, 24) + st.lostFrames * 2.5)));
      const det = detectDarkDotInRoi(gray, w, h, predX, predY, searchR, {
        minDiamPx: Math.max(4, st.diamPx * 0.48),
        maxDiamPx: Math.max(22, st.diamPx * 1.85),
      });

      if (det) {
        const newRawX = det.x / w;
        const newRawY = det.y / h;
        st.vx = (newRawX - st.rawX) * 0.65 + st.vx * 0.35;
        st.vy = (newRawY - st.rawY) * 0.65 + st.vy * 0.35;
        st.rawX = newRawX;
        st.rawY = newRawY;
        st.x = st.fx.filter(newRawX, nowSec);
        st.y = st.fy.filter(newRawY, nowSec);
        st.diamNormH = st.fd.filter(det.diamPx / h, nowSec);
        st.diamPx = st.diamNormH * h;
        st.isBullseye = det.isBullseye;
        st.contrast = det.contrast;
        st.circularity = det.circularity;
        st.lostFrames = 0;
        st.lastSec = nowSec;
      } else {
        st.lostFrames++;
        st.vx *= 0.6;
        st.vy *= 0.6;
        if (st.lostFrames > maxLostFrames) {
          this.slots[key] = null;
        }
      }
    }

    // Auto-discover high-contrast bullseye stickers if enabled and slots are open
    if (autoBullseye && (!this.slots.primary || !this.slots.secondary)) {
      const found = autoDetectBullseyeDots(gray, w, h, { isGray: true, searchBox, maxDots: 2 });
      for (const det of found) {
        const nx = det.x / w, ny = det.y / h;
        const nearPrimary = this.slots.primary && Math.hypot(nx - this.slots.primary.x, ny - this.slots.primary.y) < 0.06;
        const nearSecondary = this.slots.secondary && Math.hypot(nx - this.slots.secondary.x, ny - this.slots.secondary.y) < 0.06;
        if (nearPrimary || nearSecondary) continue;
        if (!this.slots.primary) {
          this.slots.primary = this._makeSlotState(det, w, h, nowSec);
        } else if (!this.slots.secondary) {
          this.slots.secondary = this._makeSlotState(det, w, h, nowSec);
        }
      }
      // Keep primary strictly above secondary when both are auto-detected
      if (this.slots.primary && this.slots.secondary && this.slots.primary.y > this.slots.secondary.y + 0.04) {
        const tmp = this.slots.primary;
        this.slots.primary = this.slots.secondary;
        this.slots.secondary = tmp;
      }
    }

    return {
      primary: this.slots.primary,
      secondary: this.slots.secondary,
    };
  }
}

/**
 * Compute real-world stage px/cm scale from active Round Dot / Bullseye detections.
 * Uses 2-dot physical spacing when available (highest accuracy), otherwise falls back to known dot diameter.
 */
export function computeDotScalePxPerCm({
  primary,
  secondary,
  stageW,
  stageH,
  dotSizeMm = 10,
  dotSpacingCm = 0,
}) {
  if (!primary) return { pxPerCm: 0, sourceLabel: "" };
  if (secondary && dotSpacingCm >= 2) {
    const distPx = Math.hypot((secondary.x - primary.x) * stageW, (secondary.y - primary.y) * stageH);
    if (distPx >= 12) {
      return {
        pxPerCm: distPx / dotSpacingCm,
        sourceLabel: `2-Dot Spacing (${dotSpacingCm.toFixed(1)} cm)`,
      };
    }
  }
  const diamStagePx = primary.diamNormH * stageH;
  const sizeCm = Math.max(0.4, dotSizeMm / 10);
  if (diamStagePx >= 4) {
    return {
      pxPerCm: diamStagePx / sizeCm,
      sourceLabel: `${primary.isBullseye ? "Bullseye" : "Black Dot"} (${dotSizeMm} mm core)`,
    };
  }
  return { pxPerCm: 0, sourceLabel: "" };
}
