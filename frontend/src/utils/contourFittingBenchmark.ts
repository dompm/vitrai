/**
 * Synthetic multi-resolution evaluation harness for the SAM2 mask -> contour ->
 * `fitSmoothPieceCurves` pipeline.
 *
 * Rasterizes known ground-truth vector shapes into 256x256 signed-distance
 * logit grids in SAM2's 1024x1024 letterboxed space, runs the exact worker
 * smoothing/upsampling/marching-squares + `fitSmoothPieceCurves` pipeline, and
 * scores boundary fidelity, corner precision/recall, anchor parsimony, and
 * cross-resolution consistency.
 */
import polygonClipping from 'polygon-clipping';
import type { CurvePoint } from '../types';
import {
  computePolygonArea,
  fitSmoothPieceCurves,
  flattenCurves,
} from './geometry';
import { maskToPolygon, smoothMaskLogits } from './maskContour';

export type Pt = [number, number];

export interface SyntheticShapeSpec {
  name: string;
  category: 'geometric' | 'smooth' | 'mixed';
  /** Dense ground-truth boundary in normalized [0, 1] x [0, 1] box. */
  gtPolygon: Pt[];
  /** True sharp corners in normalized [0, 1] x [0, 1] box. */
  trueCorners: Pt[];
  /** Target reasonable upper bound on total anchors (for parsimony tracking). */
  maxReasonableAnchors: number;
}

export interface EvalScaleScenario {
  name: string;
  imageW: number;
  imageH: number;
  /** Piece bounding box inside image in normalized image coords [x0, y0, w, h]. */
  pieceBoxNorm: [number, number, number, number];
}

export interface EvalCaseResult {
  shape: string;
  category: SyntheticShapeSpec['category'];
  scenario: string;
  rawVertexCount: number;
  anchorCount: number;
  curveCount: number;
  cornerCount: number;
  smoothCount: number;
  trueCornerCount: number;
  matchedTrueCorners: number;
  falseCorners: number;
  cornerRecall: number;
  cornerPrecision: number;
  iou: number;
  hausdorffNormPct: number; // max boundary error as % of piece diagonal
  passed: boolean;
  failures: string[];
}

function sampleSegment(a: Pt, b: Pt, steps: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
  }
  return out;
}

function sampleQuad(a: Pt, ctrl: Pt, b: Pt, steps: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push([
      mt * mt * a[0] + 2 * mt * t * ctrl[0] + t * t * b[0],
      mt * mt * a[1] + 2 * mt * t * ctrl[1] + t * t * b[1],
    ]);
  }
  return out;
}

function sampleCubic(a: Pt, c1: Pt, c2: Pt, b: Pt, steps: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < steps; i++) {
    const t = i / steps;
    const mt = 1 - t;
    out.push([
      mt * mt * mt * a[0] + 3 * mt * mt * t * c1[0] + 3 * mt * t * t * c2[0] + t * t * t * b[0],
      mt * mt * mt * a[1] + 3 * mt * mt * t * c1[1] + 3 * mt * t * t * c2[1] + t * t * t * b[1],
    ]);
  }
  return out;
}

