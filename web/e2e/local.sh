#!/usr/bin/env bash
# Starts anvil, plants Zama's cleartext test stack, deploys, builds the site for
# the local chain and plays whole predictions in a browser. SERVE=1 only serves it.
set -euo pipefail
cd "$(dirname "$0")/.."
KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 # anvil's public test key
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
# Blocks every second, like the real chain: decryption compares signing time to block time.
anvil --silent --block-time 1 & sleep 2
# The stack is built for forge and calls its cheatcode address to pause gas
# metering. A plain node has no code there, so give it a contract that does nothing.
cast rpc --rpc-url http://127.0.0.1:8545 anvil_setCode 0x7109709ECfa91a80626fF3989D68f67F5b1DD12D 0x00 >/dev/null
OUT=$(cd ../contracts && export FOUNDRY_PROFILE=quick && PLANT_STACK=true forge test --match-path "test/local/*" >&2 &&
  forge script script/DeployLocal.s.sol --rpc-url http://127.0.0.1:8545 --private-key $KEY --broadcast)
PRECISION=$(awk '/PRECISION/{print $2}' <<<"$OUT") ORACLE=$(awk '/ORACLE/{print $2}' <<<"$OUT")
VITE_NETWORK=local VITE_PRECISION=$PRECISION VITE_ORACLE=$ORACLE node_modules/.bin/vite build --outDir dist-local --logLevel warn
node_modules/.bin/vite preview --outDir dist-local --host 127.0.0.1 --port 4173 >/dev/null & sleep 1
if [ -n "${SERVE:-}" ]; then echo "http://127.0.0.1:4173 is up; Ctrl-C to stop"; wait; else node e2e/predict.mjs; fi
