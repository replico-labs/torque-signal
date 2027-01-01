import { useEffect, useState, type KeyboardEvent, type ReactNode } from "react";
import { parseUnits, type Hex } from "viem";
import { precisionAbi } from "./abi";
import { Field, until, useApp, when, type Action } from "./app-context";
import { client, cTokenAbi, money, reveal, send, short, units, ZERO_HANDLE, type Session } from "./chain";
import { ensurePrivate } from "./Funds";
import { closeness, figure, parseFigure, payout, reachAt, type Precision, type Position } from "./precision";

interface Props { p: Precision; action: Action; reload: () => Promise<void> }
type Tab = "place" | "sell" | "buy" | "history";
type Bet = Pick<Position, "id" | "claimed" | "listed" | "bought" | "guess" | "stake">;
type Step = (t: string) => void;

const TABS: [Tab, string][] = [["place", "Place bet"], ["sell", "Sell bet"], ["buy", "Buy bets"], ["history", "History & orders"]];
const PAR = 10_000n; // prices are in ten-thousandths of a USDC for each USDC staked
const MAX_PRICE = 400n * PAR;
const same = (a: string, b?: string) => a.toLowerCase() === b?.toLowerCase();

function parsePrice(text: string): bigint {
  const t = text.trim();
  if (!/^\d+(\.\d{1,4})?$/.test(t)) throw new Error("Write the price in digits, like 1.30, with up to 4 decimal places.");
  const v = parseUnits(t, 4);
  if (v === 0n || v > MAX_PRICE) throw new Error("Prices go from 0.0001 to 400 USDC for each USDC staked.");
  return v;
}
const attempt = <T,>(f: () => T): T | null => { try { return f(); } catch { return null; } };

/** The answers for which this number would earn something. */
function span(p: Precision, guess: bigint): string {
  const between = (a: bigint, b: bigint) => `${figure(a, p.unit === "%" ? p : { ...p, unit: "" })} to ${figure(b, p)}`;
  if (p.relative) {
    // Answers A with |A - g| < A x c, so A lies between g / (1 + c) and g / (1 - c).
    const c = Number(p.cutoff) / 10_000;
    const f = (x: number) => figure(BigInt(Math.round(x)), p);
    return c < 1 ? between(BigInt(Math.round(Number(guess) / (1 + c))), BigInt(Math.round(Number(guess) / (1 - c)))) : `${f(Number(guess) / (1 + c))} or more`;
  }
  const r = reachAt(p, 0n);
  return between(guess > r ? guess - r : 0n, guess + r);
}

const Line = ({ label, children }: { label: string; children: ReactNode }) => <div className="kv"><span>{label}</span><b>{children}</b></div>;
const Row = ({ title, note, value, sub, children }: { title: string; note: string; value?: ReactNode; sub?: string; children?: ReactNode }) => (
  <li>
    <div><b>{title}</b><span>{note}</span></div>
    {value !== undefined && <div><b>{value}</b>{sub && <span>{sub}</span>}</div>}
    {children}
  </li>
);

