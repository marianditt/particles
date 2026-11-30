import './style.css';
import { evaluateArrangement } from './evaluator';
import { Rectangle, type Point } from './geometry';
import type { AnnealingConfig, AnnealingProgress, BestState } from './annealing';

const $ = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing UI element: ${id}`);
  return element as T;
};

const form = $<HTMLFormElement>('config');
const widthInput = $<HTMLInputElement>('width');
const heightInput = $<HTMLInputElement>('height');
const showGrid = $<HTMLInputElement>('showGrid');
const showPaths = $<HTMLInputElement>('showPaths');
const restartCanvas = $<HTMLCanvasElement>('canvas-restart');
const globalCanvas = $<HTMLCanvasElement>('canvas-global');
const errorElement = $('error');
const startButton = $<HTMLButtonElement>('start');
const cancelButton = $<HTMLButtonElement>('cancel');
const recalculateButton = $<HTMLButtonElement>('recalculate');
const jsonButton = $<HTMLButtonElement>('json');
const csvButton = $<HTMLButtonElement>('csv');
const phaseElement = $('phase');
const certificationElement = $('certification');
const statsElement = $('stats');
const coordinatesElement = $('coordinates');
const criticalElement = $('critical');

let worker: Worker | null = null;
let lastProgress: AnnealingProgress | null = null;
let lastConfig: AnnealingConfig | null = null;

function numberValue(id: string): number {
  const value = Number($<HTMLInputElement>(id).value);
  if (!Number.isFinite(value)) throw new Error(`${id} must be a finite number`);
  return value;
}

function integer(id: string, label: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
  const value = numberValue(id);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${label} must be an integer between ${min} and ${max}`);
  }
  return value;
}

function readConfig(): AnnealingConfig {
  const width = numberValue('width');
  const height = numberValue('height');
  if (width <= 0 || height <= 0) throw new Error('Width and height must be positive');
  const seconds = numberValue('runtime');
  if (seconds <= 0 || !Number.isFinite(seconds * 1000)) throw new Error('Maximum runtime must be positive');
  return {
    width, height, maxRuntimeMs: seconds * 1000,
    particleCount: integer('particleCount', 'Particle count', 1, 10),
    seed: integer('seed', 'Random seed', 0, 0xffffffff),
    directionCount: integer('annealingDirections', 'Sampled directions', 4, 720),
    iterations: integer('annealingIterations', 'Iterations', 1),
    restarts: integer('annealingRestarts', 'Restarts', 1),
  };
}

function format(value: number): string {
  return Number.isFinite(value) ? value.toLocaleString(undefined, { maximumSignificantDigits: 6 }) : '—';
}

function stat(label: string, value: string): HTMLElement {
  const item = document.createElement('div');
  item.className = 'stat';
  const name = document.createElement('span');
  name.textContent = label;
  const output = document.createElement('strong');
  output.textContent = value;
  item.append(name, output);
  return item;
}

function setActive(active: boolean): void {
  startButton.disabled = active;
  cancelButton.disabled = !active;
  recalculateButton.disabled = active || !lastProgress;
}

function clearResults(): void {
  lastProgress = null;
  recalculateButton.disabled = jsonButton.disabled = csvButton.disabled = true;
  phaseElement.textContent = 'Idle';
  certificationElement.textContent = 'No result yet';
  certificationElement.className = 'certification';
  statsElement.replaceChildren();
  coordinatesElement.textContent = 'Coordinates will appear when an arrangement is available.';
  criticalElement.textContent = 'Start an optimization to inspect its best-known arrangement.';
  draw();
}

