import { useCallback, useEffect, useMemo, useState } from "react";
import { isAddress, parseEventLogs, zeroAddress, type Address, type Hex } from "viem";
import { Field, Status, until, useAction, useApp, when, type Action } from "./app-context";
import { client, cTokenAbi, money, reveal, send, short, units, type Session } from "./chain";
import { oracleAbi, precisionAbi, precisionFactoryAbi } from "./abi";
import { EXPLORER, FEEDS, ORACLE, PRECISION, PRECISIONS } from "./config";
import { approvePublic, ensurePrivate } from "./Funds";
import { Trade } from "./Trade";
import {
  closeness, feedName, figure, firstRoundAt, GROUPS, latestPrice, listPrecision, loadPrecision, multiple, parseFigure, payout, reachAt, reachText, SOURCES, type Group, type Oracle, type Precision,
} from "./precision";

const DAY = 86400000;
/** A time as a datetime-local field writes it. */
const local = (ms: number) => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
const secs = (t: string) => Math.floor(new Date(t).getTime() / 1000);
const BATCH = 5n; // players scored per transaction, inside Zama's limits

function status(p: Precision): string {
  if (p.stage === "Open") return `Open for ${until(p.closesAt, p.now)}`;
  if (p.stage === "Waiting" && p.version >= 2 && p.now < p.answerAt) return `Trading for ${until(p.answerAt, p.now)}`;
  if (p.stage === "Settled") return `Answer: ${figure(p.answer!, p)}`;
  return { Waiting: "Waiting for the answer", Scoring: "Counting", Counting: "Counting", Void: "Refunded" }[p.stage];
}