/** Everything a player does in one prediction, one tab at a time. */
export function Trade({ p, action, reload }: Props) {
  const { session, token, connect } = useApp();
  const [picked, setPicked] = useState<Tab | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [shown, setShown] = useState<Record<string, bigint>>({});
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => { setShown({}); setDone(null); }, [session]);
  const f = (k: string) => form[k] ?? "";
  const input = (k: string, placeholder = "") => <input id={k} inputMode="decimal" autoComplete="off" placeholder={placeholder} value={f(k)} onChange={(e) => { const v = e.target.value; setForm((old) => ({ ...old, [k]: v })); }} />;
  const clear = (...keys: string[]) => setForm((old) => ({ ...old, ...Object.fromEntries(keys.map((k) => [k, ""])) }));

  const account = session?.account;
  const me = p.me;
  const over = p.stage === "Settled" || p.stage === "Void";
  const trading = p.version >= 2 && p.stage === "Waiting" && p.now < p.answerAt;
  // Markets from before trading keep one bet per wallet, without an id.
  const bets: Bet[] = p.version >= 2 ? p.positions.filter((x) => same(x.owner, account))
    : me?.played ? [{ id: -1, claimed: me.claimed, listed: false, bought: false, guess: me.guess, stake: me.stake }] : [];
  const own = bets.find((x) => !x.bought);
  const ids = bets.map((x) => x.id);
  const sellable = bets.filter((x) => shown[x.stake] !== 0n);
  const waiting = p.offers.filter((o) => ids.includes(o.position) && p.positions[o.position].listed && o.status === "Open" && o.expiresAt > p.now);
  const selling = p.positions.filter((x) => x.listed && !same(x.owner, account));
  const tab: Tab = picked ?? (p.stage === "Open" ? "place" : trading ? (own ? "sell" : "buy") : "history");

  const go = (work: (s: Session, step: Step) => Promise<void>) => async () => {
    if (!session) return void (await connect());
    setDone(null);
    await action.run(async (step) => { try { await work(session, step); } finally { await reload(); } });
  };
  const call = (s: Session, fn: string, args: readonly unknown[] = []) => send(s, p.address, precisionAbi, fn, args);
  const open = async (s: Session, handles: readonly Hex[]) => {
    const values = await reveal(s, p.address, handles);
    setShown((old) => ({ ...old, ...Object.fromEntries(handles.map((h, i) => [h, values[i]])) }));
    return values;
  };
  const encrypt = (s: Session, values: bigint[]) => s.sdk.encrypt({ values: values.map((value) => ({ type: "euint64" as const, value })), contractAddress: p.address, userAddress: s.account });
  const allow = async (s: Session, end: number, step: Step) => {
    if (await client.readContract({ address: token, abi: cTokenAbi, functionName: "isOperator", args: [s.account, p.address] })) return;
    step("Allow this market to take your USDC…");
    await send(s, token, cTokenAbi, "setOperator", [p.address, end]);
  };
  const confirm = (fn: string, args: readonly unknown[], after?: string) => go(async (s, step) => {
    step("Confirm in your wallet…");
    await call(s, fn, args);
    if (after) setDone(after);
  });

  const place = go(async (s, step) => {
    const guess = parseFigure(f("guess"), p.decimals);
    const stake = units(f("guess-amount"));
    if (guess >= 2n ** 50n) throw new Error("That number is too large for this market.");
    if (stake < p.minStake || stake > p.maxStake) throw new Error(`Stakes here are from ${money(p.minStake)} to ${money(p.maxStake)} USDC.`);
    await ensurePrivate(s, token, stake, step);
    await allow(s, p.closesAt, step);
    step("Encrypting your bet on this device…");
    const e = await encrypt(s, [guess, stake]);
    step("Confirm your bet in your wallet…");
    await call(s, "predict", [e.encryptedValues[0], e.encryptedValues[1], e.inputProof]);
    step("Checking that it counted…");
    const at = (await client.readContract({ address: p.address, abi: precisionAbi, functionName: "positionOf", args: [s.account] })) as unknown as Hex[];
    const [g, k] = await open(s, at.slice(0, 2));
    if (k !== stake || g !== guess) throw new Error("Your bet didn't count and no money was taken. Check your private balance and try again.");
    setDone(`You bet ${money(stake)} USDC on ${figure(guess, p)}. Only you can see that.`);
    clear("guess", "guess-amount");
  });

  const sale = sellable.find((x) => String(x.id) === f("sell-pick")) ?? sellable[0];
  const list = go(async (s, step) => {
    const total = units(f("ask"));
    if (total <= 0n) throw new Error("Write the lowest price you'd take, in USDC.");
    step("Reading your bet…");
    const [stake] = await open(s, [sale.stake]);
    if (!stake) throw new Error("That bet is empty, so there's nothing to sell.");
    const price = (total * PAR + stake - 1n) / stake; // rounded up, so never below what they asked
    if (price > MAX_PRICE) throw new Error(`The highest price for this bet is ${money((stake * MAX_PRICE) / PAR)} USDC.`);
    step("Encrypting your price on this device…");
    const e = await encrypt(s, [price]);
    step("Confirm in your wallet…");
    await call(s, "list", [BigInt(sale.id), e.encryptedValues[0], e.inputProof]);
    setDone("Your bet is for sale. When someone makes an offer, it shows up here.");
    clear("ask");
  });
  const tryOffer = (i: number, id: number) => go(async (s, step) => {
    step("Confirm in your wallet…");
    await call(s, "accept", [BigInt(i)]);
    step("Checking whether it matched…");
    const read = (functionName: "offers" | "positions") => client.readContract({ address: p.address, abi: precisionAbi, functionName }) as unknown as Promise<{ paid: Hex; stake: Hex }[]>;
    const [offers, positions] = await Promise.all([read("offers"), read("positions")]);
    const [paid] = await open(s, [offers[i].paid, positions[id].stake]);
    setDone(paid ? `Sold for ${money(paid)} USDC. It's in your private balance.` : "No match, so you still have your bet.");
  });

  const target = selling.find((x) => String(x.id) === f("buy-pick")) ?? selling[0];
  const price = attempt(() => parsePrice(f("buy-price"))), budget = attempt(() => units(f("buy-budget")));
  const hours = f("buy-hours") || "1";
  const buy = go(async (s, step) => {
    const bid = parsePrice(f("buy-price"));
    const [low, high] = [parseFigure(f("buy-low"), p.decimals), parseFigure(f("buy-high"), p.decimals)];
    const held = units(f("buy-budget"));
    if (high < low) throw new Error("The highest number can't be below the lowest.");
    const min = (p.minStake * bid) / PAR;
    if (held <= 0n || held < min) throw new Error(`At that price, even the smallest bet here costs ${money(min)} USDC. Raise your budget or lower your price.`);
    await ensurePrivate(s, token, held, step);
    await allow(s, p.answerAt, step);
    step("Encrypting your offer on this device…");
    const e = await encrypt(s, [bid, low, high, held]);
    const { timestamp } = await client.getBlock();
    step("Confirm your offer in your wallet…");
    await call(s, "offer", [BigInt(target.id), e.encryptedValues, e.inputProof, Math.min(Number(timestamp) + Number(hours) * 3600, p.answerAt)]);
    setDone("Offer sent. You can follow or cancel it in History & orders.");
    clear("buy-low", "buy-high", "buy-price", "buy-budget");
  });

  const main = (label: string, run: () => void, ready = true) => <button className="main" disabled={action.busy || (!!session && (!ready || !me))} onClick={run}>{session ? label : "Connect wallet"}</button>;
  const name = (x: Bet) => (shown[x.stake] && shown[x.guess] !== undefined ? `${figure(shown[x.guess], p)}, ${money(shown[x.stake])} USDC` : x.bought ? `Bet ${x.id + 1}, bought` : "Your bet");
  const closed = (verb: string) => (
    <p className="quiet">{p.version < 2 ? "This is an older prediction, from before bets could be traded."
      : p.stage === "Open" ? (p.answerAt > p.closesAt ? `${verb} opens when betting closes, on ${when(p.closesAt)}.` : "This prediction has no trading time.")
      : `${verb} ended on ${when(p.answerAt)}.`}</p>
  );
  const barred = <p className="quiet">This wallet gives the answer, so it can't bet here.</p>;

  const panels: Record<Tab, () => ReactNode> = {
    place() {
      if (p.stage !== "Open") return <p className="quiet">Betting closed on {when(p.closesAt)}.</p>;
      if (me && !me.may) return barred;
      if (own && shown[own.stake] !== 0n) return done ? null : <p className="quiet">Your bet is in. See it in History & orders.</p>;
      const guess = attempt(() => (f("guess").trim() ? parseFigure(f("guess"), p.decimals) : null));
      return (<>
        <Field id="guess" label={`Your number${p.unit ? `, in ${p.unit}` : ""}`}>{input("guess", p.unit === "%" ? "41.3" : "")}</Field>
        <Field id="guess-amount" label="Stake, in USDC">{input("guess-amount", money(p.minStake))}</Field>
        <Line label="Pays if the answer is">{guess !== null && guess < 2n ** 50n ? span(p, guess) : "—"}</Line>
        <Line label="Most you can lose">{attempt(() => (units(f("guess-amount")) > 0n ? `${money(units(f("guess-amount")))} USDC` : null)) ?? "—"}</Line>
        {main("Place bet", place, !!f("guess").trim() && !!f("guess-amount").trim())}
        <p className="hint">One bet per wallet, and it can't be changed. If you're short of test USDC, it's added for you.</p>
      </>);
    },
    sell() {
      if (!trading) return closed("Selling");
      if (!session) return <><p className="quiet">Connect your wallet to sell your bet.</p>{main("", list)}</>;
      if (!sale) return <p className="quiet">You have no bet to sell here.</p>;
      const offers = waiting.filter((o) => o.position === sale.id);
      const ask = <Field id="ask" label="Lowest price, in USDC">{input("ask", "115")}</Field>;
      return (<>
        {sellable.length > 1 ? <Field id="sell-pick" label="Bet"><select id="sell-pick" value={String(sale.id)} onChange={(e) => setForm((old) => ({ ...old, "sell-pick": e.target.value }))}>{sellable.map((x) => <option key={x.id} value={x.id}>{name(x)}</option>)}</select></Field>
          : <Line label="Selling">{name(sale)}</Line>}
        {!sale.listed ? <>
          {ask}
          <Line label="Trading ends in">{until(p.answerAt, p.now)}</Line>
          {main("Put up for sale", list, !!f("ask").trim())}
          <p className="hint">Buyers can't see your number, stake or price.</p>
        </> : <>
          <Line label="Status">For sale</Line>
          {offers.length === 0 ? <p className="quiet">No offers yet.</p> : <ul className="rows">{offers.map((o) => (
            <Row key={o.id} title={`Offer from ${short(o.buyer)}`} note={`Good for ${until(o.expiresAt, p.now)}`}><button disabled={action.busy} onClick={tryOffer(o.id, sale.id)}>Try it</button></Row>
          ))}</ul>}
          {offers.length > 0 && <p className="hint">If it matches, your bet sells halfway between your price and theirs, so you each learn the other's. If not, nothing changes.</p>}
          <details><summary>Change price or stop selling</summary>
            {ask}
            <div className="buttons">
              <button className="quiet" disabled={action.busy || !f("ask").trim()} onClick={list}>Change price</button>
              <button className="quiet" disabled={action.busy} onClick={confirm("unlist", [BigInt(sale.id)], "Your bet is no longer for sale.")}>Stop selling</button>
            </div>
          </details>
        </>}
      </>);
    },
    buy() {
      if (!trading) return closed("Buying");
      if (me && !me.may) return barred;
      if (!target) return <p className="quiet">No bets are for sale right now.</p>;
      const ready = ["buy-low", "buy-high", "buy-price", "buy-budget"].every((k) => f(k).trim());
      return (<>
        {selling.length > 1 ? <Field id="buy-pick" label={`Bet, ${selling.length} for sale`}><select id="buy-pick" value={String(target.id)} onChange={(e) => setForm((old) => ({ ...old, "buy-pick": e.target.value }))}>{selling.map((x) => <option key={x.id} value={x.id}>Bet {x.id + 1}, from {short(x.owner)}</option>)}</select></Field>
          : <Line label="Buying">Bet {target.id + 1}, from {short(target.owner)}</Line>}
        <fieldset className="range"><legend>Numbers you'd accept{p.unit ? `, in ${p.unit}` : ""}</legend>
          <label htmlFor="buy-low">From</label>{input("buy-low")}<label htmlFor="buy-high">to</label>{input("buy-high")}
        </fieldset>
        <Field id="buy-price" label="Highest price, per 1 USDC staked">{input("buy-price", "1.30")}</Field>
        <Field id="buy-budget" label="Budget, in USDC">{input("buy-budget", "300")}</Field>
        <Line label="Enough for a stake up to">{price && budget ? `${money((budget * PAR) / price)} USDC` : "—"}</Line>
        <Line label="If it doesn't match">Full refund</Line>
        <details><summary>Offer lasts<span>{hours === "1" ? "1 hour" : hours === "6" ? "6 hours" : "Until trading ends"}</span></summary>
          <div className="pills">{[["1", "1 hour"], ["6", "6 hours"], ["10000", "Until trading ends"]].map(([v, l]) => <button key={v} className="quiet" aria-pressed={hours === v} onClick={() => setForm((old) => ({ ...old, "buy-hours": v }))}>{l}</button>)}</div>
          <p className="hint">Keep it short if news could change what the bet is worth.</p>
        </details>
        {main("Send offer", buy, ready)}
        <p className="hint">The seller can't see your numbers, price or budget.</p>
      </>);
    },
    history() {
      if (!session) return <><p className="quiet">Connect your wallet to see your bets and orders.</p>{main("", list)}</>;
      const orders = p.offers.filter((o) => same(o.buyer, account) || (ids.includes(o.position) && o.status === "Tried"));
      const hidden = [...bets.flatMap((x) => [x.guess, x.stake]), ...orders.filter((o) => o.status === "Tried").map((o) => o.paid)].filter((h) => h !== ZERO_HANDLE && shown[h] === undefined);
      // A trade that missed leaves the buyer an empty bet, which only they can tell.
      const held = bets.filter((x) => !(x.bought && shown[x.stake] === 0n));
      if (!held.length && !orders.length) return <p className="quiet">You have no bets or orders here.</p>;
      const score = (x: Bet) => closeness(shown[x.guess], p);
      return (<>
        {hidden.length > 0 && <button className="quiet wide" disabled={action.busy} onClick={go(async (s, step) => { step("Sign in your wallet to decrypt…"); await open(s, hidden); })}>Show my numbers</button>}
        {held.length > 0 && <><h3>Bets</h3><ul className="rows">{held.map((x) => {
          const stake = shown[x.stake], known = stake !== undefined && shown[x.guess] !== undefined;
          const from = x.bought ? `Bet ${x.id + 1}, bought` : "Placed by you";
          const settled = p.stage === "Settled";
          if (known && stake === 0n) return <Row key={x.id} title={figure(shown[x.guess], p)} note={p.offers.some((o) => o.position === x.id && o.status === "Tried") ? "Sold. Its payout belongs to the buyer." : "It didn't count, so nothing was taken."} />;
          const back = !known ? 0n : p.stage === "Void" ? stake : settled ? payout(p, stake * score(x)) : 0n;
          const note = known && settled ? `${from}, scored ${(Number(score(x)) / 100).toFixed(1)}%` : `${from}${x.listed && trading ? ", for sale" : ""}`;
          return (
            <Row key={x.id} title={known ? figure(shown[x.guess], p) : "Hidden number"} note={note}
              value={known ? `${money(over ? back : stake)} USDC` : "•••"}
              sub={!known ? undefined : p.stage === "Void" ? "refund" : settled ? (x.bought ? `from ${money(stake)} staked` : `${back >= stake ? "+" : "−"}${money(back >= stake ? back - stake : stake - back)} USDC`) : "stake"}>
              {over && (x.claimed ? <span className="paid">Paid in full</span> : (known || !x.bought) && <button disabled={action.busy} onClick={confirm(x.id < 0 ? "claim" : "claimPosition", x.id < 0 ? [] : [BigInt(x.id)])}>{p.stage === "Void" ? "Take stake back" : "Collect payout"}</button>)}
            </Row>
          );
        })}</ul></>}
        {orders.length > 0 && <><h3>Orders</h3><ul className="rows">{[...orders].reverse().map((o) => {
          const buyer = same(o.buyer, account), paid = shown[o.paid];
          const title = buyer ? `Buy bet ${o.position + 1}` : `Sell to ${short(o.buyer)}`;
          if (o.status === "Tried") return paid === undefined ? <Row key={o.id} title={title} note="Tried by the seller" value="•••" />
            : paid ? <Row key={o.id} title={title} note={buyer ? "Bought" : "Sold"} value={`${money(paid)} USDC`} /> : <Row key={o.id} title={title} note="No match" value="0 USDC" />;
          if (o.status === "Cancelled") return <Row key={o.id} title={title} note="Cancelled" />;
          const live = trading && o.expiresAt > p.now;
          return <Row key={o.id} title={title} note={live ? `Open for ${until(o.expiresAt, p.now)}` : "Expired"}><button className="quiet" disabled={action.busy} onClick={confirm("cancelOffer", [BigInt(o.id)], "Your money is back in your private balance.")}>{live ? "Cancel" : "Take money back"}</button></Row>;
        })}</ul></>}
        {bets.length > 0 && !over && p.stage !== "Open" && <p className="hint">Payouts are ready once the answer is in and counted.</p>}
      </>);
    },
  };

  const change = (t: Tab) => { setPicked(t); setDone(null); action.clear(); };
  const keys = (e: KeyboardEvent) => {
    const by = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!by) return;
    const next = TABS[(TABS.findIndex(([t]) => t === tab) + by + TABS.length) % TABS.length][0];
    change(next);
    document.getElementById(`tab-${next}`)?.focus();
  };
  return (
    <section className="trade">
      <div className="tabs" role="tablist" aria-label="Bet and trade" onKeyDown={keys}>
        {TABS.map(([t, label]) => <button key={t} id={`tab-${t}`} role="tab" aria-selected={tab === t} aria-controls="trade-panel" tabIndex={tab === t ? 0 : -1} onClick={() => change(t)}>{label}{t === "sell" && trading && waiting.length > 0 && <i aria-label={`${waiting.length} offers`}>{waiting.length}</i>}</button>)}
      </div>
      <div className="body" id="trade-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {panels[tab]()}
        {done && <p className="notice" role="status">{done}</p>}
      </div>
    </section>
  );
}
