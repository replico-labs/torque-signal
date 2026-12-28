import { useCallback, useEffect, useMemo, useState } from "react";
import type { Address } from "viem";
import { isAddress } from "viem";
import { AppContext, useAction, until } from "./app-context";
import { client, connect as openWallet, disconnect as closeWallet, money, short, type Session } from "./chain";
import { factoryAbi } from "./abi";
import { FACTORY } from "./config";
import { listMarkets, type Market } from "./market";
import { MarketPage } from "./MarketPage";
import { Create } from "./Create";
import { Funds } from "./Funds";
import { Record } from "./Record";

const route = () => location.hash.replace(/^#\/?/, "").split("/");

export function App() {
  const [path, setPath] = useState(route);
  const [session, setSession] = useState<Session | null>(null);
  const [token, setToken] = useState<Address | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const wallet = useAction();

  useEffect(() => {
    const f = () => { setPath(route()); scrollTo(0, 0); };
    addEventListener("hashchange", f);
    return () => removeEventListener("hashchange", f);
  }, []);
  useEffect(() => {
    if (!isAddress(FACTORY)) return setFailed("This site isn't connected to a deployed factory yet. Set VITE_FACTORY and rebuild.");
    client.readContract({ address: FACTORY, abi: factoryAbi, functionName: "token" })
      .then(setToken, () => setFailed("Couldn't reach the network. Check your connection and reload."));
  }, []);

  useEffect(() => {
    const again = () => { openWallet(true).then(setSession, () => setSession(null)); };
    again();
    const eth = window.ethereum;
    eth?.on?.("accountsChanged", again);
    eth?.on?.("chainChanged", again);
    return () => {
      eth?.removeListener?.("accountsChanged", again);
      eth?.removeListener?.("chainChanged", again);
    };
  }, []);

  const connect = useCallback(async () => {
    let s: Session | null = null;
    await wallet.run(async (step) => {
      step("Waiting for your wallet…");
      s = await openWallet();
      setSession(s);
    });
    return s;
  }, [wallet.run]);
  const disconnect = useCallback(async () => {
    if (session) await closeWallet(session);
    setSession(null);
  }, [session]);
  const state = useMemo(() => token && { session, token, connect, disconnect }, [session, token, connect, disconnect]);

  const [page, arg] = path;
  return (
    <>
      <header className="top band">
        <a className="brand" href="#/" aria-label="Torque Signal home">
          <img src="mark.svg" width="30" height="30" alt="" />
          <span><b>TORQUE</b><small>SIGNAL</small></span>
        </a>
        <nav>
          <a href="#/" aria-current={page === "" ? "page" : undefined}>Markets</a>
          <a href="#/new" aria-current={page === "new" ? "page" : undefined}>Open a market</a>
          <a href="#/record" aria-current={page === "record" ? "page" : undefined}>Record</a>
          <a href="#/wallet" aria-current={page === "wallet" ? "page" : undefined}>Wallet</a>
        </nav>
        {session ? <a className="account" href="#/wallet">{short(session.account)}</a>
          : <button className="quiet" onClick={connect} disabled={wallet.busy}>Connect wallet</button>}
      </header>
      {wallet.error && !session && <p className="error band">{wallet.error}</p>}
      <main>
        {failed ? <p className="band empty">{failed}</p> : !state ? <p className="band empty">Loading…</p> : (
          <AppContext.Provider value={state}>
            {page === "new" ? <Create /> : page === "wallet" ? <Funds /> : page === "record" ? <Record /> :
              page === "m" && isAddress(arg ?? "") ? <MarketPage key={arg} address={arg as Address} /> : <Home />}
          </AppContext.Provider>
        )}
      </main>
      <footer className="band">
        <p>Torque Signal runs on BNB Smart Chain testnet with test money. Encryption by Zama Protocol. The contracts haven't been audited.</p>
      </footer>
    </>
  );
}

function Home() {
  const [markets, setMarkets] = useState<Market[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => { listMarkets().then(setMarkets, () => setError(true)); }, []);
  return (
    <>
      <section className="hero band">
        <div>
          <h1>Know what the crowd believes. Never who said it.</h1>
          <p>A sponsor asks a question and puts up a reward. People back an answer with real stakes. Which answer, and how much, stays encrypted, even from the sponsor.</p>
          <a className="button" href="#/new">Open a market</a>
        </div>
        <Sealed />
      </section>
      <section className="band">
        <h2>Markets</h2>
        {error && <p className="error">Couldn't load the markets. Reload to try again.</p>}
        {!markets && !error && <p className="empty">Loading markets…</p>}
        {markets?.length === 0 && <p className="empty">No markets yet. Open the first one.</p>}
        <ul className="markets">{markets?.map((m) => <Row key={m.address} m={m} />)}</ul>
      </section>
    </>
  );
}

export function stage(m: Market): string {
  if (m.phase === "Open") return `Open for ${until(m.closesAt, m.now)}`;
  return { Closed: "Counting", Resolving: "Awaiting winners", Settled: "Settled", Void: "Called off" }[m.phase];
}

const Row = ({ m }: { m: Market }) => (
  <li>
    <a href={`#/m/${m.address}`}>
      <strong>{m.title}</strong>
      <span className="meta">{m.options.length} options{m.inviteOnly && ", invite-only"}, {m.walletCount} {m.walletCount === 1 ? "wallet" : "wallets"} in</span>
      <span className="pool">{money(m.pool)} USDC</span>
      <span className={`stage ${m.phase}`}>{stage(m)}</span>
    </a>
  </li>
);

/** Who sees what, drawn as three views of one bet. */
const Sealed = () => (
  <figure className="views">
    <div><span>You see</span><b>Option B, 250 USDC</b></div>
    <div><span>The sponsor sees</span><b>Totals per option, once enough new people have joined</b></div>
    <div><span>Everyone else sees</span><b className="cipher">0x8f3a…c21e, 0x04d7…9b60</b></div>
    <figcaption>One bet, three views</figcaption>
  </figure>
);
