# G33K

G33K is a browser-based testnet wallet. Create or restore a wallet, select a network, and review test transfers before signing them in your browser.

| Network | Native asset | Test USDC |
| --- | --- | --- |
| Ethereum Sepolia | ETH | Yes |
| Base Sepolia | ETH | Yes |
| Arbitrum Sepolia | ETH | Yes |
| Polygon Amoy | POL | Yes |
| Solana Devnet | SOL | Yes |
| Bitcoin Testnet4 | BTC | — |

The wallet keeps the recovery phrase, signing keys, and activity in memory for the current session. Reloading or ending the session clears them. Write down your phrase and copy any transaction IDs you want to keep. To restore old G33K Solana addresses, select **Restore legacy G33K Solana addresses** when restoring. For an additional account, enter its derivation index in **Wallet settings**.

Testnet assets have no monetary value. Public RPC and explorer services can rate-limit or stop responding. If a broadcast is unacknowledged, use **Activity** to check the transaction ID or retry the same signed transaction.

## Run locally

Use Node.js 22.13+ in the 22.x series, Node.js 24.x, or Node.js 26 or newer.

```sh
npm ci
npm run dev
```

## Verify

```sh
npm run lint
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

The automated tests use public seed fixtures and mocked chain responses. They never broadcast to a public network. The browser tests run against the built app.
