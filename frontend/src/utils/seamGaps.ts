import polygonClipping from 'polygon-clipping';
import type { CurvePoint, Piece, Scale } from '../types';
import {
  computeLabelPoint,
  computePolygonArea,
  fitSmoothPieceCurves,
  flattenCurves,
  subtractPolygons,
} from './geometry';

export interface SeamGapAdjacentPiece {
  pieceId: string;
  pieceIndex: number;
  label: string;
  glassSheetId: string;
  contactLengthPx: number;
}

export interface SeamGap {
  /** Deterministic ID based on quantized centroid so Ignore persists across unrelated edits. */
  id: string;
  /** Closed polygon ring of the enclosed void in pattern pixel coordinates. */
  polygon: [number, number][];
  /** Pole of inaccessibility center (guaranteed inside the void). */
  cx: number;
  cy: number;
  /** Maximum inscribed circle diameter in pattern pixels. */
  maxWidthPx: number;
  /** Maximum inscribed circle diameter in mm (null when no scale is calibrated). */
  maxWidthMm: number | null;
  areaPx2: number;
  adjacentPieces: SeamGapAdjacentPiece[];
}

export interface DetectSeamGapsOptions {
  /** Minimum max-inscribed-width in mm to flag when patternScale is set (default 2.0 mm). */
  minWidthMm?: number;
  /** Minimum max-inscribed-width in px when no patternScale is set (default 4.0 px). */
  minWidthPx?: number;
  /** Skip huge interior voids larger than this fraction of total piece union area (e.g. wreath/mirror center). */
  maxAreaFraction?: number;
}

const DEFAULT_MIN_WIDTH_MM = 2.0;
const DEFAULT_MIN_WIDTH_PX = 4.0;
const DEFAULT_MAX_AREA_FRACTION = 0.25;

function scaleToPxPerMm(scale: Scale | null): number | null {
  if (!scale || scale.pxPerUnit <= 0) return null;
  if (scale.unit === 'mm') return scale.pxPerUnit;
  if (scale.unit === 'cm') return scale.pxPerUnit / 10;
  return scale.pxPerUnit / 25.4;
}

function toClosedRing(pts: [number, number][]): [number, number][] {
  if (pts.length < 3) return [];
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (Math.abs(first[0] - last[0]) < 1e-6 && Math.abs(first[1] - last[1]) < 1e-6) {
    return pts;
  }
  return [...pts, [first[0], first[1]]];
}

function stripDuplicateClose(ring: [number, number][]): [number, number][] {
  if (ring.length < 2) return ring;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (Math.abs(first[0] - last[0]) < 1e-6 && Math.abs(first[1] - last[1]) < 1e-6) {
    return ring.slice(0, -1);
  }
  return ring;
}

function distSqPointToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const cx = ax + t * dx;
  const cy = ay + t * dy;
  const ex = px - cx;
  const ey = py - cy;
  return ex * ex + ey * ey;
}

function minDistSqToPolygonEdges(x: number, y: number, poly: [number, number][]): number {
  let best = Infinity;
  const n = poly.length;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const d2 = distSqPointToSegment(x, y, a[0], a[1], b[0], b[1]);
    if (d2 < best) best = d2;
  }
  return best;
}

function ringBbox(pts: [number, number][]) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Detect enclosed interior seam gaps/slivers between pieces that are too wide
 * for copper foil or lead came to bridge cleanly.
 */
