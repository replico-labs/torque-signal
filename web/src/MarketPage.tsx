import { useCallback, useEffect, useState } from "react";
import { isAddress, toHex, type Address, type Hex } from "viem";
import { Field, Status, until, useAction, useApp, when, type Action } from "./app-context";
import { client, cTokenAbi, isOurMarket, money, reveal, send, short, units, type Session } from "./chain";
import { marketAbi } from "./abi";
import { EXPLORER } from "./config";
import { describeRules, findKey, loadDetail, parseKey, rewardOf, saveKey, type Detail, type RulesKey } from "./market";
import { Activity, Belief, Drift, headline, Joined, type Figures } from "./charts";
import { privateBalance, shield, mintTest } from "./Funds";

interface Props { m: Detail; action: Action; reload: () => Promise<void> }

export function MarketPage({ address }: { address: Address }) {
  const { session, token } = useApp();
  const [m, setM] = useState<Detail | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const action = useAction();
  const account = session?.account;
  const reload = useCallback(async () => { setM(await loadDetail(address, token, account)); }, [address, token, account]);

  useEffect(() => {
    let live = true;
    const load = () => loadDetail(address, token, account).then((d) => { if (live) { setM(d); setFailed(null); } });
    isOurMarket(address).then((ok) => {
      if (!live) return;
      if (!ok) return setFailed("There's no market at this address.");
      load().catch((e) => { console.error(e); if (live) setFailed("Couldn't load this market. Reload to try again."); });
    }, () => live && setFailed("Couldn't reach the network. Reload to try again."));
    const timer = setInterval(() => { load().catch(() => {}); }, 20000);
    return () => { live = false; clearInterval(timer); };
  }, [address, token, account]);

  if (failed && !m) return <p className="band empty">{failed}</p>;
  if (!m) return <p className="band empty">Loading market…</p>;
  const sponsor = account?.toLowerCase() === m.sponsor.toLowerCase();
  const props = { m, action, reload };
  return (
    <article className="market band">
      <header>
        <h1>{m.title}</h1>
        {m.details && <p className="details">{m.details}</p>}
        <p className="meta">
          {EXPLORER ? <a href={`${EXPLORER}/address/${m.address}`}>{short(m.address)}</a> : short(m.address)}, opened by {sponsor ? "you" : short(m.sponsor)}{m.inviteOnly && ", invite-only"}
        </p>
      </header>
      <Timeline m={m} />
      <div className="columns">
        <div className="story">
          {m.results ? <><Results m={m} />{sponsor && m.rounds.length > 0 && <History m={m} />}</> : sponsor && m.phase !== "Void" ? <Analytics m={m} reload={reload} /> : <Hidden m={m} />}
          <TakingPart m={m} />
          <p className="hint">Public: when someone joins, and from which wallet. Never public: what they chose or how much they staked.</p>
        </div>
        <aside>
          <Terms m={m} />
          {sponsor ? <SponsorPanel {...props} /> : <BackerPanel {...props} />}
          <Everyone {...props} />
          <Status action={action} />
        </aside>
      </div>
    </article>
  );
}

function Timeline({ m }: { m: Detail }) {
  const steps = ["Backing", "Counting", "Naming winners", "Paid out"];
  if (m.phase === "Void") return <p className="notice">This market was called off. Everyone who took part can take their stake back.</p>;
  const at = { Open: 0, Closed: 1, Resolving: 2, Settled: 3 }[m.phase];
  const note = [`closes ${when(m.closesAt)}`, "", `by ${when(m.resolveBy)}`, ""];
  return <ol className="timeline">{steps.map((s, i) => <li key={s} className={i < at ? "done" : i === at ? "now" : ""} aria-current={i === at ? "step" : undefined}><b>{s}</b> <span>{note[i]}</span></li>)}</ol>;
}

