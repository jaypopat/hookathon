#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

rpc="${DEPTH_ANVIL_RPC:-http://127.0.0.1:8545}"
case "$rpc" in
  http://127.0.0.1:*|http://localhost:*) ;;
  *) echo 'Use a loopback Anvil RPC.' >&2; exit 1 ;;
esac
cast rpc --rpc-url "$rpc" anvil_nodeInfo >/dev/null
export DEPTH_ANVIL_ACTOR
DEPTH_ANVIL_ACTOR=$(cast rpc --rpc-url "$rpc" eth_accounts | jq -er '.[0]')
scenario=script/AnvilScenario.s.sol:AnvilScenario

broadcast() {
  forge script "$scenario" --sig "$1()" --rpc-url "$rpc" --broadcast \
    --sender "$DEPTH_ANVIL_ACTOR" --unlocked --offline
}

advance() {
  cast rpc --rpc-url "$rpc" evm_increaseTime "$1" >/dev/null
  cast rpc --rpc-url "$rpc" evm_mine >/dev/null
}

setup=$(broadcast seed)
printf '%s\n' "$setup"
address() {
  awk -v name="$1" '$0 ~ ("^[[:space:]]*" name "[[:space:]]+0x") {print $NF; found=1; exit} END {if (!found) exit 1}' <<<"$setup"
}

export DEPTH_HOOK DEPTH_TOKEN_0 DEPTH_TOKEN_1 DEPTH_VAULT_A DEPTH_VAULT_B DEPTH_VAULT_C DEPTH_POOL_MANAGER
DEPTH_HOOK=$(address Hook)
DEPTH_TOKEN_0=$(address 'Token 0')
DEPTH_TOKEN_1=$(address 'Token 1')
DEPTH_VAULT_A=$(address 'Vault A')
DEPTH_VAULT_B=$(address 'Vault B')
DEPTH_VAULT_C=$(address 'Vault C')
DEPTH_POOL_MANAGER=$(address Manager)

if [[ "${1:-}" != --setup-only ]]; then
  key="($DEPTH_TOKEN_0,$DEPTH_TOKEN_1,3000,60,$DEPTH_HOOK)"
  salt=0x0000000000000000000000000000000000000000000000000000000000000000
  selector=$(cast sig 'BelowFloor(uint256,uint128,uint128)')
  check_floor() {
    local label=$1 vault=$2 lower=$3 upper=$4 amount=$5 result
    if result=$(cast call --rpc-url "$rpc" --from "$DEPTH_ANVIL_ACTOR" "$vault" \
        'withdraw((address,address,uint24,int24,address),int24,int24,uint128,bytes32)' "$key" "$lower" "$upper" "$amount" "$salt" 2>&1); then
      printf '%s withdrawal should have reverted.\n' "$label" >&2
      exit 1
    fi
    if [[ ${result,,} != *"${selector#0x}"* ]]; then
      printf 'Unexpected withdrawal error: %s\n' "$result" >&2
      exit 1
    fi
    printf '%s withdrawal correctly reverted with BelowFloor (%s).\n' "$label" "$selector"
  }
  check_floor Incumbent "$DEPTH_VAULT_A" -600 600 150

  advance 86400
  rolled=$(broadcast rollAndPrepare)
  printf '%s\n' "$rolled"
  lower=$(awk '/Rolled lower tick/ {print $NF}' <<<"$rolled")
  upper=$(awk '/Rolled upper tick/ {print $NF}' <<<"$rolled")
  advance 172800
  broadcast handoff
  check_floor Successor "$DEPTH_VAULT_C" "$lower" "$upper" 1
  advance 518400
  broadcast settle
fi

printf '\nWeb network settings\n'
printf 'RPC URL     %s\nHook        %s\nPoolManager %s\nVault A     %s\nStart block 0\n' \
  "$rpc" "$DEPTH_HOOK" "$DEPTH_POOL_MANAGER" "$DEPTH_VAULT_A"
