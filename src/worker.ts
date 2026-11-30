import { anneal, type AnnealingConfig } from './annealing';

type WorkerRequest = { type: 'start'; config: AnnealingConfig } | { type: 'cancel' };

let cancelled = false;
let running = false;

self.onmessage = (event: MessageEvent<WorkerRequest>) => {
  if (event.data.type === 'cancel') {
    cancelled = true;
    return;
  }
  if (running) return;
  running = true;
  cancelled = false;
  void anneal(
    event.data.config,
    (progress) => {
      self.postMessage(progress);
    },
    () => cancelled,
    (current, iteration, restart) => self.postMessage({ type: 'iteration', current, iteration, restart }),
  )
    .then((progress) => self.postMessage(progress))
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      self.postMessage({ type: 'error', message });
    })
    .finally(() => {
      running = false;
    });
};
