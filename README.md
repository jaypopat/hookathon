# Depth Handoff

**Live app:** [depth.jaypopat.me](https://depth.jaypopat.me) · **Demo video:** [Loom](https://www.loom.com/share/9ec20c2f049e49128509b5bc5b57ab89) · **Pitch deck:** [depth-handoff-deck.pdf](assets/depth-handoff-deck.pdf)

Depth Handoff lets token issuers pay for an enforceable liquidity floor in a Uniswap v4 pool without taking custody of anyone's position. A curator vault binds a position it owns directly in `PoolManager`, and the hook vetoes any withdrawal below the floor in `beforeRemoveLiquidity`. Rolling jobs follow the pool's time-weighted tick each epoch, and a vault can exit mid-term once a separately funded successor takes over the obligation in the same transaction.

## Live testnet verification

Verified on December 3, 2026 across **Unichain Sepolia (1301)** and **Reactive Lasna (5318007)**. Lasna scheduled and delivered a cron-triggered range roll for job #1, then automatically handed the job off from Vault A to Vault B after Vault A requested an exit.

| Evidence | Explorer |
| --- | --- |
| Depth Handoff hook (Unichain Sepolia) | [0x109b…0240](https://sepolia.uniscan.xyz/address/0x109b7028f8cB3c754D429a92cBD5C3ec3C920240) |
| Reactive subscriber (Lasna) | [0x727c…aBed](https://lasna.reactscan.net/address/0x727cA785c7d3617A7EDaB534056A7f2Ba948aBed) |
| Callback receiver (Unichain Sepolia) | [0x6B8A…1fE8](https://sepolia.uniscan.xyz/address/0x6B8A30e003E0fB9eaD5Be4D3fAa452F0Ae911fE8) |
| Cron-triggered roll (ticks −120 to 1080) | [0x3be7…bcb9](https://sepolia.uniscan.xyz/tx/0x3be75e3d5297099b7a32a796a983749403c710ecd5b8ae90d6180afcd7f0bcb9) |
| Exit-triggered handoff (Vault A -> Vault B) | [0xb90e…2ca9](https://sepolia.uniscan.xyz/tx/0xb90e7463a2d66822cfd32da01c42f86c7ec75bc1be06156b67f54c38f79d2ca9) |

## Architecture

```mermaid
flowchart LR
    I[Issuer] -->|Escrow reward| H[Depth Handoff hook]
    A[Reference vault A] -->|Deposit and bind| P[Uniswap v4 PoolManager]
    B[Reference vault B] -->|Register standby| H
    P -->|beforeRemoveLiquidity floor check| H
    P -->|afterSwap TWAP tick| H
    H -->|Accepted, Rolled, ExitRequested| R[Reactive Lasna]
    C[Lasna cron] --> R
    R -->|Callback request| D[Unichain Sepolia callback proxy]
    D --> X[Depth Handoff callback]
    X -->|roll or fillExit| H
    H -->|Claim checkpointed rewards| A
    H -->|Claim checkpointed rewards| B
```

| Package | Responsibility |
| --- | --- |
| [packages/contracts](packages/contracts) | Hook, single-slot TWAP observation, reward escrow, standby queue, and reference curator vault |
| [packages/reactive](packages/reactive) | Lasna event subscription, cron roll scheduler, and dual-authenticated callback receiver |
| [packages/web](packages/web) | Interactive job board, stepped range chart, daily coverage, vault floor meters, pay split, and EIP-6963 browser wallet connection |

Pinned dependencies: [OpenZeppelin Uniswap Hooks](https://github.com/OpenZeppelin/uniswap-hooks), [Uniswap v4](https://github.com/Uniswap/v4-core), [forge-std](https://github.com/foundry-rs/forge-std), and [Reactive Omni](https://github.com/Reactive-Network/reactive-lib-omni).

## Run locally

Requires Foundry and Bun.

```sh
git submodule update --init --recursive
bun install --frozen-lockfile
bun run dev
```

The app opens in **Demo** mode with seeded jobs backed by the full hook model: open any vault's `⋯` menu to test a `BelowFloor` withdrawal veto or request an exit and watch handoff settle immediately. Switch the top bar to **Testnet** (or click **Connect** with any EIP-6963 browser wallet) to read and interact with the live Unichain Sepolia deployment.

To run the full lifecycle on a local Anvil chain, start `anvil` in a separate terminal and run:

```sh
bash packages/contracts/script/anvil-demo.sh
```

The script deploys a `PoolManager`, reward token, pool, hook, and three reference vaults, verifies the `BelowFloor` withdrawal veto, rolls and recenters the range, skips an underfunded standby vault, and settles the exact `9,000 RWD` payout across both holders. Pass `--setup-only` to leave the job active and paste the printed addresses into **Receipts -> Use a custom RPC or wallet**.

| Command | Coverage |
| --- | --- |
| `bun run test` | Hook/vault unit, fuzz, invariant, and Reactive tests |
| `bun run --filter @depth-handoff/web test` | Web domain, pay split, sandbox, and error decoding tests |
| `bun run --filter @depth-handoff/web lint` | Web linter (`oxlint`) |
| `bun run build` | Production workspace build |
| `bun run generate:abi` | Regenerate typed web ABI via Wagmi CLI Foundry plugin |
| `cd packages/web && cf deploy dist` | Deploy static frontend to Cloudflare Workers (`depth.jaypopat.me`) |

## Partner integration: Reactive Network

**Reactive Network** handles both epoch rolls and automated exit handoffs across Lasna and Unichain Sepolia:

- `DepthHandoffReactive` on Lasna subscribes to `Accepted`, `Rolled`, `ExitRequested`, and `Cron` ticks (`Cron100` for demo, `Cron1000` for longer epochs).
- Because Reactive contracts cannot read destination storage, it learns `nextRollAt` strictly from hook logs, paginates scheduled jobs per cron tick with a rotating cursor, caps retries, and never reverts inside `react()`.
- `DepthHandoffCallback` on Unichain Sepolia enforces both `onlyServiceProvider` (callback proxy) and `onlyCallbackSender` (injected Lasna reactive contract address) before forwarding `roll` or `fillExit`.

### Reproducing the testnet deployment

Deploy in order (each stage uses addresses from the previous stage) using a signer funded with Unichain Sepolia ETH and Lasna test REACT. Simulate each command without `--broadcast` first.

| Order | Script & signature | Network & inputs |
| --- | --- | --- |
| 1 | `packages/contracts/script/DeployDepthHandoff.s.sol:DeployDepthHandoff`, `run()` | Unichain Sepolia (1301). `DEPTH_POOL_MANAGER=0x00b036b58a818b1bc34d502d3fe730db729e62ac`, `DEPTH_REWARD_TOKEN`. |
| 2 | `packages/reactive/script/DeployReactive.s.sol:DeployReactive`, `deployReactive()` | Lasna (5318007). `DEPTH_HOOK`, `DEPTH_REACTIVE_FUNDING`. |
| 3 | Same script, `deployCallback()` | Unichain Sepolia. `DEPTH_HOOK`, `DEPTH_REACTIVE`, `DEPTH_CALLBACK_FUNDING` (default proxy `0x775c9B990ADe401060B78D0e98684eEf8d2466C1`). |
| 4 | Same script, `linkCallback()` | Lasna. `DEPTH_REACTIVE`, `DEPTH_CALLBACK` (same signer as step 2). |

`packages/contracts/script/TestnetScenario.s.sol` can deploy mock tokens, a pool, and demo vaults via `seed()`, start a rolling job with `startJob()` once the callback is linked and funded, and trigger handoff with `requestHandoff()` after the first Reactive roll.

## Limits

- The hook enforces liquidity inside the job's current range. Spot price can still move outside the band between rolls or exceed `maxShiftTicks` during sharp moves.
- Exact-transfer ERC-20 rewards are required; fee-on-transfer tokens revert on `postJob` and rebasing tokens are unsupported.
- Existing v4 curator modules such as Arrakis's standard module reject pools with `beforeRemoveLiquidity` hooks; `ReferenceVault` demonstrates a direct-`PoolManager` curator integration.
- Standby fill walks registrations in FIFO order; eligible successors can always call `takeOver` directly.
