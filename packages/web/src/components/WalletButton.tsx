import { Avatar } from '@/components/dithercn/avatar'
import { Check, Copy, ExternalLink, LogOut, Settings2, Wallet } from 'lucide-react'
import { useState } from 'react'
import type { EIP1193Provider } from 'viem'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useBrowserWallets } from '../chain/wallets'
import { shortAddress } from '../domain/format'
import type { Address } from '../domain/types'

interface WalletButtonProps {
  address: Address | null
  walletName: string | null
  connecting: boolean
  onConnect: (provider: EIP1193Provider, name: string) => void
  onDisconnect: () => void
  onOpenNetwork: () => void
}

export function WalletButton({
  address,
  walletName,
  connecting,
  onConnect,
  onDisconnect,
  onOpenNetwork,
}: WalletButtonProps) {
  const wallets = useBrowserWallets()
  const [open, setOpen] = useState(false)
  const [copied, setCopied] = useState(false)

  const copyAddress = () => {
    if (!address) return
    void navigator.clipboard?.writeText(address)
    setCopied(true)
    window.setTimeout(() => setCopied(false), 1600)
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        {address ? (
          <Button variant="outline" size="sm" className="h-8 gap-2 px-2.5 font-mono text-xs">
            <Avatar name={address} size={18} color="blue" />
            <span>{shortAddress(address)}</span>
          </Button>
        ) : (
          <Button variant="outline" size="sm" className="h-8 gap-1.5 px-2.5 text-xs" disabled={connecting}>
            <Wallet className="size-3.5 text-muted-foreground" />
            <span>{connecting ? 'Connecting…' : 'Connect'}</span>
          </Button>
        )}
      </PopoverTrigger>

      <PopoverContent align="end" className="w-72 p-3">
        {address ? (
          <div className="grid gap-3">
            <div className="flex items-center gap-2.5">
              <Avatar name={address} size={32} color="blue" ring />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium">{walletName ?? 'Connected wallet'}</p>
                <p className="font-mono text-xs text-muted-foreground">{shortAddress(address)}</p>
              </div>
            </div>

            <div className="grid gap-1 border-t pt-2">
              <Button variant="ghost" size="sm" className="justify-start text-xs" onClick={copyAddress}>
                {copied ? <Check className="text-depth" /> : <Copy />}
                {copied ? 'Copied address' : 'Copy address'}
              </Button>
              <Button variant="ghost" size="sm" className="justify-start text-xs" asChild>
                <a
                  href={`https://sepolia.uniscan.xyz/address/${address}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  <ExternalLink />
                  View on Uniscan
                </a>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="justify-start text-xs"
                onClick={() => {
                  setOpen(false)
                  onOpenNetwork()
                }}
              >
                <Settings2 />
                Vault &amp; RPC settings
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="justify-start text-xs text-hazard hover:text-hazard"
                onClick={() => {
                  setOpen(false)
                  onDisconnect()
                }}
              >
                <LogOut />
                Disconnect
              </Button>
            </div>
          </div>
        ) : (
          <div className="grid gap-2.5">
            <div>
              <p className="text-sm font-medium">Connect a browser wallet</p>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Switches to Unichain Sepolia testnet. No account or API key needed.
              </p>
            </div>

            {wallets.length === 0 ? (
              <p className="rounded-md bg-muted/60 p-2.5 text-xs text-muted-foreground">
                No injected wallet detected in this browser. Install Rabby, MetaMask, or Rainbow — or keep
                testing in Demo mode.
              </p>
            ) : (
              <ul className="grid gap-1">
                {wallets.map((w) => (
                  <li key={w.id}>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="w-full justify-start gap-2.5"
                      disabled={connecting}
                      onClick={() => {
                        setOpen(false)
                        onConnect(w.provider, w.name)
                      }}
                    >
                      {w.icon ? (
                        <img src={w.icon} alt="" className="size-4 rounded-xs object-contain" />
                      ) : (
                        <Wallet className="size-4 text-muted-foreground" />
                      )}
                      <span>{w.name}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}
