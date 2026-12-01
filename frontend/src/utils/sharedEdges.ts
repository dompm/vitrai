import type { CurvePoint, Piece } from '../types';
import { evaluateCubicBezier, isCubicCurvePoint } from './geometry';

export interface TwinEdgeMatch {
  pieceId: string;
  edgeIdx: number;
  /** True when neighbor edge runs B0->B1 opposite to A0->A1 (standard consistent winding). */
  reversed: boolean;
}

export interface CoupledPieceGeometryUpdate {
  id: string;
  polygon: [number, number][];
  curvePoints: CurvePoint[];
  anchorTypes?: ('corner' | 'smooth')[];
}

const ENDPOINT_TOL_PX = 2.5;
const MIDPOINT_TOL_PX = 3.5;

function dist(a: [number, number], b: [number, number]): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1]);
}

function edgeMidpoint(
  a: [number, number],
  b: [number, number],
  cp?: CurvePoint,
): [number, number] {
  if (!cp) return [(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5];
  if (isCubicCurvePoint(cp)) {
    return evaluateCubicBezier(a, cp.ctrl, cp.ctrl2, b, 0.5);
  }
  return [
    0.25 * a[0] + 0.5 * cp.ctrl[0] + 0.25 * b[0],
    0.25 * a[1] + 0.5 * cp.ctrl[1] + 0.25 * b[1],
  ];
}

function curvesEqual(a?: CurvePoint, b?: CurvePoint, eps = 1e-4): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const aCubic = isCubicCurvePoint(a);
  const bCubic = isCubicCurvePoint(b);
  if (aCubic !== bCubic) return false;
  if (dist(a.ctrl, b.ctrl) > eps) return false;
  if (aCubic && bCubic && dist(a.ctrl2, b.ctrl2) > eps) return false;
  return true;
}

/**
 * Mirror a CurvePoint from edge A onto its twin edge B (preserving exact curve geometry).
 * For reversed cubic curves, ctrl and ctrl2 swap; for quadratic curves, ctrl is unchanged.
 */
export function mirrorCurvePoint(
  sourceCurve: CurvePoint | undefined,
  targetEdgeIdx: number,
  reversed: boolean,
): CurvePoint | undefined {
  if (!sourceCurve) return undefined;
  if (isCubicCurvePoint(sourceCurve)) {
    return reversed
      ? {
          edgeIdx: targetEdgeIdx,
          kind: 'cubic',
          ctrl: [sourceCurve.ctrl2[0], sourceCurve.ctrl2[1]],
          ctrl2: [sourceCurve.ctrl[0], sourceCurve.ctrl[1]],
        }
      : {
          edgeIdx: targetEdgeIdx,
          kind: 'cubic',
          ctrl: [sourceCurve.ctrl[0], sourceCurve.ctrl[1]],
          ctrl2: [sourceCurve.ctrl2[0], sourceCurve.ctrl2[1]],
        };
  }
  return {
    edgeIdx: targetEdgeIdx,
    ...(sourceCurve.kind ? { kind: sourceCurve.kind } : {}),
    ctrl: [sourceCurve.ctrl[0], sourceCurve.ctrl[1]],
  };
}

function setEdgeCurve(
  curves: CurvePoint[],
  edgeIdx: number,
  nextCurve: CurvePoint | undefined,
): CurvePoint[] {
  const filtered = curves.filter(c => c.edgeIdx !== edgeIdx);
  if (nextCurve) filtered.push(nextCurve);
  return filtered;
}

/**
 * Find the neighboring piece edge that shares the exact same seam as `(sourcePiece, edgeIdx)`.
 * Checks both endpoints and curve midpoint so opposite arcs of a 2-vertex lens don't collide.
 */
