import { useState, type FormEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import type { RawChainConfig } from '../chain/config'
import { LIVE_TESTNET } from '../chain/testnetPreset'
import type { Action, Snapshot } from '../client/types'
import { parseAmount } from '../domain/format'
import type { Address, Pool } from '../domain/types'

export type DrawerMode = 'post' | 'network' | null

interface SlideDrawerProps {
  mode: DrawerMode
  onClose: () => void
  snapshot: Snapshot
  onSend: (actor: Address, action: Action, done: string) => void
  busy: boolean
  report: (message: string) => void
  chainActive: boolean
  defaults: RawChainConfig
  onConfigureNetwork: (raw: RawChainConfig) => void
  onConnectWallet: () => void
  onSwitchDemo: () => void
}

const field = (data: FormData, name: string) => String(data.get(name) ?? '').trim()
const pair = (pool?: Pool) => (pool ? `${pool.token0.symbol} / ${pool.token1.symbol}` : 'v4 Pool')

export function SlideDrawer({
  mode,
  onClose,
  snapshot,
  onSend,
  busy,
  report,
  chainActive,
  defaults,
  onConfigureNetwork,
  onConnectWallet,
  onSwitchDemo,
}: SlideDrawerProps) {
  const [netForm, setNetForm] = useState<RawChainConfig>({
    rpcUrl: defaults.rpcUrl || LIVE_TESTNET.rpcUrl,
    hook: defaults.hook || LIVE_TESTNET.hook,
    poolManager: defaults.poolManager || LIVE_TESTNET.poolManager,
    vault: defaults.vault || LIVE_TESTNET.vault,
    fromBlock: defaults.fromBlock || LIVE_TESTNET.fromBlock,
  })

  const [lastMode, setLastMode] = useState(mode)
  if (mode && mode !== lastMode) setLastMode(mode)
  const view = mode ?? lastMode

  const title = view === 'network' ? 'Network and wallet' : 'Post a job'
  const description =
    view === 'network'
      ? 'Point the app at a deployed hook. The preset is the verified Dec 3 deployment.'
      : 'The budget goes into escrow and streams to whichever vault holds the job.'

  const issuerActor = snapshot.actors.find((a) => a.role === 'issuer')

  function handlePost(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!issuerActor) {
      report('Connect a wallet or switch to the sandbox to post a job.')
      return
    }
    const data = new FormData(event.currentTarget)
    const pool = [...snapshot.pools.values()].find((p) => p.id === field(data, 'pool'))
    const budget = parseAmount(field(data, 'budget'), snapshot.rewardToken.decimals)
    const floorL = parseAmount(field(data, 'floor'), 0)
    if (!pool || !budget || !floorL) {
      report('Choose a pool and enter a positive budget and whole-number floor.')
      return
    }
    const width = Number(field(data, 'width'))
    const maxShiftTicks = Math.max(
      pool.tickSpacing,
      Math.floor(width / (2 * pool.tickSpacing)) * pool.tickSpacing,
    )
    onSend(issuerActor.address, {
      type: 'postJob',
      poolId: pool.id,
      budget,
      floorL,
      width,
      maxShiftTicks,
      term: Number(field(data, 'term')) * 86400,
      epochLength: Number(field(data, 'epoch')) * 3600,
      graceWindow: Number(field(data, 'grace')) * 3600,
    }, `${issuerActor.label} posted a job`)
    onClose()
  }

  function handleNetworkSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    onConfigureNetwork(netForm)
    onClose()
  }

  return (
    <Sheet open={mode !== null} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full gap-0 sm:max-w-md">
        <SheetHeader className="border-b">
          <SheetTitle className="text-lg">{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4">
          {view === 'post' && (
            <form className="grid gap-4" onSubmit={handlePost}>
              <Field label="Pool">
                <Select name="pool" defaultValue={[...snapshot.pools.keys()][0]} required>
                  <SelectTrigger className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {[...snapshot.pools.values()].map((pool) => (
                      <SelectItem key={pool.id} value={pool.id}>
                        {pair(pool)}, spacing {pool.tickSpacing}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Pair>
                <Field label="Floor (L)">
                  <Input name="floor" defaultValue="100" required inputMode="numeric" />
                </Field>
                <Field label={`Budget (${snapshot.rewardToken.symbol})`}>
                  <Input name="budget" defaultValue="9000" required inputMode="decimal" />
                </Field>
              </Pair>
              <Pair>
                <Field label="Width (ticks)">
                  <Input name="width" type="number" min="1" defaultValue="1200" required />
                </Field>
                <Field label="Term (days)">
                  <Input name="term" type="number" min="1" defaultValue="9" required />
                </Field>
              </Pair>
              <Pair>
                <Field label="Roll every (hours, 0 is fixed)">
                  <Input name="epoch" type="number" min="0" defaultValue="24" required />
                </Field>
                <Field label="Grace window (hours)">
                  <Input name="grace" type="number" min="0" defaultValue="4" required />
                </Field>
              </Pair>
              <Button type="submit" className="mt-2 w-full" disabled={busy || snapshot.pools.size === 0}>
                Escrow budget and post job
              </Button>
            </form>
          )}

          {view === 'network' && (
            <form className="grid gap-4" onSubmit={handleNetworkSubmit}>
              <div className="grid gap-3 rounded-lg bg-depth-wash p-4">
                <div>
                  <p className="font-medium">Unichain Sepolia deployment</p>
                  <p className="text-sm text-muted-foreground">The hook and Reactive callback verified on Dec 3.</p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="justify-self-start"
                  onClick={() =>
                    setNetForm({
                      rpcUrl: LIVE_TESTNET.rpcUrl,
                      hook: LIVE_TESTNET.hook,
                      poolManager: LIVE_TESTNET.poolManager,
                      vault: LIVE_TESTNET.vault,
                      fromBlock: LIVE_TESTNET.fromBlock,
                    })
                  }
                >
                  Use preset
                </Button>
              </div>

              <Field label="RPC URL">
                <Input
                  className="font-mono text-xs"
                  value={netForm.rpcUrl ?? ''}
                  onChange={(e) => setNetForm((f) => ({ ...f, rpcUrl: e.target.value }))}
                  required
                />
              </Field>
              <Field label="Hook address">
                <Input
                  className="font-mono text-xs"
                  value={netForm.hook ?? ''}
                  onChange={(e) => setNetForm((f) => ({ ...f, hook: e.target.value }))}
                  required
                />
              </Field>
              <Field label="PoolManager">
                <Input
                  className="font-mono text-xs"
                  value={netForm.poolManager ?? ''}
                  onChange={(e) => setNetForm((f) => ({ ...f, poolManager: e.target.value }))}
                />
              </Field>
              <Pair>
                <Field label="Reference vault">
                  <Input
                    className="font-mono text-xs"
                    value={netForm.vault ?? ''}
                    onChange={(e) => setNetForm((f) => ({ ...f, vault: e.target.value }))}
                  />
                </Field>
                <Field label="Start block">
                  <Input
                    className="font-mono text-xs"
                    inputMode="numeric"
                    value={netForm.fromBlock ?? ''}
                    onChange={(e) => setNetForm((f) => ({ ...f, fromBlock: e.target.value }))}
                  />
                </Field>
              </Pair>

              <Actions>
                <Button type="submit">Load network</Button>
                {chainActive && (
                  <Button type="button" variant="outline" onClick={onConnectWallet}>
                    Connect wallet
                  </Button>
                )}
                {chainActive && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => {
                      onSwitchDemo()
                      onClose()
                    }}
                  >
                    Return to replay
                  </Button>
                )}
              </Actions>
            </form>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Label className="grid gap-2 font-normal text-muted-foreground">
      <span>{label}</span>
      <span className="block text-foreground">{children}</span>
    </Label>
  )
}

function Pair({ children }: { children: ReactNode }) {
  return <div className="grid gap-4 sm:grid-cols-2">{children}</div>
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-2">{children}</div>
}
