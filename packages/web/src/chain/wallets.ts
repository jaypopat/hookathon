import { useEffect, useState } from 'react'
import type { EIP1193Provider } from 'viem'

export interface DiscoveredWallet {
  id: string
  name: string
  icon?: string
  provider: EIP1193Provider
}

interface Eip6963ProviderDetail {
  info: { uuid: string; name: string; icon: string; rdns: string }
  provider: EIP1193Provider
}

/** Discovers installed browser wallets via EIP-6963, falling back to `window.ethereum`. Zero API keys. */
export function useBrowserWallets(): readonly DiscoveredWallet[] {
  const [wallets, setWallets] = useState<DiscoveredWallet[]>([])

  useEffect(() => {
    const found = new Map<string, DiscoveredWallet>()
    const publish = () => {
      if (found.size > 0) {
        setWallets([...found.values()])
      } else if (window.ethereum) {
        setWallets([{ id: 'injected', name: 'Browser wallet', provider: window.ethereum }])
      } else {
        setWallets([])
      }
    }

    const onAnnounce = (event: Event) => {
      const detail = (event as CustomEvent<Eip6963ProviderDetail>).detail
      if (!detail?.provider || !detail?.info?.uuid) return
      found.set(detail.info.rdns || detail.info.uuid, {
        id: detail.info.uuid,
        name: detail.info.name,
        icon: detail.info.icon,
        provider: detail.provider,
      })
      publish()
    }

    window.addEventListener('eip6963:announceProvider', onAnnounce)
    window.dispatchEvent(new Event('eip6963:requestProvider'))
    publish()
    return () => window.removeEventListener('eip6963:announceProvider', onAnnounce)
  }, [])

  return wallets
}
