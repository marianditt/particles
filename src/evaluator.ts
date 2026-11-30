import { Rectangle, type ContainerGeometry, type Harmonic, type Point } from './geometry';

export type ConstraintType = 'left-boundary' | 'right-boundary' | 'adjacent-gap';

export interface ActiveConstraint {
  type: ConstraintType;
  particleIndices: number[];
}

export interface Evaluation {
  radius: number;
  criticalAngle: number;
  activeConstraint: ActiveConstraint;
  criticalAngles: number[];
}

const ANGLE_EPS = 16 * Number.EPSILON;

function normalizeAngle(theta: number): number {
  const normalized = ((theta % Math.PI) + Math.PI) % Math.PI;
  return normalized < ANGLE_EPS || Math.PI - normalized < ANGLE_EPS ? 0 : normalized;
}

function uniqueAngles(angles: number[]): number[] {
  angles.sort((a, b) => a - b);
  const result: number[] = [];
  for (const angle of angles) {
    if (result.length === 0 || angle - result[result.length - 1] > ANGLE_EPS) result.push(angle);
  }
  return result;
}

// Offsets of lines that intersect both horizontal edges of the AABB.
export function topBottomInterval(geometry: ContainerGeometry, theta: number): readonly [number, number] {
  const { minX, maxX, minY, maxY } = geometry.bounds;
  const c = Math.cos(theta), s = Math.sin(theta);
  const x1 = minX * c, x2 = maxX * c;
  const y1 = minY * s, y2 = maxY * s;
  return [Math.min(x1, x2) + Math.max(y1, y2), Math.max(x1, x2) + Math.min(y1, y2)];
}

function projectionsAt(centers: readonly Point[], theta: number): { index: number; value: number }[] {
  const cosine = Math.cos(theta), sine = Math.sin(theta);
  return centers.map((point, index) => ({ index, value: point.x * cosine + point.y * sine }))
    .sort((a, b) => a.value - b.value || a.index - b.index);
}

export function evaluateDirection(
  geometry: ContainerGeometry,
  centers: readonly Point[],
  theta: number,
): { radius: number; criticalAngle: number; activeConstraint: ActiveConstraint } {
  theta = normalizeAngle(theta);
  const sorted = projectionsAt(centers, theta);
  const [lower, upper] = topBottomInterval(geometry, theta);
  let radius = -Infinity;
  let activeConstraint: ActiveConstraint = { type: 'left-boundary', particleIndices: [0] };
  const consider = (value: number, active: ActiveConstraint) => {
    if (value > radius) {
      radius = value;
      activeConstraint = active;
    }
  };
  for (const [offset, type] of [[lower, 'left-boundary'], [upper, 'right-boundary']] as const) {
    let nearest = sorted[0];
    for (const projection of sorted) {
      if (Math.abs(projection.value - offset) < Math.abs(nearest.value - offset)) nearest = projection;
    }
    consider(Math.abs(nearest.value - offset), { type, particleIndices: [nearest.index] });
  }
  for (let i = 1; i < sorted.length; i++) {
    const midpoint = (sorted[i - 1].value + sorted[i].value) / 2;
    if (midpoint >= lower && midpoint <= upper) {
      consider((sorted[i].value - sorted[i - 1].value) / 2, {
        type: 'adjacent-gap', particleIndices: [sorted[i - 1].index, sorted[i].index],
      });
    }
  }
  return { radius, criticalAngle: theta, activeConstraint };
}

function stationaryAngles(harmonic: Harmonic, lo: number, hi: number): number[] {
  if (harmonic.cos === 0 && harmonic.sin === 0) return [];
  const base = Math.atan2(harmonic.sin, harmonic.cos);
  const result: number[] = [];
  for (let k = Math.floor((lo - base) / Math.PI) - 1; k <= Math.ceil((hi - base) / Math.PI) + 1; k++) {
    const theta = base + k * Math.PI;
    if (theta > lo + ANGLE_EPS && theta < hi - ANGLE_EPS) result.push(theta);
  }
  return result;
}

