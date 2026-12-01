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

  it('invents zero false sharp corners on purely smooth shapes at every resolution', () => {
    const smoothCases = results.filter(r => r.category === 'smooth');
    expect(smoothCases.length).toBeGreaterThan(0);
    for (const r of smoothCases) {
      expect(r.falseCorners, `${r.scenario}/${r.shape} invented false corner(s)`).toBe(0);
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
      ).toBeLessThanOrEqual(1);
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