export function PrecisionHome() {
  const [list, setList] = useState<Precision[] | null>(null);
  const [error, setError] = useState(false);
  const [group, setGroup] = useState<Group | null>(null);
  const groups = (Object.keys(GROUPS) as Group[]).filter((g) => list?.some((p) => p.group === g));
  useEffect(() => { listPrecision().then(setList, () => setError(true)); }, []);
  return (
    <>
      <section className="hero band">
        <div>
          <h1>Predict the exact number. Closest gets the most.</h1>
          <p>Crypto, stocks, currencies, weather, football. Put a stake behind one number, and the closer you are, the more of the pot you get. Your number stays encrypted, so nobody can copy it.</p>
          <a className="button" href="#/new">Open a prediction</a>
        </div>
        <figure className="views">
          <div><span>You see</span><b>473.20 USD, with 250 USDC behind it</b></div>
          <div><span>Everyone else sees</span><b className="cipher">0x8f3a…c21e, 0x04d7…9b60</b></div>
          <div><span>Everyone sees at the end</span><b>The answer, the pot and the average score</b></div>
          <figcaption>One prediction, start to finish</figcaption>
        </figure>
      </section>
      <section className="band">
        <h2>Predictions</h2>
        {error && <p className="error">Couldn't load the predictions. Reload to try again.</p>}
        {!list && !error && <p className="empty">Loading predictions…</p>}
        {list?.length === 0 && <p className="empty">No predictions yet. Open the first one.</p>}
        {groups.length > 1 && <div className="groups" role="group" aria-label="Show">
          {[null, ...groups].map((g) => <button key={g ?? "all"} type="button" aria-pressed={group === g} onClick={() => setGroup(g)}>
            {g ? GROUPS[g] : "All"} <span>{list!.filter((p) => !g || p.group === g).length}</span>
          </button>)}
        </div>}
        <ul className="markets">{list?.filter((p) => !group || p.group === group).map((p) => (
          <li key={p.address}><a href={`#/predict/${p.address}`}>
            <strong>{p.title}</strong>
            <span className="meta">{GROUPS[p.group]}. {p.source === "Feed" ? "From a price feed" : p.oracle ? "Open oracle" : "Answered by a named wallet"}, {p.players} {p.players === 1 ? "player" : "players"}</span>
            <span className="pool">{p.bonus ? `+${money(p.bonus)} USDC` : ""}</span>
            <span className={`stage ${p.stage}`}>{status(p)}</span>
          </a></li>
        ))}</ul>
      </section>
    </>
  );
}

/*//////////////////////////////////////////////////////////////
                             ONE MARKET
//////////////////////////////////////////////////////////////*/

interface Props { p: Precision; action: Action; reload: () => Promise<void> }

export function PrecisionPage({ address }: { address: Address }) {
  const { session, token } = useApp();
  const account = session?.account;
  const [p, setP] = useState<Precision | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const action = useAction();
  const reload = useCallback(async () => { setP(await loadPrecision(address, token, account)); }, [address, token, account]);
  useEffect(() => {
    let live = true;
    const load = () => loadPrecision(address, token, account).then((x) => {
      if (!live) return;
      if (x.source === "Signal") return setFailed("This prediction was about an opportunity market, which this site no longer has.");
      setP(x); setFailed(null);
    });
    Promise.all(PRECISIONS.map((f) => client.readContract({ address: f, abi: precisionFactoryAbi, functionName: "isMarket", args: [address] }))).then((ok) => {
      if (!live) return;
      if (!ok.includes(true)) return setFailed("There's no prediction at this address.");
      load().catch((e) => { console.error(e); if (live) setFailed("Couldn't load this prediction. Reload to try again."); });
    }, () => live && setFailed("Couldn't reach the network. Reload to try again."));
    const timer = setInterval(() => { load().catch(() => {}); }, 20000);
    return () => { live = false; clearInterval(timer); };
  }, [address, token, account]);

  if (!p) return <p className="band empty">{failed ?? "Loading prediction…"}</p>;
  const steps = ["Predictions", "Waiting for the answer", "Counting", "Paid out"];
  const at = { Open: 0, Waiting: 1, Scoring: 2, Counting: 2, Settled: 3, Void: 3 }[p.stage];
  const note = [`close ${when(p.closesAt)}`, p.stage === "Settled" ? "" : `due ${when(p.answerAt)}`, "", ""];
  const props = { p, action, reload };
  return (
    <article className="market band">
      <header>
        <h1>{p.title}</h1>
        {p.details && <p className="details">{p.details}</p>}
        {p.link && <p><a href={p.link} target="_blank" rel="noreferrer noopener">See the source on {new URL(p.link).hostname.replace(/^www\./, "")}</a></p>}
        <p className="meta">{EXPLORER ? <a href={`${EXPLORER}/address/${p.address}`}>{short(p.address)}</a> : short(p.address)}, opened by {account?.toLowerCase() === p.creator.toLowerCase() ? "you" : short(p.creator)}</p>
      </header>
      {p.stage === "Void" ? <p className="notice">This prediction was called off. Everyone who played can take their whole stake back.</p>
        : <ol className="timeline">{steps.map((s, i) => <li key={s} className={i < at ? "done" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}><b>{s}</b> <span>{note[i]}</span></li>)}</ol>}
      <div className="columns">
        <div className="story">
          {p.stage === "Settled" ? <Outcome p={p} /> : <Rules p={p} />}
          <h3>Where the answer comes from</h3>
          <Origin p={p} />
          <p className="hint">Public: who plays and who tries to trade, and when. Never public: anyone's number, stake, price or payout. Once it's counted, everyone sees the pot and how close people were on average.</p>
        </div>
        <aside>
          <Play {...props} />
          <Trade {...props} />
          <Finish {...props} />
          <Status action={action} />
        </aside>
      </div>
    </article>
  );
}

function Origin({ p }: { p: Precision }) {
  if (p.source === "Feed") return feedName(p.from)
    ? <p>The first Chainlink {feedName(p.from)} price at or after {when(p.answerAt)}. Anyone can bring it in, and the contract checks it's the right one.</p>
    : <p className="error">A price contract this site doesn't know, {short(p.from)}. It could report anything, so only play if you trust it.</p>;
  if (p.oracle) return <p>Anyone who didn't play can propose the answer with a {money(p.oracle.bond)} USDC deposit. Others can challenge it the same way. If someone does, {p.oracle.council === 1 ? "one council wallet decides" : `a council decides, with ${p.oracle.threshold} of ${p.oracle.council} wallets agreeing`}, and whoever was wrong loses their deposit. With no final answer by {when(p.resolveBy)}, everyone gets their stake back.</p>;
  return <p>The wallet {short(p.from)} posts it. You're trusting them to be honest. If they haven't answered by {when(p.resolveBy)}, everyone gets their stake back.</p>;
}

function Rules({ p }: { p: Precision }) {
  return (
    <section>
      <h2>The closer you are, the more you get</h2>
      <dl className="tiles">
        <div><dt>Players</dt><dd>{p.players}</dd></div>
        <div><dt>Added to the pot, USDC</dt><dd>{money(p.bonus)}</dd></div>
        <div><dt>Stakes, USDC</dt><dd>{money(p.minStake)} to {money(p.maxStake)}</dd></div>
      </dl>
      <p>An exact answer scores 100%. The score falls steadily to zero at <b>{reachText(p)}</b>. The pot is every stake plus anything added, and it's shared by stake times score.</p>
      <Curve p={p} />
      <p className="notice">You can lose some or all of your stake. If everyone scores the same, everyone gets their stake back.</p>
      <p className="hint">Fewer than {p.crowd} players, or nobody close enough to score, means everyone is refunded.</p>
    </section>
  );
}

function Outcome({ p }: { p: Precision }) {
  const pot = p.staked + p.bonus;
  const average = Number(p.points) / Number(p.staked) / 10_000;
  const even = Math.min(1, Number(p.points) / Number(pot) / 10_000); // the score that returns exactly the stake
  const off = BigInt(Math.floor(Number(p.reach) * (1 - even)));
  return (
    <section>
      <h2>The answer is {figure(p.answer!, p)}</h2>
      <dl className="tiles">
        <div><dt>Players</dt><dd>{p.people}</dd></div>
        <div><dt>The pot, USDC</dt><dd>{money(pot)}</dd></div>
        <div><dt>Average score</dt><dd>{(average * 100).toFixed(0)}%</dd></div>
        <div><dt>An exact answer paid</dt><dd>{multiple(p, 1).toFixed(2)}×</dd></div>
      </dl>
      <p>{even >= 1 ? "Only exact answers got their whole stake back." : `Anyone within ${distance(off, p)} of it got back at least what they staked.`}</p>
      <Curve p={p} />
    </section>
  );
}

const distance = (off: bigint, p: Precision) => (p.unit === "%" ? `${figure(off, { ...p, unit: "" })} ${off === 10n ** BigInt(p.decimals) ? "point" : "points"}` : figure(off, p));

/** Score by distance while open; what each USDC came back as once it's paid out. */
function Curve({ p }: { p: Precision }) {
  const done = p.stage === "Settled";
  const steps = [0n, 10n, 25n, 50n, 75n, 100n];
  return (
    <div className="scroll"><table>
      <thead><tr><th>Distance from the answer</th><th>Score</th>{done && <th>Each 100 USDC paid</th>}</tr></thead>
      <tbody>{steps.map((s) => {
        const c = Number(100n - s) / 100;
        const off = done ? distance((p.reach * s) / 100n, p) : p.relative ? `${(Number(p.cutoff) * Number(s)) / 10_000}%` : distance((p.cutoff * s) / 100n, p);
        return <tr key={String(s)}><td>{s === 0n ? "Exact" : s === 100n ? `${off} or more` : off}</td><td>{c * 100}%</td>{done && <td>{(multiple(p, c) * 100).toFixed(2)}</td>}</tr>;
      })}</tbody>
    </table></div>
  );
}

function Play({ p, action, reload }: Props) {
  const { session, token, connect } = useApp();
  const [text, setText] = useState("");
  const [amount, setAmount] = useState("");
  const [mine, setMine] = useState<{ guess: bigint; stake: bigint } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => { setMine(null); setDone(null); }, [session]);
  const guess = useMemo(() => { try { return text.trim() ? parseFigure(text, p.decimals) : null; } catch { return null; } }, [text, p.decimals]);
  if (!session) return <section className="panel"><h3>{p.stage === "Open" ? "Make your prediction" : "Did you play?"}</h3><button onClick={connect}>Connect wallet</button></section>;
  const me = p.me;
  if (!me) return null;

  const position = async () => {
    const [guessed, staked] = (await client.readContract({ address: p.address, abi: precisionAbi, functionName: "positionOf", args: [session.account] })) as unknown as Hex[];
    const [g, s] = await reveal(session, p.address, [guessed, staked]);
    return { guess: g, stake: s };
  };
  const play = () => action.run(async (step) => {
    setDone(null);
    const value = parseFigure(text, p.decimals);
    const stake = units(amount);
    if (value >= 2n ** 50n) throw new Error("That number is too large for this market.");
    if (stake < p.minStake || stake > p.maxStake) throw new Error(`Stakes here are from ${money(p.minStake)} to ${money(p.maxStake)} USDC.`);
    await ensurePrivate(session, token, stake, step);
    if (!me.operator) {
      step("Allow this market to take your stake, until predictions close…");
      await send(session, token, cTokenAbi, "setOperator", [p.address, p.closesAt]);
    }
    step("Encrypting your number on this device…");
    const e = await session.sdk.encrypt({
      values: [{ type: "euint64", value }, { type: "euint64", value: stake }], contractAddress: p.address, userAddress: session.account,
    });
    step("Confirm your prediction in your wallet…");
    await send(session, p.address, precisionAbi, "predict", [e.encryptedValues[0], e.encryptedValues[1], e.inputProof]);
    step("Checking that it counted…");
    const after = await position();
    await reload();
    setMine(after);
    if (after.stake !== stake || after.guess !== value) throw new Error("Your prediction didn't count and no money was taken. Check your private balance and try again.");
    setDone(`You predicted ${figure(value, p)} with ${money(stake)} USDC behind it. Only you can see that.`);
  });
  const over = p.stage === "Settled" || p.stage === "Void";
  const score = mine && p.answer !== null ? closeness(mine.guess, p) : 0n;
  const back = mine && (p.stage === "Void" ? mine.stake : payout(p, mine.stake * score));
  // After a refused entry the contract lets the wallet try again.
  const canPlay = p.stage === "Open" && (!me.played || (mine !== null && mine.stake === 0n));
  const range = guess !== null && guess < 2n ** 50n ? span(p, guess) : null;

  return (
    <>
      {canPlay && (me.may ? (
        <section className="panel">
          <h3>Make your prediction</h3>
          <Field id="guess" label={`Your number${p.unit ? `, in ${p.unit}` : ""}`} hint={range ?? "One prediction per wallet, and it can't be changed."}>
            <input id="guess" inputMode="decimal" value={text} placeholder={p.unit === "%" ? "41.3" : ""} onChange={(e) => setText(e.target.value)} />
          </Field>
          <Field id="guess-amount" label="Stake, in USDC" hint="You can lose this. If you need private USDC, test money is added for you.">
            <input id="guess-amount" inputMode="decimal" value={amount} placeholder={money(p.minStake)} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <button disabled={action.busy} onClick={play}>Place private prediction</button>
        </section>
      ) : <section className="panel"><h3>You can't play here</h3><p>This wallet gives the answer, so it can't also predict it.</p></section>)}
      {done && <p className="notice" role="status">{done}</p>}
      {me.played && (
        <section className="panel">
          <h3>Your prediction</h3>
          {!mine ? <button className="quiet" disabled={action.busy} onClick={() => action.run(async (step) => { step("Sign in your wallet to decrypt…"); setMine(await position()); })}>Show my prediction</button>
            : mine.stake === 0n ? <p>{p.stage !== "Open" && p.offers.some((o) => o.status === "Tried" && !p.positions[o.position].bought && p.positions[o.position].owner.toLowerCase() === session.account.toLowerCase()) ? "You sold it, so its payout belongs to the buyer." : "It didn't count, so nothing was taken."}</p> : (
              <table><tbody>
                <tr><td>Your number</td><td>{figure(mine.guess, p)}</td></tr>
                <tr><td>Your stake</td><td>{money(mine.stake)} USDC</td></tr>
                {p.answer !== null && <tr><td>Your score</td><td>{(Number(score) / 100).toFixed(1)}%</td></tr>}
                {over && <tr><td>You get back</td><td>{money(back!)} USDC</td></tr>}
                {p.stage === "Settled" && <tr><td>Profit or loss</td><td>{back! >= mine.stake ? "+" : "−"}{money(back! >= mine.stake ? back! - mine.stake : mine.stake - back!)} USDC</td></tr>}
              </tbody></table>)}
          {over && !me.claimed && <button disabled={action.busy} onClick={() => action.run(async (step) => {
            step("Confirm in your wallet…");
            await send(session, p.address, precisionAbi, "claim");
            await reload();
          })}>{p.stage === "Void" ? "Take my stake back" : "Collect my payout"}</button>}
          {over && me.claimed && <p className="hint">You've been paid in full.</p>}
          {!over && p.stage !== "Open" && <p className="hint">Your payout is ready once the answer is in and counted.</p>}
        </section>
      )}
    </>
  );
}

/** The answers for which this number would earn something. */
function span(p: Precision, guess: bigint): string {
  if (p.relative) {
    // Answers A with |A - g| < A x c, so A lies between g / (1 + c) and g / (1 - c).
    const c = Number(p.cutoff) / 10_000;
    const f = (x: number) => figure(BigInt(Math.round(x)), p);
    return `Earns something if the answer is between ${f(Number(guess) / (1 + c))} and ${c < 1 ? f(Number(guess) / (1 - c)) : "any higher number"}.`;
  }
  const r = reachAt(p, 0n);
  return `Earns something if the answer is between ${figure(guess > r ? guess - r : 0n, p)} and ${figure(guess + r, p)}.`;
}

/** Bringing in the answer and counting: open to anyone, so nothing depends on the creator. */
function Finish({ p, action, reload }: Props) {
  const { session, connect } = useApp();
  const [text, setText] = useState("");
  const go = (work: (s: Session, step: (t: string) => void) => Promise<void>) => async () => {
    const s = session ?? (await connect());
    if (s) await action.run(async (step) => { try { await work(s, step); } finally { await reload(); } });
  };
  const call = (s: Session, fn: string, args: readonly unknown[] = []) => send(s, p.address, precisionAbi, fn, args);
  const count = async (s: Session, step: (t: string) => void) => {
    for (;;) {
      const now = await loadPrecision(p.address);
      if (now.stage !== "Scoring") break;
      step(`Scoring in private: ${now.scored} of ${now.positions.length || now.players}. Confirm in your wallet…`);
      await call(s, "score", [BATCH]);
    }
    if ((await loadPrecision(p.address)).stage !== "Counting") return;
    const handles = (await client.readContract({ address: p.address, abi: precisionAbi, functionName: "resultHandles" })) as Hex[];
    step("Zama's network is decrypting the pot…");
    const r = await s.sdk.decryption.decryptPublicValues(handles);
    step("Publish the pot in your wallet…");
    await call(s, "publish", [r.abiEncodedClearValues, r.decryptionProof]);
  };
  const due = p.now >= p.answerAt;
  const late = p.now > p.resolveBy;
  const resolver = session?.account.toLowerCase() === p.from.toLowerCase();
  const rounds = Math.ceil(((p.positions.length || p.players) - p.scored) / Number(BATCH)) + 1;
  const refund = <button className="quiet" disabled={action.busy} onClick={go(async (s, step) => { step("Confirm in your wallet…"); await call(s, "refund"); })}>Refund everyone</button>;

  if (p.stage === "Waiting" && late) return <section className="panel"><h3>No answer came</h3><p>The deadline has passed, so anyone can release every stake.</p>{refund}</section>;
  if (p.stage === "Waiting" && !due) return <p className="hint">The answer is due {when(p.answerAt)}.</p>;
  if (p.stage === "Waiting" && p.oracle) return <OraclePanel p={p} o={p.oracle} action={action} go={go} />;
  if (p.stage === "Waiting" && p.source === "Named") return resolver ? (
    <section className="panel">
      <h3>Post the answer</h3>
      <Field id="answer" label={`The number${p.unit ? `, in ${p.unit}` : ""}`}><input id="answer" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} /></Field>
      <button disabled={action.busy || !text.trim()} onClick={go(async (s, step) => { const v = parseFigure(text, p.decimals); step(`Confirm ${figure(v, p)} in your wallet…`); await call(s, "answerNamed", [v]); })}>Post it, this is final</button>
    </section>
  ) : <p className="hint">Waiting for {short(p.from)} to post the answer, by {when(p.resolveBy)}.</p>;
  if (p.stage === "Waiting") return (
    <section className="panel">
      <h3>Bring in the answer</h3>
      <p>Anyone can do this. The contract only takes the right price.</p>
      <button disabled={action.busy} onClick={go(async (s, step) => {
        step("Finding the right price…");
        const round = await firstRoundAt(p.from, p.answerAt);
        step("Confirm in your wallet…");
        await call(s, "answerFromFeed", [round]);
      })}>Bring in the answer</button>
    </section>
  );
  if (p.stage === "Scoring" || p.stage === "Counting") return (
    <section className="panel">
      <h3>The answer is {figure(p.answer!, p)}</h3>
      <p>Next, everyone is scored without revealing anyone's number. Anyone can do it. It takes {p.stage === "Counting" ? "one transaction" : `${rounds} transactions`}.</p>
      <button disabled={action.busy} onClick={go(count)}>Count and pay out</button>
      {p.now > p.resolveBy + 7 * 86400 && refund}
    </section>
  );
  if (p.stage === "Void" && p.bonus > 0n && !p.bonusWithdrawn && session?.account.toLowerCase() === p.creator.toLowerCase()) return (
    <section className="panel"><button disabled={action.busy} onClick={go(async (s, step) => { step("Confirm in your wallet…"); await call(s, "withdrawBonus"); })}>Take my bonus back</button></section>
  );
  return null;
}

