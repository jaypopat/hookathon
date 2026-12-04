import { ChevronLeft } from 'lucide-react'
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { toast } from 'sonner'
import type { EIP1193Provider } from 'viem'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { TooltipProvider } from '@/components/ui/tooltip'
import { envChainConfig, parseChainConfig, type RawChainConfig } from './chain/config'
import { LIVE_TESTNET } from './chain/testnetPreset'
import type { ViemClient } from './chain/viemClient'
import type { Action } from './client/types'
import { ActivityView } from './components/ActivityView'
import { CoverageChart } from './components/CoverageChart'
import { JobsDirectory } from './components/JobsDirectory'
import { PaySplitView } from './components/PaySplitView'
import { Phase } from './components/Phase'
import { RangeRollChart } from './components/RangeRollChart'
import { SlideDrawer, type DrawerMode } from './components/SlideDrawer'
import { TopBar } from './components/TopBar'
import { VaultFloorView } from './components/VaultFloorView'
import { SandboxClient } from './demo/sandboxClient'
import { MAIN_JOB_ID } from './demo/script'
import { describeError } from './domain/errors'
import { formatAmount, formatDuration, formatL } from './domain/format'
import { nextRollAt, phaseAt } from './domain/job'
import type { Address, JobPhase } from './domain/types'

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

