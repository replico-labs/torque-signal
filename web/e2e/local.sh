#!/usr/bin/env bash
# Starts anvil, plants Zama's cleartext test stack, deploys, builds the site for
# the local chain and plays whole predictions in a browser. SERVE=1 only serves it.
set -euo pipefail
cd "$(dirname "$0")/.."
# Another PORT lets two tests run side by side, each on its own chain.
PORT=${PORT:-8545} WEB=$((${PORT:-8545} - 4372)) TEST=${TEST:-predict}
export RPC=http://127.0.0.1:$PORT ANVIL_RPC_URL=http://127.0.0.1:$PORT SITE=http://127.0.0.1:$WEB
KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 # anvil's public test key
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
# Blocks every second, like the real chain: decryption compares signing time to block time.
anvil --silent --block-time 1 --port $PORT & sleep 2
# The stack is built for forge and calls its cheatcode address to pause gas
# metering. A plain node has no code there, so give it a contract that does nothing.
cast rpc --rpc-url $RPC anvil_setCode 0x7109709ECfa91a80626fF3989D68f67F5b1DD12D 0x00 >/dev/null
OUT=$(cd ../contracts && export FOUNDRY_PROFILE=quick && PLANT_STACK=true forge test --match-path "test/local/*" >&2 &&
  forge script script/DeployLocal.s.sol --rpc-url $RPC --private-key $KEY --broadcast)
PRECISION=$(awk '/PRECISION/{print $2}' <<<"$OUT") ORACLE=$(awk '/ORACLE/{print $2}' <<<"$OUT")
flock /tmp/torque-signal-build env VITE_PRECISION_BEFORE= VITE_ORACLE_BEFORE= VITE_NETWORK=local VITE_RPC_URL=$RPC VITE_PRECISION=$PRECISION VITE_ORACLE=$ORACLE node_modules/.bin/vite build --outDir dist-local-$PORT --logLevel warn
python3 -m http.server $WEB --bind 127.0.0.1 --directory dist-local-$PORT >/dev/null 2>&1 & sleep 1
if [ -n "${SERVE:-}" ]; then echo "$SITE is up; Ctrl-C to stop"; wait; else node e2e/$TEST.mjs; fi
