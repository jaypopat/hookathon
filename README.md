# Depth Handoff

Depth Handoff lets token issuers pay for a liquidity floor in a Uniswap v4 pool. A curator vault binds its position for a fixed term. The vault can exit early when a successor binds a qualifying position in the same transaction. Rolling jobs shift their required range using a time-weighted tick and give the holder time to recenter.

## Run locally

Install Foundry, Bun, and jq. Initialize the pinned dependencies and start the web app.

```sh
git submodule update --init --recursive
bun install --frozen-lockfile
bun run dev
```

The app opens in a simulated replay. Use **Next event** to follow the handoff or switch acting accounts to try the issuer and vault controls.

To broadcast the same lifecycle on a local chain, start `anvil` in a separate terminal and run the scenario.

```sh
bash packages/contracts/script/anvil-demo.sh
```

The script deploys a PoolManager, reward token, pool, hook and three reference vaults. It checks the withdrawal veto, recenters after a roll, skips a standby vault that dropped below the floor, and verifies that the two holders receive the full 9,000 RWD. Anvil block timestamps can move the split by a few seconds of pay around the 3,000/6,000 target.

For a chain-backed walkthrough, pass `--setup-only` to leave the job active. Copy the printed values into **Network and wallet**. A local wallet can use a development account from your disposable Anvil instance. The simulator and Anvil flows are independent, so replay controls remain available when you return to the simulated view.

| Command | Coverage |
| --- | --- |
| `bun run test` | Hook, vault, fuzz, invariant and Reactive tests |
| `forge test --root packages/reactive` | Reactive schedules, proxy authorization and simulated callback delivery |
| `bun run --filter @depth-handoff/web test` | Web replay, pay and error decoding |
| `bun run build` | Workspace builds |

See the [five-minute demo script](DEMO.md) for a recording sequence.

## Architecture