function Terms({ m }: { m: Detail }) {
  const known = m.rules.participationBps > 0 || m.rules.sliceBps.length > 0;
  return (
    <section className="terms">
      <p className="reward"><b>{money(m.pool)} USDC</b> reward, locked in the market</p>
      <p>{m.settledByDefault ? "The sponsor missed the deadline, so the whole reward goes to all backers, by stake." : known ? describeRules(m.rules) : "The split is sealed. The sponsor fixed it before opening and can't change it; it's shown when winners are named."}</p>
      <p>Stakes come back in full to everyone, whatever wins. The smallest stake is {money(m.minStake)} USDC.</p>
    </section>
  );
}

function TakingPart({ m }: { m: Detail }) {
  const to = Math.min(m.closesAt, Math.max(m.now, m.openedAt + 60));
  const joined = m.joinTimes.length;
  return (
    <>
      <h3>Taking part</h3>
      <dl className="tiles">
        <div><dt>Wallets joined</dt><dd>{joined}</dd></div>
        <div><dt>Bets placed</dt><dd>{m.betTimes.length}</dd></div>
        {m.inviteOnly && m.inviteCount > 0 && <div><dt>Turnout, of {m.inviteCount} invited</dt><dd>{Math.round((joined / m.inviteCount) * 100)}%</dd></div>}
      </dl>
      <h4>Wallets that have joined</h4>
      <Joined times={m.joinTimes} from={m.openedAt} to={to} />
      <Activity times={m.betTimes} from={m.openedAt} to={to} />
    </>
  );
}

const Hidden = ({ m }: { m: Detail }) => (
  <section>
    <h2>{m.phase === "Void" ? "Nothing was revealed" : m.phase === "Open" ? "Totals stay sealed until backing closes" : "The totals are being counted"}</h2>
    <ul className="options">{m.options.map((o, i) => <li key={i}><span>{o}</span><span className="cipher">{m.phase === "Void" ? "not revealed" : "encrypted"}</span></li>)}</ul>
    {m.phase !== "Void" && <p className="hint">If at least {m.crowd} people take part, everyone will see the total and the number of backers for each option. It never shows who chose what.</p>}
  </section>
);

function Results({ m }: { m: Detail }) {
  const f = m.results!;
  const total = Number(f.totals.reduce((a, b) => a + b, 0n));
  const won = m.winners.reduce((a, k) => a + Number(f.totals[k]), 0);
  const equal = m.equalShare * BigInt(f.participants);
  const people = BigInt(f.participants);
  const parts = [...m.winners.map((k) => ({ name: `Backers of ${m.options[k]}`, v: m.winnerPool[k], n: BigInt(f.backers[k]) })), { name: "Everyone, in equal shares", v: equal, n: people }, { name: "Everyone, by stake", v: m.byStakePool, n: people }]
    .filter((p) => p.v > 0n).sort((a, b) => (b.v > a.v ? 1 : -1));
  return (
    <section>
      <h2>{headline(m.options, f)}</h2>
      <Belief options={m.options} figures={f} winners={m.winners} />
      {m.phase === "Settled" && <>
        <h3>Where the reward went</h3>
        {m.winners.length > 0 && <p>{m.winners.map((k) => m.options[k]).join(", ")} {m.winners.length > 1 ? "were" : "was"} named, holding {total ? Math.round((won / total) * 100) : 0}% of the money staked.</p>}
        <div className="scroll"><table>
          <thead><tr><th>Paid to</th><th>USDC</th><th>Backers</th><th>Average each</th></tr></thead>
          <tbody>
            {parts.map((p) => <tr key={p.name}><td>{p.name}</td><td>{money(p.v)}</td><td>{String(p.n)}</td><td>{p.n ? money(p.v / p.n) : "–"}</td></tr>)}
            <tr><td>Whole reward</td><td>{money(m.pool)}</td><td>{f.participants}</td><td>{money(m.pool / people)}</td></tr>
          </tbody>
        </table></div>
      </>}
    </section>
  );
}

type Seen = { at: number; figures: Figures }[];

