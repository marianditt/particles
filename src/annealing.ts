import { evaluateArrangement, type Evaluation } from './evaluator';
import { Rectangle, type Point } from './geometry';

export interface AnnealingConfig {
  width: number;
  height: number;
  particleCount: number;
  seed: number;
  maxRuntimeMs: number;
  iterations: number;
  restarts: number;
  directionCount: number;
}

export type AnnealingStatus = 'running' | 'best-known' | 'resource-limit' | 'cancelled';

export interface BestState {
  radius: number;
  centers: Point[];
  evaluation: Evaluation;
  initialCenters: Point[];
  // Centers at each improvement, starting with the initial grid placement.
  path: Point[][];
}

export interface CurrentState {
  centers: Point[];
  evaluation: Pick<Evaluation, 'radius' | 'criticalAngle' | 'activeConstraint'>;
}

export interface AnnealingProgress {
  status: AnnealingStatus;
  phase: string;
  certification: string;
  restartBest: BestState;
  globalBest: BestState;
  current: CurrentState;
  restart: number;
  evaluations: number;
  elapsedMs: number;
  seed: number;
}

export function gridPlacement(
  width: number,
  height: number,
  count: number,
  random: () => number,
): { centers: Point[]; columns: number[]; rows: number[] } {
  const shuffled = () => {
    const values = Array.from({ length: count }, (_, index) => index);
    for (let i = count - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [values[i], values[j]] = [values[j], values[i]];
    }
    return values;
  };
  const columns = shuffled();
  const rows = shuffled();
  const centers = columns.map((column, i) => ({
    x: width * ((column + 0.5) / count - 0.5),
    y: height * ((rows[i] + 0.5) / count - 0.5),
  }));
  return { centers, columns, rows };
}

// The penalty measures reversed adjacent pairs; ties are handled separately.
export function orderViolation(centers: readonly Point[], columns: readonly number[], rows: readonly number[]): number {
  let total = 0;
  for (const [axis, ranks] of [['x', columns], ['y', rows]] as const) {
    const order = ranks.map((_, i) => i).sort((a, b) => ranks[a] - ranks[b]);
    for (let k = 1; k < order.length; k++) {
      total += Math.max(0, centers[order[k - 1]][axis] - centers[order[k]][axis]);
    }
  }
  return total;
}

function validOrdering(centers: readonly Point[], columns: readonly number[], rows: readonly number[]): boolean {
  for (const [axis, ranks] of [['x', columns], ['y', rows]] as const) {
    const order = ranks.map((_, i) => i).sort((a, b) => ranks[a] - ranks[b]);
    for (let k = 1; k < order.length; k++) {
      if (centers[order[k - 1]][axis] >= centers[order[k]][axis]) return false;
    }
  }
  return true;
}

function sampledEvaluation(width: number, height: number, centers: readonly Point[], directionCount: number): CurrentState['evaluation'] {
  let radius = -Infinity;
  let criticalAngle = 0;
  let activeConstraint: Evaluation['activeConstraint'] = { type: 'left-boundary', particleIndices: [0] };
  const consider = (value: number, theta: number, type: Evaluation['activeConstraint']['type'], first: number, second?: number) => {
    if (value > radius) {
      radius = value;
      criticalAngle = theta;
      activeConstraint = { type, particleIndices: second === undefined ? [first] : [first, second] };
    }
  };
  for (let i = 0; i < directionCount; i++) {
    const theta = i * Math.PI / directionCount;
    const cosine = Math.cos(theta);
    const sine = Math.sin(theta);
    const support = (width * Math.abs(cosine) + height * Math.abs(sine)) / 2;
    const projections = centers.map((point, index) => ({ index, value: point.x * cosine + point.y * sine }))
      .sort((a, b) => a.value - b.value || a.index - b.index);
    consider(projections[0].value + support, theta, 'left-boundary', projections[0].index);
    const last = projections[projections.length - 1];
    consider(support - last.value, theta, 'right-boundary', last.index);
    for (let j = 1; j < projections.length; j++) {
      consider((projections[j].value - projections[j - 1].value) / 2, theta, 'adjacent-gap',
        projections[j - 1].index, projections[j].index);
    }
  }
  return { radius, criticalAngle, activeConstraint };
}

export function sampledRadius(width: number, height: number, centers: readonly Point[], directionCount: number): number {
  return sampledEvaluation(width, height, centers, directionCount).radius;
}