export function detectSeamGaps(
  pieces: Piece[],
  patternScale: Scale | null,
  options: DetectSeamGapsOptions = {},
): SeamGap[] {
  if (pieces.length < 2) return [];

  const pxPerMm = scaleToPxPerMm(patternScale);
  const minWidthMm = options.minWidthMm ?? DEFAULT_MIN_WIDTH_MM;
  const minWidthPx = pxPerMm ? minWidthMm * pxPerMm : (options.minWidthPx ?? DEFAULT_MIN_WIDTH_PX);
  const maxAreaFraction = options.maxAreaFraction ?? DEFAULT_MAX_AREA_FRACTION;

  const flattened: {
    piece: Piece;
    index: number;
    pts: [number, number][];
    bbox: { minX: number; minY: number; maxX: number; maxY: number };
  }[] = [];

  const clipPolys: polygonClipping.Polygon[] = [];

  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i];
    if (piece.polygon.length < 3) continue;
    const pts = flattenCurves(piece.polygon, piece.curvePoints, 0.5);
    if (pts.length < 3) continue;
    flattened.push({ piece, index: i, pts, bbox: ringBbox(pts) });
    clipPolys.push([toClosedRing(pts)]);
  }

  if (clipPolys.length < 2) return [];

  let unionResult: polygonClipping.MultiPolygon;
  try {
    unionResult = polygonClipping.union(clipPolys[0], ...clipPolys.slice(1));
  } catch {
    return [];
  }

  let totalUnionArea = 0;
  for (const poly of unionResult) {
    if (poly.length > 0) {
      totalUnionArea += computePolygonArea(stripDuplicateClose(poly[0] as [number, number][]));
    }
  }
  const maxAllowedGapArea = totalUnionArea * maxAreaFraction;
  const contactTolPx = Math.max(2.5, pxPerMm ? pxPerMm * 0.8 : 3.0);
  const contactTolSq = contactTolPx * contactTolPx;

  const gaps: SeamGap[] = [];

  for (const poly of unionResult) {
    // Rings 1..N are enclosed interior holes
    for (let rIdx = 1; rIdx < poly.length; rIdx++) {
      const hole = stripDuplicateClose(poly[rIdx] as [number, number][]);
      if (hole.length < 3) continue;

      const areaPx2 = computePolygonArea(hole);
      if (areaPx2 < 8 || (maxAllowedGapArea > 0 && areaPx2 > maxAllowedGapArea)) continue;

      const labelPt = computeLabelPoint(hole);
      const maxWidthPx = labelPt.radius * 2;
      if (maxWidthPx < minWidthPx) continue;

      const holeBox = ringBbox(hole);

      // Find adjacent pieces sorted by shared boundary length
      const adjacent: SeamGapAdjacentPiece[] = [];
      for (const item of flattened) {
        if (
          item.bbox.maxX < holeBox.minX - contactTolPx ||
          item.bbox.minX > holeBox.maxX + contactTolPx ||
          item.bbox.maxY < holeBox.minY - contactTolPx ||
          item.bbox.minY > holeBox.maxY + contactTolPx
        ) {
          continue;
        }
        let contactLen = 0;
        for (let hi = 0; hi < hole.length; hi++) {
          const a = hole[hi];
          const b = hole[(hi + 1) % hole.length];
          const mx = (a[0] + b[0]) * 0.5;
          const my = (a[1] + b[1]) * 0.5;
          if (minDistSqToPolygonEdges(mx, my, item.pts) <= contactTolSq) {
            contactLen += Math.hypot(b[0] - a[0], b[1] - a[1]);
          }
        }
        if (contactLen > 0.5) {
          adjacent.push({
            pieceId: item.piece.id,
            pieceIndex: item.index,
            label: item.piece.label,
            glassSheetId: item.piece.glassSheetId,
            contactLengthPx: contactLen,
          });
        }
      }

      if (adjacent.length === 0) continue;
      adjacent.sort((a, b) => b.contactLengthPx - a.contactLengthPx);

      const qx = Math.round(labelPt.x / 4);
      const qy = Math.round(labelPt.y / 4);
      const id = `gap-${qx}-${qy}`;

      gaps.push({
        id,
        polygon: hole,
        cx: labelPt.x,
        cy: labelPt.y,
        maxWidthPx,
        maxWidthMm: pxPerMm ? Number((maxWidthPx / pxPerMm).toFixed(1)) : null,
        areaPx2,
        adjacentPieces: adjacent,
      });
    }
  }

  // Sort widest gaps first
  gaps.sort((a, b) => b.maxWidthPx - a.maxWidthPx);
  return gaps;
}

/**
 * Expand a gap polygon slightly outward by `padPx` along vertex normals so
 * polygon-clipping union fuses cleanly with an adjacent piece without leaving
 * a zero-width hairline slit.
 */
