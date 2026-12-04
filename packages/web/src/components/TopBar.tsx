import { Moon, Sun } from 'lucide-react'
import type { EIP1193Provider } from 'viem'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { LIVE_TESTNET } from '../chain/testnetPreset'
import type { Address } from '../domain/types'
import { WalletButton } from './WalletButton'

interface TopBarProps {
  mode: 'demo' | 'chain'
  view: 'directory' | 'detail'
  theme: 'dark' | 'light'
  walletAddress: Address | null
  walletName: string | null
  connectingWallet: boolean
  onConnectWallet: (provider: EIP1193Provider, name: string) => void
  onDisconnectWallet: () => void
  onGoDirectory: () => void
  onSwitchDemo: () => void
  onConnectLiveTestnet: () => void
  onOpenNetwork: () => void
  onToggleTheme: () => void
}

export function TopBar({
  mode,
  view,
  theme,
  walletAddress,
  walletName,
  connectingWallet,
  onConnectWallet,
  onDisconnectWallet,
  onGoDirectory,
  onSwitchDemo,
  onConnectLiveTestnet,
  onOpenNetwork,
  onToggleTheme,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-20 border-b bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-[1120px] items-center justify-between gap-4 px-5 sm:px-8">
        <nav className="flex items-center gap-2" aria-label="Primary">
          <Button variant="ghost" className="-ml-3 font-semibold" aria-label="Depth Handoff" onClick={onGoDirectory}>
            <svg viewBox="0 0 18 18" aria-hidden="true" className="size-[18px] fill-none stroke-depth stroke-2 [stroke-linecap:round]">
              <path d="M2 7c2.3-2.4 4.7-2.4 7 0s4.7 2.4 7 0" />
              <path d="M2 14h14" />
            </svg>
            <span className="hidden sm:inline">Depth Handoff</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="hidden text-muted-foreground aria-[current=page]:text-foreground sm:inline-flex"
            aria-current={view === 'directory' ? 'page' : undefined}
            onClick={onGoDirectory}
          >
            Jobs
          </Button>
        </nav>

        <div className="flex items-center gap-2">
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={mode}
            onValueChange={(next) => {
              if (next === 'demo') onSwitchDemo()
              if (next === 'chain') onConnectLiveTestnet()
            }}
            aria-label="Data source"
            className="relative grid grid-cols-2 rounded-md border bg-muted/60 p-0.5"
          >
            <span
              aria-hidden="true"
              data-slot="segment-thumb"
              style={{ transform: `translateX(${mode === 'chain' ? '100%' : '0%'})` }}
              className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc(50%-2px)] rounded-[5px] bg-background shadow-xs transition-transform duration-200 ease-(--ease-out)"
            />
            <ToggleGroupItem
              value="demo"
              className="relative z-10 h-7 border-0 bg-transparent px-3 text-xs text-muted-foreground shadow-none hover:bg-transparent hover:text-foreground data-[state=on]:bg-transparent data-[state=on]:text-foreground"
            >
              Demo
            </ToggleGroupItem>
            <ToggleGroupItem
              value="chain"
              className="relative z-10 h-7 border-0 bg-transparent px-3 text-xs text-muted-foreground shadow-none hover:bg-transparent hover:text-foreground data-[state=on]:bg-transparent data-[state=on]:text-foreground"
            >
              Testnet
            </ToggleGroupItem>
          </ToggleGroup>

          <Popover>
            <PopoverTrigger asChild>
              <Button variant="ghost" size="sm" className="hidden text-muted-foreground sm:inline-flex">
                Receipts
              </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80">
              <p className="font-medium">Verified on Dec 3, 2026</p>
              <p className="text-sm text-muted-foreground">Unichain Sepolia and Reactive Lasna</p>
              <ul className="mt-3 divide-y border-y">
                {LIVE_TESTNET.receipts.map((item) => (
                  <li key={item.url}>
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className="flex justify-between gap-3 py-2 text-sm transition-colors duration-150 hover:text-depth"
                    >
                      <span>{item.label}</span>
                      <code className="font-mono text-xs text-muted-foreground">{item.shortId}</code>
                    </a>
                  </li>
                ))}
              </ul>
              <Button variant="link" size="sm" className="mt-2 h-auto px-0" onClick={onOpenNetwork}>
                Use a custom RPC or wallet
              </Button>
            </PopoverContent>
          </Popover>

          <WalletButton
            address={walletAddress}
            walletName={walletName}
            connecting={connectingWallet}
            onConnect={onConnectWallet}
            onDisconnect={onDisconnectWallet}
            onOpenNetwork={onOpenNetwork}
          />

          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
            onClick={onToggleTheme}
          >
            {theme === 'dark' ? <Sun /> : <Moon />}
          </Button>
        </div>
      </div>
    </header>
  )
}