```mermaid
flowchart LR
    I[Issuer] -->|Escrow reward| H[Depth Handoff hook]
    A[Reference vault A] -->|Deposit and bind| P[Uniswap v4 PoolManager]
    B[Reference vault B] -->|Register funded position| H
    P -->|beforeRemoveLiquidity check| H
    P -->|afterSwap tick| H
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
| [contracts](packages/contracts) | Hook, time-weighted tick observation, reward escrow, standby queue and reference vault |
| [reactive](packages/reactive) | Lasna event subscription, roll scheduling and authenticated callback receiver |
| [web](packages/web) | Job board, timeline, price chart, pay split, issuer and vault controls |

The Solidity projects pin [OpenZeppelin Uniswap Hooks](https://github.com/OpenZeppelin/uniswap-hooks), [Uniswap v4](https://github.com/Uniswap/v4-core), [forge-std](https://github.com/foundry-rs/forge-std), and [Reactive Omni](https://github.com/Reactive-Network/reactive-lib-omni).

## Partner integrations

**Reactive Network** listens for exit and roll scheduling events from Unichain Sepolia. An `ExitRequested` event asks the destination callback to call `fillExit`. A Lasna cron event checks scheduled deadlines and asks for `roll` when due. The callback authenticates the destination proxy and the injected Reactive contract address. For funding and network semantics, see the [Reactive contracts guide](https://dev.reactive.network/reactive-contracts), [callback guide](https://dev.reactive.network/callback-contracts), and [fee and funding guide](https://dev.reactive.network/economy).

### Live testnet verification

On December 3, 2026, Lasna scheduled and delivered a roll for job #1, then filled its exit after Vault B registered a qualifying position. Both Unichain transactions went through the Reactive callback proxy.

| Evidence | Explorer |
| --- | --- |
| Depth Handoff hook on Unichain Sepolia | [Hook address](https://sepolia.uniscan.xyz/address/0x109b7028f8cB3c754D429a92cBD5C3ec3C920240) |
| Reactive contract on Lasna | [Reactive address](https://lasna.reactscan.net/address/0x727cA785c7d3617A7EDaB534056A7f2Ba948aBed) |
| Callback receiver on Unichain Sepolia | [Callback address](https://sepolia.uniscan.xyz/address/0x6B8A30e003E0fB9eaD5Be4D3fAa452F0Ae911fE8) |
| Cron-triggered roll to ticks −120 through 1080 | [Roll transaction](https://sepolia.uniscan.xyz/tx/0x3be75e3d5297099b7a32a796a983749403c710ecd5b8ae90d6180afcd7f0bcb9) |
| Exit-triggered handoff from Vault A to Vault B | [Handoff transaction](https://sepolia.uniscan.xyz/tx/0xb90e7463a2d66822cfd32da01c42f86c7ec75bc1be06156b67f54c38f79d2ca9) |

### Testnet deployment

Use a signer you control with Unichain Sepolia ETH and Lasna test REACT. Run each script once without `--broadcast` to simulate it on the target RPC. Then add `--broadcast` with your Foundry signer flags. The deployment is ordered because each stage uses an address produced by the previous stage.

| Order | Script and signature | Network and inputs |
| --- | --- | --- |
| 1 | `packages/contracts/script/DeployDepthHandoff.s.sol:DeployDepthHandoff`, `run()` | Unichain Sepolia (1301). Set `DEPTH_POOL_MANAGER` to `0x00b036b58a818b1bc34d502d3fe730db729e62ac` and `DEPTH_REWARD_TOKEN` to your reward ERC-20 address. |
| 2 | `packages/reactive/script/DeployReactive.s.sol:DeployReactive`, `deployReactive()` | Lasna (5318007). Set `DEPTH_HOOK` and `DEPTH_REACTIVE_FUNDING` in wei. The default demo subscription is `Cron100(uint256)`. |
| 3 | Same Reactive script, `deployCallback()` | Unichain Sepolia. Set `DEPTH_HOOK`, `DEPTH_REACTIVE`, and `DEPTH_CALLBACK_FUNDING` in wei. The default proxy is `0x775c9B990ADe401060B78D0e98684eEf8d2466C1`. |
| 4 | Same Reactive script, `linkCallback()` | Lasna. Set `DEPTH_REACTIVE` and `DEPTH_CALLBACK`. Use the signer from step 2. |

Run Foundry from the appropriate package, for example:

```sh
cd packages/reactive
forge script script/DeployReactive.s.sol:DeployReactive \
  --sig 'deployReactive()' --rpc-url https://lasna-rpc.rnk.dev/
```

Use `initializePool()` on `DeployDepthHandoff` to initialize a 0.3% pool with tick spacing 60. Set `DEPTH_HOOK`, the two ERC-20 addresses in ascending order as `DEPTH_TOKEN_0` and `DEPTH_TOKEN_1`, and `DEPTH_INITIAL_TICK` if the starting tick should differ from zero. Use `deployVault()` with `DEPTH_HOOK` and `DEPTH_VAULT_OWNER` for each vault, then fund the vault addresses with both pool tokens.

Connect the app using the hook's deployment block. Post and accept a rolling job after linking the callback so Lasna can see `Accepted`. Use a short epoch for the network smoke test. Observe a cron-triggered `Rolled`, prepare a funded standby position in the required range, then submit `requestExit`. Verify that the callback transaction emits `HandedOff` and record both destination transaction hashes.

The [testnet scenario script](packages/contracts/script/TestnetScenario.s.sol) can deploy mock tokens, a pool, and demo vaults with `seed()`. Use `startJob()` after the callback is linked and funded, and `requestHandoff()` after the first Reactive roll.

## Limits

- The hook enforces liquidity in the bound range. The pool price can still move outside it between rolls, or remain outside after a large move because the TWAP and maximum tick shift limit how quickly the range follows.
- Exact-transfer ERC-20 rewards are required. Fee-on-transfer rewards revert at posting and rebasing rewards are unsupported.
- The reference vault shows a possible curator integration. Issuer demand and production vault adoption remain unproven.
- Standby fill reads positions in registration order. Long queues increase callback gas, and eligible successors can still use `takeOver` directly.
