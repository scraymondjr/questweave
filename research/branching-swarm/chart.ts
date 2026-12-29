// Line panels, colours and the hover script shared by the two result pages.

export const pct = (x: number) => Math.round(x * 100);

export interface Series {
  name: string;
  slot: number;
  points: { x: number; y: number; lo: number; hi: number }[];
}
/** One line panel, x = attacker share unless `unit` says otherwise, y = share of runs that end right. */
export function panel(title: string, series: Series[], w = 262, h = 190, unit = "bad"): string {
  const [l, r, t, b] = [36, 18, 10, 28];
  const max = Math.max(...series.flatMap((s) => s.points.map((p) => p.x)));
  const X = (x: number) => l + (x / max) * (w - l - r);
  const Y = (y: number) => t + (1 - y) * (h - t - b);
  const grid = [0, 0.5, 1].map((y) => `<line class="grid" x1="${l}" x2="${w - r}" y1="${Y(y)}" y2="${Y(y)}"/><text x="${l - 6}" y="${Y(y) + 4}" text-anchor="end">${pct(y)}%</text>`);
  const ticks = [0, max / 2, max].map((x) => `<text x="${X(x)}" y="${h - 9}" text-anchor="middle">${pct(x)}%</text>`);
  const marks = series.map((s) => {
    const band = [...s.points.map((p) => `${X(p.x)},${Y(p.hi)}`), ...[...s.points].reverse().map((p) => `${X(p.x)},${Y(p.lo)}`)].join(" ");
    return `<polygon class="band s${s.slot}" points="${band}"/><polyline class="line s${s.slot}" points="${s.points.map((p) => `${X(p.x)},${Y(p.y)}`).join(" ")}"/>`;
  });
  const data = { l, r, w, t, b, h, xs: series[0]!.points.map((p) => X(p.x)), rows: series[0]!.points.map((p, i) => ({ x: `${pct(p.x)}% ${unit}`, v: series.map((s) => [s.slot, s.name, `${pct(s.points[i]!.y)}%`]) })) };
  return `<figure class="panel"><figcaption>${title}</figcaption><svg viewBox="0 0 ${w} ${h}" tabindex="0" role="img" aria-label="${title}: share of runs that end right against ${unit === "bad" ? "share of bad nodes" : unit}" data-plot='${JSON.stringify(data)}'>${grid.join("")}${ticks.join("")}${marks.join("")}<line class="cross" y1="${t}" y2="${h - b}" x1="-9" x2="-9"/></svg></figure>`;
}
export const legend = (items: [number, string][]) => `<div class="legend">${items.map(([s, n]) => `<span><i class="key s${s}"></i>${n}</span>`).join("")}</div>`;

