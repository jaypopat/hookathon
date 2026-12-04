import { defineConfig } from '@wagmi/cli'
import { foundry } from '@wagmi/cli/plugins'

export default defineConfig({
  out: process.env.WAGMI_ABI_OUTPUT ?? 'packages/web/src/chain/abi.generated.ts',
  plugins: [
    foundry({
      project: 'packages/contracts',
      include: [
        'DepthHandoffHook.sol/DepthHandoffHook.json',
        'ReferenceVault.sol/ReferenceVault.json',
        'PoolManager.sol/PoolManager.json',
        'CustomRevert.sol/CustomRevert.json',
      ],
    }),
  ],
})
