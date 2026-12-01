import { describe, expect, it } from 'vitest';
import type { Piece, Scale } from '../types';
import {
  absorbGapIntoPiece,
  createPieceGeometryFromGap,
  detectSeamGaps,
} from './seamGaps';

function makePiece(id: string, polygon: [number, number][], sheetId = 's1'): Piece {
  return {
    id,
    label: id,
    polygon,
    glassSheetId: sheetId,
    transform: { x: 0, y: 0, rotation: 0, scale: 1 },
  };
}

const SCALE_10PX_PER_MM: Scale = {
  pxPerUnit: 10,
  unit: 'mm',
  line: { x1: 0, y1: 0, x2: 100, y2: 0 },
};

describe('seamGaps', () => {
  it('detects an enclosed interior gap wider than the threshold and ranks adjacent pieces', () => {
    // 4 frame pieces forming a 200x200 box with a 40x60 px (4x6 mm) interior hole
    const pieces: Piece[] = [
      makePiece('top', [[0, 0], [200, 0], [200, 80], [0, 80]]),
      makePiece('bottom', [[0, 120], [200, 120], [200, 200], [0, 200]]),
      makePiece('left', [[0, 75], [70, 75], [70, 125], [0, 125]]),
      makePiece('right', [[130, 75], [200, 75], [200, 125], [130, 125]]),
    ];

    const gaps = detectSeamGaps(pieces, SCALE_10PX_PER_MM, { minWidthMm: 2.0 });
    expect(gaps).toHaveLength(1);
    const gap = gaps[0];
    expect(gap.maxWidthMm).toBeCloseTo(4.0, 0);
    expect(gap.cx).toBeGreaterThan(70);
    expect(gap.cx).toBeLessThan(130);
    expect(gap.cy).toBeGreaterThan(80);
    expect(gap.cy).toBeLessThan(120);
    expect(gap.adjacentPieces.map(a => a.pieceId).sort()).toEqual(['bottom', 'left', 'right', 'top']);
  });

  it('ignores tiny sub-threshold pinholes below minWidthMm', () => {
    // 10x10 px hole = 1.0 mm wide (well within 2.0 mm threshold)
    const pieces: Piece[] = [
      makePiece('top', [[0, 0], [200, 0], [200, 95], [0, 95]]),
      makePiece('bottom', [[0, 105], [200, 105], [200, 200], [0, 200]]),
      makePiece('left', [[0, 90], [95, 90], [95, 110], [0, 110]]),
      makePiece('right', [[105, 90], [200, 90], [200, 110], [105, 110]]),
    ];

    const gaps = detectSeamGaps(pieces, SCALE_10PX_PER_MM, { minWidthMm: 2.0 });
    expect(gaps).toHaveLength(0);
  });

  it('closes a detected gap when absorbed into an adjacent piece', () => {
    const pieces: Piece[] = [
      makePiece('top', [[0, 0], [200, 0], [200, 80], [0, 80]]),
      makePiece('bottom', [[0, 120], [200, 120], [200, 200], [0, 200]]),
      makePiece('left', [[0, 75], [70, 75], [70, 125], [0, 125]]),
      makePiece('right', [[130, 75], [200, 75], [200, 125], [130, 125]]),
    ];

    const before = detectSeamGaps(pieces, SCALE_10PX_PER_MM, { minWidthMm: 2.0 });
    expect(before).toHaveLength(1);

    const absorbed = absorbGapIntoPiece(pieces[0], before[0].polygon, pieces.slice(1));
    expect(absorbed).not.toBeNull();

    const updatedPieces: Piece[] = [
      { ...pieces[0], polygon: absorbed!.polygon, curvePoints: absorbed!.curvePoints },
      ...pieces.slice(1),
    ];

    const after = detectSeamGaps(updatedPieces, SCALE_10PX_PER_MM, { minWidthMm: 2.0 });
    expect(after).toHaveLength(0);
  });

  it('can create a new standalone piece from a gap polygon and eliminate the gap', () => {
    const pieces: Piece[] = [
      makePiece('top', [[0, 0], [200, 0], [200, 80], [0, 80]]),
      makePiece('bottom', [[0, 120], [200, 120], [200, 200], [0, 200]]),
      makePiece('left', [[0, 75], [70, 75], [70, 125], [0, 125]]),
      makePiece('right', [[130, 75], [200, 75], [200, 125], [130, 125]]),
    ];

    const before = detectSeamGaps(pieces, SCALE_10PX_PER_MM, { minWidthMm: 2.0 });
    expect(before).toHaveLength(1);

    const created = createPieceGeometryFromGap(before[0].polygon, pieces);
    expect(created).not.toBeNull();

    const updatedPieces = [
      ...pieces,
      { ...makePiece('fill', created!.polygon), curvePoints: created!.curvePoints },
    ];
    const after = detectSeamGaps(updatedPieces, SCALE_10PX_PER_MM, { minWidthMm: 2.0 });
    expect(after).toHaveLength(0);
  });
});
