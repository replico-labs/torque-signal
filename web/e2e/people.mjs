// Shared by the local browser tests: people with wallets on a local anvil node.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const { chromium } = createRequire(import.meta.url)("playwright");

export const RPC = process.env.RPC ?? "http://127.0.0.1:8545";
export const SITE = process.env.SITE ?? "http://127.0.0.1:4173";
export const SHOTS = new URL("./shots/", import.meta.url).pathname;
mkdirSync(SHOTS, { recursive: true });

let id = 0;
export async function rpc(method, params = []) {
  const r = await (await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) })).json();
  if (r.error) throw Object.assign(new Error(r.error.message), r.error);
  return r.result;
}
export const accounts = await rpc("eth_accounts");
export const browser = await chromium.launch();
export const problems = [];

/** A browser with its own wallet: anvil signs for its unlocked accounts. */
export async function person(name, account, viewport = { width: 1280, height: 900 }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: Number(process.env.SCALE ?? 1), acceptDownloads: true });
  await context.exposeFunction("__rpc", async (method, params) => {
    try { return { result: await rpc(method, params) }; } catch (e) { return { error: { code: e.code, message: e.message, data: e.data } }; }
  });
  await context.addInitScript((me) => {
    window.ethereum = {
      on() {}, removeListener() {},
      async request({ method, params }) {
        if (method === "eth_accounts" || method === "eth_requestAccounts") return [me];
        if (method === "wallet_switchEthereumChain") return null;
        const r = await window.__rpc(method, params ?? []);
        if (r.error) throw Object.assign(new Error(r.error.message), r.error);
        return r.result;
      },
    };
  }, account);
  const page = await context.newPage();
  page.on("console", (m) => m.type() === "error" && problems.push(`${name}: ${m.text()}`));
  page.on("pageerror", (e) => problems.push(`${name}: ${e.message}`));
  page.setDefaultTimeout(20000);
  page.shot = (n) => page.screenshot({ path: `${SHOTS}${n}.png`, fullPage: true });
  return page;
}
export const skip = async (seconds) => { await rpc("evm_increaseTime", [seconds]); await rpc("evm_mine"); };
/** Waits for the finish of an action, failing at once if the site shows an error. */
export async function settle(page, locator) {
  await locator.or(page.locator("aside .error, form .error, .story .error")).first().waitFor();
  const err = page.locator("aside .error, form .error, .story .error");
  if (await err.count()) throw new Error(`site says: ${await err.first().innerText()}`);
}
export const noSidewaysScroll = async (page, where) =>
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `sideways scroll on ${where}`);
