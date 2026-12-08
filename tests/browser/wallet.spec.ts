import { expect, test } from '@playwright/test';
import type { Dialog, Page, Route } from '@playwright/test';
import { Transaction } from 'ethers';

const phrase = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

async function restore(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Restore wallet' }).click();
  await page.getByLabel('Recovery phrase', { exact: true }).fill(phrase);
  await page.getByRole('button', { name: 'Restore wallet' }).click();
  await expect(page.getByRole('heading', { name: 'Your assets' })).toBeVisible();
}

// Return from a mockRpc handler to answer with this JSON-RPC error message.
class NodeError {
  message: string;
  constructor(message: string) { this.message = message; }
}

function mockRpc(route: Route, method: (name: string, params: string[]) => unknown) {
  const request = route.request().postDataJSON();
  const respond = (item: { id: number; method: string; params: string[] }) => {
    const result = method(item.method, item.params);
    if (result instanceof NodeError) return { jsonrpc: '2.0', id: item.id, error: { code: -32000, message: result.message } };
    return result === undefined
      ? { jsonrpc: '2.0', id: item.id, error: { code: -32000, message: 'Unavailable in test' } }
      : { jsonrpc: '2.0', id: item.id, result };
  };
  return route.fulfill({ json: Array.isArray(request) ? request.map(respond) : respond(request) });
}

const rpc = '**/ethereum-sepolia.publicnode.com/**';

// A funded Sepolia account with nothing pending. Methods not listed answer with a JSON-RPC error.
const sepolia: Record<string, unknown> = {
  eth_chainId: '0xaa36a7', eth_getBalance: '0xde0b6b3a7640000',
  eth_call: '0x' + '00'.repeat(32), eth_getTransactionCount: '0x0',
  eth_estimateGas: '0x5208', eth_gasPrice: '0x3b9aca00',
  eth_getBlockByNumber: {
    hash: '0x' + '01'.repeat(32), parentHash: '0x' + '00'.repeat(32), number: '0x1', timestamp: '0x1',
    nonce: '0x0000000000000000', difficulty: '0x0', gasLimit: '0x1c9c380', gasUsed: '0x0',
    miner: '0x' + '00'.repeat(20), extraData: '0x', transactions: [], baseFeePerGas: '0x3b9aca00',
  }, eth_getTransactionByHash: null,
  eth_getTransactionReceipt: null, eth_blockNumber: '0x1',
};

async function sendEth(page: Page) {
  await page.getByRole('navigation').getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByLabel('Recipient address').fill('0x0000000000000000000000000000000000000001');
  await page.getByLabel('Amount (ETH)').fill('0.1');
  await page.getByRole('button', { name: 'Review transfer' }).click();
  await page.getByRole('button', { name: 'Confirm and send' }).click();
}

// Reloads through the browser's "Leave site?" warning, failing if the warning doesn't appear.
async function reloadPastWarning(page: Page) {
  const dialog = page.waitForEvent('dialog');
  const reload = page.reload();
  const warning = await dialog;
  expect(warning.type()).toBe('beforeunload');
  await warning.accept();
  await reload;
}

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('https://**/*', route => route.abort());
});

test('original landing sequences the reveals and pairs matching actions', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Welcome to G33K' })).toHaveCount(1);
  await expect(page.locator('.welcome-title .reveal-character').first()).toHaveCSS('animation-delay', '0.5s');
  await expect(page.locator('.welcome-subtitle .reveal-character').first()).toHaveCSS('animation-delay', '1.5s');
  const actions = page.locator('.welcome-actions');
  await expect(actions).toHaveCSS('animation-delay', '2.5s');
  await expect(actions).toHaveCSS('opacity', '1');
  const generate = page.getByRole('button', { name: 'Generate Seed Phrase' });
  const restore = page.getByRole('button', { name: 'Restore wallet' });
  const desktopGenerate = (await generate.boundingBox())!;
  const desktopRestore = (await restore.boundingBox())!;
  expect(desktopGenerate.y).toBe(desktopRestore.y);
  expect(desktopGenerate.width).toBe(desktopRestore.width);
  expect(desktopGenerate.height).toBe(desktopRestore.height);
  await expect(generate).toHaveCSS('background-color', 'rgb(252, 252, 252)');
  await expect(restore).toHaveCSS('background-color', 'rgb(252, 252, 252)');
  await expect(page.getByRole('contentinfo')).toContainText('HD Wallet Generator');

  await page.setViewportSize({ width: 375, height: 667 });
  expect((await generate.boundingBox())!.y).toBeLessThan((await restore.boundingBox())!.y);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(375);
  await generate.click();
  expect(await page.locator('.phrase-panel').evaluate(element => getComputedStyle(element, '::before').animationName)).toBe('border-trail');
  await page.getByRole('button', { name: 'Reveal phrase' }).click();
  const actualWord = await page.locator('.phrase-word .sr-only').first().textContent();
  await expect(page.locator('.phrase-scramble').first()).toHaveText(actualWord!);
});

