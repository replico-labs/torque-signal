import { useEffect, useRef, useState, type PointerEvent } from "react";
import { money } from "./chain";
import { when } from "./app-context";

export interface Figures { participants: number; totals: readonly bigint[]; backers: readonly number[]; atLeast?: readonly number[] }

const pct = (v: number) => `${(v * 100).toFixed(v > 0 && v < 0.1 ? 1 : 0)}%`;
const shares = (v: readonly number[]) => {
  const sum = v.reduce((a, b) => a + b, 0);
  return v.map((x) => (sum ? x / sum : 0));
};

/** The one-sentence finding, computed from the figures. */
export function headline(options: readonly string[], f: Figures, forecasts = false): string {
  const m = f.totals.map(Number);
  const top = m.indexOf(Math.max(...m));
  if (!m[top]) return "No figures to show yet";
  const people = f.backers.indexOf(Math.max(...f.backers));
  const share = pct(shares(m)[top]);
  if (forecasts && share !== "0%") {
    const tied = options.filter((_, i) => m[i] === m[top]);
    return tied.length > 1 ? `${tied.slice(0, -1).join(", ")} and ${tied.at(-1)} look equally likely, at ${share}` : `${options[top]} looks most likely, at ${share}`;
  }
  const level = options.filter((_, i) => m[i] === m[top]);
  if (level.length > 1) return `${level.slice(0, -1).join(", ")} and ${level.at(-1)} are level on ${share} of the money`;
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
      <dl className="tiles figures">
        <div><dt>Backers</dt><dd>{figures.participants}</dd></div>
        <div><dt>Total staked, USDC</dt><dd>{money(total)}</dd></div>
        <div><dt>Average per backer, USDC</dt><dd>{money(figures.participants ? total / BigInt(figures.participants) : 0n)}</dd></div>
        <div><dt>Lead over second place</dt><dd>{((ranked[0] - (ranked[1] ?? 0)) * 100).toFixed(0)} points</dd></div>
        <div title="1 means everyone agrees; the number of options means an even split"><dt>Options in real contention</dt><dd>{spread ? (1 / spread).toFixed(1) : "0"}</dd></div>
        <div title="1 means nobody split their stake between options"><dt>Options per backer</dt><dd>{figures.participants ? (figures.backers.reduce((a, b) => a + b, 0) / figures.participants).toFixed(1) : "0"}</dd></div>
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
      <Gap options={options} money={m} people={p} />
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

/** Two dots per option, widest disagreement first. */
function Gap({ options, money: m, people: p }: { options: readonly string[]; money: number[]; people: number[] }) {
  const gap = m.map((x, i) => x - p[i]);
  const order = options.map((_, i) => i).sort((a, b) => Math.abs(gap[b]) - Math.abs(gap[a]));
  const at = (v: number) => `${(v / Math.max(...m, ...p, 0.01)) * 100}%`;
  const points = (i: number) => Math.round(Math.abs(gap[i]) * 100);
  return (
    <>
      <h3>Where money and people disagree</h3>
      <div className="gaps">
        {order.map((i) => (
          <div key={i} title={`${options[i]}: ${pct(m[i])} of the money, ${pct(p[i])} of backers`}>
            <span className="name">{options[i]}</span>
            <span className="track">
              <i className="between" style={{ left: at(Math.min(m[i], p[i])), right: `calc(100% - ${at(Math.max(m[i], p[i]))})` }} />
              <i className="people" style={{ left: at(p[i]) }} /><i className="money" style={{ left: at(m[i]) }} />
            </span>
            <span className="says">{points(i) === 0 ? "in step" : `${points(i)} points more ${gap[i] > 0 ? "money" : "people"}`}</span>
          </div>
        ))}
      </div>
    </>
  );
}

/** Backers by size of stake: counts per band, never one person's amount. */
export function Sizes({ figures, minStake, edges, top }: { figures: Figures; minStake: bigint; edges: readonly bigint[]; top?: bigint }) {
  const n = figures.participants;
  const reach = [n, ...(figures.atLeast ?? [])];
  if (!n || reach.length < 2) return null;
  const from = [minStake, ...edges];
  const bands = reach.map((c, i) => ({ n: c - (reach[i + 1] ?? 0), from: from[i], to: from[i + 1] as bigint | undefined }));
  const most = Math.max(...bands.map((b) => b.n));
  // Which band holds the i-th smallest stake.
  const holds = (i: number) => { let seen = 0; return bands.findIndex((b) => (seen += b.n) > i); };
  const low = bands[holds(Math.floor((n - 1) / 2))], high = bands[holds(Math.floor(n / 2))];
  const total = figures.totals.reduce((a, b) => a + b, 0n);
  return (
    <>
      <h3>How much people staked</h3>
      <p>The median stake is {high.to === undefined ? `${money(low.from)} USDC or more` : `between ${money(low.from)} and ${money(high.to)} USDC`}.{" "}
        {top !== undefined && (top > 0n && total > 0n ? `The three largest backers hold ${pct(Number(top) / Number(total))} of the money.` : "The share held by the largest backers shows once six people have taken part.")}</p>
      <div className="sizes">
        {bands.map((b) => (
          <div key={String(b.from)} title={`${b.n} ${b.n === 1 ? "backer" : "backers"}`}>
            <b>{b.n}</b><i style={{ height: `${(b.n / most) * 90}px` }} />
            <span>{b.to === undefined ? `${money(b.from)}+` : `${money(b.from)} to ${money(b.to)}`}</span>
          </div>
        ))}
      </div>
      <p className="hint">Backers by whole stake, in USDC. Each band starts at its first amount.</p>
    </>
  );
}

/** How hard each option's backers lean on it: their average stake, where 100 is the market's average. */
export function Conviction({ options, figures }: { options: readonly string[]; figures: Figures }) {
  const enough = 3; // with fewer, the index would mostly describe one person
  const people = figures.backers.reduce((a, b) => a + b, 0);
  const typical = people ? Number(figures.totals.reduce((a, b) => a + b, 0n)) / people : 0;
  const rows = options.map((name, i) => ({ name, n: figures.backers[i], total: figures.totals[i], index: figures.backers[i] >= enough && typical ? Math.round((Number(figures.totals[i]) / figures.backers[i] / typical) * 100) : null }))
    .sort((a, b) => (b.index ?? -1) - (a.index ?? -1) || b.n - a.n);
  const known = rows.filter((r) => r.index !== null);
  if (known.length < 2) return <><h3>Conviction index</h3><p className="hint">Shows how much each option's backers stake against the market average, once two options have at least {enough} backers each.</p></>;
  const top = known[0], low = known.at(-1)!;
  const most = Math.max(top.index!, 100);
  const gap = top.index! - 100;
  return (
    <>
      <h3>Conviction index</h3>
      <p>{top.index! - low.index! < 10 ? "Backers of every option are staking about the same." : `${top.name} has the most committed backers. They stake ${gap >= 1 ? `${gap}% more than` : "about the same as"} the average backing here.`}</p>
      <div className="belief conviction">
        {rows.map((r) => (
          <div className="opt" key={r.name}>
            <span className="name">{r.name}</span>
            {r.index === null ? <span className="hint">{r.n ? `Too few backers to say (${r.n} of ${enough})` : "No backers yet"}</span>
              : <span className="bar" title={`Average stake ${money(r.total / BigInt(r.n))} USDC from ${r.n} backers`}>
                <span className="against"><i className="money" style={{ width: `${(r.index / most) * 100}%` }} /><u style={{ left: `${(100 / most) * 100}%` }} /></span>
                <b>{r.index}</b>
              </span>}
          </div>
        ))}
      </div>
      <p className="hint">The average stake behind each option, compared with the whole market. The line marks 100, the market average; 150 means half as much again. It needs {enough} backers, and one very large stake can still lift it. A big stake can also mean a bigger wallet.</p>
    </>
  );
}

/** One panel per team or role, on one scale. */
export function Groups({ options, groups }: { options: readonly string[]; groups: readonly { name: string; participants: number; totals: readonly bigint[]; backers: readonly number[] }[] }) {
  const all = groups.filter((g) => g.participants > 0).map((g) => ({ ...g, m: shares(g.totals.map(Number)), p: shares([...g.backers]) }));
  const most = Math.max(...all.flatMap((g) => [...g.m, ...g.p]), 0.01);
  return (
    <>
      <p className="legend"><span className="key money" /> Share of money <span className="key people" /> Share of backers</p>
      <div className="panels">
        {all.map((g) => (
          <div key={g.name}>
            <h4>{g.name}, {g.participants} backers</h4>
            {options.map((o, i) => (
              <div className="opt" key={i}>
                <span className="name">{o}</span>
                <span className="bar"><i className="money" style={{ width: `${(g.m[i] / most) * 75}%` }} /><b>{pct(g.m[i])}</b></span>
                <span className="bar"><i className="people" style={{ width: `${(g.p[i] / most) * 75}%` }} /><b>{pct(g.p[i])}</b></span>
              </div>
            ))}
          </div>
        ))}
      </div>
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
export function Line({ points, from, to, max, step, height, format, label }: {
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

const span = (s: number) => (s >= 86400 ? "day" : s >= 3600 ? "hour" : "10 minutes");

/** Bets in equal slices of time. */
export function Activity({ times, from, to }: { times: readonly number[]; from: number; to: number }) {
  const [ref, w] = useWidth();
  const size = to - from <= 3 * 3600 ? 600 : to - from <= 3 * 86400 ? 3600 : 86400 * Math.ceil((to - from) / 86400 / 60);
  const start = Math.floor(from / size) * size;
  const bins = Array.from({ length: Math.floor((to - start) / size) + 1 }, (_, i) => times.filter((t) => Math.floor((t - start) / size) === i).length);
  const max = Math.max(1, ...bins);
  const height = 130, l = 38, r = 14, t = 10, b = 24;
  const step = (w - l - r) / bins.length;
  const y = (v: number) => height - b - (v / max) * (height - t - b);
  const label = size > 86400 ? `${size / 86400} days` : span(size);
  return (
    <>
      <h4>Bets per {label}</h4>
      <div ref={ref}>
        <svg width={w} height={height} role="img" aria-label={`Bets per ${label}. ${times.length} in all, at most ${max} in one.`}>
          {[0, max].map((v) => <g key={v}><line className="grid" x1={l} x2={w - r} y1={y(v)} y2={y(v)} /><text x={l - 6} y={y(v) + 4} textAnchor="end">{v}</text></g>)}
          {bins.map((n, i) => n > 0 && <rect key={i} className="column" x={l + i * step + 1} width={Math.max(1, Math.min(40, step - 2))} y={y(n)} height={y(0) - y(n)} rx={Math.min(3, step / 4)}><title>{`${n} from ${when(start + i * size)}`}</title></rect>)}
          <text x={l} y={height - 6}>{when(start)}</text>
          {w > 300 && <text x={w - r} y={height - 6} textAnchor="end">{when(to)}</text>}
        </svg>
      </div>
    </>
  );
}

/** How often options with a given share of the money went on to win. */
export function Calibration({ points }: { points: { share: number; won: boolean }[] }) {
  const [ref, full] = useWidth();
  const w = Math.min(full, 420), h = w * 0.8, l = 46, r = 14, t = 12, b = 42;
  const x = (v: number) => l + v * (w - l - r), y = (v: number) => h - b - v * (h - t - b);
  const groups = [0, 1, 2, 3, 4].map((g) => points.filter((p) => Math.min(4, Math.floor(p.share * 5)) === g)).filter((g) => g.length)
    .map((g) => ({ n: g.length, share: g.reduce((a, p) => a + p.share, 0) / g.length, won: g.filter((p) => p.won).length / g.length }));
  return (
    <div ref={ref}>
      <svg width={w} height={h} role="img" aria-label={groups.map((g) => `Options near ${pct(g.share)} won ${pct(g.won)} of the time`).join(". ")}>
        {[0, 0.5, 1].map((v) => <g key={v}><line className="grid" x1={l} x2={w - r} y1={y(v)} y2={y(v)} /><text x={l - 6} y={y(v) + 4} textAnchor="end">{pct(v)}</text><text x={x(v)} y={h - b + 18} textAnchor={v === 1 ? "end" : "middle"}>{pct(v)}</text></g>)}
        <line className="ideal" x1={x(0)} y1={y(0)} x2={x(1)} y2={y(1)} />
        {groups.map((g) => <circle key={g.share} className="dot" cx={x(g.share)} cy={y(g.won)} r={Math.min(16, 4 + Math.sqrt(g.n) * 2)}><title>{`${g.n} options averaging ${pct(g.share)} of the money: ${pct(g.won)} won`}</title></circle>)}
        <text x={(l + w - r) / 2} y={h - 4} textAnchor="middle">Share of the money</text>
      </svg>
      <p className="hint">Height is how often those options won; bigger dots hold more options. Dots on the dashed line mean the crowd's odds can be trusted. {points.length} options so far{points.length < 50 ? ", too few to judge yet" : ""}.</p>
    </div>
  );
}

export function Joined({ times, from, to }: { times: readonly number[]; from: number; to: number }) {
  const points = [{ t: from, v: 0 }, ...times.map((t, i) => ({ t, v: i + 1 }))];
  return <Line points={points} from={from} to={to} max={Math.max(4, times.length)} step height={170} format={(v) => String(v)} label="Wallets that have joined, over time" />;
}

function biggestMove(options: readonly string[], at: number[], all: number[][]): string {
  let best = { by: 0, i: 0, k: 1 };
  for (let k = 1; k < all.length; k++) options.forEach((_, i) => {
    const by = (all[k][i] ?? 0) - (all[k - 1][i] ?? 0);
    if (Math.abs(by) > Math.abs(best.by)) best = { by, i, k };
  });
  if (Math.abs(best.by) < 0.005) return "No option moved by as much as a point.";
  const n = Math.round(Math.abs(best.by) * 100);
  return `Biggest move: ${options[best.i]} ${best.by > 0 ? "gained" : "lost"} ${n} ${n === 1 ? "point" : "points"} between ${when(at[best.k - 1])} and ${when(at[best.k])}.`;
}

/** What the crowd thinks each option's chances are, over time: one line per option. */
export function Odds({ options, rounds }: { options: readonly string[]; rounds: { at: number; figures: Figures }[] }) {
  const [people, setPeople] = useState(false);
  const [ref, w] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const real = rounds.filter((r) => r.figures.participants > 0);
  // A refresh that came too early repeats the old figures; it isn't a data point.
  const steps = real.filter((r, i) => i === 0 || r.figures.participants !== real[i - 1].figures.participants);
  if (!steps.length) return null;
  if (steps.length < 2) return <><h3>Probability over time</h3><p className="hint">The graph starts at your second update.</p></>;
  const all = steps.map((r) => { const s = shares(people ? [...r.figures.backers] : r.figures.totals.map(Number)); return options.map((_, i) => s[i] ?? 0); });
  const max = Math.min(1, (Math.floor(Math.max(...all.flat()) * 10) + 1) / 10);
  const height = 300, pad = { l: 8, r: 44, t: 12, b: 26 };
  const to = steps[steps.length - 1].at, start = steps[0].at;
  const x = (t: number) => pad.l + ((t - start) / Math.max(1, to - start)) * (w - pad.l - pad.r);
  const y = (v: number) => height - pad.b - (v / max) * (height - pad.t - pad.b);
  const at = hover ?? steps.length - 1;
  const ticks = [0, 1, 2, 3, 4].map((k) => (max * k) / 4);
  return (
    <>
      <h3>Probability over time</h3>
      <p>{biggestMove(options, steps.map((r) => r.at), all)}</p>
      <div className="buttons toggle" role="group" aria-label="Count by">
        <button className="quiet" aria-pressed={!people} onClick={() => setPeople(false)}>By money</button>
        <button className="quiet" aria-pressed={people} onClick={() => setPeople(true)}>By backers</button>
      </div>
      <ul className="odds">
        {options.map((o, i) => {
          const by = Math.round((all[at][i] - all[0][i]) * 100);
          return <li key={i} className={`s${i}`}><i /><span>{o}</span><b>{pct(all[at][i])}</b><small>{by > 0 ? `▲ ${by}` : by < 0 ? `▼ ${-by}` : "0"}</small></li>;
        })}
      </ul>
      <div className="line-chart" ref={ref}>
        <svg width={w} height={height} role="img" aria-label={`Probability over time. Latest: ${options.map((o, i) => `${o} ${pct(all[all.length - 1][i])}`).join(", ")}.`}
          onPointerLeave={() => setHover(null)} onPointerMove={(e) => {
            const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
            setHover(steps.reduce((best, r, k) => (Math.abs(x(r.at) - px) < Math.abs(x(steps[best].at) - px) ? k : best), 0));
          }}>
          {ticks.map((v) => <g key={v}><line className="grid" x1={pad.l} x2={w - pad.r} y1={y(v)} y2={y(v)} /><text x={w - pad.r + 8} y={y(v) + 4}>{Math.round(v * 100)}%</text></g>)}
          <text x={pad.l} y={height - 6}>{when(start)}</text>
          {w > 300 && <text x={w - pad.r} y={height - 6} textAnchor="end">{when(to)}</text>}
          {hover !== null && <line className="cross" x1={x(steps[at].at)} x2={x(steps[at].at)} y1={pad.t} y2={height - pad.b} />}
          {options.map((_, i) => (
            <g key={i} className={`s${i}`}>
              <path d={steps.map((r, k) => `${k ? "L" : "M"}${x(r.at)},${y(all[k][i])}`).join("")} />
              <circle cx={x(steps[at].at)} cy={y(all[at][i])} r={4.5} />
            </g>
          ))}
        </svg>
        {hover !== null && <div className="tip" style={{ left: Math.min(Math.max(x(steps[at].at), 70), w - 70) }}>{when(steps[at].at)}, {steps[at].figures.participants} backers</div>}
      </div>
      <p className="hint">{people ? "Each option's share of the backers." : "Each option's share of the money staked, which is how a betting market reads probability."} The arrows count points since your first update.</p>
    </>
  );
}
