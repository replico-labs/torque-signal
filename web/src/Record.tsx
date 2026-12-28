import { useEffect, useState } from "react";
import { Status, useAction, useApp } from "./app-context";
import { money, revealMany } from "./chain";
import { Calibration, Line } from "./charts";
import { loadHistory, rewardFrom, score, unitOf, type Past } from "./market";

const pct = (v: number) => `${Math.round(v * 100)}%`;
const share = (v: readonly number[]) => { const s = v.reduce((a, b) => a + b, 0); return v.map((x) => (s ? x / s : 0)); };
const favourite = (v: readonly number[]) => v.indexOf(Math.max(...v));

/** Did the crowd get it right? Everything here is worked out from public totals. */
export function Record() {
  const { session, connect } = useApp();
  const [all, setAll] = useState<Past[] | null>(null);
  const [failed, setFailed] = useState(false);
  const account = session?.account;
  useEffect(() => {
    let live = true;
    loadHistory(account).then((h) => { if (live) { setAll(h); setFailed(false); } }, (e) => { console.error(e); if (live) setFailed(true); });
    return () => { live = false; };
  }, [account]);

  // Oldest first. Markets settled without a named winner have nothing to be right about.
  const named = all?.filter((m) => m.winners.length > 0) ?? [];
  const single = named.filter((m) => m.winners.length === 1);
  const byMoney = named.map((m) => m.winners.includes(favourite(m.totals.map(Number))));
  const byPeople = named.map((m) => m.winners.includes(favourite(m.backers)));
  const right = (v: boolean[]) => v.filter(Boolean).length;
  const crowd = single.map((m) => score(share(m.totals.map(Number)), m.winners[0]));
  const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
  return (
    <section className="band">
      <h1>Track record</h1>
      <p className="lede">How often the crowd's favourite was the one the sponsor named. Built only from totals that are already public.</p>
      {failed && <p className="error">Couldn't load past markets. Reload to try again.</p>}
      {!all && !failed && <p className="empty">Loading past markets…</p>}
      {all && named.length === 0 && <p className="empty">No market has named a winner yet. The record starts with the first one.</p>}
      {named.length > 0 && <>
        <h2>The crowd was right in {right(byMoney)} of {named.length} {named.length === 1 ? "market" : "markets"}</h2>
        <dl className="tiles">
          <div><dt>Most money picked a winner</dt><dd>{pct(right(byMoney) / named.length)}</dd></div>
          <div><dt>Most backers picked a winner</dt><dd>{pct(right(byPeople) / named.length)}</dd></div>
          {crowd.length > 0 && <div title="100 means all the money was on the winner; 0 means it was all on one wrong option"><dt>Accuracy score, of 100</dt><dd>{mean(crowd).toFixed(0)}</dd></div>}
          <div><dt>Rewards paid, USDC</dt><dd>{money(all!.reduce((a, m) => a + m.pool, 0n))}</dd></div>
        </dl>
        {single.length > 1 && <>
          <h3>Accuracy score, market by market</h3>
          <Scores past={single} values={crowd} label="The crowd's accuracy score" />
        </>}
        {single.length > 0 && <>
          <h3>When the crowd says 70%, does it happen 70% of the time?</h3>
          <Calibration points={single.flatMap((m) => share(m.totals.map(Number)).map((s, k) => ({ share: s, won: k === m.winners[0] })))} />
        </>}
        <details>
          <summary>See every market</summary>
          <div className="scroll"><table>
            <thead><tr><th>Market</th><th>Winner</th><th>Its share of money</th><th>Its share of backers</th><th>Accuracy score</th></tr></thead>
            <tbody>{[...named].reverse().map((m) => {
              const s = share(m.totals.map(Number)), p = share(m.backers);
              const sum = (v: number[]) => m.winners.reduce((a, k) => a + v[k], 0);
              return <tr key={m.address}><td><a href={`#/m/${m.address}`}>{m.title}</a></td><td>{m.winners.map((k) => m.options[k]).join(", ")}</td><td>{pct(sum(s))}</td><td>{pct(sum(p))}</td><td>{m.winners.length === 1 ? score(s, m.winners[0]).toFixed(0) : "–"}</td></tr>;
            })}</tbody>
          </table></div>
        </details>
        <p className="hint">The accuracy score is a Brier score turned so that 100 is best. It needs a single winner, so markets with several winning places don't count towards it. The sponsor names winners, so this measures agreement with sponsors.</p>
      </>}
      <h2 className="gap">Your own record</h2>
      {!session ? <><p>Only you can see how your bets did.</p><button onClick={connect}>Connect wallet</button></> : all && <Mine key={account} past={all.filter((m) => m.mine)} />}
    </section>
  );
}

function Mine({ past }: { past: Past[] }) {
  const { session } = useApp();
  const action = useAction();
  const [stakes, setStakes] = useState<bigint[][] | null>(null);
  if (past.length === 0) return <p>None of the markets you joined has settled yet.</p>;
  const show = () => action.run(async (step) => {
    step("Sign in your wallet to decrypt your bets…");
    const flat = await revealMany(session!, past.flatMap((m) => m.mine!.map((handle) => ({ contract: m.address, handle }))));
    let at = 0;
    setStakes(past.map((m) => flat.slice(at, (at += m.mine!.length))));
  });
  if (!stakes) return <>
    <p>You joined {past.length} settled {past.length === 1 ? "market" : "markets"}. Your bets are decrypted in this browser and shown only to you.</p>
    <button disabled={action.busy} onClick={show}>Show my record</button>
    <Status action={action} />
  </>;
  const rows = past.map((m, i) => {
    const stake = stakes[i].reduce((a, b) => a + b, 0n) / unitOf(m);
    const s = share(stakes[i].map(Number));
    return { m, stake, reward: rewardFrom(m, stakes[i]), onWinner: m.winners.length ? m.winners.reduce((a, k) => a + (s[k] ?? 0), 0) : null, score: m.winners.length === 1 ? score(m.options.map((_, k) => s[k] ?? 0), m.winners[0]) : null };
  }).filter((r) => r.stake > 0n);
  if (rows.length === 0) return <p>None of your bets counted, so there's nothing to score.</p>;
  const stake = rows.reduce((a, r) => a + r.stake, 0n), reward = rows.reduce((a, r) => a + r.reward, 0n);
  const scored = rows.filter((r) => r.score !== null);
  return (
    <div className="mine">
      <dl className="tiles">
        <div><dt>Markets</dt><dd>{rows.length}</dd></div>
        <div><dt>Staked, USDC</dt><dd>{money(stake)}</dd></div>
        <div><dt>Rewards, USDC</dt><dd>{money(reward)}</dd></div>
        <div><dt>Return on stakes</dt><dd>{((Number(reward) / Number(stake)) * 100).toFixed(1)}%</dd></div>
        {scored.length > 0 && <div><dt>Accuracy score, of 100</dt><dd>{(scored.reduce((a, r) => a + r.score!, 0) / scored.length).toFixed(0)}</dd></div>}
      </dl>
      {scored.length > 1 && <Scores past={scored.map((r) => r.m)} values={scored.map((r) => r.score!)} label="Your accuracy score" />}
      <div className="scroll"><table>
        <thead><tr><th>Market</th><th>Staked</th><th>On a winner</th><th>Reward</th><th>Accuracy score</th></tr></thead>
        <tbody>{rows.reverse().map((r) => <tr key={r.m.address}><td><a href={`#/m/${r.m.address}`}>{r.m.title}</a></td><td>{money(r.stake)}</td><td>{r.onWinner === null ? "–" : pct(r.onWinner)}</td><td>{money(r.reward)}</td><td>{r.score?.toFixed(0) ?? "–"}</td></tr>)}</tbody>
      </table></div>
    </div>
  );
}

const Scores = ({ past, values, label }: { past: Past[]; values: number[]; label: string }) => (
  <Line points={past.map((m, i) => ({ t: m.closesAt, v: values[i] }))} from={past[0].closesAt} to={past[past.length - 1].closesAt} max={100} height={170} format={(v) => v.toFixed(0)} label={label} />
);