export async function anneal(
  config: AnnealingConfig,
  onProgress: (progress: AnnealingProgress) => void,
  isCancelled: () => boolean,
  onIteration: (current: CurrentState, iteration: number, restart: number) => void = () => {},
): Promise<AnnealingProgress> {
  const started = performance.now();
  const geometry = new Rectangle(config.width, config.height);
  let state = config.seed >>> 0;
  const random = () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  const copy = (centers: readonly Point[]) => centers.map((point) => ({ ...point }));
  let evaluations = 0;
  let restart = 0;
  let globalRestart = -1;
  let restartBest!: BestState;
  let globalBest: BestState | null = null;
  let currentState!: CurrentState;
  const progress = (status: AnnealingStatus, phase: string): AnnealingProgress => ({
    status, phase,
    certification: 'Heuristic solution; the current radius uses sampled directions. Best radii are validated over all directions, but global optimality is not certified.',
    restartBest, globalBest: globalBest ?? restartBest, current: currentState,
    restart: Math.min(restart + 1, config.restarts), evaluations, elapsedMs: performance.now() - started, seed: config.seed,
  });
  const score = (centers: Point[]) => {
    evaluations++;
    return sampledEvaluation(config.width, config.height, centers, config.directionCount);
  };
  // Only order-valid arrangements may become a best state.
  const consider = (centers: Point[]) => {
    const evaluation = evaluateArrangement(config.width, config.height, centers);
    if (evaluation.radius >= restartBest.radius) return false;
    restartBest = {
      ...restartBest, radius: evaluation.radius, centers: copy(centers), evaluation,
      path: [...restartBest.path, copy(centers)],
    };
    if (!globalBest || evaluation.radius < globalBest.radius) {
      const path = globalRestart === restart && globalBest
        ? [...globalBest.path, copy(centers)]
        : [copy(restartBest.initialCenters), copy(centers)];
      globalBest = { ...restartBest, path };
      globalRestart = restart;
    }
    return true;
  };
  const stopped = (): AnnealingProgress | null => {
    if (isCancelled()) return progress('cancelled', 'Annealing cancelled');
    if (performance.now() - started >= config.maxRuntimeMs) {
      return progress('resource-limit', 'Maximum runtime reached during annealing');
    }
    return null;
  };

  const diagonal = Math.hypot(config.width, config.height);
  if (!Number.isFinite(diagonal)) throw new RangeError('Rectangle dimensions are too large');
  for (restart = 0; restart < config.restarts; restart++) {
    const { centers: initial, columns, rows } = gridPlacement(config.width, config.height, config.particleCount, random);
    if (!validOrdering(initial, columns, rows)) {
      throw new RangeError('Rectangle dimensions are too small to represent the initial grid');
    }
    const initialEvaluation = evaluateArrangement(config.width, config.height, initial);
    restartBest = {
      radius: initialEvaluation.radius, centers: copy(initial), evaluation: initialEvaluation,
      initialCenters: copy(initial), path: [copy(initial)],
    };
    if (!globalBest || restartBest.radius < globalBest.radius) {
      globalBest = restartBest;
      globalRestart = restart;
    }
    let current = copy(initial);
    let currentSampled = score(current);
    currentState = { centers: current, evaluation: currentSampled };
    let currentViolation = 0;
    for (let iteration = 0; iteration < config.iterations; iteration++) {
      if (iteration % 128 === 0) {
        const early = stopped();
        if (early) return early;
        onProgress(progress('running', `Annealing (${restart + 1}/${config.restarts}), iteration ${iteration}/${config.iterations}`));
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        const late = stopped();
        if (late) return late;
      }
      const fraction = config.iterations === 1 ? 1 : iteration / (config.iterations - 1);
      const temperature = diagonal * 0.1 * Math.pow(0.001, fraction);
      // The ordering penalty grows as the system cools, so violations are tolerated early and rejected late.
      const penaltyWeight = 0.05 * Math.pow(1000, fraction);
      const finalPhase = fraction >= 0.9;
      if (finalPhase && !validOrdering(current, columns, rows)) {
        current = copy(restartBest.centers);
        currentSampled = score(current);
        currentViolation = 0;
      }
      const step = 0.02 + 0.48 * Math.pow(1 - fraction, 2);
      const candidate = copy(current);
      const particle = candidate[Math.floor(random() * config.particleCount)];
      particle.x = Math.max(geometry.bounds.minX, Math.min(geometry.bounds.maxX, particle.x + (random() * 2 - 1) * config.width * step));
      particle.y = Math.max(geometry.bounds.minY, Math.min(geometry.bounds.maxY, particle.y + (random() * 2 - 1) * config.height * step));
      const sampled = score(candidate);
      const violation = orderViolation(candidate, columns, rows);
      const valid = validOrdering(candidate, columns, rows);
      const improved = sampled.radius < restartBest.radius && valid && consider(candidate);
      if (!finalPhase || valid) {
        const delta = sampled.radius + penaltyWeight * violation - (currentSampled.radius + penaltyWeight * currentViolation);
        if (delta <= 0 || random() < Math.exp(-delta / temperature)) {
          current = candidate;
          currentSampled = sampled;
          currentViolation = violation;
        }
      }
      currentState = { centers: current, evaluation: currentSampled };
      onIteration(currentState, iteration + 1, restart + 1);
      if (improved) {
        onProgress(progress('running', `Annealing (${restart + 1}/${config.restarts}), iteration ${iteration + 1}/${config.iterations}`));
      }
    }
  }
  return progress('best-known', 'Annealing complete');
}