export function findTwinEdge(
  pieces: Piece[],
  sourcePieceId: string,
  edgeIdx: number,
  endpointTol = ENDPOINT_TOL_PX,
): TwinEdgeMatch | null {
  const src = pieces.find(p => p.id === sourcePieceId);
  if (!src || src.polygon.length < 2) return null;

  const nA = src.polygon.length;
  const a0 = src.polygon[edgeIdx];
  const a1 = src.polygon[(edgeIdx + 1) % nA];
  const cpA = (src.curvePoints ?? []).find(c => c.edgeIdx === edgeIdx);
  const midA = edgeMidpoint(a0, a1, cpA);

  let best: (TwinEdgeMatch & { score: number }) | null = null;

  for (const other of pieces) {
    if (other.id === sourcePieceId || other.polygon.length < 2) continue;
    const nB = other.polygon.length;
    const otherCurves = new Map((other.curvePoints ?? []).map(c => [c.edgeIdx, c]));

    for (let j = 0; j < nB; j++) {
      const b0 = other.polygon[j];
      const b1 = other.polygon[(j + 1) % nB];

      const revD = Math.max(dist(a0, b1), dist(a1, b0));
      const sameD = Math.max(dist(a0, b0), dist(a1, b1));

      let reversed: boolean;
      let endErr: number;
      if (revD <= endpointTol && revD <= sameD) {
        reversed = true;
        endErr = revD;
      } else if (sameD <= endpointTol) {
        reversed = false;
        endErr = sameD;
      } else {
        continue;
      }

      const midB = edgeMidpoint(b0, b1, otherCurves.get(j));
      const midErr = dist(midA, midB);
      if (midErr > MIDPOINT_TOL_PX) continue;

      const score = endErr + midErr;
      if (!best || score < best.score) {
        best = { pieceId: other.id, edgeIdx: j, reversed, score };
      }
    }
  }

  return best ? { pieceId: best.pieceId, edgeIdx: best.edgeIdx, reversed: best.reversed } : null;
}

/**
 * When curves on `editedPieceId` change (handle drag, edge bend, handle retract,
 * smooth/corner toggle), mirror every changed shared edge onto its twin neighbor
 * so the shared seam moves as one curve without opening gaps or triggering clipping.
 */
export function propagateSharedCurveEdits(
  pieces: Piece[],
  editedPieceId: string,
  nextCurvePoints: CurvePoint[],
): CoupledPieceGeometryUpdate[] {
  const src = pieces.find(p => p.id === editedPieceId);
  if (!src) return [];

  const prevMap = new Map((src.curvePoints ?? []).map(c => [c.edgeIdx, c]));
  const nextMap = new Map(nextCurvePoints.map(c => [c.edgeIdx, c]));
  const updatesByPiece = new Map<string, CoupledPieceGeometryUpdate>();

  for (let i = 0; i < src.polygon.length; i++) {
    const prevCp = prevMap.get(i);
    const nextCp = nextMap.get(i);
    if (curvesEqual(prevCp, nextCp)) continue;

    const twin = findTwinEdge(pieces, editedPieceId, i);
    if (!twin) continue;

    const neighbor = pieces.find(p => p.id === twin.pieceId);
    if (!neighbor) continue;

    const existing = updatesByPiece.get(neighbor.id) ?? {
      id: neighbor.id,
      polygon: neighbor.polygon,
      curvePoints: [...(neighbor.curvePoints ?? [])],
      anchorTypes: neighbor.anchorTypes ? [...neighbor.anchorTypes] : undefined,
    };

    const mirrored = mirrorCurvePoint(nextCp, twin.edgeIdx, twin.reversed);
    existing.curvePoints = setEdgeCurve(existing.curvePoints, twin.edgeIdx, mirrored);
    updatesByPiece.set(neighbor.id, existing);
  }

  return Array.from(updatesByPiece.values());
}

/**
 * When `editedPieceId` undergoes a vertex drag, edge split (vertex insertion),
 * or curve-preserving vertex deletion, propagate the matching topological edit
 * onto any neighboring pieces sharing that vertex/edge.
 */