test('mobile recovery fits, supports reduced motion, and stays session only', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/');
  await expect(page.locator('.welcome-actions')).toHaveCSS('animation-name', 'none');
  await page.getByRole('button', { name: 'Generate Seed Phrase' }).click();
  await expect(page.locator('.phrase-grid')).toHaveCount(0);
  await page.getByRole('button', { name: 'Reveal phrase' }).click();
  await expect(page.locator('.phrase-grid li')).toHaveCount(12);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await expect(page.locator('.phrase-static').first()).toBeVisible();
  await expect(page.locator('.phrase-scramble').first()).toBeHidden();
  const words = await page.locator('.phrase-word .sr-only').allTextContents();
  await page.getByRole('button', { name: 'Verify backup' }).click();
  await expect(page.getByLabel(/^Word \d+$/)).toHaveCount(3);
  for (const field of await page.getByLabel(/^Word \d+$/).all()) {
    const position = Number((await field.evaluate(input => input.parentElement!.textContent)).replace('Word ', ''));
    await field.fill(words[position - 1]);
  }
  await page.getByRole('button', { name: 'Open wallet' }).click();
  await expect(page.getByRole('heading', { name: 'Your assets' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await reloadPastWarning(page);
  await expect(page.getByRole('button', { name: 'Generate Seed Phrase' })).toBeVisible();
});

test('mobile and desktop balances use explicit network, and clipboard rejection is reported', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.route(rpc, route => mockRpc(route, name => ({ eth_chainId: '0xaa36a7', eth_getBalance: '0xde0b6b3a7640000', eth_call: '0x' + '00'.repeat(32) }[name])));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('denied')) } });
  });
  await restore(page);
  await expect(page.getByText('1 ETH', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Receive', exact: true }).last().click();
  await expect(page.getByRole('img', { name: /receive address/ })).toBeVisible();
  await page.getByRole('button', { name: 'Copy address' }).click();
  await expect(page.getByRole('status')).toContainText('Clipboard access failed');
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole('navigation', { name: 'Wallet navigation' })).toBeVisible();
  await reloadPastWarning(page);
  await expect(page.getByRole('button', { name: 'Generate Seed Phrase' })).toBeVisible();
});

