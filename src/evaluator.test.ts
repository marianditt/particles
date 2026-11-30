import { describe, expect, it } from 'vitest';
import { evaluateArrangement, evaluateDirection } from './evaluator';
import { Rectangle, type Point } from './geometry';

function denseMaximum(width: number, height: number, centers: readonly Point[], steps = 40000): number {
  let maximum = 0;
  const limit = Math.atan2(width, height);
  for (let k = 0; k <= steps; k++) {
    const theta = -limit + 2 * limit * k / steps;
    const projections = centers
      .map((point) => point.x * Math.cos(theta) + point.y * Math.sin(theta))
      .sort((a, b) => a - b);
    const support = ((width / 2) * Math.cos(theta) - (height / 2) * Math.abs(Math.sin(theta)));
    for (const offset of [-support, support]) {
      maximum = Math.max(maximum, Math.min(...projections.map((projection) => Math.abs(offset - projection))));
    }
    for (let i = 0; i + 1 < projections.length; i++) {
      if (Math.abs((projections[i + 1] + projections[i]) / 2) <= support) {
        maximum = Math.max(maximum, (projections[i + 1] - projections[i]) / 2);
      }
    }
  }
  return maximum;
}

describe('continuous angular objective evaluator', () => {
  it('returns half the width for one centered particle', () => {
    const result = evaluateArrangement(4, 2, [{ x: 0, y: 0 }]);
    expect(result.radius).toBeCloseTo(2, 12);
    expect(result.activeConstraint.type).toMatch(/boundary/);
  });

  it('includes the limiting corner-to-corner directions', () => {
    const result = evaluateArrangement(2, 2, [{ x: 0, y: 0 }]);
    expect(result.radius).toBeCloseTo(1, 12);
    expect(result.criticalAngles).toContain(Math.PI / 4);
  });

  it('treats coincident particles exactly like a single center', () => {
    const centers = [{ x: 0.25, y: -0.5 }, { x: 0.25, y: -0.5 }, { x: 0.25, y: -0.5 }];
    expect(evaluateArrangement(6, 3, centers).radius).toBeCloseTo(
      evaluateArrangement(6, 3, [centers[0]]).radius,
      12,
    );
  });

  it('reports the adjacent particle pair responsible for a projection gap', () => {
    const result = evaluateArrangement(10, 2, [
      { x: -4, y: 0 },
      { x: 4, y: 0 },
    ]);
    expect(result.activeConstraint.type).toBe('adjacent-gap');
    expect(result.activeConstraint.particleIndices).toHaveLength(2);
  });

  it('ignores offsets that do not cross both horizontal edges', () => {
    const centers = [{ x: -1, y: 1 }, { x: 1, y: 1 }];
    const result = evaluateDirection(new Rectangle(2, 2), centers, Math.PI / 4);
    expect(result.radius).toBeCloseTo(0, 12);
  });

  it('keeps boundary constraints consistent when normalizing negative angles', () => {
    const geometry = new Rectangle(4, 2);
    const centers = [{ x: 1, y: 0.7 }];
    const negative = evaluateDirection(geometry, centers, -0.3);
    const positive = evaluateDirection(geometry, centers, Math.PI - 0.3);
    expect(negative).toEqual(positive);
  });

  it('counts an eligible corner-to-corner line even when no center projects inside its offset interval', () => {
    const centers = [{ x: -1, y: -1 }, { x: 1, y: 1 }];
    const result = evaluateArrangement(2, 2, centers);
    expect(result.radius).toBeCloseTo(Math.SQRT2, 12);
    expect(result.radius).toBeCloseTo(denseMaximum(2, 2, centers), 4);
  });

  it('accepts particle centers on the rectangle boundary', () => {
    const result = evaluateArrangement(4, 2, [
      { x: -2, y: -1 },
      { x: 2, y: 1 },
    ]);
    expect(Number.isFinite(result.radius)).toBe(true);
    expect(result.radius).toBeGreaterThan(0);
  });

  it('evaluates ordering changes, equal projections and stationary points continuously', () => {
    const arrangements = [
      [{ x: -1, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }],
      [{ x: -1, y: 0.5 }, { x: -1, y: -0.5 }, { x: 1, y: 0 }],
      [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 1, y: 1 }],
    ];
    for (const centers of arrangements) {
      const exact = evaluateArrangement(5, 2.5, centers);
      expect(exact.radius + 1e-8).toBeGreaterThanOrEqual(denseMaximum(5, 2.5, centers));
      expect(exact.radius - denseMaximum(5, 2.5, centers)).toBeLessThan(2e-4);
    }
  });

  it('matches dense directional sampling for larger irregular arrangements', () => {
    const centers = Array.from({ length: 24 }, (_, i) => ({
      x: 4 * Math.sin(i * 2.4),
      y: 1.8 * Math.cos(i * 1.7),
    }));
    const result = evaluateArrangement(10, 4, centers);
    const sampled = denseMaximum(10, 4, centers);
    expect(result.radius + 1e-8).toBeGreaterThanOrEqual(sampled);
    expect(result.radius - sampled).toBeLessThan(2e-4);
  });

  it('matches an independent dense scan for varied aspect ratios and placements', () => {
    for (const [width, height] of [[2, 8], [5, 2], [3, 3]]) {
      for (let seed = 1; seed <= 8; seed++) {
        const centers = Array.from({ length: 5 }, (_, i) => ({
          x: width * Math.sin((i + 1) * seed * 1.7) / 2,
          y: height * Math.cos((i + 1) * seed * 2.3) / 2,
        }));
        const exact = evaluateArrangement(width, height, centers).radius;
        const dense = denseMaximum(width, height, centers, 12000);
        expect(exact + 1e-8).toBeGreaterThanOrEqual(dense);
        expect(exact - dense).toBeLessThan(0.001);
      }
    }
  });

  it('rejects centers outside the rectangle and an empty arrangement', () => {
    expect(() => evaluateArrangement(2, 2, [{ x: 1.1, y: 0 }])).toThrow(/inside/);
    expect(() => evaluateArrangement(2, 2, [])).toThrow(/at least one/i);
  });
});
