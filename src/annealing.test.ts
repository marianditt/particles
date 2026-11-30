import { describe, expect, it } from 'vitest';
import { anneal, gridPlacement, orderViolation, sampledRadius, type AnnealingConfig, type CurrentState } from './annealing';
import { evaluateArrangement } from './evaluator';

const config: AnnealingConfig = {
  width: 10,
  height: 2,
  particleCount: 2,
  seed: 12,
  maxRuntimeMs: 20000,
  iterations: 1000,
  restarts: 2,
  directionCount: 4,
};

describe('sampled simulated annealing', () => {
  it('checks boundary and adjacent-gap constraints in sampled directions', () => {
    expect(sampledRadius(10, 2, [{ x: -4, y: 0 }, { x: 4, y: 0 }], 4)).toBeCloseTo(4);
    expect(sampledRadius(10, 2, [{ x: 2, y: 0 }], 4)).toBeCloseTo(7);
    expect(sampledRadius(2, 8, [{ x: 0, y: 0 }], 4)).toBeCloseTo(1);
  });

  it('reports the continuous-angle radius rather than an underestimated sample', async () => {
    const centers = [{ x: -1, y: 0 }, { x: 1, y: 1 }];
    expect(sampledRadius(4, 2, centers, 4)).toBeLessThan(evaluateArrangement(4, 2, centers).radius);
    const oneParticle = await anneal({ ...config, width: 4, particleCount: 1 }, () => {}, () => false);
    expect(oneParticle.globalBest.radius).toBeCloseTo(2, 12);
    const result = await anneal(config, () => {}, () => false);
    const exact = evaluateArrangement(config.width, config.height, result.globalBest.centers);
    expect(result.globalBest.radius).toBe(exact.radius);
    expect(result.globalBest.radius).toBeGreaterThanOrEqual(sampledRadius(config.width, config.height, result.globalBest.centers, config.directionCount));
    expect(result.globalBest.radius).toBeLessThan(Math.hypot(config.width, config.height) / 2);
    expect(result.status).toBe('best-known');
    expect(result.certification).toMatch(/not certified/);
    for (const point of result.globalBest.centers) {
      expect(Math.abs(point.x)).toBeLessThanOrEqual(config.width / 2);
      expect(Math.abs(point.y)).toBeLessThanOrEqual(config.height / 2);
    }
  });

  it('places particles on a permutation grid and keeps the final ordering valid', async () => {
    const four = { ...config, width: 8, height: 4, particleCount: 4, iterations: 3000 };
    let state = 5;
    const placement = gridPlacement(8, 4, 4, () => (state = (state * 16807) % 2147483647) / 2147483647);
    expect([...placement.columns].sort()).toEqual([0, 1, 2, 3]);
    expect([...placement.rows].sort()).toEqual([0, 1, 2, 3]);
    placement.centers.forEach((point, i) => {
      expect(point.x).toBeCloseTo(-4 + (placement.columns[i] + 0.5) * 2);
      expect(point.y).toBeCloseTo(-2 + (placement.rows[i] + 0.5));
    });
    expect(orderViolation(placement.centers, placement.columns, placement.rows)).toBe(0);
    const result = await anneal(four, () => {}, () => false);
    expect(result.restart).toBe(four.restarts);
    expect(result.globalBest.radius).toBeLessThanOrEqual(result.restartBest.radius);
    for (const best of [result.globalBest, result.restartBest]) {
      expect(best.path[0]).toEqual(best.initialCenters);
      expect(best.path.at(-1)).toEqual(best.centers);
      const { columns, rows } = (() => {
        const rank = (axis: 'x' | 'y') => {
          const initialOrder = best.initialCenters.map((p, i) => [p[axis], i]).sort((a, b) => a[0] - b[0]);
          const ranks: number[] = [];
          initialOrder.forEach(([, i], r) => { ranks[i] = r; });
          return ranks;
        };
        return { columns: rank('x'), rows: rank('y') };
      })();
      for (const snapshot of best.path) {
        expect(orderViolation(snapshot, columns, rows)).toBe(0);
        for (const ranks of [columns, rows]) {
          const axis = ranks === columns ? 'x' : 'y';
          for (let i = 0; i < snapshot.length; i++) {
            for (let j = 0; j < snapshot.length; j++) {
              if (ranks[i] < ranks[j]) expect(snapshot[i][axis]).toBeLessThan(snapshot[j][axis]);
            }
          }
        }
      }
      const radii = best.path.map((snapshot) => evaluateArrangement(four.width, four.height, snapshot).radius);
      for (let i = 1; i < radii.length; i++) expect(radii[i]).toBeLessThan(radii[i - 1]);
    }
  });

  it('is reproducible with a fixed seed', async () => {
    const first = await anneal(config, () => {}, () => false);
    const second = await anneal(config, () => {}, () => false);
    expect(first.globalBest.centers).toEqual(second.globalBest.centers);
    expect(first.globalBest.radius).toBe(second.globalBest.radius);
  });

  it('reports the current state at every iteration while paths retain only improvements', async () => {
    const run = { ...config, iterations: 60, restarts: 2 };
    const iterations: { current: CurrentState; iteration: number; restart: number }[] = [];
    const bestPaths: CurrentState['centers'][][] = [];
    const result = await anneal(run, (progress) => {
      bestPaths.push(progress.restartBest.path);
    }, () => false, (current, iteration, restart) => {
      iterations.push({ current, iteration, restart });
    });
    expect(iterations).toHaveLength(run.iterations * run.restarts);
    expect(iterations.map(({ iteration }) => iteration)).toEqual([
      ...Array.from({ length: run.iterations }, (_, i) => i + 1),
      ...Array.from({ length: run.iterations }, (_, i) => i + 1),
    ]);
    expect(iterations[run.iterations].restart).toBe(2);
    expect(result.current).toEqual(iterations.at(-1)!.current);
    expect(iterations.some(({ current }) => !bestPaths.some((path) =>
      path.some((centers) => JSON.stringify(centers) === JSON.stringify(current.centers))))).toBe(true);
    for (const { current } of iterations) {
      expect(current.evaluation.radius).toBe(sampledRadius(run.width, run.height, current.centers, run.directionCount));
    }
    for (const path of bestPaths) {
      const radii = path.map((centers) => evaluateArrangement(run.width, run.height, centers).radius);
      for (let i = 1; i < radii.length; i++) expect(radii[i]).toBeLessThan(radii[i - 1]);
    }
  });

  it('optimizes more than ten particles with a continuously validated radius', async () => {
    const larger = { ...config, particleCount: 15, iterations: 3, restarts: 1 };
    const result = await anneal(larger, () => {}, () => false);
    expect(result.globalBest.centers).toHaveLength(15);
    expect(result.globalBest.radius).toBe(evaluateArrangement(larger.width, larger.height, result.globalBest.centers).radius);
  });

  it('preserves a validated result when cancelled after yielding', async () => {
    let cancelled = false;
    let updates = 0;
    const result = await anneal(config, () => {
      if (++updates === 2) setTimeout(() => { cancelled = true; }, 0);
    }, () => cancelled);
    expect(result.status).toBe('cancelled');
    expect(result.globalBest.radius).toBe(evaluateArrangement(config.width, config.height, result.globalBest.centers).radius);
  });
});
