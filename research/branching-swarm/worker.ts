import { type Cell, runCell } from "./pool.ts";
import { runTrustCell, type TrustCell } from "./trust.ts";

declare const self: Worker;
self.onmessage = (e: MessageEvent<{ i: number; cell: Cell | TrustCell }>) => {
  const { i, cell } = e.data;
  self.postMessage({ i, result: "trust" in cell ? runTrustCell(cell) : runCell(cell) });
};