export default function App() {
  const [seeded] = useState(() => new SandboxClient())
  const [chain, setChain] = useState<ViemClient | null>(null)
  const [theme, setTheme] = useState<'dark' | 'light'>('light')
  const [view, setView] = useState<'directory' | 'detail'>('detail')
  const [drawer, setDrawer] = useState<DrawerMode>(null)
  const [filter, setFilter] = useState<'all' | JobPhase>('all')
  const [selectedId, setSelectedId] = useState<bigint | null>(MAIN_JOB_ID)
  const [busy, setBusy] = useState(false)
  const [walletAddress, setWalletAddress] = useState<Address | null>(null)
  const [walletName, setWalletName] = useState<string | null>(null)
  const [connectingWallet, setConnectingWallet] = useState(false)
  const [defaults] = useState(envChainConfig)

  const client = chain ?? seeded
  const snapshot = useSyncExternalStore(client.subscribe, client.getSnapshot)
  const selected =
    snapshot.jobs.find((job) => job.id === selectedId) ??
    snapshot.jobs.find((job) => job.id === MAIN_JOB_ID) ??
    snapshot.jobs[0]

  useEffect(() => () => chain?.dispose(), [chain])
  useEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  async function ensureChain(raw?: RawChainConfig): Promise<ViemClient | null> {
    if (chain && !raw) return chain
    const target = raw ?? {
      rpcUrl: defaults.rpcUrl || LIVE_TESTNET.rpcUrl,
      hook: defaults.hook || LIVE_TESTNET.hook,
      poolManager: defaults.poolManager || LIVE_TESTNET.poolManager,
      vault: defaults.vault || LIVE_TESTNET.vault,
      fromBlock: defaults.fromBlock || LIVE_TESTNET.fromBlock,
    }
    const result = parseChainConfig(target)
    if (!result.ok) {
      toast.error('Invalid network config', { description: result.error })
      return null
    }
    try {
      const { ViemClient } = await import('./chain/viemClient')
      const next = new ViemClient(result.config)
      setChain(next)
      return next
    } catch (error) {
      toast.error('Could not connect', { description: errorText(error) })
      return null
    }
  }

  async function configureNetwork(raw: RawChainConfig) {
    const next = await ensureChain(raw)
    if (next) toast.success('Connected to RPC', { description: raw.hook })
  }

  function connectLiveTestnet() {
    if (chain) return
    void ensureChain().then((next) => {
      if (next) toast.success('Connected to Unichain Sepolia')
    })
  }

  async function connectWallet(provider?: EIP1193Provider, name?: string) {
    setConnectingWallet(true)
    try {
      const target = await ensureChain()
      if (!target) return
      const account = await target.connect(provider)
      setWalletAddress(account)
      setWalletName(name ?? 'Browser wallet')
      toast.success('Wallet connected', { description: `${name ?? 'Wallet'} · ${account.slice(0, 6)}…${account.slice(-4)}` })
    } catch (error) {
      toast.error('Wallet error', { description: errorText(error) })
    } finally {
      setConnectingWallet(false)
    }
  }

  function disconnectWallet() {
    chain?.disconnect()
    setWalletAddress(null)
    setWalletName(null)
    toast('Wallet disconnected')
  }

  function switchToDemo() {
    if (!chain) return
    setChain(null)
    setWalletAddress(null)
    setWalletName(null)
    setSelectedId(MAIN_JOB_ID)
    toast.dismiss()
  }

  async function send(account: Address, action: Action, done: string) {
    setBusy(true)
    const id = toast.loading('Sending…')
    try {
      const result = await client.send(account, action)
      if (result.ok) {
        toast.success(done, { id, description: result.tx ? `Transaction ${result.tx.slice(0, 12)}…` : undefined })
      } else {
        const err = describeError(result.error)
        toast.error(err.title, { id, description: err.detail })
      }
    } catch (error) {
      toast.error('Action failed', { id, description: errorText(error) })
    } finally {
      setBusy(false)
    }
  }

  const jobEvents = selected ? snapshot.timeline.filter((entry) => entry.jobId === selected.id) : []
  const selectedPool = selected ? snapshot.pools.get(selected.poolId) : undefined
  const selectedPhase = selected ? phaseAt(selected, snapshot.now) : null
  const roll = selected ? nextRollAt(selected, snapshot.now) : null

  return (
    <TooltipProvider delayDuration={300} skipDelayDuration={300}>
      <TopBar
        mode={chain ? 'chain' : 'demo'}
        view={view}
        theme={theme}
        walletAddress={walletAddress}
        walletName={walletName}
        connectingWallet={connectingWallet}
        onConnectWallet={(provider, name) => void connectWallet(provider, name)}
        onDisconnectWallet={disconnectWallet}
        onGoDirectory={() => setView('directory')}
        onSwitchDemo={switchToDemo}
        onConnectLiveTestnet={connectLiveTestnet}
        onOpenNetwork={() => setDrawer('network')}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
      />

      <main className="mx-auto max-w-[1120px] px-5 py-8 sm:px-8 sm:py-10">
        {snapshot.loadError && (
          <p className="mb-6 rounded-lg bg-hazard/10 px-4 py-3 text-sm text-hazard" role="alert">
            The RPC returned an error: {snapshot.loadError}
          </p>
        )}

        {view === 'directory' || !selected ? (
          <div key="directory" className="view-back">
            <JobsDirectory
              snapshot={snapshot}
              filter={filter}
              onFilter={setFilter}
              onSelect={(id) => {
                setSelectedId(id)
                setView('detail')
              }}
              onOpenPost={() => setDrawer('post')}
            />
          </div>
        ) : (
          <article key={`detail-${selected.id.toString()}`} className="view-forward">
            <header className="flex flex-col justify-between gap-6 border-b pb-7 lg:flex-row lg:items-end">
              <div>
                <Button
                  variant="ghost"
                  size="xs"
                  className="-ml-2 mb-2 text-muted-foreground"
                  onClick={() => setView('directory')}
                >
                  <ChevronLeft />
                  All jobs
                </Button>
                <div className="flex flex-wrap items-center gap-3">
                  <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
                    {selectedPool
                      ? `${selectedPool.token0.symbol} / ${selectedPool.token1.symbol}`
                      : 'Uniswap v4 pool'}
                  </h1>
                  {selectedPhase && <Phase phase={selectedPhase} />}
                  <span className="text-sm text-muted-foreground">
                    {formatDuration(selected.term)} {selected.epochLength > 0 ? 'rolling' : 'fixed'}
                  </span>
                </div>
              </div>

              <dl className="grid grid-cols-3 gap-8">
                <Fact label="Floor">{formatL(selected.floorL)}</Fact>
                <Fact label="Budget">
                  {formatAmount(selected.budget, snapshot.rewardToken.decimals)}{' '}
                  <span className="text-xs font-normal text-muted-foreground">{snapshot.rewardToken.symbol}</span>
                </Fact>
                <Fact label={selected.epochLength > 0 ? 'Next roll' : 'Term'}>
                  {roll !== null
                    ? `in ${formatDuration(roll - snapshot.now)}`
                    : selected.epochLength > 0
                      ? 'Final epoch'
                      : formatDuration(selected.term)}
                </Fact>
              </dl>
            </header>

            <div className="mt-9 grid gap-10 lg:grid-cols-[1.2fr_1fr] lg:items-start lg:gap-14">
              <Tabs defaultValue="range" className="gap-5">
                <TabsList variant="line" className="-ml-[3px] w-[calc(100%+3px)] justify-start border-b">
                  <TabsTrigger value="range" className="flex-none">
                    Price &amp; range
                  </TabsTrigger>
                  <TabsTrigger value="coverage" className="flex-none">
                    Daily coverage
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="range">
                  {selectedPool && (
                    <RangeRollChart
                      job={selected}
                      pool={selectedPool}
                      events={jobEvents}
                      snapshot={snapshot}
                    />
                  )}
                </TabsContent>
                <TabsContent value="coverage">
                  <CoverageChart job={selected} snapshot={snapshot} events={jobEvents} />
                </TabsContent>
              </Tabs>

              <Tabs defaultValue="vaults" className="gap-5">
                <TabsList variant="line" className="-ml-[3px] w-[calc(100%+3px)] justify-start border-b">
                  <TabsTrigger value="vaults" className="flex-none">
                    Vaults
                  </TabsTrigger>
                  <TabsTrigger value="pay" className="flex-none">
                    Pay
                  </TabsTrigger>
                  <TabsTrigger value="activity" className="flex-none">
                    Activity
                    {jobEvents.length > 0 && (
                      <span className="text-xs font-normal text-muted-foreground">{jobEvents.length}</span>
                    )}
                  </TabsTrigger>
                </TabsList>
                <TabsContent value="vaults">
                  <VaultFloorView
                    job={selected}
                    snapshot={snapshot}
                    events={jobEvents}
                    busy={busy}
                    onAction={(vault, action, done) => void send(vault, action, done)}
                  />
                </TabsContent>
                <TabsContent value="pay">
                  <PaySplitView job={selected} snapshot={snapshot} events={jobEvents} />
                </TabsContent>
                <TabsContent value="activity" className="lg:max-h-[420px] lg:overflow-y-auto lg:pr-1">
                  <ActivityView events={jobEvents} snapshot={snapshot} />
                </TabsContent>
              </Tabs>
            </div>
          </article>
        )}
      </main>

      <SlideDrawer
        mode={drawer}
        onClose={() => setDrawer(null)}
        snapshot={snapshot}
        onSend={(account, action, done) => void send(account, action, done)}
        busy={busy}
        report={(message) => toast(message)}
        chainActive={chain !== null}
        defaults={defaults}
        onConfigureNetwork={(raw) => void configureNetwork(raw)}
        onConnectWallet={() => void connectWallet()}
        onSwitchDemo={switchToDemo}
      />

      <Toaster theme={theme} position="bottom-right" />
    </TooltipProvider>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-base font-semibold tracking-tight">{children}</dd>
    </div>
  )
}