export const CSS = `<style>
:root{color-scheme:light;--page:#f7f7f6;--surface:#fff;--ink:#191919;--soft:#666;--grid:#e6e6e4;--s1:#257de0;--s2:#f47230;--s3:#00b894;--good:#257de0;--bad:#ec4647}
@media (prefers-color-scheme:dark){:root:not([data-theme=light]){color-scheme:dark;--page:#111;--surface:#191919;--ink:#efefef;--soft:#9c9c9c;--grid:#333;--s1:#338ced;--s2:#e76624;--s3:#00a888;--good:#338ced;--bad:#eb6263}}
:root[data-theme=dark]{color-scheme:dark;--page:#111;--surface:#191919;--ink:#efefef;--soft:#9c9c9c;--grid:#333;--s1:#338ced;--s2:#e76624;--s3:#00a888;--good:#338ced;--bad:#eb6263}
*{box-sizing:border-box}body{margin:0;background:var(--page);color:var(--ink);font:16px/1.5 system-ui,sans-serif}
main{max-width:1160px;margin:0 auto;padding:40px 20px 64px}h1{font-size:30px;line-height:1.2;margin:0 0 8px}h2{font-size:20px;margin:0 0 4px}h3{font-size:14px;margin:18px 0 4px;color:var(--soft);font-weight:600}
p{margin:0 0 12px;max-width:72ch}.sub{color:var(--soft)}section{background:var(--surface);border-radius:10px;padding:22px;margin-top:20px}
.panels{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}.two{grid-template-columns:repeat(2,minmax(0,1fr))}
@media (max-width:820px){.panels{grid-template-columns:repeat(2,minmax(0,1fr))}.two{grid-template-columns:1fr}}@media (max-width:460px){.panels{grid-template-columns:1fr}}
figure{margin:0}figcaption{font-size:14px;font-weight:600}svg{display:block;width:100%;height:auto;outline-offset:2px}svg.wide{max-width:680px}svg text{fill:var(--soft);font-size:11px}svg text.name{fill:var(--ink);font-size:13px}
.grid{stroke:var(--grid);stroke-width:1}.line{fill:none;stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.band{opacity:.13}.cross{stroke:var(--soft);stroke-width:1}
.line.s1{stroke:var(--s1)}.line.s2{stroke:var(--s2)}.line.s3{stroke:var(--s3)}.band.s1{fill:var(--s1)}.band.s2{fill:var(--s2)}.band.s3{fill:var(--s3)}.dot{fill:var(--s1);stroke:var(--surface);stroke-width:2}
.legend{display:flex;flex-wrap:wrap;gap:6px 20px;font-size:14px;margin:8px 0 12px}.key{display:inline-block;width:18px;height:3px;border-radius:2px;margin-right:7px;vertical-align:middle}.key.s1{background:var(--s1)}.key.s2{background:var(--s2)}.key.s3{background:var(--s3)}
.scroll{overflow-x:auto;margin-bottom:12px}table{border-collapse:separate;border-spacing:2px;font-size:14px;width:100%;min-width:620px}th{font-weight:500;text-align:left;padding:5px 8px}thead th{color:var(--soft);font-size:12px;text-align:center;vertical-align:bottom}td{text-align:center;padding:6px 8px;border-radius:4px;font-variant-numeric:tabular-nums}
.heat{background:color-mix(in srgb,var(--s1) calc(var(--a)*.55),var(--surface))}.up{background:color-mix(in srgb,var(--good) calc(var(--a)*.6),var(--surface))}.down{background:color-mix(in srgb,var(--bad) calc(var(--a)*.6 + 12%),var(--surface))}.flat{color:var(--soft)}
#tip{position:fixed;pointer-events:none;background:var(--surface);border:1px solid var(--grid);border-radius:8px;padding:8px 10px;font-size:13px;box-shadow:0 4px 16px #0003;display:none;z-index:2}#tip div{display:flex;align-items:center;gap:4px;white-space:nowrap}#tip b{margin-right:4px}
ul{margin:0;padding-left:20px;max-width:76ch}li{margin:4px 0}
</style>`;

export const SCRIPT = `<script>
const tip=document.getElementById("tip");
for(const svg of document.querySelectorAll("svg[data-plot]")){const d=JSON.parse(svg.dataset.plot),cross=svg.querySelector(".cross");let at=0;
const show=(i,x,y)=>{at=i;cross.setAttribute("x1",d.xs[i]);cross.setAttribute("x2",d.xs[i]);tip.replaceChildren();const head=document.createElement("div");head.textContent=d.rows[i].x;tip.append(head);
for(const [slot,name,v] of d.rows[i].v){const row=document.createElement("div"),k=document.createElement("i"),b=document.createElement("b");k.className="key s"+slot;b.textContent=v;row.append(k,b,name);tip.append(row)}
tip.style.display="block";tip.style.left=Math.min(x+14,innerWidth-tip.offsetWidth-8)+"px";tip.style.top=Math.min(y+14,innerHeight-tip.offsetHeight-8)+"px"};
const hide=()=>{tip.style.display="none";cross.setAttribute("x1",-9);cross.setAttribute("x2",-9)};
svg.addEventListener("pointermove",e=>{const r=svg.getBoundingClientRect(),x=(e.clientX-r.left)/r.width*d.w;let i=0;d.xs.forEach((v,j)=>{if(Math.abs(v-x)<Math.abs(d.xs[i]-x))i=j});show(i,e.clientX,e.clientY)});
svg.addEventListener("pointerleave",hide);svg.addEventListener("blur",hide);
const key=()=>{const r=svg.getBoundingClientRect();show(at,r.left+d.xs[at]/d.w*r.width,r.top+20)};svg.addEventListener("focus",key);
svg.addEventListener("keydown",e=>{if(e.key==="ArrowRight")at=Math.min(d.xs.length-1,at+1);else if(e.key==="ArrowLeft")at=Math.max(0,at-1);else return;e.preventDefault();key()})}
</script>`;