export function evaluateWithGeometry(geometry: ContainerGeometry, centers: readonly Point[]): Evaluation {
  if (centers.length === 0) throw new RangeError('At least one particle is required');
  for (const point of centers) {
    if (!geometry.contains(point)) throw new RangeError('Every particle center must be inside the container');
  }

  const { minX, maxX, minY, maxY } = geometry.bounds;
  const limit = Math.atan2(maxX - minX, maxY - minY);
  const ranges = [[0, limit], [Math.PI - limit, Math.PI]] as const;
  const candidates: number[] = [];

  for (const [start, end] of ranges) {
    const positiveCos = start === 0;
    const lower: Harmonic = { cos: positiveCos ? minX : maxX, sin: maxY };
    const upper: Harmonic = { cos: positiveCos ? maxX : minX, sin: minY };
    const changes = [start, end];
    const crossing = (a: Harmonic, b: Harmonic) => {
      const dc = a.cos - b.cos, ds = a.sin - b.sin;
      if (dc === 0 && ds === 0) return;
      const theta = normalizeAngle(Math.atan2(-dc, ds));
      if (theta > start + ANGLE_EPS && theta < end - ANGLE_EPS) changes.push(theta);
    };
    for (let i = 0; i < centers.length; i++) {
      const p = { cos: centers[i].x, sin: centers[i].y };
      crossing(lower, p);
      crossing(upper, p);
      for (let j = i + 1; j < centers.length; j++) {
        const q = { cos: centers[j].x, sin: centers[j].y };
        const midpoint = { cos: (p.cos + q.cos) / 2, sin: (p.sin + q.sin) / 2 };
        crossing(p, q);
        crossing(lower, midpoint);
        crossing(upper, midpoint);
      }
    }
    const breakpoints = uniqueAngles(changes);
    candidates.push(...breakpoints);
    for (let i = 1; i < breakpoints.length; i++) {
      const lo = breakpoints[i - 1], hi = breakpoints[i], mid = (lo + hi) / 2;
      const c = Math.cos(mid), s = Math.sin(mid);
      const value = (h: Harmonic) => h.cos * c + h.sin * s;
      const sorted = projectionsAt(centers, mid);
      const lowerValue = value(lower), upperValue = value(upper);
      for (const [boundary, offset] of [[lower, lowerValue], [upper, upperValue]] as const) {
        let nearest = sorted[0];
        for (const projection of sorted) {
          if (Math.abs(projection.value - offset) < Math.abs(nearest.value - offset)) nearest = projection;
        }
        const p = centers[nearest.index];
        const sign = nearest.value >= offset ? 1 : -1;
        candidates.push(...stationaryAngles({ cos: sign * (p.x - boundary.cos), sin: sign * (p.y - boundary.sin) }, lo, hi));
      }
      for (let j = 1; j < sorted.length; j++) {
        const before = centers[sorted[j - 1].index], after = centers[sorted[j].index];
        const midpoint = (sorted[j - 1].value + sorted[j].value) / 2;
        if (midpoint >= lowerValue && midpoint <= upperValue) {
          candidates.push(...stationaryAngles({ cos: (after.x - before.x) / 2, sin: (after.y - before.y) / 2 }, lo, hi));
        }
      }
    }
  }

  const criticalAngles = uniqueAngles(candidates.map(normalizeAngle));
  let best = evaluateDirection(geometry, centers, criticalAngles[0]);
  for (const theta of criticalAngles.slice(1)) {
    const current = evaluateDirection(geometry, centers, theta);
    if (current.radius > best.radius) best = current;
  }
  return { ...best, criticalAngles };
}

export function evaluateArrangement(width: number, height: number, centers: readonly Point[]): Evaluation {
  return evaluateWithGeometry(new Rectangle(width, height), centers);
}