function render(progress: AnnealingProgress): void {
  lastProgress = progress;
  const best = progress.globalBest;
  phaseElement.textContent = `${progress.phase} · ${progress.status}`;
  certificationElement.textContent = progress.certification;
  certificationElement.className = `certification ${progress.status}`;
  statsElement.replaceChildren(
    stat('Global best radius', format(best.radius)),
    stat(`Restart ${progress.restart} best radius`, format(progress.restartBest.radius)),
    stat('Sampled evaluations', progress.evaluations.toLocaleString()),
    stat('Elapsed', `${format(progress.elapsedMs / 1000)} s`),
  );
  const list = document.createElement('ol');
  list.className = 'coordinate-list';
  best.centers.forEach((point, index) => {
    const item = document.createElement('li');
    item.textContent = `P${index + 1}  (${format(point.x)}, ${format(point.y)})`;
    list.append(item);
  });
  coordinatesElement.replaceChildren(list);
  const constraint = best.evaluation.activeConstraint;
  criticalElement.textContent = `Global best: critical direction ${format(best.evaluation.criticalAngle * 180 / Math.PI)}° · ${constraint.type.replaceAll('-', ' ')} · ${constraint.particleIndices.map((i) => `P${i + 1}`).join(' and ')}`;
  jsonButton.disabled = csvButton.disabled = false;
  recalculateButton.disabled = worker !== null;
  draw();
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  errorElement.textContent = '';
  let config: AnnealingConfig;
  try {
    config = readConfig();
  } catch (error) {
    errorElement.textContent = error instanceof Error ? error.message : String(error);
    return;
  }
  worker?.terminate();
  lastConfig = config;
  clearResults();
  phaseElement.textContent = 'Starting optimization';
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (event: MessageEvent<AnnealingProgress | { type: 'error'; message: string }>) => {
    if ('type' in event.data) {
      errorElement.textContent = event.data.message;
      phaseElement.textContent = 'Optimization failed';
      worker?.terminate();
      worker = null;
      setActive(false);
      return;
    }
    if (event.data.status !== 'running') {
      worker?.terminate();
      worker = null;
    }
    render(event.data);
    setActive(worker !== null);
  };
  worker.onerror = (event) => {
    errorElement.textContent = event.message || 'The optimization worker failed';
    worker?.terminate();
    worker = null;
    setActive(false);
  };
  setActive(true);
  worker.postMessage({ type: 'start', config });
});

cancelButton.addEventListener('click', () => worker?.postMessage({ type: 'cancel' }));
$<HTMLButtonElement>('reset').addEventListener('click', () => {
  worker?.terminate();
  worker = null;
  form.reset();
  lastConfig = null;
  errorElement.textContent = '';
  clearResults();
  setActive(false);
});

recalculateButton.addEventListener('click', () => {
  if (!lastProgress || !lastConfig || worker) return;
  errorElement.textContent = '';
  try {
    if (numberValue('width') !== lastConfig.width || numberValue('height') !== lastConfig.height) {
      throw new Error('Restart optimization to use changed rectangle dimensions');
    }
    const revalidate = (state: BestState): BestState => {
      const evaluation = evaluateArrangement(lastConfig!.width, lastConfig!.height, state.centers);
      return { ...state, radius: evaluation.radius, evaluation };
    };
    render({ ...lastProgress, phase: 'Arrangement revalidated', restartBest: revalidate(lastProgress.restartBest), globalBest: revalidate(lastProgress.globalBest) });
  } catch (error) {
    errorElement.textContent = error instanceof Error ? error.message : String(error);
  }
});

