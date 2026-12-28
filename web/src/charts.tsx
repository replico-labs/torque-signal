import { useEffect, useRef, useState, type PointerEvent } from "react";
import { money } from "./chain";
import { when } from "./app-context";

export interface Figures { participants: number; totals: readonly bigint[]; backers: readonly number[] }

const pct = (v: number) => `${(v * 100).toFixed(v > 0 && v < 0.1 ? 1 : 0)}%`;
const shares = (v: readonly number[]) => {
  const sum = v.reduce((a, b) => a + b, 0);
  return v.map((x) => (sum ? x / sum : 0));
};

/** The one-sentence finding, computed from the figures. */
export function headline(options: readonly string[], f: Figures): string {
  const m = f.totals.map(Number);
  const top = m.indexOf(Math.max(...m));
  if (!m[top]) return "No figures to show yet";
  const people = f.backers.indexOf(Math.max(...f.backers));
  const share = pct(shares(m)[top]);
  return f.backers[people] > f.backers[top]
    ? `${options[top]} has ${share} of the money, but ${options[people]} has the most backers`
    : `${options[top]} leads with ${share} of the money and the most backers`;
}

/** Money share against people share, per option, with the numbers behind it. */
export function Belief({ options, figures, winners = [] }: { options: readonly string[]; figures: Figures; winners?: readonly number[] }) {
  const m = shares(figures.totals.map(Number));
  const p = shares([...figures.backers]);
  const order = options.map((_, i) => i).sort((a, b) => m[b] - m[a]);
  const most = Math.max(...m, ...p, 0.01);
  const total = figures.totals.reduce((a, b) => a + b, 0n);
  const ranked = [...m].sort((a, b) => b - a);
  const spread = m.reduce((h, x) => h + x * x, 0);
  return (
    <>
      <dl className="tiles">
        <div><dt>Backers</dt><dd>{figures.participants}</dd></div>
        <div><dt>Total staked, USDC</dt><dd>{money(total)}</dd></div>
        <div><dt>Average per backer, USDC</dt><dd>{money(figures.participants ? total / BigInt(figures.participants) : 0n)}</dd></div>
        <div><dt>Lead over second place</dt><dd>{((ranked[0] - (ranked[1] ?? 0)) * 100).toFixed(0)} points</dd></div>
        <div title="1 means everyone agrees; the number of options means an even split"><dt>Options in real contention</dt><dd>{spread ? (1 / spread).toFixed(1) : "0"}</dd></div>
      </dl>
      <p className="legend"><span className="key money" /> Share of money <span className="key people" /> Share of backers</p>
      <div className="belief">
        {order.map((i) => (
          <div className="opt" key={i} tabIndex={0} title={`${options[i]}: ${money(figures.totals[i])} USDC from ${figures.backers[i]} backers`}>
            <span className="name">{options[i]}{winners.includes(i) && <em> {winners.length > 1 ? `Winner, place ${winners.indexOf(i) + 1}` : "Winner"}</em>}</span>
            <span className="bar"><i className="money" style={{ width: `${(m[i] / most) * 82}%` }} /><b>{pct(m[i])}</b></span>
            <span className="bar"><i className="people" style={{ width: `${(p[i] / most) * 82}%` }} /><b>{pct(p[i])}</b></span>
          </div>
        ))}
      </div>
      <details>
        <summary>See the numbers</summary>
        <div className="scroll"><table>
          <thead><tr><th>Option</th><th>Staked</th><th>Backers</th><th>Average stake</th><th>Money minus people</th></tr></thead>
          <tbody>{order.map((i) => (
            <tr key={i}>
              <td>{options[i]}</td><td>{money(figures.totals[i])}</td><td>{figures.backers[i]}</td>
              <td>{figures.backers[i] ? money(figures.totals[i] / BigInt(figures.backers[i])) : "–"}</td>
              <td>{((m[i] - p[i]) * 100).toFixed(0)} points</td>
            </tr>))}
          </tbody>
        </table></div>
      </details>
    </>
  );
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(Math.max(120, e.contentRect.width)));
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

