export interface TestnetReceipt {
  label: string
  network: 'Unichain Sepolia' | 'Reactive Lasna'
  shortId: string
  url: string
}

export const LIVE_TESTNET = {
  chainName: 'Unichain Sepolia',
  rpcUrl: 'https://sepolia.unichain.org',
  hook: '0x109b7028f8cB3c754D429a92cBD5C3ec3C920240',
  poolManager: '0x00b036b58a818b1bc34d502d3fe730db729e62ac',
  vault: '0xEDBD4EF88c1a19010285b39c98c6567c3290084f',
  fromBlock: '69470928',
  explorerTxBase: 'https://sepolia.uniscan.xyz/tx/',
  receipts: [
    {
      label: 'DepthHandoffHook',
      network: 'Unichain Sepolia',
      shortId: '0x109b…0240',
      url: 'https://sepolia.uniscan.xyz/address/0x109b7028f8cB3c754D429a92cBD5C3ec3C920240',
    },
    {
      label: 'Reactive subscriber',
      network: 'Reactive Lasna',
      shortId: '0x727c…aBed',
      url: 'https://lasna.reactscan.net/address/0x727cA785c7d3617A7EDaB534056A7f2Ba948aBed',
    },
    {
      label: 'Callback receiver',
      network: 'Unichain Sepolia',
      shortId: '0x6B8A…1fE8',
      url: 'https://sepolia.uniscan.xyz/address/0x6B8A30e003E0fB9eaD5Be4D3fAa452F0Ae911fE8',
    },
    {
      label: 'Cron-triggered roll (−120..1080)',
      network: 'Unichain Sepolia',
      shortId: '0x3be7…bcb9',
      url: 'https://sepolia.uniscan.xyz/tx/0x3be75e3d5297099b7a32a796a983749403c710ecd5b8ae90d6180afcd7f0bcb9',
    },
    {
      label: 'Exit-triggered handoff (A → B)',
      network: 'Unichain Sepolia',
      shortId: '0xb90e…2ca9',
      url: 'https://sepolia.uniscan.xyz/tx/0xb90e7463a2d66822cfd32da01c42f86c7ec75bc1be06156b67f54c38f79d2ca9',
    },
  ] as readonly TestnetReceipt[],
} as const
