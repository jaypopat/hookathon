# Five-minute Depth Handoff demo

Start with the [Anvil scenario](packages/contracts/script/anvil-demo.sh) and the web replay. Keep the terminal output and the job detail open. Label the replay as simulated and identify Anvil as the local chain when you switch to it.

| Time | Show | Say |
| --- | --- | --- |
| 0:00 | Job board and architecture diagram | “A token issuer funds a liquidity floor for a set term. A vault can leave when another vault takes over its obligation.” |
| 0:35 | Post and accept in the replay | “This issuer escrows 9,000 rewards for a nine-day job. Vault A binds 150 units against a 100-unit floor.” |
| 1:10 | Anvil withdrawal veto | “This is the vault's ordinary withdrawal. PoolManager calls the hook, which rejects a withdrawal that would break the floor.” |
| 1:45 | Day-one roll and price chart | “When the epoch ends, the time-weighted tick and shift limit determine the next range. A recenters while its old position still backs the job.” |
| 2:30 | Standby queue and day-three exit | “B registered with enough liquidity, then withdrew one unit. C still qualifies. The handoff binds C before releasing A.” |
| 3:15 | Pay split and Anvil settlement | “A and C earn roughly 3,000 and 6,000. The two claims sum to exactly 9,000 and empty the escrow.” |
| 4:00 | [Live Reactive receipts](README.md#live-testnet-verification) and activity timeline | “Lasna observes exits and epoch timing. Here are the two callbacks that rolled the job and handed it off on Unichain Sepolia.” |
| 4:35 | Close on the bound range and holder | “The result is a funded, on-chain liquidity commitment that can survive a change of curator. Each job sets its own measurable budget and floor.” |

For market context, Cryptex's 2026–2027 DAO proposals included a $5,000 monthly market-making retainer alongside a CTX inventory loan and separate exchange KPIs. This is an example of a proposed spend, and the demo uses a different service scope and a mock reward token. [Cryptex proposal overview](https://forum.cryptex.finance/t/2026-2027-market-making-proposal-overview/580)
