# Depth Handoff

A Uniswap v4 hook for UHI11. A token project pays for a liquidity floor in a price range for a set term. A curator vault takes the job, and the hook's `beforeRemoveLiquidity` blocks withdrawals that would break the floor. Mid-term, the vault can hand the job to another vault without leaving a gap in coverage, and each vault is paid for the time it held the job.

## Layout

| Path | What |
|---|---|
| `packages/contracts` | Foundry project for the hook and its tests |
| `packages/web` | Vite + React + viem UI |

## Setup

```sh
git clone --recurse-submodules <repo>
bun install
```

If you cloned without submodules, run `git submodule update --init --recursive`.

## Commands

| Command | What it does |
|---|---|
| `bun run test` | `forge test` in `packages/contracts` |
| `bun run build` | Builds the contracts and the web app |
| `bun run dev` | Starts the web dev server |

## Dependencies

- [OpenZeppelin uniswap-hooks](https://github.com/OpenZeppelin/uniswap-hooks) v1.2.1. This brings in v4-core and v4-periphery.
- [forge-std](https://github.com/foundry-rs/forge-std) v1.17.0

## Partner integrations

None yet. Reactive Network is a stretch goal.
