export interface PackablePieceInput {
  index: number;
  /** Dense piece outline in pattern pixel coordinates. */
  outlinePx: [number, number][];
}

export interface PackedPiecePlacement {
  pieceIndex: number;
  pageIndex: number;
  /** Top-left corner of the rotated piece bounding box on the page (mm). */
  xMm: number;
  yMm: number;
  widthMm: number;
  heightMm: number;
  /** Rotation in radians applied around origin before translating to (xMm, yMm). */
  rotationRad: number;
  /** Minimum X/Y of the rotated piece in mm (so svg translate = (xMm - minXMm, yMm - minYMm)). */
  minXMm: number;
  minYMm: number;
}

export interface PrintPackingResult {
  pageCount: number;
  placements: PackedPiecePlacement[];
  oversizedIndices: number[];
}

export interface PrintPackingOptions {
  marginMm?: number;
  gapMm?: number;
}

const DEFAULT_MARGIN_MM = 10;
const DEFAULT_GAP_MM = 5;

function rotatePoint(x: number, y: number, cos: number, sin: number): [number, number] {
  return [x * cos - y * sin, x * sin + y * cos];
}

function rotatedBounds(pts: [number, number][], angleRad: number) {
  const cos = Math.cos(angleRad);
  const sin = Math.sin(angleRad);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < pts.length; i++) {
    const [rx, ry] = rotatePoint(pts[i][0], pts[i][1], cos, sin);
    if (rx < minX) minX = rx;
    if (ry < minY) minY = ry;
    if (rx > maxX) maxX = rx;
    if (ry > maxY) maxY = ry;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function convexHull(pts: [number, number][]): [number, number][] {
  if (pts.length <= 3) return pts;
  const sorted = [...pts].sort((a, b) => (a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1]));
  const cross = (o: [number, number], a: [number, number], b: [number, number]) =>
    (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

  const lower: [number, number][] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: [number, number][] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function findOptimalRotation(pts: [number, number][], maxW: number, maxH: number) {
  const hull = convexHull(pts);
  const candidates: number[] = [0, Math.PI / 2];
  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    candidates.push(-Math.atan2(b[1] - a[1], b[0] - a[0]));
  }

  const zeroBounds = rotatedBounds(pts, 0);
  const zeroFits =
    (zeroBounds.width <= maxW && zeroBounds.height <= maxH) ||
    (zeroBounds.height <= maxW && zeroBounds.width <= maxH);

  let bestAngle = 0;
  let bestBounds = zeroBounds;
  let bestFits = zeroFits;
  let bestArea = zeroBounds.width * zeroBounds.height;

  for (const ang of candidates) {
    const b = rotatedBounds(pts, ang);
    const fits =
      (b.width <= maxW && b.height <= maxH) ||
      (b.height <= maxW && b.width <= maxH);
    const area = b.width * b.height;

    if (fits && !bestFits) {
      bestFits = true;
      bestAngle = ang;
      bestBounds = b;
      bestArea = area;
    } else if (fits === bestFits && area < bestArea * 0.995) {
      bestAngle = ang;
      bestBounds = b;
      bestArea = area;
    }
  }

  // Keep 0° if it already fits and is within 5% of the optimal bounding box area
  if (bestAngle !== 0 && zeroFits && zeroBounds.width * zeroBounds.height <= bestArea * 1.05) {
    return { angleRad: 0, bounds: zeroBounds, fits: true };
  }

  return { angleRad: bestAngle, bounds: bestBounds, fits: bestFits };
}

interface FreeRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

class MaxRectsBin {
  freeRects: FreeRect[];

  constructor(width: number, height: number) {
    this.freeRects = [{ x: 0, y: 0, w: width, h: height }];
  }

  findBest(w: number, h: number) {
    let best: {
      x: number;
      y: number;
      rotated90: boolean;
      shortSideFit: number;
      longSideFit: number;
    } | null = null;

    for (const r of this.freeRects) {
      if (r.w >= w && r.h >= h) {
        const shortSideFit = Math.min(r.w - w, r.h - h);
        const longSideFit = Math.max(r.w - w, r.h - h);
        if (
          !best ||
          shortSideFit < best.shortSideFit ||
          (shortSideFit === best.shortSideFit && longSideFit < best.longSideFit)
        ) {
          best = { x: r.x, y: r.y, rotated90: false, shortSideFit, longSideFit };
        }
      }
      if (r.w >= h && r.h >= w) {
        const shortSideFit = Math.min(r.w - h, r.h - w);
        const longSideFit = Math.max(r.w - h, r.h - w);
        if (
          !best ||
          shortSideFit < best.shortSideFit ||
          (shortSideFit === best.shortSideFit && longSideFit < best.longSideFit)
        ) {
          best = { x: r.x, y: r.y, rotated90: true, shortSideFit, longSideFit };
        }
      }
    }
    return best;
  }

  place(x: number, y: number, w: number, h: number) {
    const next: FreeRect[] = [];
    for (const r of this.freeRects) {
      if (x >= r.x + r.w || x + w <= r.x || y >= r.y + r.h || y + h <= r.y) {
        next.push(r);
        continue;
      }
      if (x > r.x) next.push({ x: r.x, y: r.y, w: x - r.x, h: r.h });
      if (x + w < r.x + r.w) next.push({ x: x + w, y: r.y, w: r.x + r.w - (x + w), h: r.h });
      if (y > r.y) next.push({ x: r.x, y: r.y, w: r.w, h: y - r.y });
      if (y + h < r.y + r.h) next.push({ x: r.x, y: y + h, w: r.w, h: r.y + r.h - (y + h) });
    }

    this.freeRects = next.filter(
      (a, i) =>
        !next.some(
          (b, j) =>
            i !== j &&
            a.x >= b.x - 1e-6 &&
            a.y >= b.y - 1e-6 &&
            a.x + a.w <= b.x + b.w + 1e-6 &&
            a.y + a.h <= b.y + b.h + 1e-6,
        ),
    );
  }
}

/**
 * Pack pieces onto printable pages at exact 1:1 physical scale so no fitting
 * piece is ever split across page boundaries.
 */
export function packPiecesForPrint(
  pieces: PackablePieceInput[],
  pageWMm: number,
  pageHMm: number,
  pxPerMm: number,
  options: PrintPackingOptions = {},
): PrintPackingResult {
  const marginMm = options.marginMm ?? DEFAULT_MARGIN_MM;
  const gapMm = options.gapMm ?? DEFAULT_GAP_MM;
  const usableW = pageWMm - marginMm * 2;
  // Reserve extra bottom margin for footer + 1:1 scale check bar
  const bottomReserveMm = marginMm + 8;
  const usableH = pageHMm - marginMm - bottomReserveMm;

  if (usableW <= 0 || usableH <= 0 || pxPerMm <= 0 || pieces.length === 0) {
    return { pageCount: 0, placements: [], oversizedIndices: [] };
  }

  const mmPerPx = 1 / pxPerMm;

  interface Prepared {
    index: number;
    outlineMm: [number, number][];
    baseAngleRad: number;
    widthMm: number;
    heightMm: number;
    fits: boolean;
  }

  const prepared: Prepared[] = pieces.map(p => {
    const outlineMm: [number, number][] = p.outlinePx.map(([x, y]) => [x * mmPerPx, y * mmPerPx]);
    const opt = findOptimalRotation(outlineMm, usableW, usableH);
    return {
      index: p.index,
      outlineMm,
      baseAngleRad: opt.angleRad,
      widthMm: opt.bounds.width,
      heightMm: opt.bounds.height,
      fits: opt.fits,
    };
  });

  const fitting = prepared.filter(p => p.fits);
  const oversizedIndices = prepared.filter(p => !p.fits).map(p => p.index);

  fitting.sort((a, b) => {
    const maxDiff = Math.max(b.widthMm, b.heightMm) - Math.max(a.widthMm, a.heightMm);
    if (Math.abs(maxDiff) > 0.5) return maxDiff;
    return b.widthMm * b.heightMm - a.widthMm * a.heightMm;
  });

  const bins: MaxRectsBin[] = [];
  const placements: PackedPiecePlacement[] = [];

  for (const prep of fitting) {
    const packW = prep.widthMm + gapMm;
    const packH = prep.heightMm + gapMm;

    let chosenBin = -1;
    let chosenFit: ReturnType<MaxRectsBin['findBest']> = null;

    for (let bi = 0; bi < bins.length; bi++) {
      const fit = bins[bi].findBest(packW, packH) ?? bins[bi].findBest(prep.widthMm, prep.heightMm);
      if (
        fit &&
        (!chosenFit ||
          fit.shortSideFit < chosenFit.shortSideFit ||
          (fit.shortSideFit === chosenFit.shortSideFit && fit.longSideFit < chosenFit.longSideFit))
      ) {
        chosenBin = bi;
        chosenFit = fit;
      }
    }

    if (chosenBin === -1 || !chosenFit) {
      const newBin = new MaxRectsBin(usableW, usableH);
      chosenFit = newBin.findBest(packW, packH) ?? newBin.findBest(prep.widthMm, prep.heightMm);
      if (!chosenFit) {
        oversizedIndices.push(prep.index);
        continue;
      }
      bins.push(newBin);
      chosenBin = bins.length - 1;
    }

    const placedW = chosenFit.rotated90 ? prep.heightMm : prep.widthMm;
    const placedH = chosenFit.rotated90 ? prep.widthMm : prep.heightMm;
    const reserveW = Math.min(usableW - chosenFit.x, placedW + gapMm);
    const reserveH = Math.min(usableH - chosenFit.y, placedH + gapMm);
    bins[chosenBin].place(chosenFit.x, chosenFit.y, reserveW, reserveH);

    const finalAngleRad = chosenFit.rotated90 ? prep.baseAngleRad + Math.PI / 2 : prep.baseAngleRad;
    const finalBounds = rotatedBounds(prep.outlineMm, finalAngleRad);

    placements.push({
      pieceIndex: prep.index,
      pageIndex: chosenBin,
      xMm: marginMm + chosenFit.x,
      yMm: marginMm + chosenFit.y,
      widthMm: finalBounds.width,
      heightMm: finalBounds.height,
      rotationRad: finalAngleRad,
      minXMm: finalBounds.minX,
      minYMm: finalBounds.minY,
    });
  }

  return {
    pageCount: bins.length,
    placements,
    oversizedIndices,
  };
}
