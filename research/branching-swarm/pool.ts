// Runs cells (one configuration, many seeds) on a few worker threads.
import type { Config, Result } from "./sim.ts";
import { run } from "./sim.ts";
import type { TrustCell, TrustCellResult } from "./trust.ts";

export interface Cell {
  cfg: Config;
  seed0: number;
  n: number;
}
/** Per-seed outcomes for *right* (needed for paired comparisons) and means of the rest. */
export interface CellResult {
  right: Uint8Array;
  mean: Record<keyof Result, number>;
}

export function runCell({ cfg, seed0, n }: Cell): CellResult {
  const right = new Uint8Array(n);
  const sum: Record<string, number> = {};
  let nRight = 0;
  let workToRight = 0;
  for (let i = 0; i < n; i++) {
    const x = run(cfg, seed0 + i);
    right[i] = x.right;
    if (x.right) {
      nRight++;
      workToRight += x.workToRight;
    }
    for (const [key, v] of Object.entries(x)) sum[key] = (sum[key] ?? 0) + v;
  }
  for (const key in sum) sum[key]! /= n;
  sum.workToRight = nRight > 0 ? workToRight / nRight : -1;
  return { right, mean: sum as CellResult["mean"] };
}

const THREADS = 4;

export async function runAll(cells: Cell[], label?: string): Promise<CellResult[]>;
export async function runAll(cells: TrustCell[], label?: string): Promise<TrustCellResult[]>;
export async function runAll(cells: (Cell | TrustCell)[], label = ""): Promise<(CellResult | TrustCellResult)[]> {
  const out: (CellResult | TrustCellResult)[] = new Array(cells.length);
  let next = 0;
  let done = 0;
  const t0 = performance.now();
  await Promise.all(
    Array.from({ length: Math.min(THREADS, cells.length) }, () => {
      const worker = new Worker(new URL("./worker.ts", import.meta.url).href);
      return new Promise<void>((resolve, reject) => {
        const feed = () => {
          if (next >= cells.length) {
            worker.terminate();
            return resolve();
          }
          const i = next++;
          worker.postMessage({ i, cell: cells[i] });
        };
        worker.onmessage = (e: MessageEvent<{ i: number; result: CellResult | TrustCellResult }>) => {
          out[e.data.i] = e.data.result;
          done++;
          if (label && done % 200 === 0) console.log(`  ${label}: ${done}/${cells.length} cells, ${((performance.now() - t0) / 1000).toFixed(0)} s`);
          feed();
        };
        worker.onerror = (e) => reject(new Error(e.message));
        feed();
      });
    }),
  );
  return out;
}