type Go = (work: (s: Session, step: (t: string) => void) => Promise<void>) => () => Promise<void>;

/** Proposing, challenging and settling an answer that no price feed carries. */
function OraclePanel({ p, o, action, go }: { p: Precision; o: Oracle; action: Action; go: Go }) {
  const { token } = useApp();
  const [text, setText] = useState("");
  const [proof, setProof] = useState("");
  const say = (v: bigint) => figure(v, p);
  const put = (fn: "propose" | "challenge" | "vote") => go(async (s, step) => {
    const v = parseFigure(text, p.decimals);
    if (fn !== "vote") await approvePublic(s, token, p.from, o.bond, step);
    step(`Confirm ${say(v)} in your wallet…`);
    await send(s, p.from, oracleAbi, fn, fn === "vote" ? [p.address, v] : [p.address, v, proof.trim()]);
    setText("");
  });
  const number = <Field id="oracle-answer" label={`The number${p.unit ? `, in ${p.unit}` : ""}`}><input id="oracle-answer" inputMode="decimal" value={text} onChange={(e) => setText(e.target.value)} /></Field>;
  const evidence = <Field id="oracle-proof" label="Where you read it"><input id="oracle-proof" value={proof} maxLength={300} placeholder="A link others can check" onChange={(e) => setProof(e.target.value)} /></Field>;
  const button = (label: string, fn: "propose" | "challenge" | "vote", ready = true) => <button disabled={action.busy || !text.trim() || !ready} onClick={put(fn)}>{label}</button>;

  if (o.status === "None") return p.now > o.proposeBy ? <p className="hint">Nobody proposed an answer in time. After {when(p.resolveBy)}, everyone can be refunded.</p> : (
    <section className="panel">
      <h3>Propose the answer</h3>
      <p>Your {money(o.bond)} USDC deposit comes back if nobody proves you wrong.</p>
      {number}{evidence}{button("Propose it", "propose", proof.trim() !== "")}
    </section>
  );
  if (o.status === "Proposed" && p.now >= o.challengeBy) return (
    <section className="panel">
      <h3>Proposed: {say(o.value)}</h3>
      <p>Nobody challenged it in time. Anyone can make it final.</p>
      <button disabled={action.busy} onClick={go(async (s, step) => { step("Confirm in your wallet…"); await send(s, p.from, oracleAbi, "finalize", [p.address]); })}>Make it final</button>
    </section>
  );
  if (o.status === "Proposed") return (
    <section className="panel">
      <h3>Proposed: {say(o.value)}</h3>
      <p>By {short(o.proposer)}. It becomes final at {when(o.challengeBy)} unless someone challenges it.</p>
      <details>
        <summary>That's wrong</summary>
        <p>Put down {money(o.bond)} USDC behind the right number. If the council agrees with you, you get it back plus theirs. If not, you lose it.</p>
        {number}{evidence}{button("Challenge it", "challenge", proof.trim() !== "")}
      </details>
    </section>
  );
  if (o.status === "Disputed") return (
    <section className="panel">
      <h3>The answer is disputed</h3>
      <table><tbody>
        <tr><td>{short(o.proposer)} says</td><td>{say(o.value)}</td></tr>
        <tr><td>{short(o.challenger)} says</td><td>{say(o.counter)}</td></tr>
      </tbody></table>
      {o.onCouncil ? <><p>You're on the council. Check the source and give the right number, which can be a third one.</p>{number}{button("Vote", "vote")}</> : <p className="hint">The council is deciding, by {when(p.resolveBy)}.</p>}
    </section>
  );
  return null;
}

/*//////////////////////////////////////////////////////////////
                               OPENING ONE
//////////////////////////////////////////////////////////////*/

export function PrecisionCreate() {
  const { session, token, connect } = useApp();
  const action = useAction();
  const [source, setSource] = useState<Precision["source"]>(FEEDS.length ? "Feed" : "Named");
  const [feed, setFeed] = useState<string>(FEEDS[0]?.address ?? "");
  const [price, setPrice] = useState<bigint | null>(null);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [group, setGroup] = useState<Group>("crypto");
  const [unit, setUnit] = useState("USD");
  const [decimals, setDecimals] = useState("2");
  const [open, setOpen] = useState(Boolean(ORACLE));
  const [judge, setJudge] = useState("");
  const [closes, setCloses] = useState(() => local(Date.now() + 2 * DAY));
  const [answers, setAnswers] = useState(() => local(Date.now() + 3 * DAY));
  const [cutoff, setCutoff] = useState(FEEDS.length ? "5" : "10");
  const [min, setMin] = useState("10");
  const [max, setMax] = useState("1000");
  const [bonus, setBonus] = useState("0");
  const [crowd, setCrowd] = useState("5");

  useEffect(() => { setPrice(null); if (source === "Feed" && isAddress(feed)) latestPrice(feed).then(setPrice, () => {}); }, [source, feed]);

  const relative = source === "Feed" || unit.trim() !== "%"; // shares of 100 are measured in points
  const choose = (s: Precision["source"]) => { setSource(s); setCutoff(s === "Feed" ? "5" : "10"); };
  const chosen = FEEDS.find((f) => f.address === feed);
  const feedTitle = chosen?.name ?? "";
  const feedPlaces = chosen?.decimals ?? 2;
  const auto = source === "Feed" ? `What will ${feedTitle} be on ${answers ? when(secs(answers)) : "…"}?` : "";
  const asked = title.trim() || auto;

  async function submit() {
    const s = session ?? (await connect());
    if (!s) return;
    let made: Address | undefined;
    await action.run(async (step) => {
      const closesAt = secs(closes);
      const answerAt = secs(answers);
      const pays = units(bonus);
      if (!asked) throw new Error("Write the question first.");
      if (!(closesAt > Date.now() / 1000)) throw new Error("Predictions have to close in the future.");
      if (!(answerAt >= closesAt)) throw new Error("The answer has to come after predictions close.");
      const far = Number(cutoff);
      if (!(far > 0) || (relative && far > 100)) throw new Error(relative ? "The cutoff is a percentage from 0 to 100." : "The cutoff must be above zero.");
      if (units(min) <= 0n || units(max) < units(min)) throw new Error("The largest stake can't be below the smallest, and both must be above zero.");
      if (units(max) > 2n ** 40n) throw new Error("The largest stake can be up to 1,000,000 USDC.");
      if (!Number.isInteger(Number(crowd)) || Number(crowd) < 3 || Number(crowd) > 1000) throw new Error("The smallest group is 3 people.");
      const places = source === "Named" ? Number(decimals) : feedPlaces;
      if (!Number.isInteger(places) || places < 0 || places > 8) throw new Error("Use 0 to 8 decimal places.");
      const answerer = source === "Feed" ? feed : open ? ORACLE : judge.trim() || s.account;
      if (!isAddress(answerer) || answerer === zeroAddress) throw new Error("That isn't a wallet address.");
      if (pays > 0n) await approvePublic(s, token, PRECISION, pays, step);
      step("Opening the prediction…");
      const hash = await send(s, PRECISION, precisionFactoryAbi, "createMarket", [{
        metadata: JSON.stringify({ title: asked, details: details.trim(), group: source === "Feed" ? "crypto" : group }),
        unit: source === "Feed" ? "USD" : unit.trim(),
        source: SOURCES.indexOf(source), from: answerer, metric: 0, option: 0,
        decimals: places, closesAt, answerAt, resolveBy: answerAt + 7 * 86400,
        relative, cutoff: relative ? BigInt(Math.round(far * 100)) : parseFigure(cutoff, places),
        minStake: units(min), maxStake: units(max), bonus: pays, crowd: Number(crowd),
      }]);
      const receipt = await client.getTransactionReceipt({ hash });
      made = parseEventLogs({ abi: precisionFactoryAbi, eventName: "MarketCreated", logs: receipt.logs })[0].args.market;
    });
    if (made) location.hash = `#/predict/${made}`;
  }

  return (
    <section className="band narrow">
      <h1>Open a prediction</h1>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <fieldset>
          <legend>What people predict</legend>
          {FEEDS.length > 0 && <label className="check"><input id="from-feed" type="radio" name="source" checked={source === "Feed"} onChange={() => choose("Feed")} /> A price, from Chainlink</label>}
          <label className="check"><input id="from-named" type="radio" name="source" checked={source === "Named"} onChange={() => choose("Named")} /> Any other number, such as TVL or trading volume</label>
        </fieldset>
        {source === "Feed" && <Field id="feed" label="Price" hint={price !== null ? `Now ${figure(price / 10n ** BigInt(8 - feedPlaces), { decimals: feedPlaces, unit: "USD" })} on testnet, which can differ from the real market.` : undefined}><select id="feed" value={feed} onChange={(e) => setFeed(e.target.value)}>{FEEDS.map((f) => <option key={f.address} value={f.address}>{f.name}</option>)}</select></Field>}
        <Field id="predict-title" label="Question" hint={auto && !title ? "Leave it empty to use this wording." : undefined}><input id="predict-title" value={title} maxLength={140} placeholder={auto || "What will our TVL be on March 1?"} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field id="predict-details" label={source === "Named" ? "Exactly how the answer is found" : "Details (optional)"} hint={source === "Named" ? "Name the website, the figure and the time. An average over a few hours is harder to push than one moment." : undefined}><textarea id="predict-details" rows={3} value={details} onChange={(e) => setDetails(e.target.value)} /></Field>
        {source === "Named" && <>
          <Field id="group" label="Group"><select id="group" value={group} onChange={(e) => setGroup(e.target.value as Group)}>{Object.entries(GROUPS).map(([k, name]) => <option key={k} value={k}>{name}</option>)}</select></Field>
          <div className="pair">
            <Field id="unit" label="Unit"><input id="unit" value={unit} maxLength={12} onChange={(e) => setUnit(e.target.value)} /></Field>
            <Field id="decimals" label="Decimal places"><input id="decimals" type="number" min={0} max={8} value={decimals} onChange={(e) => setDecimals(e.target.value)} /></Field>
          </div>
          {ORACLE && <Field id="answerer" label="Who brings in the answer"><select id="answerer" value={open ? "oracle" : "wallet"} onChange={(e) => setOpen(e.target.value === "oracle")}>
            <option value="oracle">Anyone, and others can challenge it</option>
            <option value="wallet">One wallet I choose</option>
          </select></Field>}
          {!open && <Field id="judge" label="Wallet that posts the answer" hint="Players trust this wallet, and it can't play. Leave empty for yours."><input id="judge" value={judge} placeholder={session?.account ?? "0x…"} onChange={(e) => setJudge(e.target.value)} /></Field>}
        </>}
        <div className="pair">
          <Field id="predict-closes" label="Predictions close"><input id="predict-closes" type="datetime-local" value={closes} onChange={(e) => setCloses(e.target.value)} /></Field>
          <Field id="answers" label="The answer is taken at" hint="With no answer 7 days later, everyone is refunded."><input id="answers" type="datetime-local" value={answers} onChange={(e) => setAnswers(e.target.value)} /></Field>
        </div>
        <Field id="cutoff" label={relative ? "Score nothing when this far off, in % of the answer" : "Score nothing when this many points off"} hint={source === "Feed" ? "Match it to how far the price usually moves in that time. Too wide, and everyone scores well." : "Smaller is harder and pays exact answers more."}>
          <input id="cutoff" inputMode="decimal" value={cutoff} onChange={(e) => setCutoff(e.target.value)} />
        </Field>
        <div className="pair">
          <Field id="predict-min" label="Smallest stake, in USDC"><input id="predict-min" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
          <Field id="predict-max" label="Largest stake, in USDC"><input id="predict-max" inputMode="decimal" value={max} onChange={(e) => setMax(e.target.value)} /></Field>
        </div>
        <div className="pair">
          <Field id="bonus" label="Add to the pot, in USDC (optional)" hint="Paid now. All of it goes to the players."><input id="bonus" inputMode="decimal" value={bonus} onChange={(e) => setBonus(e.target.value)} /></Field>
          <Field id="predict-crowd" label="Fewest players" hint="With fewer, everyone is refunded and nothing is revealed."><input id="predict-crowd" type="number" min={3} max={1000} value={crowd} onChange={(e) => setCrowd(e.target.value)} /></Field>
        </div>
        <button disabled={action.busy}>{session ? "Open the prediction" : "Connect wallet and open"}</button>
        <Status action={action} />
      </form>
    </section>
  );
}