/** Every analytics round so far, decrypted for the sponsor. */
async function readRounds(s: Session, d: Detail): Promise<Seen> {
  const values = await reveal(s, d.address, d.rounds.flatMap((r) => [r.participants, ...r.totals, ...r.backers]));
  let at = 0;
  return d.rounds.map((r) => {
    const n = r.totals.length;
    const participants = Number(values[at++]);
    const totals = values.slice(at, (at += n));
    const backers = values.slice(at, (at += n)).map(Number);
    return { at: r.at, figures: { participants, totals, backers } };
  });
}

/** After the count, the sponsor can still see how opinion got there. */
function History({ m }: { m: Detail }) {
  const { session } = useApp();
  const action = useAction();
  const [seen, setSeen] = useState<Seen | null>(null);
  if (seen) return <Drift options={m.options} rounds={[...seen, { at: m.closesAt, figures: m.results! }]} />;
  return (
    <>
      <h3>How shares of the money moved</h3>
      <p className="hint">Only you can read the updates from before backing closed.</p>
      <button className="quiet" disabled={action.busy} onClick={() => action.run(async (step) => { step("Sign in your wallet to decrypt…"); setSeen(await readRounds(session!, m)); })}>Decrypt my updates</button>
      <Status action={action} />
    </>
  );
}

function Analytics({ m, reload }: Omit<Props, "action">) {
  const { session } = useApp();
  const action = useAction();
  const [seen, setSeen] = useState<Seen | null>(null);
  const frozen = m.phase !== "Open" || m.now >= m.freezeAt;
  const read = async (d: Detail) => setSeen(await readRounds(session!, d));
  const latest = seen?.at(-1);
  const pad = (f: Figures): Figures => ({ ...f, totals: m.options.map((_, i) => f.totals[i] ?? 0n), backers: m.options.map((_, i) => f.backers[i] ?? 0) });
  return (
    <section>
      <h2>{latest ? headline(m.options, pad(latest.figures)) : "Your analytics are ready to decrypt"}</h2>
      <p className="hint">Only you can read these figures. They move in groups of at least {m.crowd} new backers, and they never say who chose what. An option with a single backer does show that stake, without a name.</p>
      {latest && latest.figures.participants === 0 && <p className="notice">Fewer than {m.crowd} people have backed an option so far. Update again when more have joined.</p>}
      {latest && latest.figures.participants > 0 && <Belief options={m.options} figures={pad(latest.figures)} />}
      {seen && <Drift options={m.options} rounds={seen} />}
      <div className="buttons">
        {!frozen && <button disabled={action.busy || m.walletCount < m.crowd} onClick={() => action.run(async (step) => {
          step("Confirm the update in your wallet…");
          await send(session!, m.address, marketAbi, "refreshAnalytics");
          const next = await loadDetail(m.address, await client.readContract({ address: m.address, abi: marketAbi, functionName: "token" }), session!.account);
          step("Decrypting for you…");
          await read(next);
          await reload();
        })}>Update analytics</button>}
        {m.rounds.length > 0 && !seen && <button className="quiet" disabled={action.busy} onClick={() => action.run(async (step) => { step("Sign in your wallet to decrypt…"); await read(m); })}>Decrypt last update</button>}
      </div>
      <Status action={action} />
      <p className="hint">{frozen ? "Updates have stopped until the final totals, so the last people to join can't be singled out." : m.walletCount < m.crowd ? `You can update once ${m.crowd} wallets have joined. ${m.walletCount} have so far.` : `Updates stop ${when(m.freezeAt)}, for the last quarter of the backing period.`}</p>
    </section>
  );
}