function download(filename: string, content: string, mime: string): void {
  const url = URL.createObjectURL(new Blob([content], { type: mime }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

jsonButton.addEventListener('click', () => {
  if (!lastProgress || !lastConfig) return;
  const best = lastProgress.globalBest;
  download('particle-blocking-result.json', JSON.stringify({
    method: 'annealing', configuration: lastConfig, status: lastProgress.status,
    certification: lastProgress.certification, bestRadius: best.radius, centers: best.centers,
    initialCenters: best.initialCenters, path: best.path,
    criticalAngleRadians: best.evaluation.criticalAngle, activeConstraint: best.evaluation.activeConstraint,
    elapsedMs: lastProgress.elapsedMs, heuristicEvaluations: lastProgress.evaluations,
  }, null, 2), 'application/json');
});

csvButton.addEventListener('click', () => {
  if (!lastProgress) return;
  const best = lastProgress.globalBest;
  const lines = ['particle,x,y,radius'];
  best.centers.forEach((point, index) => lines.push(`${index + 1},${point.x},${point.y},${best.radius}`));
  download('particle-centers.csv', lines.join('\n'), 'text/csv');
});

function drawState(canvas: HTMLCanvasElement, best: BestState | null, width: number, height: number): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w <= 0 || h <= 0) return;
  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * ratio);
  canvas.height = Math.round(h * ratio);
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.fillStyle = '#101723';
  ctx.fillRect(0, 0, w, h);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    ctx.fillStyle = '#9aa8bc';
    ctx.font = '12px system-ui, sans-serif';
    ctx.fillText('Enter rectangle dimensions to preview', 12, 24);
    return;
  }
  const radius = best?.radius ?? 0;
  let minX = -width / 2, maxX = width / 2, minY = -height / 2, maxY = height / 2;
  for (const point of best?.centers ?? []) {
    minX = Math.min(minX, point.x - radius);
    maxX = Math.max(maxX, point.x + radius);
    minY = Math.min(minY, point.y - radius);
    maxY = Math.max(maxY, point.y + radius);
  }
  const scale = Math.max(0, Math.min((w - 40) / (maxX - minX), (h - 40) / (maxY - minY)));
  const transform = (p: Point): Point => ({
    x: w / 2 + (p.x - (minX + maxX) / 2) * scale,
    y: h / 2 - (p.y - (minY + maxY) / 2) * scale,
  });
  const topLeft = transform({ x: -width / 2, y: height / 2 });
  ctx.fillStyle = '#172333';
  ctx.fillRect(topLeft.x, topLeft.y, width * scale, height * scale);
  ctx.strokeStyle = '#72b8ff';
  ctx.lineWidth = 2;
  ctx.strokeRect(topLeft.x, topLeft.y, width * scale, height * scale);
  if (!best) return;
  if (showGrid.checked) {
    const n = best.initialCenters.length;
    ctx.strokeStyle = 'rgba(154,168,188,0.35)';
    ctx.lineWidth = 1;
    for (let k = 1; k < n; k++) {
      const x = topLeft.x + width * scale * k / n;
      const y = topLeft.y + height * scale * k / n;
      ctx.beginPath();
      ctx.moveTo(x, topLeft.y); ctx.lineTo(x, topLeft.y + height * scale);
      ctx.moveTo(topLeft.x, y); ctx.lineTo(topLeft.x + width * scale, y);
      ctx.stroke();
    }
    ctx.fillStyle = '#ffd166';
    best.initialCenters.forEach((point, index) => {
      const p = transform(point);
      ctx.beginPath(); ctx.arc(p.x, p.y, 4, 0, 2 * Math.PI); ctx.fill();
      ctx.font = '12px system-ui, sans-serif';
      ctx.fillText(String(index + 1), p.x + 5, p.y - 5);
    });
  }
  if (showPaths.checked) {
    ctx.strokeStyle = '#7ee0a1';
    ctx.lineWidth = 1.5;
    best.centers.forEach((_, index) => {
      ctx.beginPath();
      best.path.forEach((snapshot, step) => {
        const p = transform(snapshot[index]);
        if (step === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
      ctx.stroke();
    });
  }
  const geometry = new Rectangle(width, height);
  const angle = best.evaluation.criticalAngle;
  const cosine = Math.cos(angle), sine = Math.sin(angle);
  const constraint = best.evaluation.activeConstraint;
  const [lower, upper] = geometry.projectionInterval(angle);
  const a = best.centers[constraint.particleIndices[0]];
  const b = best.centers[constraint.particleIndices[1]];
  const t = constraint.type === 'left-boundary' ? lower : constraint.type === 'right-boundary' ? upper :
    ((a.x + b.x) * cosine + (a.y + b.y) * sine) / 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(topLeft.x, topLeft.y, width * scale, height * scale);
  ctx.clip();
  const center = transform({ x: t * cosine, y: t * sine });
  const extent = Math.hypot(width, height) * scale * 2;
  ctx.beginPath();
  ctx.moveTo(center.x - sine * extent, center.y - cosine * extent);
  ctx.lineTo(center.x + sine * extent, center.y + cosine * extent);
  ctx.strokeStyle = '#ff746f';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 5]);
  ctx.stroke();
  ctx.restore();
  best.centers.forEach((point, index) => {
    const p = transform(point);
    ctx.beginPath(); ctx.arc(p.x, p.y, radius * scale, 0, 2 * Math.PI);
    ctx.fillStyle = 'rgba(95,176,255,0.18)'; ctx.fill();
    ctx.strokeStyle = '#5eb0ff'; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.beginPath(); ctx.arc(p.x, p.y, 3.5, 0, 2 * Math.PI);
    ctx.fillStyle = '#f2f7ff'; ctx.fill();
    ctx.font = '12px system-ui, sans-serif'; ctx.fillText(String(index + 1), p.x + 7, p.y - 7);
  });
  ctx.fillStyle = '#9aa8bc';
  ctx.font = '12px system-ui, sans-serif';
  ctx.fillText(`r = ${format(radius)}`, 12, 20);
}

function draw(): void {
  const width = lastConfig?.width ?? Number(widthInput.value);
  const height = lastConfig?.height ?? Number(heightInput.value);
  drawState(restartCanvas, lastProgress?.restartBest ?? null, width, height);
  drawState(globalCanvas, lastProgress?.globalBest ?? null, width, height);
}

window.addEventListener('resize', draw);
showGrid.addEventListener('change', draw);
showPaths.addEventListener('change', draw);
widthInput.addEventListener('input', () => { if (!lastConfig) draw(); });
heightInput.addEventListener('input', () => { if (!lastConfig) draw(); });
draw();
