import { useEffect, useState } from "react";
import { parseUnits, type Hex } from "viem";
import { precisionAbi } from "./abi";
import { Field, until, useApp, type Action } from "./app-context";
import { client, cTokenAbi, money, reveal, send, short, units, ZERO_HANDLE, type Session } from "./chain";
import { ensurePrivate } from "./Funds";
import { closeness, figure, parseFigure, payout, type Precision, type Position } from "./precision";

interface Props { p: Precision; action: Action; reload: () => Promise<void> }
type Shown = Record<string, bigint>;

const same = (a: string, b?: string) => a.toLowerCase() === b?.toLowerCase();
const LIMIT = 400; // the contract's highest price

/** "1.15" per staked USDC, in the contract's ten-thousandths. */
function parsePrice(text: string): bigint {
  const t = text.trim();
  if (!/^\d+(\.\d{1,4})?$/.test(t)) throw new Error("Write the price in digits, like 1.15, with up to 4 decimal places.");
  const v = parseUnits(t, 4);
  if (v === 0n || v > BigInt(LIMIT) * 10_000n) throw new Error(`Prices go from 0.0001 to ${LIMIT} USDC for each USDC staked.`);
  return v;
}

/** Selling a prediction to someone who can't see it, and buying one the same way. */
export function Trade({ p, action, reload }: Props) {
  const { session, token, connect } = useApp();
  const [asks, setAsks] = useState<Record<number, string>>({});
  const [pick, setPick] = useState("");
  const [bid, setBid] = useState("");
  const [low, setLow] = useState("");
  const [high, setHigh] = useState("");
  const [deposit, setDeposit] = useState("");
  const [hours, setHours] = useState("1");
  const [shown, setShown] = useState<Shown>({});
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => { setShown({}); setDone(null); }, [session]);
  if (p.version < 2) return null;
  const account = session?.account;
  const mine = p.positions.filter((x) => same(x.owner, account));
  const bought = mine.filter((x) => x.bought);
  const selling = p.positions.filter((x) => x.listed && !same(x.owner, account));
  const offers = p.offers.filter((o) => same(o.buyer, account));
  const over = p.stage === "Settled" || p.stage === "Void";
  const trading = p.stage === "Waiting" && p.now < p.answerAt;

  const go = (work: (s: Session, step: (t: string) => void) => Promise<void>) => async () => {
    const s = session ?? (await connect());
    if (!s) return;
    setDone(null);
    await action.run(async (step) => { try { await work(s, step); } finally { await reload(); } });
  };
  const call = (s: Session, fn: string, args: readonly unknown[]) => send(s, p.address, precisionAbi, fn, args);
  const show = (handles: readonly Hex[]) => go(async (s, step) => {
    step("Sign in your wallet to decrypt…");
    const real = handles.filter((h) => h !== ZERO_HANDLE);
    const values = await reveal(s, p.address, real);
    setShown((old) => ({ ...old, ...Object.fromEntries(real.map((h, i) => [h, values[i]])) }));
  });

  const list = (x: Position) => go(async (s, step) => {
    const price = parsePrice(asks[x.id] ?? "");
    step("Encrypting your price on this device…");
    const e = await s.sdk.encrypt({ values: [{ type: "euint64", value: price }], contractAddress: p.address, userAddress: s.account });
    step("Confirm in your wallet…");
    await call(s, "list", [BigInt(x.id), e.encryptedValues[0], e.inputProof]);
    setAsks((old) => ({ ...old, [x.id]: "" }));
  });
  const tryOffer = (i: number) => go(async (s, step) => {
    step("Confirm in your wallet…");
    await call(s, "accept", [BigInt(i)]);
    step("Checking whether it matched…");
    const o = (await client.readContract({ address: p.address, abi: precisionAbi, functionName: "offers" }))[i] as unknown as { paid: Hex };
    const [paid] = await reveal(s, p.address, [o.paid]);
    setDone(paid ? `Sold for ${money(paid)} USDC. It's in your private balance.` : "It didn't match, so you still have your prediction. Nobody else can tell.");
    setShown((old) => ({ ...old, [o.paid]: paid }));
  });
  const offer = go(async (s, step) => {
    const id = selling.find((x) => String(x.id) === pick) ?? selling[0];
    const price = parsePrice(bid);
    const [from, to] = [parseFigure(low, p.decimals), parseFigure(high, p.decimals)];
    const held = units(deposit);
    if (to < from) throw new Error("The highest number can't be below the lowest.");
    if (held <= 0n) throw new Error("Put down a deposit. It pays for the prediction if the offer matches.");
    const min = (p.minStake * price) / 10_000n;
    if (held < min) throw new Error(`At your price, even the smallest stake here could cost ${money(min)} USDC. Put down more, or offer less.`);
    await ensurePrivate(s, token, held, step);
    const operator = await client.readContract({ address: token, abi: cTokenAbi, functionName: "isOperator", args: [s.account, p.address] });
    if (!operator) {
      step("Allow this market to take your deposit, until trading ends…");
      await send(s, token, cTokenAbi, "setOperator", [p.address, p.answerAt]);
    }
    step("Encrypting your offer on this device…");
    const e = await s.sdk.encrypt({ values: [price, from, to, held].map((value) => ({ type: "euint64" as const, value })), contractAddress: p.address, userAddress: s.account });
    const { timestamp } = await client.getBlock();
    const expires = Math.min(Number(timestamp) + Number(hours) * 3600, p.answerAt);
    step("Confirm your offer in your wallet…");
    await call(s, "offer", [BigInt(id.id), e.encryptedValues, e.inputProof, expires]);
    setDone("Your offer is in. The seller can try it, but can't see your price, range or deposit.");
    setBid(""); setLow(""); setHigh(""); setDeposit("");
  });

  const notice = done && <p className="notice" role="status">{done}</p>;
  const result = (paid: Hex, yes: (v: bigint) => string) => shown[paid] === undefined
    ? <button className="quiet" disabled={action.busy} onClick={show([paid])}>Show how it went</button>
    : <span>{shown[paid] ? yes(shown[paid]) : "Didn't match"}</span>;
  const cover = (() => { try { return money((p.maxStake * parsePrice(bid)) / 10_000n); } catch { return null; } })();

  return (
    <>
      {p.stage === "Open" && p.answerAt > p.closesAt && <p className="hint">Once predictions close, you can sell yours or buy someone else's in private, until the answer is due.</p>}
      {trading && !session && <section className="panel"><h3>Sealed trading is open</h3><p>Sell your prediction, or buy someone else's, for {until(p.answerAt, p.now)} more. Prices stay encrypted.</p><button onClick={connect}>Connect wallet</button></section>}
      {trading && session && mine.filter((x) => !x.bought || x.listed || (shown[x.stake] ?? 0n) > 0n).map((x) => {
        const open = p.offers.filter((o) => o.position === x.id && o.status === "Open" && o.expiresAt > p.now);
        const tried = p.offers.filter((o) => o.position === x.id && o.status === "Tried");
        return (
          <section className="panel" key={x.id}>
            <h3>Sell {x.bought ? `bet ${x.id + 1}` : "your prediction"}</h3>
            {x.listed ? <>
              <p>It's for sale. Everyone can see that, but not your number, stake or price.</p>
              {open.length === 0 && <p className="hint">No offers yet.</p>}
              {open.map((o) => <p className="offer" key={o.id}><span>Sealed offer from {short(o.buyer)}, good for {until(o.expiresAt, p.now)}</span><button disabled={action.busy} onClick={tryOffer(o.id)}>Try this offer</button></p>)}
              {open.length > 0 && <p className="hint">If it matches, your whole prediction is sold at the price halfway between yours and theirs, and you'll each learn the other's price.</p>}
            </> : <p>Sell before the answer is known. You keep nothing of the pot, and the buyer takes over your number and stake.</p>}
            {tried.map((o) => <p className="offer" key={o.id}><span>Tried with {short(o.buyer)}</span>{result(o.paid, (v) => `Sold for ${money(v)} USDC`)}</p>)}
            <Field id={`ask-${x.id}`} label={x.listed ? "Change your lowest price, for each USDC staked" : "Your lowest price, for each USDC staked"} hint="1.15 means at least 115 USDC for a stake of 100. Encrypted.">
              <input id={`ask-${x.id}`} inputMode="decimal" placeholder="1.15" value={asks[x.id] ?? ""} onChange={(e) => { const v = e.target.value; setAsks((old) => ({ ...old, [x.id]: v })); }} />
            </Field>
            <button className={x.listed ? "quiet" : undefined} disabled={action.busy || !asks[x.id]?.trim()} onClick={list(x)}>{x.listed ? "Change the price" : "Put it up for sale"}</button>
            {x.listed && <button className="quiet" disabled={action.busy} onClick={go(async (s, step) => { step("Confirm in your wallet…"); await call(s, "unlist", [BigInt(x.id)]); })}>Stop selling</button>}
          </section>
        );
      })}
      {trading && session && (selling.length === 0 ? <p className="hint">Nobody else is selling their prediction right now.</p> : p.me && !p.me.may ? null : (
        <section className="panel">
          <h3>Buy a prediction</h3>
          <p>You can't see the number, so say which numbers you'd take. If it's outside them, or your price is too low, you get your whole deposit back.</p>
          <Field id="buy-pick" label="Which one"><select id="buy-pick" value={pick || String(selling[0].id)} onChange={(e) => setPick(e.target.value)}>{selling.map((x) => <option key={x.id} value={x.id}>Bet {x.id + 1}, from {short(x.owner)}</option>)}</select></Field>
          <div className="pair">
            <Field id="buy-low" label={`Lowest number${p.unit ? `, in ${p.unit}` : ""}`}><input id="buy-low" inputMode="decimal" value={low} onChange={(e) => setLow(e.target.value)} /></Field>
            <Field id="buy-high" label="Highest number"><input id="buy-high" inputMode="decimal" value={high} onChange={(e) => setHigh(e.target.value)} /></Field>
          </div>
          <Field id="buy-price" label="Your highest price, for each USDC staked" hint="1.30 means up to 130 USDC for a stake of 100. You pay halfway between this and the seller's price.">
            <input id="buy-price" inputMode="decimal" placeholder="1.30" value={bid} onChange={(e) => setBid(e.target.value)} />
          </Field>
          <Field id="buy-deposit" label="Deposit, in USDC" hint={cover ? `Stakes here go up to ${money(p.maxStake)}, so ${cover} covers any of them. Too little means no match.` : "It has to cover the price times their stake, which you can't see. Too little means no match."}>
            <input id="buy-deposit" inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)} />
          </Field>
          <Field id="buy-hours" label="Good for" hint="Keep it short if news could change what it's worth. You can take it back at any time until it's tried."><select id="buy-hours" value={hours} onChange={(e) => setHours(e.target.value)}>
            <option value="1">1 hour</option><option value="6">6 hours</option><option value="10000">Until trading ends</option>
          </select></Field>
          <button disabled={action.busy || !bid.trim() || !low.trim() || !high.trim() || !deposit.trim()} onClick={offer}>Make a sealed offer</button>
        </section>
      ))}
      {notice}
      {offers.length > 0 && (
        <section className="panel">
          <h3>Your offers</h3>
          {offers.map((o) => <p className="offer" key={o.id}>
            <span>Bet {o.position + 1}{o.status === "Open" ? (trading && o.expiresAt > p.now ? `, good for ${until(o.expiresAt, p.now)}` : ", no longer valid") : ""}</span>
            {o.status === "Cancelled" ? <span>Taken back</span> : o.status === "Tried" ? result(o.paid, (v) => `Bought for ${money(v)} USDC`)
              : <button className="quiet" disabled={action.busy} onClick={go(async (s, step) => { step("Confirm in your wallet…"); await call(s, "cancelOffer", [BigInt(o.id)]); setDone("Your deposit is back in your private balance."); })}>Take my deposit back</button>}
          </p>)}
        </section>
      )}
      {bought.map((x) => {
        const known = x.stake in shown;
        const stake = shown[x.stake] ?? 0n, guess = shown[x.guess] ?? 0n;
        const back = p.stage === "Void" ? stake : p.answer !== null ? payout(p, stake * closeness(guess, p)) : 0n;
        return (
          <section className="panel" key={`bought-${x.id}`}>
            <h3>Bet {x.id + 1}</h3>
            {!known ? <button className="quiet" disabled={action.busy} onClick={show([x.guess, x.stake])}>Show what I bought</button>
              : stake === 0n ? <p>{p.offers.some((o) => o.position === x.id && o.status === "Tried") ? "There's nothing left in it, because you sold it or the trade never matched." : "The trade didn't match, so this one is empty. Your deposit came back."}</p> : (<>
                <table><tbody>
                  <tr><td>Its number</td><td>{figure(guess, p)}</td></tr>
                  <tr><td>Its stake</td><td>{money(stake)} USDC</td></tr>
                  {over && <tr><td>You get</td><td>{money(back)} USDC</td></tr>}
                </tbody></table>
                {trading && !x.listed && <p className="hint">You can sell it on, in the box above.</p>}</>)}
            {over && !x.claimed && !(known && stake === 0n) && <button disabled={action.busy} onClick={go(async (s, step) => { step("Confirm in your wallet…"); await call(s, "claimPosition", [BigInt(x.id)]); })}>{p.stage === "Void" ? "Take its stake" : "Collect its payout"}</button>}
            {x.claimed && <p className="hint">You've been paid in full.</p>}
          </section>
        );
      })}
    </>
  );
}