function SponsorPanel({ m, action, reload }: Props) {
  const { session } = useApp();
  const [picks, setPicks] = useState<string[]>([]);
  const [key, setKey] = useState<RulesKey | null>(() => (m.sealed ? findKey(m.commitment) : null));
  const [text, setText] = useState("");
  const run = (label: string, fn: string, args: readonly unknown[] = []) => action.run(async (step) => {
    step(label);
    await send(session!, m.address, marketAbi, fn, args);
    await reload();
  });
  const rules = m.sealed ? key?.rules : m.rules;

  if (m.phase === "Resolving" && m.now <= m.resolveBy) {
    if (!rules) return (
      <section className="panel">
        <h3>Name the winners</h3>
        <Field id="rules-key" label="Rules key file" hint="The file that downloaded when you opened this market.">
          <input id="rules-key" type="file" accept="application/json" onChange={async (e) => {
            const file = e.target.files?.[0];
            await action.run(async () => {
              const k = parseKey(file ? await file.text() : null, m.commitment);
              if (!k) throw new Error("That file doesn't match this market's sealed rules.");
              saveKey(k);
              setKey(k);
            });
          }} />
        </Field>
      </section>
    );
    const n = rules.sliceBps.length;
    return (
      <section className="panel">
        <h3>{n > 1 ? "Name the winners" : n ? "Name the winner" : "Pay the reward"}</h3>
        {m.sealed && <p className="hint">Your sealed split: {describeRules(rules)}</p>}
        {rules.sliceBps.map((b, i) => (
          <Field key={i} id={`winner-${i}`} label={n > 1 ? `Place ${i + 1}, ${b / 100}% of the reward` : "Winning option"}>
            <select id={`winner-${i}`} value={picks[i] ?? ""} onChange={(e) => { const p = [...picks]; p[i] = e.target.value; setPicks(p); }}>
              <option value="">Choose…</option>
              {m.options.map((o, k) => <option key={k} value={k} disabled={picks.some((p, j) => j !== i && p === String(k))}>{o}</option>)}
            </select>
          </Field>
        ))}
        <button disabled={action.busy || rules.sliceBps.some((_, i) => !picks[i])} onClick={() => run("Confirm the winners in your wallet…", "resolve", [rules.sliceBps.map((_, i) => BigInt(picks[i])), rules, key?.salt ?? toHex(0, { size: 32 })])}>Confirm, this is final</button>
      </section>
    );
  }
  if (m.phase === "Void" && !m.poolWithdrawn) return <section className="panel"><button disabled={action.busy} onClick={() => run("Confirm in your wallet…", "withdrawPool")}>Take the reward back</button></section>;
  if (m.phase !== "Open") return null;
  return (
    <section className="panel">
      <h3>Run your market</h3>
      <AddOption m={m} action={action} run={run} />
      {m.inviteOnly && <>
        <Field id="invite-more" label="Invite more wallets"><textarea id="invite-more" rows={2} value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <button className="quiet" disabled={action.busy || !text.trim()} onClick={async () => {
          const list = text.split(/[\s,;]+/).filter(Boolean);
          const bad = list.find((a) => !isAddress(a));
          if (bad) return void action.run(async () => { throw new Error(`"${bad}" isn't a wallet address.`); });
          if (await run("Confirm the invites in your wallet…", "invite", [list])) setText("");
        }}>Invite</button>
      </>}
      {m.walletCount === 0 && <button className="quiet" disabled={action.busy} onClick={() => run("Confirm in your wallet…", "cancel")}>Call off this market</button>}
    </section>
  );
}

function AddOption({ m, action, run }: { m: Detail; action: Action; run: (l: string, f: string, a: unknown[]) => Promise<boolean> }) {
  const [name, setName] = useState("");
  if (m.options.length >= 12) return null;
  return (
    <Field id="new-option" label="Add an option">
      <div className="line">
        <input id="new-option" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        <button type="button" className="quiet" disabled={action.busy || !name.trim()} onClick={async () => { if (await run("Confirm in your wallet…", "listOption", [name.trim()])) setName(""); }}>Add</button>
      </div>
    </Field>
  );
}

