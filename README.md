# Depth Handoff

**Live app:** [depth.jaypopat.me](https://depth.jaypopat.me) · **Demo video:** [Loom](https://www.loom.com/share/9ec20c2f049e49128509b5bc5b57ab89) · **Pitch deck:** [depth-handoff-deck.pdf](assets/depth-handoff-deck.pdf)

Depth Handoff is a Uniswap v4 hook that lets token issuers buy an enforceable liquidity floor without taking custody of anyone's position. A curator vault binds a position it owns directly in `PoolManager`, `beforeRemoveLiquidity` vetoes withdrawals below the floor, `afterSwap` tracks a single-slot TWAP tick for rolling ranges, and a standby vault can take over mid-term in the same transaction when the holder exits.

## Live testnet receipts

Verified across **Unichain Sepolia (1301)** and **Reactive Lasna (5318007)**:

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
| [packages/contracts](packages/contracts) | Hook, single-slot TWAP observation, reward escrow, standby queue, and `ReferenceVault` |
| [packages/reactive](packages/reactive) | Lasna log/cron scheduler (`DepthHandoffReactive`) and dual-authenticated callback receiver (`DepthHandoffCallback`) |
| [packages/web](packages/web) | Job board, range chart, vault floor meters, pay split, Demo sandbox, and live Testnet + EIP-6963 wallet support |

## Reactive Network integration

- `DepthHandoffReactive` on Lasna subscribes to `Accepted`, `Rolled`, `ExitRequested`, and `Cron` ticks (`Cron100` / `Cron1000`).
- Learns `nextRollAt` strictly from hook logs (no destination storage reads), paginates due jobs with a rotating cursor, caps retries, and never reverts inside `react()`.
- `DepthHandoffCallback` on Unichain Sepolia checks both `onlyServiceProvider` (callback proxy) and `onlyCallbackSender` (Lasna subscriber) before calling `roll` or `fillExit`.

## Run locally

Requires Foundry and Bun.

```sh
git submodule update --init --recursive
bun install --frozen-lockfile
bun run dev
```

| Command | Description |
| --- | --- |
| `bun run dev` | Start web app (Demo mode by default; toggle **Testnet** for live Unichain Sepolia) |
| `bun run test` | Contract unit, fuzz, invariant, and Reactive tests |
| `bun run --filter @depth-handoff/web test` | Web unit tests |
| `bun run build` | Production workspace build |
| `bash packages/contracts/script/anvil-demo.sh` | Run full lifecycle on a local `anvil` node |
| `cd packages/web && cf deploy dist` | Deploy static frontend to Cloudflare Workers (`depth.jaypopat.me`) |
