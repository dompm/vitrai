import { describe, expect, it } from 'vitest';
import type { CurvePoint, Piece } from '../types';
import {
  bendEdgeMidpointToCubic,
  deletePieceVertex,
  evaluateCubicBezier,
  isCubicCurvePoint,
  splitCubicBezier,
} from './geometry';
import {
  findTwinEdge,
  mirrorCurvePoint,
  propagateSharedCurveEdits,
  propagateSharedTopologyEdit,
} from './sharedEdges';

function makePiece(
  id: string,
  polygon: [number, number][],
  curvePoints: CurvePoint[] = [],
  anchorTypes?: ('corner' | 'smooth')[],
): Piece {
  return {
    id,
    label: id,
    polygon,
    curvePoints,
    anchorTypes: anchorTypes ?? polygon.map(() => 'corner'),
    glassSheetId: 's1',
    transform: { x: 0, y: 0, rotation: 0, scale: 1 },
  };
}

describe('sharedEdges', () => {
  it('finds reversed twin edge between two adjacent pieces sharing a seam', () => {
    // Left square [0,0]->[100,0]->[100,100]->[0,100] (edge 1 is (100,0)->(100,100))
    // Right square [100,0]->[200,0]->[200,100]->[100,100] (edge 3 is (100,100)->(100,0))
    const left = makePiece('left', [[0, 0], [100, 0], [100, 100], [0, 100]]);
    const right = makePiece('right', [[100, 0], [200, 0], [200, 100], [100, 100]]);

    const twin = findTwinEdge([left, right], 'left', 1);
    expect(twin).toEqual({ pieceId: 'right', edgeIdx: 3, reversed: true });
  });

  it('mirrors cubic curve edits onto the twin neighbor edge with reversed control points', () => {
    const left = makePiece('left', [[0, 0], [100, 0], [100, 100], [0, 100]]);
    const right = makePiece('right', [[100, 0], [200, 0], [200, 100], [100, 100]]);

    // Bend left's shared edge 1 outward into right
    const leftCurve = bendEdgeMidpointToCubic(1, left.polygon[1], left.polygon[2], undefined, [125, 50]);
    const updates = propagateSharedCurveEdits([left, right], 'left', [leftCurve]);

    expect(updates).toHaveLength(1);
    expect(updates[0].id).toBe('right');
    const rightCurve = updates[0].curvePoints.find(c => c.edgeIdx === 3);
    expect(rightCurve).toBeDefined();
    expect(isCubicCurvePoint(rightCurve!)).toBe(true);

    // Sample both edges in opposite directions and verify they trace the exact same curve!
    if (isCubicCurvePoint(leftCurve) && isCubicCurvePoint(rightCurve!)) {
      for (const t of [0.25, 0.5, 0.75]) {
        const pL = evaluateCubicBezier(left.polygon[1], leftCurve.ctrl, leftCurve.ctrl2, left.polygon[2], t);
        const pR = evaluateCubicBezier(right.polygon[3], rightCurve.ctrl, rightCurve.ctrl2, right.polygon[0], 1 - t);
        expect(pL[0]).toBeCloseTo(pR[0], 4);
        expect(pL[1]).toBeCloseTo(pR[1], 4);
      }
    }
  });

  it('does not confuse opposite arcs of a 2-vertex lens as twins', () => {
    const lensCurveA: CurvePoint = { edgeIdx: 0, kind: 'cubic', ctrl: [40, -40], ctrl2: [60, -40] };
    const lensCurveB: CurvePoint = { edgeIdx: 1, kind: 'cubic', ctrl: [60, 40], ctrl2: [40, 40] };
    const lens = makePiece('lens', [[0, 0], [100, 0]], [lensCurveA, lensCurveB]);
    const topNeighbor = makePiece(
      'top',
      [[0, -100], [100, -100], [100, 0], [0, 0]],
      [mirrorCurvePoint(lensCurveA, 2, true)!],
    );

    // Lens edge 0 (top arc) matches topNeighbor edge 2
    expect(findTwinEdge([lens, topNeighbor], 'lens', 0)).toEqual({
      pieceId: 'top',
      edgeIdx: 2,
      reversed: true,
    });
    // Lens edge 1 (bottom arc) must NOT match topNeighbor edge 2 even though endpoints match!
    expect(findTwinEdge([lens, topNeighbor], 'lens', 1)).toBeNull();
  });

  it('splits the twin edge on the neighbor when inserting a vertex on a shared curved edge', () => {
    const cLeft: CurvePoint = { edgeIdx: 1, kind: 'cubic', ctrl: [120, 30], ctrl2: [120, 70] };
    const cRight = mirrorCurvePoint(cLeft, 3, true)!;
    const left = makePiece('left', [[0, 0], [100, 0], [100, 100], [0, 100]], [cLeft]);
    const right = makePiece('right', [[100, 0], [200, 0], [200, 100], [100, 100]], [cRight]);

    const [firstHalf, secondHalf] = splitCubicBezier(
      { start: left.polygon[1], ctrl1: cLeft.ctrl, ctrl2: cLeft.ctrl2!, end: left.polygon[2] },
      0.5,
    );
    const nextPoly: [number, number][] = [
      left.polygon[0],
      left.polygon[1],
      firstHalf.end,
      left.polygon[2],
      left.polygon[3],
    ];
    const nextCurves: CurvePoint[] = [
      { edgeIdx: 1, kind: 'cubic', ctrl: firstHalf.ctrl1, ctrl2: firstHalf.ctrl2 },
      { edgeIdx: 2, kind: 'cubic', ctrl: secondHalf.ctrl1, ctrl2: secondHalf.ctrl2 },
    ];
    const nextTypes: ('corner' | 'smooth')[] = ['corner', 'corner', 'smooth', 'corner', 'corner'];

    const updates = propagateSharedTopologyEdit(
      [left, right],
      'left',
      nextPoly,
      nextCurves,
      nextTypes,
    );

    expect(updates).toHaveLength(1);
    expect(updates[0].id).toBe('right');
    expect(updates[0].polygon).toHaveLength(5);
    // The inserted midpoint must appear identically in right's polygon at index 4
    expect(updates[0].polygon[4][0]).toBeCloseTo(firstHalf.end[0], 4);
    expect(updates[0].polygon[4][1]).toBeCloseTo(firstHalf.end[1], 4);
    // Both halves of the split seam must be twin curves
    const nextLeft = makePiece('left', nextPoly, nextCurves, nextTypes);
    const nextRight = makePiece('right', updates[0].polygon, updates[0].curvePoints, updates[0].anchorTypes);
    expect(findTwinEdge([nextLeft, nextRight], 'left', 1)).toEqual({ pieceId: 'right', edgeIdx: 4, reversed: true });
    expect(findTwinEdge([nextLeft, nextRight], 'left', 2)).toEqual({ pieceId: 'right', edgeIdx: 3, reversed: true });
  });

  it('deletes the matching vertex and mirrors the merged curve on the neighbor', () => {
    // Two 5-vertex pieces sharing a 2-segment curved seam meeting at (110, 50)
    const cL1: CurvePoint = { edgeIdx: 1, kind: 'cubic', ctrl: [106, 15], ctrl2: [110, 35] };
    const cL2: CurvePoint = { edgeIdx: 2, kind: 'cubic', ctrl: [110, 65], ctrl2: [106, 85] };
    const left = makePiece(
      'left',
      [[0, 0], [100, 0], [110, 50], [100, 100], [0, 100]],
      [cL1, cL2],
    );
    const right = makePiece(
      'right',
      [[100, 0], [200, 0], [200, 100], [100, 100], [110, 50]],
      [mirrorCurvePoint(cL2, 3, true)!, mirrorCurvePoint(cL1, 4, true)!],
    );

    const del = deletePieceVertex(left.polygon, left.curvePoints ?? [], left.anchorTypes, 2);
    expect(del).not.toBeNull();

    const updates = propagateSharedTopologyEdit(
      [left, right],
      'left',
      del!.polygon,
      del!.curvePoints,
      del!.anchorTypes,
    );

    expect(updates).toHaveLength(1);
    expect(updates[0].id).toBe('right');
    expect(updates[0].polygon).toHaveLength(4);

    // Merged seam on left (edge 1) and right (edge 3) must remain exact twins
    const nextLeft = makePiece('left', del!.polygon, del!.curvePoints, del!.anchorTypes);
    const nextRight = makePiece('right', updates[0].polygon, updates[0].curvePoints, updates[0].anchorTypes);
    expect(findTwinEdge([nextLeft, nextRight], 'left', 1)).toEqual({
      pieceId: 'right',
      edgeIdx: 3,
      reversed: true,
    });
  });
});
