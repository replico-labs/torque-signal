import { useCallback, useEffect, useState } from "react";
import { Field, Status, useAction, useApp } from "./app-context";
import { client, cTokenAbi, erc20Abi, money, reveal, send, units, type Session } from "./chain";
import type { Address } from "viem";

export async function shield(s: Session, token: Address, amount: bigint, step: (t: string) => void) {
  const [underlying, rate] = await Promise.all([
    client.readContract({ address: token, abi: cTokenAbi, functionName: "underlying" }),
    client.readContract({ address: token, abi: cTokenAbi, functionName: "rate" }),
  ]);
  const raw = amount * rate;
  const allowance = await client.readContract({ address: underlying, abi: erc20Abi, functionName: "allowance", args: [s.account, token] });
  if (allowance < raw) {
    step("Step 1 of 2: approve the USDC");
    await send(s, underlying, erc20Abi, "approve", [token, raw]);
  }
  step("Step 2 of 2: make it private");
  await send(s, token, cTokenAbi, "wrap", [s.account, raw]);
}

export async function mintTest(s: Session, token: Address, amount: bigint) {
  const underlying = await client.readContract({ address: token, abi: cTokenAbi, functionName: "underlying" });
  await send(s, underlying, erc20Abi, "mint", [s.account, amount]);
}

export async function privateBalance(s: Session, token: Address): Promise<bigint> {
  const handle = await client.readContract({ address: token, abi: cTokenAbi, functionName: "confidentialBalanceOf", args: [s.account] });
  return (await reveal(s, token, [handle]))[0];
}

/** Has `amount` of public test USDC ready for `spender` to take. */
export async function approvePublic(s: Session, token: Address, spender: Address, amount: bigint, step: (t: string) => void) {
  const [underlying, rate] = await Promise.all([
    client.readContract({ address: token, abi: cTokenAbi, functionName: "underlying" }),
    client.readContract({ address: token, abi: cTokenAbi, functionName: "rate" }),
  ]);
  const raw = amount * rate;
  const [has, allowed] = await Promise.all([
    client.readContract({ address: underlying, abi: erc20Abi, functionName: "balanceOf", args: [s.account] }),
    client.readContract({ address: underlying, abi: erc20Abi, functionName: "allowance", args: [s.account, spender] }),
  ]);
  if (has < raw) {
    step("Getting test USDC…");
    await mintTest(s, token, raw - has);
  }
  if (allowed < raw) {
    step("Approve the USDC in your wallet…");
    await send(s, underlying, erc20Abi, "approve", [spender, raw]);
  }
}

/** Makes sure `value` is there to stake. A contract can't refuse a short balance without leaking it. */
export async function ensurePrivate(s: Session, token: Address, value: bigint, step: (t: string) => void) {
  step("Sign in your wallet to check your private balance…");
  const have = await privateBalance(s, token);
  if (have >= value) return;
  // Converting is public. Rounding up to whole thousands keeps the amount
  // from matching the stake.
  const lot = units("1000");
  const need = ((value - have + lot - 1n) / lot) * lot;
  step("Getting test USDC…");
  const rate = await client.readContract({ address: token, abi: cTokenAbi, functionName: "rate" });
  await mintTest(s, token, need * rate);
  await shield(s, token, need, step);
}

export function Funds() {
  const { session, token, connect, disconnect } = useApp();
  const [open, setOpen] = useState<bigint | null>(null);
  const [hidden, setHidden] = useState<bigint | null>(null);
  const [amount, setAmount] = useState("500");
  const action = useAction();
  const load = useCallback(async () => {
    setHidden(null);
    if (!session) return setOpen(null);
    const underlying = await client.readContract({ address: token, abi: cTokenAbi, functionName: "underlying" });
    setOpen(await client.readContract({ address: underlying, abi: erc20Abi, functionName: "balanceOf", args: [session.account] }));
  }, [session, token]);
  useEffect(() => { load().catch(() => setOpen(null)); }, [load]);

  if (!session) return (
    <section className="band narrow">
      <h1>Wallet</h1>
      <p>Connect a wallet to get test USDC and make it private.</p>
      <button onClick={connect}>Connect wallet</button>
    </section>
  );
  const act = (work: (step: (t: string) => void) => Promise<void>) => action.run(async (step) => { await work(step); await load(); });
  const value = () => {
    const v = units(amount);
    if (v <= 0n) throw new Error("Enter an amount above zero.");
    return v;
  };
  return (
    <section className="band narrow">
      <h1>Wallet</h1>
      <div className="line wallet">
        <span>{session.account}</span>
        <button className="quiet" disabled={action.busy} onClick={disconnect}>Disconnect</button>
      </div>
      <p>Stakes are paid in private USDC: a version of USDC whose balances and transfers are encrypted.</p>
      <dl className="balances">
        <div><dt>USDC, public</dt><dd>{open === null ? "…" : money(open)}</dd></div>
        <div>
          <dt>Private USDC, only you can see it</dt>
          <dd>{hidden === null
            ? <button className="quiet" disabled={action.busy} onClick={() => action.run(async (step) => {
                step("Sign in your wallet to read your balance…");
                setHidden(await privateBalance(session, token));
              })}>Show balance</button>
            : money(hidden)}</dd>
        </div>
      </dl>
      <Field id="funds-amount" label="Amount in USDC">
        <input id="funds-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </Field>
      <div className="buttons">
        <button disabled={action.busy} onClick={() => act((step) => shield(session, token, value(), step))}>Make private</button>
        <button className="quiet" disabled={action.busy} onClick={() => act(async (step) => {
          const v = value();
          step("Withdrawing takes two transactions, with a decryption in between…");
          try {
            await session.sdk.createWrappedToken(token).unshield(v);
          } catch (e) {
            // Anyone may finish a withdrawal; being beaten to it still pays out.
            if ((e as Error).name !== "UnshieldAlreadyFinalizedError") throw e;
          }
        })}>Make public again</button>
        <button className="quiet" disabled={action.busy} onClick={() => act(async (step) => {
          step("Confirm in your wallet…");
          await mintTest(session, token, units("1000"));
        })}>Get 1,000 test USDC</button>
      </div>
      <Status action={action} />
      <p className="hint">Moving money in or out of private USDC shows that amount publicly. Making more private than you plan to stake keeps your stake size harder to guess.</p>
    </section>
  );
}
