#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."

temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT

WAGMI_ABI_OUTPUT="$temp/abi.generated.ts" bun run generate:abi
if ! diff -u packages/web/src/chain/abi.generated.ts "$temp/abi.generated.ts"; then
  echo 'Generated ABI is out of date. Run bun run generate:abi.' >&2
  exit 1
fi

forge inspect --root packages/contracts DepthHandoffHook abi --json > "$temp/hook.json"
forge inspect --root packages/reactive IDepthHandoffHook abi --json > "$temp/reactive.json"

# Parameter names do not affect Solidity ABI compatibility.
jq -e --slurp '
  def parameters: map({type, indexed: (.indexed // false), components: ((.components // []) | parameters)});
  def signatures: map({
    type, name, stateMutability, anonymous,
    inputs: ((.inputs // []) | parameters),
    outputs: ((.outputs // []) | parameters)
  });
  (.[0] | signatures) as $hook
  | (.[1] | signatures) - $hook
  | if length == 0 then true else error("Reactive hook ABI differs: \(tojson)") end
' "$temp/hook.json" "$temp/reactive.json" > /dev/null
