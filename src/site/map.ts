// The map: every live Quest is a route from the hub to its goal flag, with one
// stop for each question. Stops fill in order from the hub: they show how many
// questions are answered, not which.

const MAX_STOPS = 14;

export interface MapQuest {
  title: string;
  colour: number;
  asked: number;
  answered: number;
}
export interface MapOptions {
  width: number;
  height: number;
  className: string;
  compact?: boolean;
}

type P = [number, number];
type Curve = [P, P, P, P];
const f = (n: number) => n.toFixed(1).replace(/\.0$/, "");

const bezier = ([a, b, c, d]: Curve, t: number): P => {
  const u = 1 - t;
  const at = (i: 0 | 1) => u ** 3 * a[i] + 3 * u * u * t * b[i] + 3 * u * t * t * c[i] + t ** 3 * d[i];
  return [at(0), at(1)];
};
const pathOf = (p: Curve) => `M${f(p[0][0])} ${f(p[0][1])}C${p.slice(1).map(([x, y]) => `${f(x)} ${f(y)}`).join(" ")}`;

// Where the goal flags stand, as shares of width and height, by number of routes.
const ENDS: Record<number, P[]> = {
  1: [[0.92, 0.3]],
  2: [[0.91, 0.17], [0.93, 0.8]],
  3: [[0.89, 0.13], [0.95, 0.5], [0.9, 0.9]],
};

function contour(cx: number, cy: number, r: number, seed: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 48; i++) {
    const a = (i / 48) * 2 * Math.PI;
    const rr = r * (1 + 0.16 * Math.sin(2 * a + seed) + 0.09 * Math.sin(3 * a + seed * 2.3) + 0.05 * Math.sin(5 * a + seed * 0.7));
    pts.push(`${Math.round(cx + rr * 1.5 * Math.cos(a))} ${Math.round(cy + rr * Math.sin(a))}`);
  }
  return `M${pts.join("L")}Z`;
}

export function questMap(quests: MapQuest[], waiting: number[], o: MapOptions): string {
  const { width: W, height: H, compact = false } = o;
  const live = quests.slice(0, 3);
  const hub: P = [W * (compact ? 0.17 : 0.14), H * 0.74];
  const dot = compact ? 4.8 : 8, font = compact ? 12 : 14;
  const out: string[] = [];

  // Land: contour lines, drawn past the edges so that they run on under the page on wide screens.
  const step = compact ? 22 : 30;
  for (const [x, y, r, seed] of [[0.6, 0.42, 0.34, 1], [1.25, 1.0, 0.3, 4], [-0.75, 1.15, 0.42, 2.2], [1.9, 0.2, 0.4, 3.1]]  as const)
    for (let rr = r * W, k = 0; rr > 16; rr -= step, k++)
      out.push(`<path d="${contour(x * W, y * H, rr, seed + k * 0.25)}" class="contour"/>`);

  // Quests waiting to start: dotted lines that leave the map.
  const w = waiting.slice(0, 6);
  w.forEach((colour, i) => {
    const x = hub[0] + W * (-0.05 + (0.3 * (i + 0.5)) / Math.max(w.length, 3));
    const p: Curve = [hub, [hub[0] + (x - hub[0]) * 0.5, hub[1] + (H - hub[1]) * 0.45], [x - W * 0.01, H * 0.96], [x, H + 14]];
    out.push(`<path d="${pathOf(p)}" class="wait l${colour}"/>`);
  });

  const ends = ENDS[live.length] ?? [];
  live.forEach((q, i) => {
    const end: P = [ends[i]![0] * W, ends[i]![1] * H];
    const dx = end[0] - hub[0], dy = end[1] - hub[1];
    // Leave the hub more steeply than the straight line, arrive almost level.
    const angle = Math.max(-1.3, Math.min(0.45, Math.atan2(dy, dx) * 1.9));
    const reach = Math.hypot(dx, dy) * 0.36;
    const p: Curve = [hub, [hub[0] + reach * Math.cos(angle), hub[1] + reach * Math.sin(angle)], [end[0] - dx * 0.42, end[1] + (dy > 0 ? H * 0.1 : 0)], end];
    out.push(`<path d="${pathOf(p)}" class="route l${q.colour}"/>`);
    // A long Quest is drawn with fewer stops, filled in proportion.
    const stops = Math.min(q.asked, MAX_STOPS);
    const filled = Math.floor((q.answered * stops) / q.asked);
    for (let j = 0; j < stops; j++) {
      const [x, y] = bezier(p, stops === 1 ? 0.55 : 0.2 + (0.7 * j) / (stops - 1));
      out.push(`<circle cx="${f(x)}" cy="${f(y)}" r="${dot}" class="stop l${q.colour}${j < filled ? " done" : ""}"/>`);
    }
    const s = compact ? 0.8 : 1;
    out.push(
      `<g transform="translate(${f(end[0])} ${f(end[1])}) scale(${s})" class="flag l${q.colour}"><path d="M0 0V-34" class="pole"/>` +
        `<path d="M0 -34H30L22 -25L30 -16H0Z"/><text x="11" y="-20.5" font-size="12" text-anchor="middle">${i + 1}</text><circle r="4" class="foot"/></g>`,
    );
  });

  out.push(`<rect x="${f(hub[0] - 9)}" y="${f(hub[1] - 9)}" width="18" height="18" class="hub" transform="rotate(45 ${f(hub[0])} ${f(hub[1])})"/>`);
  out.push(`<text x="${f(hub[0] - 15)}" y="${f(hub[1] - 9)}" font-size="${font}" class="hublabel" text-anchor="end">The hub</text>`);

  const label =
    live.length === 0
      ? "Map with no live Quest."
      : "Map. Each live Quest is a route from the hub to its goal, and each question is a stop on it. " +
        live.map((q, i) => `Route ${i + 1}: ${q.title} ${q.answered} of ${q.asked} answered.`).join(" ");
  return `<svg class="${o.className}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${label.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}">${out.join("")}</svg>`;
}