export function buildSyntheticShapes(): SyntheticShapeSpec[] {
  const shapes: SyntheticShapeSpec[] = [];

  // 1. Rectangle
  {
    const c: Pt[] = [[0.1, 0.2], [0.9, 0.2], [0.9, 0.8], [0.1, 0.8]];
    const poly = [
      ...sampleSegment(c[0], c[1], 40),
      ...sampleSegment(c[1], c[2], 30),
      ...sampleSegment(c[2], c[3], 40),
      ...sampleSegment(c[3], c[0], 30),
    ];
    shapes.push({ name: 'rectangle', category: 'geometric', gtPolygon: poly, trueCorners: c, maxReasonableAnchors: 6 });
  }

  // 2. Narrow border strip (4:1)
  {
    const c: Pt[] = [[0.05, 0.38], [0.95, 0.38], [0.95, 0.62], [0.05, 0.62]];
    const poly = [
      ...sampleSegment(c[0], c[1], 50),
      ...sampleSegment(c[1], c[2], 15),
      ...sampleSegment(c[2], c[3], 50),
      ...sampleSegment(c[3], c[0], 15),
    ];
    shapes.push({ name: 'narrow_strip', category: 'geometric', gtPolygon: poly, trueCorners: c, maxReasonableAnchors: 6 });
  }

  // 3. Acute triangle
  {
    const c: Pt[] = [[0.5, 0.08], [0.85, 0.88], [0.15, 0.88]];
    const poly = [
      ...sampleSegment(c[0], c[1], 45),
      ...sampleSegment(c[1], c[2], 40),
      ...sampleSegment(c[2], c[0], 45),
    ];
    shapes.push({ name: 'triangle_acute', category: 'geometric', gtPolygon: poly, trueCorners: c, maxReasonableAnchors: 5 });
  }

  // 4. Diamond (60 / 120 deg)
  {
    const c: Pt[] = [[0.5, 0.08], [0.82, 0.5], [0.5, 0.92], [0.18, 0.5]];
    const poly = [
      ...sampleSegment(c[0], c[1], 35),
      ...sampleSegment(c[1], c[2], 35),
      ...sampleSegment(c[2], c[3], 35),
      ...sampleSegment(c[3], c[0], 35),
    ];
    shapes.push({ name: 'diamond', category: 'geometric', gtPolygon: poly, trueCorners: c, maxReasonableAnchors: 6 });
  }

  // 5. L-shape (concave corner)
  {
    const c: Pt[] = [[0.12, 0.12], [0.52, 0.12], [0.52, 0.52], [0.88, 0.52], [0.88, 0.88], [0.12, 0.88]];
    const poly = [
      ...sampleSegment(c[0], c[1], 25),
      ...sampleSegment(c[1], c[2], 25),
      ...sampleSegment(c[2], c[3], 25),
      ...sampleSegment(c[3], c[4], 25),
      ...sampleSegment(c[4], c[5], 45),
      ...sampleSegment(c[5], c[0], 45),
    ];
    shapes.push({ name: 'l_shape', category: 'geometric', gtPolygon: poly, trueCorners: c, maxReasonableAnchors: 8 });
  }

  // 6. Circle (purely smooth)
  {
    const poly: Pt[] = [];
    for (let i = 0; i < 160; i++) {
      const a = (i / 160) * Math.PI * 2;
      poly.push([0.5 + 0.38 * Math.cos(a), 0.5 + 0.38 * Math.sin(a)]);
    }
    shapes.push({ name: 'circle', category: 'smooth', gtPolygon: poly, trueCorners: [], maxReasonableAnchors: 8 });
  }

  // 7. Oval 2:1 (purely smooth)
  {
    const poly: Pt[] = [];
    for (let i = 0; i < 160; i++) {
      const a = (i / 160) * Math.PI * 2;
      poly.push([0.5 + 0.42 * Math.cos(a), 0.5 + 0.22 * Math.sin(a)]);
    }
    shapes.push({ name: 'oval', category: 'smooth', gtPolygon: poly, trueCorners: [], maxReasonableAnchors: 8 });
  }

  // 8. Kidney bean (smooth convex + concave)
  {
    const p0: Pt = [0.18, 0.52];
    const p1: Pt = [0.52, 0.18];
    const p2: Pt = [0.86, 0.50];
    const p3: Pt = [0.50, 0.72];
    const poly = [
      ...sampleCubic(p0, [0.18, 0.25], [0.34, 0.18], p1, 40),
      ...sampleCubic(p1, [0.72, 0.18], [0.88, 0.30], p2, 40),
      ...sampleCubic(p2, [0.84, 0.78], [0.64, 0.82], p3, 40),
      ...sampleCubic(p3, [0.36, 0.62], [0.18, 0.78], p0, 40),
    ];
    shapes.push({ name: 'kidney_smooth', category: 'smooth', gtPolygon: poly, trueCorners: [], maxReasonableAnchors: 10 });
  }

  // 9. Pointed leaf (2 sharp tips, 2 smooth curved sides)
  {
    const tipL: Pt = [0.08, 0.5];
    const tipR: Pt = [0.92, 0.5];
    const poly = [
      ...sampleQuad(tipL, [0.5, 0.08], tipR, 60),
      ...sampleQuad(tipR, [0.5, 0.92], tipL, 60),
    ];
    shapes.push({ name: 'pointed_leaf', category: 'mixed', gtPolygon: poly, trueCorners: [tipL, tipR], maxReasonableAnchors: 8 });
  }

  // 10. Crescent moon (2 sharp tips, 1 convex + 1 concave arc)
  {
    const tipT: Pt = [0.22, 0.14];
    const tipB: Pt = [0.22, 0.86];
    const poly = [
      ...sampleCubic(tipT, [0.88, 0.12], [0.88, 0.88], tipB, 70),
      ...sampleCubic(tipB, [0.54, 0.68], [0.54, 0.32], tipT, 60),
    ];
    shapes.push({ name: 'crescent', category: 'mixed', gtPolygon: poly, trueCorners: [tipT, tipB], maxReasonableAnchors: 8 });
  }

  // 11. Orange-slice body (modeled after tutorial orange: 3 sharp corners + smooth bottom + concave top-right)
  {
    const topApex: Pt = [0.42, 0.10];
    const rightTip: Pt = [0.92, 0.46];
    const leftShoulder: Pt = [0.24, 0.24];
    const poly = [
      ...sampleQuad(topApex, [0.64, 0.38], rightTip, 50),        // concave top-right
      ...sampleCubic(rightTip, [0.90, 0.96], [0.12, 0.96], [0.14, 0.56], 70), // big smooth orange bottom
      ...sampleQuad([0.14, 0.56], [0.22, 0.42], leftShoulder, 35),            // left curve
      ...sampleQuad(leftShoulder, [0.32, 0.14], topApex, 30),                 // top-left shoulder
    ];
    shapes.push({
      name: 'orange_body',
      category: 'mixed',
      gtPolygon: poly,
      trueCorners: [topApex, rightTip],
      maxReasonableAnchors: 10,
    });
  }

  // 12. Arch window (2 sharp 90° bottom corners, semicircular smooth top)
  {
    const bl: Pt = [0.2, 0.88];
    const br: Pt = [0.8, 0.88];
    const arcPts: Pt[] = [];
    for (let i = 0; i <= 60; i++) {
      const a = Math.PI + (i / 60) * Math.PI; // PI -> 2PI (left to right over top)
      arcPts.push([0.5 + 0.3 * Math.cos(a), 0.44 + 0.3 * Math.sin(a)]);
    }
    const poly = [
      ...sampleSegment(bl, [0.2, 0.44], 30),
      ...arcPts.slice(0, -1),
      ...sampleSegment([0.8, 0.44], br, 30),
      ...sampleSegment(br, bl, 40),
    ];
    shapes.push({ name: 'arch_window', category: 'mixed', gtPolygon: poly, trueCorners: [bl, br], maxReasonableAnchors: 8 });
  }

  // 13. Teardrop (1 sharp tip, smooth rounded base)
  {
    const tip: Pt = [0.5, 0.08];
    const poly = [
      ...sampleCubic(tip, [0.68, 0.36], [0.84, 0.54], [0.80, 0.72], 45),
      ...sampleCubic([0.80, 0.72], [0.74, 0.94], [0.26, 0.94], [0.20, 0.72], 50),
      ...sampleCubic([0.20, 0.72], [0.16, 0.54], [0.32, 0.36], tip, 45),
    ];
    shapes.push({ name: 'teardrop', category: 'mixed', gtPolygon: poly, trueCorners: [tip], maxReasonableAnchors: 8 });
  }

  // 14. Gentle-arc panel (4 sharp corners, 3 straight sides, 1 subtle ~3.5% curved top edge)
  // Guards against overly aggressive straightness thresholds that flatten real gentle curves.
  {
    const tl: Pt = [0.1, 0.24];
    const tr: Pt = [0.9, 0.24];
    const br: Pt = [0.9, 0.80];
    const bl: Pt = [0.1, 0.80];
    const topArc: Pt[] = [];
    for (let i = 0; i < 40; i++) {
      const t = i / 40;
      topArc.push([0.1 + 0.8 * t, 0.24 - 0.028 * Math.sin(Math.PI * t)]);
    }
    const poly = [
      ...topArc,
      ...sampleSegment(tr, br, 30),
      ...sampleSegment(br, bl, 40),
      ...sampleSegment(bl, tl, 30),
    ];
    shapes.push({ name: 'gentle_arc_panel', category: 'mixed', gtPolygon: poly, trueCorners: [tl, tr, br, bl], maxReasonableAnchors: 6 });
  }

  // 15. S-curve ribbon (4 sharp corners, 2 opposite smooth S-curved long edges)
  {
    const tl: Pt = [0.08, 0.30];
    const tr: Pt = [0.92, 0.26];
    const br: Pt = [0.92, 0.66];
    const bl: Pt = [0.08, 0.70];
    const poly = [
      ...sampleCubic(tl, [0.38, 0.14], [0.62, 0.44], tr, 50),
      ...sampleSegment(tr, br, 25),
      ...sampleCubic(br, [0.62, 0.84], [0.38, 0.54], bl, 50),
      ...sampleSegment(bl, tl, 25),
    ];
    shapes.push({ name: 's_curve_ribbon', category: 'mixed', gtPolygon: poly, trueCorners: [tl, tr, br, bl], maxReasonableAnchors: 8 });
  }

  // 16. Square (1:1 aspect ratio — matches small border squares like PIERCE)
  {
    const c: Pt[] = [[0.15, 0.15], [0.85, 0.15], [0.85, 0.85], [0.15, 0.85]];
    const poly = [
      ...sampleSegment(c[0], c[1], 35),
      ...sampleSegment(c[1], c[2], 35),
      ...sampleSegment(c[2], c[3], 35),
      ...sampleSegment(c[3], c[0], 35),
    ];
    shapes.push({ name: 'square', category: 'geometric', gtPolygon: poly, trueCorners: c, maxReasonableAnchors: 6 });
  }

  return shapes;
}