function BackerPanel({ m, action, reload }: Props) {
  const { session, token, connect } = useApp();
  const [option, setOption] = useState("");
  const [amount, setAmount] = useState("");
  const [mine, setMine] = useState<bigint[] | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => { setMine(null); setDone(null); }, [session]);
  if (!session) return <section className="panel"><h3>{m.phase === "Open" ? "Back an option" : "Did you take part?"}</h3><button onClick={connect}>Connect wallet</button></section>;
  const me = m.me;
  if (!me) return null;

  const position = async () => {
    const [stakes] = (await client.readContract({ address: m.address, abi: marketAbi, functionName: "positionOf", args: [session.account] })) as unknown as [Hex[], Hex];
    return reveal(session, m.address, stakes);
  };
  const back = () => action.run(async (step) => {
    setDone(null);
    const value = units(amount);
    if (option === "") throw new Error("Choose an option first.");
    if (value < m.minStake) throw new Error(`The smallest stake here is ${money(m.minStake)} USDC.`);
    // The contract can't refuse a short balance without leaking it, so check here.
    step("Sign in your wallet to check your private balance…");
    const have = await privateBalance(session, token);
    if (have < value) {
      // Converting is public. Rounding up to whole thousands keeps the amount
      // from matching the stake, which an option with one backer would show.
      const lot = units("1000");
      const need = ((value - have + lot - 1n) / lot) * lot;
      step("Getting test USDC…");
      const rate = await client.readContract({ address: token, abi: cTokenAbi, functionName: "rate" });
      await mintTest(session, token, need * rate);
      await shield(session, token, need, step);
    }
    if (!me.operator) {
      step("Allow this market to take your stake, until backing closes…");
      await send(session, token, cTokenAbi, "setOperator", [m.address, m.closesAt]);
    }
    const before = me.backed ? await position() : [];
    step("Encrypting your choice on this device…");
    const e = await session.sdk.encrypt({
      values: [{ type: "euint8", value: BigInt(option) }, { type: "euint64", value }],
      contractAddress: m.address, userAddress: session.account,
    });
    step("Confirm your bet in your wallet…");
    await send(session, m.address, marketAbi, "back", [e.encryptedValues[0], e.encryptedValues[1], e.inputProof]);
    step("Checking that it counted…");
    const after = await position();
    setMine(after);
    await reload();
    if (after[Number(option)] - (before[Number(option)] ?? 0n) !== value) throw new Error("Your bet didn't count and no money was taken. Check your private balance and try again.");
    setDone(`You staked ${money(value)} USDC on ${m.options[Number(option)]}. Only you can see that.`);
    setAmount("");
  });
  const claimable = m.phase !== "Open" && me.backed && (!me.stakeReturned || (m.phase === "Settled" && !me.rewardClaimed));
  const stake = mine?.reduce((a, b) => a + b, 0n) ?? 0n;
  const reward = mine ? rewardOf(m, mine) : 0n;
  const run = (label: string, fn: string, args: unknown[]) => action.run(async (step) => { step(label); await send(session, m.address, marketAbi, fn, args); await reload(); });

  return (
    <>
      {m.phase === "Open" && (m.inviteOnly && !me.invited
        ? <section className="panel"><h3>Invite-only</h3><p>Your wallet isn't on the list. Ask the sponsor to add {short(session.account)}.</p></section>
        : <section className="panel">
            <h3>Back an option</h3>
            <Field id="back-option" label="Option">
              <select id="back-option" value={option} onChange={(e) => setOption(e.target.value)}>
                <option value="">Choose…</option>
                {m.options.map((o, i) => <option key={i} value={i}>{o}</option>)}
              </select>
            </Field>
            <Field id="back-amount" label="Stake, in USDC" hint="If you need private USDC, test money is added for you in rounded amounts, so it can't be matched to your stake.">
              <input id="back-amount" inputMode="decimal" value={amount} placeholder={money(m.minStake)} onChange={(e) => setAmount(e.target.value)} />
            </Field>
            <button disabled={action.busy} onClick={back}>{me.backed ? "Add to your bets" : "Place private bet"}</button>
            {m.openListing && <AddOption m={m} action={action} run={run} />}
            {done && <p className="notice" role="status">{done}</p>}
          </section>)}
      {me.backed && (
        <section className="panel">
          <h3>Your position</h3>
          {!mine ? <button className="quiet" disabled={action.busy} onClick={() => action.run(async (step) => { step("Sign in your wallet to decrypt…"); setMine(await position()); })}>Show my bets</button> : (
            <table><tbody>
              {mine.map((v, i) => v > 0n && <tr key={i}><td>{m.options[i]}</td><td>{money(v)} USDC</td></tr>)}
              {stake === 0n && <tr><td>None of your bets counted, so nothing was taken.</td></tr>}
              {m.phase === "Settled" && stake > 0n && <>
                <tr><td>Reward</td><td>{money(reward)} USDC</td></tr>
                <tr><td>Return on stake</td><td>{(Number((reward * 10000n) / stake) / 100).toFixed(1)}%</td></tr>
              </>}
            </tbody></table>
          )}
          {claimable && <button disabled={action.busy} onClick={() => run("Confirm in your wallet…", "claim", [])}>{m.phase === "Settled" ? (me.stakeReturned ? "Claim my reward" : "Claim stake and reward") : "Take my stake back"}</button>}
          {claimable && m.phase !== "Settled" && m.phase !== "Void" && <p className="hint">Taking your stake back now doesn't affect your reward. You can claim that once winners are named.</p>}
          {!claimable && m.phase !== "Open" && <p className="hint">{m.phase === "Settled" || m.phase === "Void" ? "You've been paid in full." : "Your stake is back with you. Any reward follows once winners are named."}</p>}
        </section>
      )}
    </>
  );
}