test('wrong network blocks an Ethereum transfer review', async ({ page }) => {
  await page.route(rpc, route => mockRpc(route, method => method === 'eth_chainId' ? '0x1' : undefined));
  await restore(page);
  await page.getByRole('button', { name: 'Send', exact: true }).last().click();
  await page.getByLabel('Recipient address').fill('0x0000000000000000000000000000000000000001');
  await page.getByLabel('Amount (ETH)').fill('0.1');
  await page.getByRole('button', { name: 'Review transfer' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Confirm and send' })).toHaveCount(0);
});

test('hiding an account keeps the other signer and an unacknowledged broadcast keeps its ID', async ({ page }) => {
  const signed: Transaction[] = [];
  await page.route(rpc, route => mockRpc(route, (method, params) => {
    if (method === 'eth_sendRawTransaction') { signed.push(Transaction.from(params[0])); return undefined; }
    return sepolia[method];
  }));
  await restore(page);
  await page.getByRole('button', { name: 'Wallet settings' }).click();
  await page.getByRole('button', { name: 'Add or restore account' }).click();
  await expect(page.getByLabel('Account')).toHaveValue('1');
  await page.getByLabel('Account').selectOption('0');
  await page.getByRole('button', { name: 'Hide selected account' }).click();
  await expect(page.getByLabel('Account')).toHaveValue('1');
  await page.getByRole('navigation').getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByLabel('Recipient address').fill('0x0000000000000000000000000000000000000001');
  await page.getByLabel('Amount (ETH)').fill('0.1');
  await page.getByRole('button', { name: 'Review transfer' }).click();
  await expect(page.getByRole('heading', { name: 'Review transfer' })).toBeVisible();
  const from = await page.locator('.review-grid dd code').first().textContent();
  await page.getByRole('button', { name: 'Confirm and send' }).click();
  await expect(page.getByText('Awaiting status', { exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Broadcast wasn’t acknowledged');
  expect(signed).toHaveLength(1);
  expect(signed[0].from).toBe(from);
  await expect(page.getByRole('link', { name: 'Explorer' })).toHaveAttribute('href', new RegExp(signed[0].hash!));
  await page.getByRole('button', { name: 'Retry same transaction' }).click();
  await expect.poll(() => signed.length).toBe(2);
  expect(signed[0].hash).toBe(signed[1].hash);
});

test('a rejected broadcast fails with the node reason and does not block the next transfer', async ({ page }) => {
  let sends = 0;
  await page.route(rpc, route => mockRpc(route, method => {
    if (method !== 'eth_sendRawTransaction') return sepolia[method];
    sends++;
    return new NodeError('insufficient funds for gas * price + value');
  }));
  await restore(page);
  await sendEth(page);
  await expect(page.getByText('Failed', { exact: true })).toBeVisible();
  await expect(page.getByText('Rejected: insufficient funds for gas * price + value')).toBeVisible();
  await expect(page.getByRole('status')).toContainText('The network rejected this transfer');
  await expect(page.getByRole('button', { name: 'Retry same transaction' })).toHaveCount(0);
  expect(sends).toBe(1);

  await page.getByRole('navigation').getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Check the previous transfer in Activity')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Review transfer' })).toBeEnabled();
});

test('a failed status lookup keeps a pending transfer pending', async ({ page }) => {
  let lookups = 0;
  await page.route(rpc, route => mockRpc(route, (method, params) => {
    if (method === 'eth_sendRawTransaction') return Transaction.from(params[0]).hash;
    if (method === 'eth_getTransactionReceipt') { lookups++; return undefined; }
    return sepolia[method];
  }));
  await restore(page);
  await sendEth(page);
  await expect(page.getByText('Pending', { exact: true })).toBeVisible();
  // Checks never overlap, so a second lookup proves the first one finished, including its error handling.
  const check = page.getByRole('button', { name: 'Check status' });
  await expect.poll(async () => { await check.click(); return lookups; }).toBeGreaterThan(1);
  await expect(page.getByText('Pending', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry same transaction' })).toHaveCount(0);
});

test('the backup check asks for a different set of words each time', async ({ page }) => {
  await page.goto('/');
  const asked = new Set<string>();
  for (let attempt = 0; attempt < 6 && asked.size < 2; attempt++) {
    await page.getByRole('button', { name: 'Generate Seed Phrase' }).click();
    await page.getByRole('button', { name: 'Reveal phrase' }).click();
    await page.getByRole('button', { name: 'Verify backup' }).click();
    const labels = await page.locator('.verify-grid label').allTextContents();
    expect(new Set(labels).size).toBe(3);
    asked.add(labels.join());
    await page.getByRole('button', { name: 'Back', exact: true }).click();
    await page.getByRole('button', { name: 'Discard wallet' }).click();
  }
  expect(asked.size).toBeGreaterThan(1);
});

test('switching assets keeps the recipient and clears the amount and review', async ({ page }) => {
  await page.route(rpc, route => mockRpc(route, method => sepolia[method]));
  await restore(page);
  await page.getByRole('navigation').getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByLabel('Recipient address').fill('0x0000000000000000000000000000000000000001');
  await page.getByLabel('Amount (ETH)').fill('0.1');
  await page.getByRole('button', { name: 'Review transfer' }).click();
  await expect(page.getByRole('heading', { name: 'Review transfer' })).toBeVisible();
  await page.getByLabel('Asset').selectOption({ label: 'USDC' });
  await expect(page.getByRole('heading', { name: 'Review transfer' })).toHaveCount(0);
  await expect(page.getByLabel('Recipient address')).toHaveValue('0x0000000000000000000000000000000000000001');
  await expect(page.getByLabel('Amount (USDC)')).toHaveValue('');
});

test('leaving warns only while a new phrase or an open session would be lost', async ({ page }) => {
  const warnings: string[] = [];
  const stay = (dialog: Dialog) => { warnings.push(dialog.type()); void dialog.dismiss(); };
  page.on('dialog', stay);

  // Nothing to lose on the restore screen.
  await page.goto('/');
  await page.getByRole('button', { name: 'Restore wallet' }).click();
  await page.reload();
  expect(warnings).toEqual([]);

  // An unverified new phrase: choosing to stay keeps it on screen.
  await page.getByRole('button', { name: 'Generate Seed Phrase' }).click();
  await page.getByRole('button', { name: 'Reveal phrase' }).click();
  const first = await page.locator('.phrase-word .sr-only').first().textContent();
  await page.evaluate(() => location.reload());
  expect(warnings).toEqual(['beforeunload']);
  await expect(page.locator('.phrase-word .sr-only').first()).toHaveText(first!);
  page.off('dialog', stay);
  await reloadPastWarning(page);
  await expect(page.getByRole('button', { name: 'Generate Seed Phrase' })).toBeVisible();

  // An open session warns until it is ended.
  page.on('dialog', stay);
  await restore(page);
  await page.getByRole('button', { name: 'Wallet settings' }).click();
  await page.getByRole('button', { name: 'End session' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'End session' }).click();
  await expect(page.getByRole('button', { name: 'Generate Seed Phrase' })).toBeVisible();
  await page.reload();
  expect(warnings).toEqual(['beforeunload']);
});

test('Escape closes a keyboard-accessible confirmation and returns focus', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Generate Seed Phrase' }).click();
  const back = page.getByRole('button', { name: 'Back', exact: true });
  await back.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Discard this wallet?' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(back).toBeFocused();
});

test('Solana and Bitcoin load their adapters in the browser', async ({ page }) => {
  await page.route('https://api.devnet.solana.com/**', route => mockRpc(route, method => {
    if (method === 'getBalance') return { context: { slot: 1 }, value: 1000000000 };
    if (method === 'getTokenAccountsByOwner') return { context: { slot: 1 }, value: [] };
  }));
  await page.route('https://mempool.emzy.de/testnet4/api/**', route => {
    if (route.request().url().endsWith('/block-height/0')) {
      return route.fulfill({ body: '00000000da84f2bafbbc53dee25a72ae507ff4914b867c565be350b0da8bf043' });
    }
    const stats = { tx_count: 0, funded_txo_sum: 0, spent_txo_sum: 0 };
    return route.fulfill({ json: { chain_stats: stats, mempool_stats: stats } });
  });
  await restore(page);
  await page.getByLabel('Network').selectOption('solana');
  await expect(page.getByText('1 SOL', { exact: true })).toBeVisible();
  await expect(page.getByText('0 USDC', { exact: true })).toBeVisible();
  await page.getByLabel('Network').selectOption('bitcoin');
  await expect(page.getByText('0 BTC', { exact: true })).toBeVisible({ timeout: 12000 });
  await page.getByRole('button', { name: 'Receive', exact: true }).last().click();
  await expect(page.locator('.address-box')).toHaveText(/^tb1q/);
});

test('USDC balances are separate per chain and a token send requires native gas', async ({ page }) => {
  const selectedNetworks = [
    ['ethereum', 'ethereum-sepolia.publicnode.com', '0xaa36a7'],
    ['base', 'sepolia.base.org', '0x14a34'],
    ['arbitrum', 'sepolia-rollup.arbitrum.io', '0x66eee'],
    ['polygon', 'polygon-amoy-bor-rpc.publicnode.com', '0x13882'],
  ];
  const word = (value: string) => '0x' + value.padStart(64, '0');
  const block = {
    hash: '0x' + '01'.repeat(32), parentHash: '0x' + '00'.repeat(32), number: '0x1', timestamp: '0x1',
    nonce: '0x0000000000000000', difficulty: '0x0', gasLimit: '0x1c9c380', gasUsed: '0x0',
    miner: '0x' + '00'.repeat(20), extraData: '0x', transactions: [], baseFeePerGas: '0x3b9aca00',
  };
  for (const [id, host, chainId] of selectedNetworks) {
    await page.route(`**/${host}/**`, route => mockRpc(route, (method, params) => {
      if (method === 'eth_chainId') return chainId;
      if (method === 'eth_call') {
        const data = (params[0] as unknown as { data: string }).data;
        return data.startsWith('0xa9059cbb') ? word('1') : word(id === 'ethereum' ? '0f4240' : '1e8480');
      }
      return { eth_getBalance: '0x0', eth_getTransactionCount: '0x0', eth_estimateGas: '0xc350', eth_gasPrice: '0x3b9aca00', eth_getBlockByNumber: block }[method];
    }));
  }
  await restore(page);
  await expect(page.getByText('1 USDC', { exact: true })).toBeVisible();
  for (const [id] of selectedNetworks.slice(1)) {
    await page.getByLabel('Network').selectOption(id);
    await expect(page.getByText('2 USDC', { exact: true })).toBeVisible();
  }
  await page.getByLabel('Network').selectOption('ethereum');
  await page.getByRole('button', { name: 'Send USDC' }).click();
  await page.getByLabel('Recipient address').fill('0x0000000000000000000000000000000000000001');
  await page.getByLabel('Amount (USDC)').fill('0.1');
  await page.getByRole('button', { name: 'Review transfer' }).click();
  await expect(page.getByRole('alert')).toContainText('Insufficient ETH');
});