export const EVAL_SCENARIOS: EvalScaleScenario[] = [
  { name: '800px_med', imageW: 800, imageH: 800, pieceBoxNorm: [0.25, 0.25, 0.45, 0.45] },
  { name: '1600px_med', imageW: 1600, imageH: 1600, pieceBoxNorm: [0.25, 0.25, 0.45, 0.45] },
  { name: '4k_tutorial_large', imageW: 3072, imageH: 4080, pieceBoxNorm: [0.25, 0.35, 0.52, 0.38] },
  { name: '3k_small_pane', imageW: 3000, imageH: 1886, pieceBoxNorm: [0.13, 0.215, 0.06, 0.09] },
  { name: '4k_tutorial_small', imageW: 3072, imageH: 4080, pieceBoxNorm: [0.20, 0.30, 0.16, 0.12] },
];

function pointInPolygon(x: number, y: number, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = (yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function pointToPolyDistance(x: number, y: number, poly: Pt[]): number {
  let minD2 = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const [ax, ay] = poly[i];
    const [bx, by] = poly[(i + 1) % poly.length];
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    const px = ax + t * dx, py = ay + t * dy;
    const d2 = (x - px) ** 2 + (y - py) ** 2;
    if (d2 < minD2) minD2 = d2;
  }
  return Math.sqrt(minD2);
}

function bilinearUpsample(src: Float32Array, srcW: number, srcH: number, dstW: number, dstH: number): Float32Array {
  const dst = new Float32Array(dstW * dstH);
  const sx = (srcW - 1) / (dstW - 1);
  const sy = (srcH - 1) / (dstH - 1);
  for (let y = 0; y < dstH; y++) {
    const fy = y * sy;
    const y0 = Math.floor(fy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const wy = fy - y0;
    for (let x = 0; x < dstW; x++) {
      const fx = x * sx;
      const x0 = Math.floor(fx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const wx = fx - x0;
      const v00 = src[y0 * srcW + x0];
      const v10 = src[y0 * srcW + x1];
      const v01 = src[y1 * srcW + x0];
      const v11 = src[y1 * srcW + x1];
      const v0 = v00 * (1 - wx) + v10 * wx;
      const v1 = v01 * (1 - wx) + v11 * wx;
      dst[y * dstW + x] = v0 * (1 - wy) + v1 * wy;
    }
  }
  return dst;
}

function polygonIoU(a: Pt[], b: Pt[]): number {
  if (a.length < 3 || b.length < 3) return 0;
  const close = (p: Pt[]): Pt[] =>
    p[0][0] === p[p.length - 1][0] && p[0][1] === p[p.length - 1][1] ? p : [...p, p[0]];
  try {
    const inter = polygonClipping.intersection([close(a)], [close(b)]);
    let interArea = 0;
    for (const poly of inter) {
      if (poly.length > 0) {
        interArea += computePolygonArea(poly[0] as Pt[]);
        for (let j = 1; j < poly.length; j++) interArea -= computePolygonArea(poly[j] as Pt[]);
      }
    }
    const areaA = computePolygonArea(a);
    const areaB = computePolygonArea(b);
    const union = areaA + areaB - interArea;
    return union > 0 ? interArea / union : 0;
  } catch {
    return 0;
  }
}

function symmetricHausdorff(a: Pt[], b: Pt[]): number {
  let maxD = 0;
  for (const [x, y] of a) maxD = Math.max(maxD, pointToPolyDistance(x, y, b));
  for (const [x, y] of b) maxD = Math.max(maxD, pointToPolyDistance(x, y, a));
  return maxD;
}

export function runSyntheticContourBenchmark(options?: {
  smoothingSigmaInputPx?: number;
  cornerAngleDeg?: number;
}): EvalCaseResult[] {
  const INPUT_SIZE = 1024;
  const MASK_W = 256;
  const MASK_H = 256;
  const sigmaInput = options?.smoothingSigmaInputPx ?? 2.5;
  const cornerAngleDeg = options?.cornerAngleDeg ?? 40;

  const shapes = buildSyntheticShapes();
  const results: EvalCaseResult[] = [];

  for (const scenario of EVAL_SCENARIOS) {
    const scale = Math.min(INPUT_SIZE / scenario.imageW, INPUT_SIZE / scenario.imageH);
    const [bx, by, bw, bh] = scenario.pieceBoxNorm;
    const x0 = bx * scenario.imageW;
    const y0 = by * scenario.imageH;
    const pw = bw * scenario.imageW;
    const ph = bh * scenario.imageH;
    const diag = Math.hypot(pw, ph);

    for (const spec of shapes) {
      const gtOrig: Pt[] = spec.gtPolygon.map(([nx, ny]) => [x0 + nx * pw, y0 + ny * ph]);
      const gtMask: Pt[] = gtOrig.map(([ox, oy]) => [
        (ox * scale * MASK_W) / INPUT_SIZE,
        (oy * scale * MASK_H) / INPUT_SIZE,
      ]);
      const trueCornersOrig: Pt[] = spec.trueCorners.map(([nx, ny]) => [x0 + nx * pw, y0 + ny * ph]);

      // Rasterize signed-distance logit grid on 256x256
      const logits = new Float32Array(MASK_W * MASK_H);
      let minMx = Infinity, maxMx = -Infinity, minMy = Infinity, maxMy = -Infinity;
      for (const [mx, my] of gtMask) {
        if (mx < minMx) minMx = mx;
        if (mx > maxMx) maxMx = mx;
        if (my < minMy) minMy = my;
        if (my > maxMy) maxMy = my;
      }
      const pad = 12;
      const yStart = Math.max(0, Math.floor(minMy - pad));
      const yEnd = Math.min(MASK_H - 1, Math.ceil(maxMy + pad));
      const xStart = Math.max(0, Math.floor(minMx - pad));
      const xEnd = Math.min(MASK_W - 1, Math.ceil(maxMx + pad));
      logits.fill(-12);

      for (let y = yStart; y <= yEnd; y++) {
        for (let x = xStart; x <= xEnd; x++) {
          const d = pointToPolyDistance(x, y, gtMask);
          const inside = pointInPolygon(x, y, gtMask);
          // Realistic SAM2 logit steepness (~4.0 per 256px mask cell, clamped to [-12, 12])
          logits[y * MASK_W + x] = Math.max(-12, Math.min(12, (inside ? d : -d) * 4.0));
        }
      }

      const smoothingSigma = (sigmaInput * Math.max(MASK_W, MASK_H)) / INPUT_SIZE;
      const regularized = smoothMaskLogits(logits, MASK_W, MASK_H, smoothingSigma);
      const upsampled = bilinearUpsample(regularized, MASK_W, MASK_H, INPUT_SIZE, INPUT_SIZE);
      const rawPoly = maskToPolygon(upsampled, INPUT_SIZE, INPUT_SIZE, {
        inputSize: INPUT_SIZE,
        scale,
        padX: 0,
        padY: 0,
        origW: scenario.imageW,
        origH: scenario.imageH,
        threshold: 0,
        simplifyRatio: 0.001,
        minSimplifyPx: 0.65,
      });

      const fitted = fitSmoothPieceCurves(rawPoly, [], {
        cornerAngleDeg,
        seamTolerancePx: 2.5,
      });
      const flat = flattenCurves(fitted.polygon, fitted.curvePoints as CurvePoint[], 0.5);

      const emittedCorners = fitted.polygon.filter((_, i) => fitted.anchorTypes[i] === 'corner');
      const cornerMatchRadius = Math.max(12, diag * 0.045);

      let matchedTrue = 0;
      const usedEmitted = new Set<number>();
      for (const tc of trueCornersOrig) {
        let bestIdx = -1;
        let bestD = cornerMatchRadius;
        for (let i = 0; i < emittedCorners.length; i++) {
          if (usedEmitted.has(i)) continue;
          const d = Math.hypot(emittedCorners[i][0] - tc[0], emittedCorners[i][1] - tc[1]);
          if (d <= bestD) {
            bestD = d;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0) {
          matchedTrue++;
          usedEmitted.add(bestIdx);
        }
      }

      const falseCorners = emittedCorners.length - usedEmitted.size;
      const cornerRecall = trueCornersOrig.length > 0 ? matchedTrue / trueCornersOrig.length : 1;
      const cornerPrecision = emittedCorners.length > 0 ? usedEmitted.size / emittedCorners.length : 1;
      const iou = polygonIoU(flat, gtOrig);
      const hausdorff = symmetricHausdorff(flat, gtOrig);
      const hausdorffNormPct = (hausdorff / diag) * 100;

      const failures: string[] = [];
      if (iou < 0.94) failures.push(`low IoU ${(iou * 100).toFixed(1)}%`);
      if (hausdorffNormPct > 3.5) failures.push(`high Hausdorff ${hausdorffNormPct.toFixed(2)}%`);
      if (trueCornersOrig.length > 0 && cornerRecall < 1) {
        failures.push(`missed corners ${matchedTrue}/${trueCornersOrig.length}`);
      }
      if (falseCorners > 0) failures.push(`false corners ${falseCorners}`);
      if (fitted.polygon.length > spec.maxReasonableAnchors) {
        failures.push(`too many anchors ${fitted.polygon.length}>${spec.maxReasonableAnchors}`);
      }

      results.push({
        shape: spec.name,
        category: spec.category,
        scenario: scenario.name,
        rawVertexCount: rawPoly.length,
        anchorCount: fitted.polygon.length,
        curveCount: fitted.curvePoints.length,
        cornerCount: emittedCorners.length,
        smoothCount: fitted.polygon.length - emittedCorners.length,
        trueCornerCount: trueCornersOrig.length,
        matchedTrueCorners: matchedTrue,
        falseCorners,
        cornerRecall,
        cornerPrecision,
        iou,
        hausdorffNormPct,
        passed: failures.length === 0,
        failures,
      });
    }
  }

  return results;
}
