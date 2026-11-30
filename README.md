# Particle Blocking Optimizer

A client-side TypeScript SPA for minimizing the common radius of identical disks whose centers lie inside a rectangle, such that every line intersecting the rectangle also intersects at least one disk. Simulated annealing runs locally in a Web Worker.

## Development

```sh
npm install
npm run dev
npm test
npm run build
```

The static production site is written to `dist/` and can be served from a subpath, including GitHub Pages.

## Solver

Each restart places the particles at cell centers of an equally spaced n-by-n grid, with exactly one particle in each row and column, using the configured random seed. Annealing searches the rectangle using a sampled-direction objective. A growing penalty discourages reversals of the initial x and y ordering as the temperature cools. In the last 10% of a restart, the current state is restored to the restart best if necessary, and moves that violate ordering are rejected. Only arrangements with strictly preserved ordering can become restart or global bests, including when the run is cancelled or reaches its time limit.

Promising arrangements are evaluated over all directions by `src/evaluator.ts`, which checks the continuous-angle objective rather than angular samples. The displayed radius is the validated radius of the arrangement; the search is heuristic and does not certify global optimality.

The two non-interactive views show the best of the current restart and the best across all restarts. The grid checkbox shows each solution's initial placement; the paths checkbox shows successive best improvements, starting from that placement. The global path contains improvements within the restart that produced that global solution. JSON and CSV exports describe the global best. Revalidation uses the original rectangle; restart optimization to change its dimensions.

## Inputs and defaults

Width, height, and particle count are required. The defaults are seed `1`, 60 seconds, 64 sampled directions, 10,000 iterations per restart, and 3 restarts. More directions reduce sampling error at additional computational cost, but do not make the search a global proof.
