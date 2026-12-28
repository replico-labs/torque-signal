import { useState } from "react";
import { bytesToHex, isAddress, parseEventLogs, type Address, type Hex } from "viem";
import { Field, Status, useAction, useApp } from "./app-context";
import { client, cTokenAbi, erc20Abi, explain, money, send, units } from "./chain";
import { factoryAbi } from "./abi";
import { FACTORY } from "./config";
import { commit, describeRules, saveKey, type Rules } from "./market";
import { mintTest } from "./Funds";

const local = (ms: number) => {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
};
const DAY = 86400000;
const ORDINAL = ["1st", "2nd", "3rd", "4th", "5th"];

export function download(name: string, text: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function Create() {
  const { session, token, connect } = useApp();
  const action = useAction();
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const [options, setOptions] = useState(["", "", ""]);
  const [closes, setCloses] = useState(() => local(Date.now() + 7 * DAY));
  const [resolves, setResolves] = useState(() => local(Date.now() + 14 * DAY));
  const [pool, setPool] = useState("1000");
  const [min, setMin] = useState("10");
  const [crowd, setCrowd] = useState("5");
  const [slices, setSlices] = useState(["80"]);
  const [part, setPart] = useState("20");
  const [byStake, setByStake] = useState(false);
  const [sealed, setSealed] = useState(false);
  const [inviteOnly, setInviteOnly] = useState(false);
  const [invites, setInvites] = useState("");
  const [openListing, setOpenListing] = useState(false);
  const [forecasts, setForecasts] = useState(false);
  const [grouped, setGrouped] = useState(false);
  const [groups, setGroups] = useState([{ name: "", list: "" }, { name: "", list: "" }]);
  const most = forecasts ? 6 : 12;
  const setGroup = (i: number, v: Partial<{ name: string; list: string }>) => setGroups(groups.map((g, k) => (k === i ? { ...g, ...v } : g)));

  const bps = (t: string) => Math.round(Number(t || 0) * 100);
  const rules: Rules = { participationBps: bps(part), participationByStake: byStake, sliceBps: slices.map(bps) };
  const sum = rules.participationBps + rules.sliceBps.reduce((a, b) => a + b, 0);
  const set = (list: string[], i: number, v: string) => list.map((x, k) => (k === i ? v : x));

  async function submit() {
    const s = session ?? (await connect());
    if (!s) return;
    let market: Address | undefined;
    await action.run(async (step) => {
      const names = options.map((o) => o.trim()).filter(Boolean);
      const closesAt = Math.floor(new Date(closes).getTime() / 1000);
      const resolveBy = Math.floor(new Date(resolves).getTime() / 1000);
      const split = (t: string) => t.split(/[\s,;]+/).filter(Boolean);
      const teams = inviteOnly && grouped ? groups.map((g) => ({ name: g.name.trim(), list: split(g.list) })) : [];
      const list = teams.length ? teams.flatMap((g) => g.list) : split(invites);
      if (teams.some((g) => !g.name) || new Set(teams.map((g) => g.name)).size !== teams.length) throw new Error("Give each group its own name.");
      if (teams.length && new Set(list.map((a) => a.toLowerCase())).size !== list.length) throw new Error("A wallet is in two groups. It can only be in one.");
      if (names.length > most) throw new Error(`This kind of market can have at most ${most} options.`);
      if (forecasts && slices.length !== 1) throw new Error("Forecast markets have one winning option, so keep one winning place.");
      const reward = units(pool);
      if (!title.trim()) throw new Error("Write the question first.");
      if (names.length < 2) throw new Error("Add at least two options.");
      if (new Set(names).size !== names.length) throw new Error("Two options have the same name.");
      if (!(closesAt > Date.now() / 1000)) throw new Error("Backing has to close in the future.");
      if (!(resolveBy > closesAt)) throw new Error("The deadline for naming winners has to come after backing closes.");
      if (reward <= 0n || units(min) <= 0n) throw new Error("The reward and the smallest stake must be above zero.");
      if (!Number.isInteger(Number(crowd)) || Number(crowd) < 3) throw new Error("The smallest group is 3 people.");
      if (sum !== 10000 || rules.sliceBps.some((b) => b <= 0)) throw new Error("The reward shares must add up to 100%, with none at zero.");
      if (slices.length > names.length) throw new Error("There are more winning places than options.");
      const bad = list.find((a) => !isAddress(a));
      if (inviteOnly && bad) throw new Error(`"${bad}" isn't a wallet address.`);

      const [underlying, rate] = await Promise.all([
        client.readContract({ address: token, abi: cTokenAbi, functionName: "underlying" }),
        client.readContract({ address: token, abi: cTokenAbi, functionName: "rate" }),
      ]);
      const raw = reward * rate;
      const [has, allowed] = await Promise.all([
        client.readContract({ address: underlying, abi: erc20Abi, functionName: "balanceOf", args: [s.account] }),
        client.readContract({ address: underlying, abi: erc20Abi, functionName: "allowance", args: [s.account, FACTORY] }),
      ]);
      if (has < raw) {
        step("Getting test USDC for the reward…");
        await mintTest(s, token, raw - has);
      }
      if (allowed < raw) {
        step("Approve the reward in your wallet…");
        await send(s, underlying, erc20Abi, "approve", [FACTORY, raw]);
      }
      let commitment = ("0x" + "0".repeat(64)) as Hex;
      if (sealed) {
        const key = { rules, salt: bytesToHex(crypto.getRandomValues(new Uint8Array(32))) };
        commitment = commit(key.rules, key.salt);
        saveKey(key); // before the transaction, so it can't be lost to a closed tab
        download("market-rules-key.json", JSON.stringify(key));
      }
      step("Opening the market…");
      const hash = await send(s, FACTORY, factoryAbi, "createMarket", [{
        metadata: JSON.stringify({ title: title.trim(), details: details.trim() }),
        options: names, closesAt, resolveBy, minStake: units(min), rewardPool: reward, crowd: Number(crowd),
        inviteOnly, openListing, sealedRules: sealed, commitment,
        rules: sealed ? { participationBps: 0, participationByStake: false, sliceBps: [] } : rules,
        invites: inviteOnly ? list : [], forecasts,
        groups: teams.map((g) => g.name), inviteGroups: teams.flatMap((g, i) => g.list.map(() => i + 1)),
      }]);
      const receipt = await client.getTransactionReceipt({ hash });
      market = parseEventLogs({ abi: factoryAbi, eventName: "MarketCreated", logs: receipt.logs })[0].args.market;
    });
    if (market) location.hash = `#/m/${market}`;
  }

  let poolText = pool;
  try { poolText = money(units(pool)); } catch (e) { explain(e); }

  return (
    <section className="band narrow">
      <h1>Open a market</h1>
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <Field id="title" label="Question">
          <input id="title" value={title} maxLength={140} onChange={(e) => setTitle(e.target.value)} placeholder="Which team should we fund next?" />
        </Field>
        <Field id="details" label="Details (optional)" hint="Say how you'll decide the winner. This text is public and permanent.">
          <textarea id="details" rows={3} value={details} onChange={(e) => setDetails(e.target.value)} />
        </Field>
        <fieldset>
          <legend>How people answer</legend>
          <label className="check"><input id="pick" type="radio" name="how" checked={!forecasts} onChange={() => setForecasts(false)} /> They stake on the options they believe in</label>
          <label className="check"><input id="forecasts" type="radio" name="how" checked={forecasts} onChange={() => { setForecasts(true); if (slices.length !== 1) { setSlices(["80"]); setPart("20"); } }} /> They spread one stake over all the options, as percentages</label>
          {forecasts && <p className="hint">Best for "how likely is each?". People earn more the more they put on what happens. Up to 6 options and one winner.</p>}
        </fieldset>
        <fieldset>
          <legend>Options</legend>
          {options.map((o, i) => (
            <div className="line" key={i}>
              <input id={`option-${i}`} aria-label={`Option ${i + 1}`} value={o} maxLength={80} placeholder={`Option ${i + 1}`} onChange={(e) => setOptions(set(options, i, e.target.value))} />
              {options.length > 2 && <button type="button" className="quiet" aria-label={`Remove option ${i + 1}`} onClick={() => setOptions(options.filter((_, k) => k !== i))}>Remove</button>}
            </div>
          ))}
          {options.length < most && <button type="button" className="quiet" onClick={() => setOptions([...options, ""])}>Add an option</button>}
          <label className="check"><input id="open-listing" type="checkbox" checked={openListing} onChange={(e) => setOpenListing(e.target.checked)} /> Backers can add options too</label>
        </fieldset>
        <div className="pair">
          <Field id="closes" label="Backing closes"><input id="closes" type="datetime-local" value={closes} onChange={(e) => setCloses(e.target.value)} /></Field>
          <Field id="resolves" label="Winners named by" hint="Miss this and the whole reward goes to all backers, by stake."><input id="resolves" type="datetime-local" value={resolves} onChange={(e) => setResolves(e.target.value)} /></Field>
        </div>
        <div className="pair">
          <Field id="pool" label="Reward, in USDC" hint="Paid now and locked in the market."><input id="pool" inputMode="decimal" value={pool} onChange={(e) => setPool(e.target.value)} /></Field>
          <Field id="min" label="Smallest stake, in USDC"><input id="min" inputMode="decimal" value={min} onChange={(e) => setMin(e.target.value)} /></Field>
        </div>
        <fieldset>
          <legend>How the reward is split</legend>
          {slices.map((v, i) => (
            <div className="line share" key={i}>
              <label htmlFor={`slice-${i}`}>{forecasts ? "Forecasters, by accuracy" : slices.length === 1 ? "Winning option" : `${ORDINAL[i]} place`}</label>
              <input id={`slice-${i}`} inputMode="decimal" value={v} onChange={(e) => setSlices(set(slices, i, e.target.value))} /><span>%</span>
              {!forecasts && <button type="button" className="quiet" onClick={() => setSlices(slices.filter((_, k) => k !== i))}>Remove</button>}
            </div>
          ))}
          <div className="line share">
            <label htmlFor="part">Everyone who takes part</label>
            <input id="part" inputMode="decimal" value={part} onChange={(e) => setPart(e.target.value)} /><span>%</span>
            <select id="part-mode" aria-label="How the shared part is divided" value={byStake ? "stake" : "equal"} onChange={(e) => setByStake(e.target.value === "stake")}>
              <option value="equal">in equal shares</option>
              <option value="stake">by stake</option>
            </select>
          </div>
          {slices.length < 5 && !forecasts && <button type="button" className="quiet" onClick={() => setSlices([...slices, "10"])}>Add a winning place</button>}
          <p className={sum === 10000 ? "hint" : "error"}>{sum === 10000 ? `Of ${poolText} USDC: ${describeRules(rules, forecasts)}` : `Shares add up to ${+(sum / 100).toFixed(2)}%. They need to make 100%.`}</p>
          <label className="check"><input id="sealed" type="checkbox" checked={sealed} onChange={(e) => setSealed(e.target.checked)} /> Keep the split sealed until winners are named</label>
          {sealed && <p className="hint">A key file downloads when you open the market. You need it, or this browser, to name the winners. Without it, the reward goes to all backers by stake.</p>}
        </fieldset>
        <fieldset>
          <legend>Who can take part</legend>
          <label className="check"><input id="public" type="radio" name="who" checked={!inviteOnly} onChange={() => setInviteOnly(false)} /> Anyone</label>
          <label className="check"><input id="invite-only" type="radio" name="who" checked={inviteOnly} onChange={() => setInviteOnly(true)} /> Only wallets I invite</label>
          {inviteOnly && <label className="check"><input id="grouped" type="checkbox" checked={grouped} onChange={(e) => setGrouped(e.target.checked)} /> Compare groups, such as teams or roles</label>}
          {inviteOnly && grouped && <>
            {groups.map((g, i) => (
              <div className="group" key={i}>
                <Field id={`group-${i}`} label={`Group ${i + 1}`}><input id={`group-${i}`} value={g.name} maxLength={40} placeholder={["Engineering", "Design", "Marketing", "Operations"][i]} onChange={(e) => setGroup(i, { name: e.target.value })} /></Field>
                <Field id={`group-list-${i}`} label="Its wallet addresses"><textarea id={`group-list-${i}`} rows={3} value={g.list} onChange={(e) => setGroup(i, { list: e.target.value })} /></Field>
              </div>
            ))}
            <div className="buttons">
              {groups.length < 4 && <button type="button" className="quiet" onClick={() => setGroups([...groups, { name: "", list: "" }])}>Add a group</button>}
              {groups.length > 2 && <button type="button" className="quiet" onClick={() => setGroups(groups.slice(0, -1))}>Remove the last group</button>}
            </div>
            <p className="hint">Group names and who is in each are public. Results by group appear after backing closes, and only if every group that took part has enough backers.</p>
          </>}
          {inviteOnly && !grouped && <Field id="invites" label="Wallet addresses" hint="One per line. The list is public. You can add more later."><textarea id="invites" rows={4} value={invites} onChange={(e) => setInvites(e.target.value)} /></Field>}
          <Field id="crowd" label="Smallest group you can see" hint="Your analytics only update after this many new people have joined, so a change can't be pinned on one person. If fewer take part in total, nothing is revealed and everyone gets their money back.">
            <input id="crowd" type="number" min={3} max={1000} value={crowd} onChange={(e) => setCrowd(e.target.value)} />
          </Field>
        </fieldset>
        <button disabled={action.busy}>{session ? "Open the market" : "Connect wallet and open"}</button>
        <Status action={action} />
      </form>
    </section>
  );
}