function expandRingSlightly(pts: [number, number][], padPx: number): [number, number][] {
  const n = pts.length;
  if (n < 3 || padPx <= 0) return pts;
  // Determine winding (signed area)
  let signed2 = 0;
  for (let i = 0; i < n; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % n];
    signed2 += a[0] * b[1] - b[0] * a[1];
  }
  const sign = signed2 >= 0 ? 1 : -1;

  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n];
    const curr = pts[i];
    const next = pts[(i + 1) % n];

    const e1x = curr[0] - prev[0], e1y = curr[1] - prev[1];
    const l1 = Math.hypot(e1x, e1y) || 1;
    const e2x = next[0] - curr[0], e2y = next[1] - curr[1];
    const l2 = Math.hypot(e2x, e2y) || 1;

    // Outward unit normals for each adjacent edge
    const n1x = (sign * e1y) / l1, n1y = (-sign * e1x) / l1;
    const n2x = (sign * e2y) / l2, n2y = (-sign * e2x) / l2;

    let nx = n1x + n2x;
    let ny = n1y + n2y;
    const nl = Math.hypot(nx, ny);
    if (nl > 1e-4) {
      nx /= nl;
      ny /= nl;
    } else {
      nx = n1x;
      ny = n1y;
    }
    out.push([curr[0] + nx * padPx, curr[1] + ny * padPx]);
  }
  return out;
}

/**
 * Extend `targetPiece` to absorb `gapPolygon`, clipped cleanly against all other
 * pieces so it never overlaps neighbors, then refit smooth Bezier curves.
 */
export function absorbGapIntoPiece(
  targetPiece: Piece,
  gapPolygon: [number, number][],
  otherPieces: Piece[],
  seamTol = 2.5,
): { polygon: [number, number][]; curvePoints: CurvePoint[] } | null {
  const targetFlat = flattenCurves(targetPiece.polygon, targetPiece.curvePoints, 0.35);
  if (targetFlat.length < 3 || gapPolygon.length < 3) return null;

  const dilatedGap = expandRingSlightly(gapPolygon, 1.0);
  let mergedMulti: polygonClipping.MultiPolygon;
  try {
    mergedMulti = polygonClipping.union([toClosedRing(targetFlat)], [toClosedRing(dilatedGap)]);
  } catch {
    return null;
  }

  // Pick the largest outer ring from the union
  let mergedRing: [number, number][] = [];
  let bestArea = -1;
  for (const poly of mergedMulti) {
    if (poly.length === 0) continue;
    const ring = stripDuplicateClose(poly[0] as [number, number][]);
    const area = computePolygonArea(ring);
    if (area > bestArea) {
      bestArea = area;
      mergedRing = ring;
    }
  }
  if (mergedRing.length < 3) return null;

  // Subtract other pieces so the extended piece stays flush against neighbors
  const neighborPolys = otherPieces
    .filter(p => p.id !== targetPiece.id && p.polygon.length >= 3)
    .map(p => flattenCurves(p.polygon, p.curvePoints, 0.35));

  const clipped = neighborPolys.length > 0 ? subtractPolygons(mergedRing, neighborPolys) : mergedRing;
  const finalBase = clipped.length >= 3 ? clipped : mergedRing;

  const fitted = fitSmoothPieceCurves(finalBase, neighborPolys, {
    cornerAngleDeg: 35,
    maxTurnPerSpanDeg: 65,
    seamTolerancePx: seamTol,
    preserveBevels: true,
  });
  return {
    polygon: fitted.polygon,
    curvePoints: fitted.curvePoints,
  };
}

/**
 * Convert an enclosed gap polygon into a clean, curve-fitted standalone piece.
 */
export function createPieceGeometryFromGap(
  gapPolygon: [number, number][],
  existingPieces: Piece[],
  seamTol = 2.5,
): { polygon: [number, number][]; curvePoints: CurvePoint[] } | null {
  if (gapPolygon.length < 3) return null;
  const neighborPolys = existingPieces
    .filter(p => p.polygon.length >= 3)
    .map(p => flattenCurves(p.polygon, p.curvePoints, 0.35));
  const fitted = fitSmoothPieceCurves(gapPolygon, neighborPolys, {
    cornerAngleDeg: 35,
    maxTurnPerSpanDeg: 85,
    seamTolerancePx: seamTol,
    preserveBevels: true,
  });
  if (fitted.polygon.length < 3) return null;
  return {
    polygon: fitted.polygon,
    curvePoints: fitted.curvePoints,
  };
}
