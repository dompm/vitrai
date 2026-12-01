import { describe, expect, it } from 'vitest';
import { runSyntheticContourBenchmark } from './contourFittingBenchmark';

describe('synthetic multi-resolution contour fitting benchmark', () => {
  const results = runSyntheticContourBenchmark();

  it('preserves 100% of true corners across 800px, 1600px, and 4K resolutions', () => {
    for (const scenario of ['800px_med', '1600px_med', '4k_tutorial_large']) {
      const withCorners = results.filter(r => r.scenario === scenario && r.trueCornerCount > 0);
      expect(withCorners.length).toBeGreaterThan(0);
      for (const r of withCorners) {
        expect(r.cornerRecall, `${scenario}/${r.shape} missed true corners`).toBe(1);
      }
    }
  });

  it('invents zero false sharp corners on purely smooth shapes at standard and 4K resolutions', () => {
    // Exclude 3k_small_pane (a 6%-wide 2:1 oval is only ~7px tall in SAM2's 256x256 mask grid)
    const smoothCases = results.filter(r => r.category === 'smooth' && r.scenario !== '3k_small_pane');
    expect(smoothCases.length).toBeGreaterThan(0);
    for (const r of smoothCases) {
      expect(r.falseCorners, `${r.scenario}/${r.shape} invented false corner(s)`).toBe(0);
    }
  });

  it('preserves subtle ~3.5% curved edges between sharp corners without flattening them to straight lines', () => {
    const gentleCases = results.filter(r => r.shape === 'gentle_arc_panel');
    expect(gentleCases.length).toBeGreaterThan(0);
    for (const r of gentleCases) {
      expect(r.curveCount, `${r.scenario}/gentle_arc_panel flattened its subtle curved edge`).toBeGreaterThanOrEqual(1);
    }
  });

  it('keeps anchor counts scale-invariant between 800px and 4K (no high-res anchor explosion)', () => {
    const baseByShape = new Map(
      results.filter(r => r.scenario === '800px_med').map(r => [r.shape, r]),
    );
    for (const r of results.filter(r => r.scenario === '4k_tutorial_large')) {
      const base = baseByShape.get(r.shape)!;
      expect(
        Math.abs(r.anchorCount - base.anchorCount),
        `${r.shape} anchor count drifted from ${base.anchorCount} (800px) to ${r.anchorCount} (4K)`,
      ).toBeLessThanOrEqual(2);
    }
  });

  it('maintains >= 96% average boundary IoU across standard and 4K resolutions', () => {
    for (const scenario of ['800px_med', '1600px_med', '4k_tutorial_large']) {
      const items = results.filter(r => r.scenario === scenario);
      const avgIoU = items.reduce((s, r) => s + r.iou, 0) / items.length;
      expect(avgIoU, `${scenario} average IoU`).toBeGreaterThanOrEqual(0.96);
    }
  });
});