export function propagateSharedTopologyEdit(
  pieces: Piece[],
  editedPieceId: string,
  nextPolygon: [number, number][],
  nextCurvePoints: CurvePoint[],
  nextAnchorTypes?: ('corner' | 'smooth')[],
  coupledMove?: { origin: [number, number]; target: [number, number] },
): CoupledPieceGeometryUpdate[] {
  const src = pieces.find(p => p.id === editedPieceId);
  if (!src) return [];

  // Case 1: Vertex drag (same vertex count, coupledMove supplied)
  if (coupledMove && nextPolygon.length === src.polygon.length) {
    const [ox, oy] = coupledMove.origin;
    const [tx, ty] = coupledMove.target;
    const dx = tx - ox;
    const dy = ty - oy;
    if (Math.hypot(dx, dy) <= 1e-3) return [];

    const movedIdx = src.polygon.findIndex(([vx, vy]) => Math.hypot(vx - ox, vy - oy) <= ENDPOINT_TOL_PX);
    const updatesByPiece = new Map<string, CoupledPieceGeometryUpdate>();

    for (const other of pieces) {
      if (other.id === editedPieceId) continue;
      const vIdx = other.polygon.findIndex(([vx, vy]) => Math.hypot(vx - ox, vy - oy) <= ENDPOINT_TOL_PX);
      if (vIdx < 0) continue;

      const n = other.polygon.length;
      const prevEdge = (vIdx - 1 + n) % n;
      const nextPoly = [...other.polygon];
      nextPoly[vIdx] = [tx, ty];

      // Translate neighbor's attached handles by delta first
      const nextCurves = (other.curvePoints ?? []).map(cp => {
        if (isCubicCurvePoint(cp)) {
          if (cp.edgeIdx === vIdx) {
            return { ...cp, ctrl: [cp.ctrl[0] + dx, cp.ctrl[1] + dy] as [number, number] };
          }
          if (cp.edgeIdx === prevEdge) {
            return { ...cp, ctrl2: [cp.ctrl2[0] + dx, cp.ctrl2[1] + dy] as [number, number] };
          }
          return cp;
        }
        if (cp.edgeIdx === vIdx || cp.edgeIdx === prevEdge) {
          return { ...cp, ctrl: [cp.ctrl[0] + dx * 0.5, cp.ctrl[1] + dy * 0.5] as [number, number] };
        }
        return cp;
      });

      updatesByPiece.set(other.id, {
        id: other.id,
        polygon: nextPoly,
        curvePoints: nextCurves,
        anchorTypes: other.anchorTypes ? [...other.anchorTypes] : undefined,
      });
    }

    // Also mirror the edited piece's two incident edges onto their twins so curves stay bit-exact
    if (movedIdx >= 0) {
      const nSrc = src.polygon.length;
      const incidentEdges = [(movedIdx - 1 + nSrc) % nSrc, movedIdx];
      const nextCurveMap = new Map(nextCurvePoints.map(c => [c.edgeIdx, c]));
      for (const ei of incidentEdges) {
        const twin = findTwinEdge(pieces, editedPieceId, ei);
        if (!twin) continue;
        const upd = updatesByPiece.get(twin.pieceId);
        if (!upd) continue;
        const mirrored = mirrorCurvePoint(nextCurveMap.get(ei), twin.edgeIdx, twin.reversed);
        upd.curvePoints = setEdgeCurve(upd.curvePoints, twin.edgeIdx, mirrored);
      }
    }

    return Array.from(updatesByPiece.values());
  }

  // Case 2: Edge split / single vertex insertion (nextPolygon.length === src.polygon.length + 1)
  if (nextPolygon.length === src.polygon.length + 1) {
    const nPrev = src.polygon.length;
    // Find the inserted index k where prev[0..k-1] matches next[0..k-1] and prev[k..n-1] matches next[k+1..n]
    let insertedAt = -1;
    for (let k = 1; k <= nPrev; k++) {
      let ok = true;
      for (let i = 0; i < k; i++) {
        if (dist(src.polygon[i], nextPolygon[i]) > 1e-2) { ok = false; break; }
      }
      if (!ok) continue;
      for (let i = k; i < nPrev; i++) {
        if (dist(src.polygon[i], nextPolygon[i + 1]) > 1e-2) { ok = false; break; }
      }
      if (ok) { insertedAt = k; break; }
    }
    if (insertedAt < 0) return [];

    const splitEdgeIdx = (insertedAt - 1 + nPrev) % nPrev;
    const twin = findTwinEdge(pieces, editedPieceId, splitEdgeIdx);
    if (!twin) return [];

    const neighbor = pieces.find(p => p.id === twin.pieceId);
    if (!neighbor) return [];

    const insertedPt: [number, number] = [nextPolygon[insertedAt][0], nextPolygon[insertedAt][1]];
    const nInsertAt = twin.edgeIdx + 1;
    const nPoly = [...neighbor.polygon];
    nPoly.splice(nInsertAt, 0, insertedPt);

    const nAnchorTypes = neighbor.anchorTypes?.length === neighbor.polygon.length
      ? [...neighbor.anchorTypes]
      : neighbor.polygon.map(() => 'corner' as const);
    nAnchorTypes.splice(nInsertAt, 0, nextAnchorTypes?.[insertedAt] ?? 'corner');

    // Shift neighbor curves after twin.edgeIdx by +1 and remove old twin.edgeIdx
    let nCurves: CurvePoint[] = (neighbor.curvePoints ?? [])
      .filter(c => c.edgeIdx !== twin.edgeIdx)
      .map(c => (c.edgeIdx > twin.edgeIdx ? { ...c, edgeIdx: c.edgeIdx + 1 } : c));

    const firstHalfSrc = nextCurvePoints.find(c => c.edgeIdx === splitEdgeIdx);
    const secondHalfSrc = nextCurvePoints.find(c => c.edgeIdx === insertedAt);

    // If reversed, neighbor's first half (B0 -> M) corresponds to source's second half (M -> A1),
    // and neighbor's second half (M -> B1) corresponds to source's first half (A0 -> M).
    const nFirst = mirrorCurvePoint(twin.reversed ? secondHalfSrc : firstHalfSrc, twin.edgeIdx, twin.reversed);
    const nSecond = mirrorCurvePoint(twin.reversed ? firstHalfSrc : secondHalfSrc, twin.edgeIdx + 1, twin.reversed);

    nCurves = setEdgeCurve(nCurves, twin.edgeIdx, nFirst);
    nCurves = setEdgeCurve(nCurves, twin.edgeIdx + 1, nSecond);

    return [{
      id: neighbor.id,
      polygon: nPoly,
      curvePoints: nCurves,
      anchorTypes: nAnchorTypes,
    }];
  }

  // Case 3: Single vertex deletion (nextPolygon.length === src.polygon.length - 1)
  if (nextPolygon.length === src.polygon.length - 1 && nextPolygon.length >= 3) {
    const nPrev = src.polygon.length;
    let deletedIdx = -1;
    for (let k = 0; k < nPrev; k++) {
      let ok = true;
      for (let i = 0; i < k; i++) {
        if (dist(src.polygon[i], nextPolygon[i]) > 1e-2) { ok = false; break; }
      }
      if (!ok) continue;
      for (let i = k + 1; i < nPrev; i++) {
        if (dist(src.polygon[i], nextPolygon[i - 1]) > 1e-2) { ok = false; break; }
      }
      if (ok) { deletedIdx = k; break; }
    }
    if (deletedIdx < 0) return [];

    const prevEdge = (deletedIdx - 1 + nPrev) % nPrev;
    const twinPrev = findTwinEdge(pieces, editedPieceId, prevEdge);
    const twinNext = findTwinEdge(pieces, editedPieceId, deletedIdx);
    if (!twinPrev || !twinNext || twinPrev.pieceId !== twinNext.pieceId || twinPrev.reversed !== twinNext.reversed) {
      return [];
    }

    const neighbor = pieces.find(p => p.id === twinPrev.pieceId);
    if (!neighbor || neighbor.polygon.length <= 3) return [];

    const nLen = neighbor.polygon.length;
    const deletedPt = src.polygon[deletedIdx];
    const nDelIdx = neighbor.polygon.findIndex(pt => dist(pt, deletedPt) <= ENDPOINT_TOL_PX);
    if (nDelIdx < 0) return [];

    // Verify the two twin edges are indeed the two edges incident to nDelIdx
    const nPrevEdge = (nDelIdx - 1 + nLen) % nLen;
    const twinSet = new Set([twinPrev.edgeIdx, twinNext.edgeIdx]);
    if (!twinSet.has(nPrevEdge) || !twinSet.has(nDelIdx)) return [];

    const nPoly = neighbor.polygon.filter((_, idx) => idx !== nDelIdx);
    const nAnchorTypes = neighbor.anchorTypes?.length === nLen
      ? neighbor.anchorTypes.filter((_, idx) => idx !== nDelIdx)
      : undefined;

    const mergedEdgeIdxSrc = deletedIdx === 0 ? nextPolygon.length - 1 : deletedIdx - 1;
    const mergedEdgeIdxN = nDelIdx === 0 ? nPoly.length - 1 : nDelIdx - 1;

    let nCurves: CurvePoint[] = (neighbor.curvePoints ?? [])
      .filter(c => c.edgeIdx !== nPrevEdge && c.edgeIdx !== nDelIdx)
      .map(c => (c.edgeIdx > nDelIdx ? { ...c, edgeIdx: c.edgeIdx - 1 } : c));

    const mergedSrcCurve = nextCurvePoints.find(c => c.edgeIdx === mergedEdgeIdxSrc);
    const mirroredMerged = mirrorCurvePoint(mergedSrcCurve, mergedEdgeIdxN, twinPrev.reversed);
    nCurves = setEdgeCurve(nCurves, mergedEdgeIdxN, mirroredMerged);

    return [{
      id: neighbor.id,
      polygon: nPoly,
      curvePoints: nCurves,
      anchorTypes: nAnchorTypes,
    }];
  }

  return [];
}
