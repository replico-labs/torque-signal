import { useCallback, useEffect, useMemo, useState } from "react";
import type { Address } from "viem";
import { isAddress } from "viem";
import { AppContext, useAction } from "./app-context";
import { client, connect as openWallet, disconnect as closeWallet, short, type Session } from "./chain";
import { precisionFactoryAbi } from "./abi";
import { PRECISION } from "./config";
import { Funds } from "./Funds";
import { PrecisionCreate, PrecisionHome, PrecisionPage } from "./Precision";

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
    if (!isAddress(PRECISION)) return setFailed("This site isn't connected to a deployed factory yet. Set VITE_PRECISION and rebuild.");
    client.readContract({ address: PRECISION, abi: precisionFactoryAbi, functionName: "token" })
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
          <a href="#/" aria-current={page === "" ? "page" : undefined}>Predictions</a>
          <a href="#/new" aria-current={page === "new" ? "page" : undefined}>Open a prediction</a>
          <a href="#/wallet" aria-current={page === "wallet" ? "page" : undefined}>Wallet</a>
        </nav>
        {session ? <a className="account" href="#/wallet">{short(session.account)}</a>
          : <button className="quiet" onClick={connect} disabled={wallet.busy}>Connect wallet</button>}
      </header>
      {wallet.error && !session && <p className="error band">{wallet.error}</p>}
      <main>
        {failed ? <p className="band empty">{failed}</p> : !state ? <p className="band empty">Loading…</p> : (
          <AppContext.Provider value={state}>
            {page === "new" ? <PrecisionCreate /> : page === "wallet" ? <Funds /> :
              page === "predict" && isAddress(arg ?? "") ? <PrecisionPage key={arg} address={arg as Address} /> : <PrecisionHome />}
          </AppContext.Provider>
        )}
      </main>
      <footer className="band">
        <p>Torque Signal runs on BNB Smart Chain testnet with test money. Encryption by Zama Protocol. The contracts haven't been audited.</p>
      </footer>
    </>
  );
}
