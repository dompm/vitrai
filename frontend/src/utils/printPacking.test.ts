import { describe, expect, it } from 'vitest';
import { packPiecesForPrint, type PackablePieceInput } from './printPacking';

function rectOutline(x: number, y: number, w: number, h: number): [number, number][] {
  return [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
}

describe('packPiecesForPrint', () => {
  const LETTER_W = 215.9;
  const LETTER_H = 279.4;
  const A4_W = 210;
  const A4_H = 297;
  const PX_PER_MM = 100 / 25.4; // 100 px/in

  it('packs 12 pieces across a 20x20 in span onto Letter pages with zero overlaps and within margins', () => {
    const pieces: PackablePieceInput[] = [];
    let idx = 0;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 4; c++) {
        pieces.push({ index: idx++, outlinePx: rectOutline(c * 450, r * 550, 380, 480) });
      }
    }

    const result = packPiecesForPrint(pieces, LETTER_W, LETTER_H, PX_PER_MM);
    expect(result.oversizedIndices).toEqual([]);
    expect(result.placements).toHaveLength(12);
    expect(result.pageCount).toBeGreaterThan(0);
    expect(result.pageCount).toBeLessThan(12);

    // Every placement stays inside printable margins (10 mm left/right/top, 18 mm bottom)
    for (const pl of result.placements) {
      expect(pl.xMm).toBeGreaterThanOrEqual(9.99);
      expect(pl.yMm).toBeGreaterThanOrEqual(9.99);
      expect(pl.xMm + pl.widthMm).toBeLessThanOrEqual(LETTER_W - 9.99);
      expect(pl.yMm + pl.heightMm).toBeLessThanOrEqual(LETTER_H - 17.99);
    }

    // Zero overlaps between placements on the same page
    for (let i = 0; i < result.placements.length; i++) {
      for (let j = i + 1; j < result.placements.length; j++) {
        const a = result.placements[i];
        const b = result.placements[j];
        if (a.pageIndex !== b.pageIndex) continue;
        const separated =
          a.xMm + a.widthMm <= b.xMm + 0.01 ||
          b.xMm + b.widthMm <= a.xMm + 0.01 ||
          a.yMm + a.heightMm <= b.yMm + 0.01 ||
          b.yMm + b.heightMm <= a.yMm + 0.01;
        expect(separated).toBe(true);
      }
    }
  });

  it('rotates a long diagonal bar so it fits on a single Letter page without splitting', () => {
    const L = 950; // 9.5 in
    const W = 80; // 0.8 in
    const c = Math.SQRT1_2;
    const rot = (x: number, y: number): [number, number] => [x * c - y * c, x * c + y * c];
    const diag: PackablePieceInput = {
      index: 0,
      outlinePx: [rot(0, 0), rot(L, 0), rot(L, W), rot(0, W)],
    };

    const result = packPiecesForPrint([diag], LETTER_W, LETTER_H, PX_PER_MM);
    expect(result.oversizedIndices).toEqual([]);
    expect(result.pageCount).toBe(1);
    expect(result.placements).toHaveLength(1);
  });

  it('rotates a wide piece (wider than portrait width, shorter than portrait height) by 90° without clipping', () => {
    // 9.2 in wide x 6.0 in tall: exceeds Letter usable width (7.71 in) at 0°, fits cleanly at 90°
    const widePiece: PackablePieceInput = {
      index: 0,
      outlinePx: rectOutline(0, 0, 920, 600),
    };

    const result = packPiecesForPrint([widePiece], LETTER_W, LETTER_H, PX_PER_MM);
    expect(result.oversizedIndices).toEqual([]);
    expect(result.pageCount).toBe(1);
    expect(result.placements).toHaveLength(1);
    const pl = result.placements[0];
    expect(pl.xMm + pl.widthMm).toBeLessThanOrEqual(LETTER_W - 9.99);
    expect(pl.yMm + pl.heightMm).toBeLessThanOrEqual(LETTER_H - 17.99);
  });

  it('separates oversized pieces while still packing fitting pieces', () => {
    const pieces: PackablePieceInput[] = [
      { index: 0, outlinePx: rectOutline(0, 0, 1400, 1400) }, // 14 x 14 in (oversized)
      { index: 1, outlinePx: rectOutline(1500, 0, 200, 200) }, // 2 x 2 in (fits)
    ];

    const result = packPiecesForPrint(pieces, A4_W, A4_H, PX_PER_MM);
    expect(result.oversizedIndices).toEqual([0]);
    expect(result.pageCount).toBe(1);
    expect(result.placements.map(p => p.pieceIndex)).toEqual([1]);
  });
});