/** Steps anyone can take, so a market never depends on the sponsor. */
function Everyone({ m, action, reload }: Props) {
  const { session, connect } = useApp();
  const go = (work: (s: NonNullable<typeof session>, step: (t: string) => void) => Promise<void>) => async () => {
    const s = session ?? (await connect());
    if (s) await action.run(async (step) => { await work(s, step); await reload(); });
  };
  const publish = async (s: NonNullable<typeof session>, step: (t: string) => void) => {
    if (!m.resultsRequested) {
      step("Ask for the count in your wallet…");
      await send(s, m.address, marketAbi, "requestResults");
    }
    const handles = (await client.readContract({ address: m.address, abi: marketAbi, functionName: "resultHandles" })) as Hex[];
    if (handles.length === 0) return; // too few wallets: called off
    step("Zama's network is decrypting the totals…");
    const r = await s.sdk.decryption.decryptPublicValues(handles);
    step("Publish the totals in your wallet…");
    await send(s, m.address, marketAbi, "publishResults", [r.abiEncodedClearValues, r.decryptionProof]);
  };
  if (m.phase === "Closed") return (
    <section className="panel">
      <h3>Count the totals</h3>
      <p>Anyone can do this. It reveals totals per option, never who chose what.</p>
      <button disabled={action.busy} onClick={go(publish)}>{m.resultsRequested ? "Publish the totals" : "Reveal the totals"}</button>
      {m.now > m.resolveBy + 30 * 86400 && <button className="quiet" disabled={action.busy} onClick={go(async (s) => { await send(s, m.address, marketAbi, "voidAbandoned"); })}>Call off and refund everyone</button>}
    </section>
  );
  if (m.phase === "Resolving") return m.now > m.resolveBy ? (
    <section className="panel">
      <h3>The sponsor missed the deadline</h3>
      <p>Anyone can now share the whole reward among all backers, by stake.</p>
      <button disabled={action.busy} onClick={go(async (s) => { await send(s, m.address, marketAbi, "settleByDefault"); })}>Share the reward</button>
    </section>
  ) : <p className="hint">The sponsor has {until(m.resolveBy, m.now)} left to name winners. After that, the whole reward goes to all backers, by stake.</p>;
  return null;
}