interface Point { t: number; v: number }

/** A line over time with a crosshair; `step` for counts that jump. */
function Line({ points, from, to, max, step, height, format, label }: {
  points: Point[]; from: number; to: number; max: number; step?: boolean; height: number; format: (v: number) => string; label: string;
}) {
  const [ref, w] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 38, r: 14, t: 10, b: 24 };
  const x = (t: number) => pad.l + ((t - from) / Math.max(1, to - from)) * (w - pad.l - pad.r);
  const y = (v: number) => height - pad.b - (v / (max || 1)) * (height - pad.t - pad.b);
  const d = points.map((p, i) => (i === 0 ? `M${x(p.t)},${y(p.v)}` : step ? `H${x(p.t)}V${y(p.v)}` : `L${x(p.t)},${y(p.v)}`)).join("");
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
    let best = 0;
    points.forEach((p, i) => { if (Math.abs(x(p.t) - px) < Math.abs(x(points[best].t) - px)) best = i; });
    setHover(best);
  };
  const last = points[points.length - 1];
  const h = hover === null ? null : points[hover];
  return (
    <div className="line-chart" ref={ref}>
      <svg width={w} height={height} role="img" aria-label={`${label}. Latest: ${last ? format(last.v) : "none"}.`} onPointerMove={points.length ? move : undefined} onPointerLeave={() => setHover(null)}>
        {[0, max].map((v) => (
          <g key={v}><line className="grid" x1={pad.l} x2={w - pad.r} y1={y(v)} y2={y(v)} /><text x={pad.l - 6} y={y(v) + 4} textAnchor="end">{format(v)}</text></g>
        ))}
        <text x={pad.l} y={height - 6}>{when(from)}</text>
        {w > 300 && <text x={w - pad.r} y={height - 6} textAnchor="end">{when(to)}</text>}
        {points.length > 1 && <path className="data" d={d} />}
        {last && <circle className="dot" cx={x(last.t)} cy={y(last.v)} r={5} />}
        {h && <><line className="cross" x1={x(h.t)} x2={x(h.t)} y1={pad.t} y2={height - pad.b} /><circle className="dot" cx={x(h.t)} cy={y(h.v)} r={5} /></>}
      </svg>
      {h && <div className="tip" style={{ left: Math.min(Math.max(x(h.t), 70), w - 70) }}><b>{format(h.v)}</b> {when(h.t)}</div>}
    </div>
  );
}

export function Joined({ times, from, to }: { times: readonly number[]; from: number; to: number }) {
  const points = [{ t: from, v: 0 }, ...times.map((t, i) => ({ t, v: i + 1 }))];
  return <Line points={points} from={from} to={to} max={Math.max(4, times.length)} step height={170} format={(v) => String(v)} label="Wallets that have joined, over time" />;
}

/** One small panel per option: how its share of the money moved. */
export function Drift({ options, rounds }: { options: readonly string[]; rounds: { at: number; figures: Figures }[] }) {
  const real = rounds.filter((r) => r.figures.participants > 0);
  // A refresh that came too early repeats the old figures; it isn't a data point.
  const steps = real.filter((r, i) => i === 0 || r.figures.participants !== real[i - 1].figures.participants);
  if (steps.length < 2) return null;
  const all = steps.map((r) => shares(r.figures.totals.map(Number)));
  const max = Math.min(1, Math.ceil(Math.max(...all.flat()) * 10) / 10);
  return (
    <>
      <h3>How shares of the money moved</h3>
      <div className="panels">
        {options.map((o, i) => (
          <div key={i}>
            <h4>{o}</h4>
            <Line points={steps.map((r, k) => ({ t: r.at, v: all[k][i] ?? 0 }))} from={steps[0].at} to={steps[steps.length - 1].at} max={max} height={120} format={pct} label={`${o}, share of money`} />
          </div>
        ))}
      </div>
    </>
  );
}
