import { useEffect, useRef, useState } from 'react';
import {
  Activity, ArrowDownLeft, ArrowLeft, ArrowUpRight, ChevronRight, Copy, ExternalLink,
  LayoutGrid, LogOut, RefreshCw, Settings, ShieldCheck,
} from 'lucide-react';
import { ConfirmDialog } from './ConfirmDialog';
import { RecoveryWords } from './RevealText';
import { copy } from './clipboard';
import { settle } from '../wallet/broadcast';
import type { Settlement } from '../wallet/broadcast';
import { assetsFor, loadAdapter, networks } from '../wallet/networks';
import { formatAmount, makeAccount, message, parseAmount } from '../wallet/model';
import type { Account, Asset, Balance, ChainStatus, Network, NetworkId, Review, SolanaMode } from '../wallet/model';

interface Session {
  phrase: string;
  seed: Uint8Array;
  mode: SolanaMode;
}

interface Receipt {
  id: string;
  hash: string;
  network: Network;
  summary: string;
  status: ChainStatus;
  expiresAtBlock?: number;
  reason?: string;
}

const statusOf = (item: Pick<Receipt, 'network' | 'hash' | 'expiresAtBlock'>) => () =>
  loadAdapter(item.network.family).then(adapter => adapter.status(item.network, item.hash, item.expiresAtBlock));

const outcomeNotice: Record<ChainStatus, string> = {
  pending: 'Transfer submitted.',
  confirmed: 'Transfer confirmed.',
  failed: 'The network rejected this transfer. See Activity for the reason.',
  unknown: 'Broadcast wasn’t acknowledged. Check this transaction ID before sending again.',
};

type Screen = 'assets' | 'send' | 'receive' | 'activity' | 'settings';

const labels: Record<ChainStatus, string> = {
  pending: 'Pending', confirmed: 'Confirmed', failed: 'Failed', unknown: 'Awaiting status',
};

const routes = [
  { id: 'assets', label: 'Assets', icon: LayoutGrid },
  { id: 'send', label: 'Send', icon: ArrowUpRight },
  { id: 'receive', label: 'Receive', icon: ArrowDownLeft },
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'settings', label: 'Wallet settings', icon: Settings },
] as const;

const short = (value: string) => `${value.slice(0, 9)}…${value.slice(-6)}`;

function BalanceValue({ network, account, asset, seed, revision }: {
  network: Network; account: Account; asset: Asset; seed: Uint8Array; revision: number;
}) {
  const [result, setResult] = useState<Balance | 'error' | null>(null);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    void loadAdapter(network.family).then(adapter => adapter.balance(network, account, asset, seed)).then(
      balance => { if (active) setResult(balance); },
      () => { if (active) setResult('error'); },
    );
    return () => { active = false; };
  }, [network, account, asset, seed, revision, retry]);

  if (result === 'error') return <button className="text-button" onClick={() => { setResult(null); setRetry(retry + 1); }}>Balance unavailable · retry</button>;
  if (result === null) return <span className="muted">Loading…</span>;
  return <span className="balance-value">
    <strong>{formatAmount(result.available, asset.decimals)} {asset.symbol}</strong>
    {result.pending !== undefined && result.pending !== 0n && <small>{formatAmount(result.pending, asset.decimals)} {asset.symbol} pending</small>}
  </span>;
}

function Receive({ network, account, asset, seed, notify }: {
  network: Network; account: Account; asset: Asset; seed: Uint8Array; notify: (text: string) => void;
}) {
  const [data, setData] = useState<{ address: string; qr?: string }>();
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let active = true;
    void loadAdapter(network.family).then(adapter => adapter.receive(network, account, seed)).then(async address => {
      if (!active) return;
      setData({ address });
      try {
        const { toDataURL } = await import('qrcode');
        const qr = await toDataURL(network.family === 'bitcoin' ? `bitcoin:${address}` : address, { width: 220, margin: 3 });
        if (active) setData({ address, qr });
      } catch {
        if (active) setData({ address });
      }
    }, () => { if (active) setError(true); });
    return () => { active = false; };
  }, [network, account, seed, retry]);

  return <div className="panel receive-panel">
    <span className="network-tag"><span /> {asset.symbol} on {network.name}</span>
    {error ? <><p role="alert">Couldn’t load a receive address.</p><button className="button secondary" onClick={() => {
      setError(false); setRetry(retry + 1);
    }}>Try again</button></> : !data ? <p role="status">Preparing your receive address…</p> : <>
      {data.qr && <img className="qr" alt={`QR code for the ${network.name} receive address`} src={data.qr} width="220" height="220" />}
      <code className="address-box">{data.address}</code>
      <button className="button primary" onClick={() => void copy(data.address, notify)}><Copy size={17} /> Copy address</button>
      <p className="muted">Use {network.name} when sending {asset.symbol} to this address.</p>
    </>}
  </div>;
}

function Send({ network, account, asset, seed, busy, submit, hasUncertainTransfer }: {
  network: Network; account: Account; asset: Asset; seed: Uint8Array; busy: boolean;
  submit: (review: Review) => Promise<void>; hasUncertainTransfer: boolean;
}) {
  const [recipient, setRecipient] = useState('');
  const [amount, setAmount] = useState('');
  const [review, setReview] = useState<Review>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [formAsset, setFormAsset] = useState(asset.id);
  const inFlight = useRef(false);

  // Switching assets keeps the recipient but clears the amount, whose units changed, and any open review.
  if (formAsset !== asset.id) {
    setFormAsset(asset.id);
    setAmount('');
    setReview(undefined);
    setError('');
  }
  // A review that finishes after the asset changed belongs to the old asset, so it isn't shown.
  const current = review?.transfer.asset.id === asset.id ? review : undefined;

  async function prepare() {
    if (inFlight.current || hasUncertainTransfer) return;
    inFlight.current = true;
    setPending(true);
    setError('');
    try {
      const transfer = { network, account, asset, recipient, amount: parseAmount(amount, asset.decimals) };
      setReview(await (await loadAdapter(network.family)).prepare(transfer, seed));
    } catch (cause) {
      setError(message(cause));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  if (current) {
    const fee = `${formatAmount(current.fee, network.decimals)} ${network.symbol}`;
    return <div className="panel send-panel">
      <button className="button quiet" disabled={busy} onClick={() => { setReview(undefined); setError(''); }}><ArrowLeft size={17} /> Edit transfer</button>
      <h2>Review transfer</h2>
      <dl className="review-grid">
        <dt>Network</dt><dd>{network.name}</dd>
        <dt>From</dt><dd><code>{account.address}</code></dd>
        <dt>To</dt><dd><code>{current.recipient}</code></dd>
        <dt>Amount</dt><dd>{formatAmount(current.transfer.amount, asset.decimals)} {asset.symbol}</dd>
        <dt>{current.feeLabel}</dt><dd>{fee}</dd>
        {current.change !== undefined && <><dt>Change back to wallet</dt><dd>{formatAmount(current.change, network.decimals)} {network.symbol}</dd></>}
        <dt>Total debit</dt><dd>{asset.token ? `${formatAmount(current.transfer.amount, asset.decimals)} ${asset.symbol} + ${fee}`
          : `${formatAmount(current.transfer.amount + current.fee, network.decimals)} ${network.symbol}`}</dd>
      </dl>
      {current.detail && <p className="muted">{current.detail}</p>}
      <button className="button primary" disabled={busy || hasUncertainTransfer} onClick={async () => {
        setError('');
        try { await submit(current); } catch (cause) { setError(message(cause)); }
      }}>{busy ? 'Signing and submitting…' : 'Confirm and send'} <ArrowUpRight size={17} /></button>
      {error && <p className="error" role="alert">{error}</p>}
    </div>;
  }

  return <form className="panel send-panel" onSubmit={event => { event.preventDefault(); void prepare(); }}>
    <span className="network-tag"><span /> {asset.symbol} on {network.name}</span>
    {hasUncertainTransfer && <p className="error">Check the previous transfer in Activity before sending again from this account.</p>}
    <label>Recipient address<input required autoComplete="off" spellCheck={false} disabled={pending} value={recipient}
      onChange={event => setRecipient(event.target.value)} placeholder="Paste an address" /></label>
    <label>Amount ({asset.symbol})<input required inputMode="decimal" disabled={pending} value={amount}
      onChange={event => setAmount(event.target.value)} placeholder="0.00" /></label>
    <button className="button primary" disabled={pending || hasUncertainTransfer}>{pending ? 'Estimating fees…' : 'Review transfer'} <ChevronRight size={17} /></button>
    {error && <p className="error" role="alert">{error}</p>}
  </form>;
}

function ReceiptStatus({ item, update }: { item: Receipt; update: (status: ChainStatus) => void }) {
  const updateRef = useRef(update);
  useEffect(() => { updateRef.current = update; }, [update]);
  useEffect(() => {
    if (item.status === 'confirmed' || item.status === 'failed') return;
    let active = true;
    let running = false;
    async function check() {
      if (running) return;
      running = true;
      try {
        const adapter = await loadAdapter(item.network.family);
        const result = await adapter.status(item.network, item.hash, item.expiresAtBlock);
        if (active) updateRef.current(result);
      } catch {
        // A failed lookup says nothing about the transfer, so keep the last known status.
      } finally {
        running = false;
      }
    }
    const timer = window.setInterval(() => { void check(); }, 10000);
    const listener = () => { void check(); };
    window.addEventListener(`receipt:${item.id}`, listener);
    return () => { active = false; clearInterval(timer); window.removeEventListener(`receipt:${item.id}`, listener); };
  }, [item.id, item.hash, item.network, item.expiresAtBlock, item.status]);
  return null;
}

export function WalletScreen({ session, endSession }: { session: Session; endSession: () => void }) {
  const [screen, setScreen] = useState<Screen>('assets');
  const [networkId, setNetworkId] = useState<NetworkId>('ethereum');
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [hidden, setHidden] = useState<string[]>([]);
  const [selected, setSelected] = useState<Record<string, number>>({});
  const [assetId, setAssetId] = useState('');
  const [activity, setActivity] = useState<Receipt[]>([]);
  const [revision, setRevision] = useState(0);
  const [preparingAccount, setPreparingAccount] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, notify] = useState('');
  const [accountState, setAccountState] = useState<{ family: string; message: string }>();
  const [manualIndex, setManualIndex] = useState('');
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [showPhrase, setShowPhrase] = useState(false);
  const [solanaMode, setSolanaMode] = useState(session.mode);
  const making = useRef(false);
  const sending = useRef(false);
  const rebroadcasts = useRef(new Map<string, () => Promise<void>>());

  const network = networks.find(option => option.id === networkId)!;
  const mode = network.family === 'solana' ? solanaMode : 'standard';
  const familyKey = `${network.family}:${mode}`;
  const familyAccounts = accounts.filter(item => item.family === network.family && item.mode === mode);
  const accountIndex = selected[familyKey] ?? 0;
  const visibleAccounts = familyAccounts.filter(item => !hidden.includes(item.id));
  const account = visibleAccounts.find(item => item.index === accountIndex);
  const assets = assetsFor(network);
  const asset = assets.find(item => item.id === assetId) ?? assets[0];

  useEffect(() => {
    if (account) return;
    let active = true;
    void loadAdapter(network.family).then(adapter => {
      const item = makeAccount(network.family, accountIndex, adapter.address(session.seed, accountIndex, mode), mode);
      if (active) setAccounts(current => current.some(existing => existing.id === item.id) ? current : [...current, item]);
    }).catch(cause => { if (active) setAccountState({ family: familyKey, message: message(cause) }); });
    return () => { active = false; };
  }, [account, accountIndex, network, mode, session.seed, familyKey]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => notify(''), 4200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  function navigate(next: Screen) {
    if (sending.current) return;
    setScreen(next);
    setShowPhrase(false);
  }

  async function addAccount() {
    if (making.current) return;
    making.current = true;
    setPreparingAccount(true);
    const text = manualIndex.trim();
    try {
      const index = text ? Number(text) : Math.max(-1, ...familyAccounts.map(item => item.index)) + 1;
      if ((text && !/^\d+$/.test(text)) || !Number.isInteger(index) || index < 0 || index >= 0x80000000) {
        throw new Error('Enter an account index between 0 and 2147483647.');
      }
      const adapter = await loadAdapter(network.family);
      const item = makeAccount(network.family, index, adapter.address(session.seed, index, mode), mode);
      setAccounts(current => current.some(existing => existing.id === item.id) ? current : [...current, item]);
      setHidden(current => current.filter(id => id !== item.id));
      setSelected(current => ({ ...current, [familyKey]: index }));
      setManualIndex('');
      setAccountState(undefined);
    } catch (cause) {
      setAccountState({ family: familyKey, message: message(cause) });
    } finally {
      making.current = false;
      setPreparingAccount(false);
    }
  }

  function record(id: string, outcome: Settlement) {
    if (outcome.status === 'unknown') return;
    if (outcome.status === 'confirmed' || outcome.status === 'failed') rebroadcasts.current.delete(id);
    setActivity(current => current.map(entry => entry.id === id && entry.status === 'unknown'
      ? { ...entry, status: outcome.status, reason: outcome.reason } : entry));
  }

  async function submit(review: Review) {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const signed = await review.sign(session.seed);
      const { transfer } = review;
      const id = `${transfer.network.id}:${transfer.account.id}:${signed.hash}`;
      const item: Receipt = { id, hash: signed.hash, network: transfer.network, status: 'unknown',
        expiresAtBlock: signed.expiresAtBlock,
        summary: `${formatAmount(transfer.amount, transfer.asset.decimals)} ${transfer.asset.symbol} to ${short(review.recipient)}` };
      rebroadcasts.current.set(id, signed.broadcast);
      setActivity(current => [item, ...current]);
      setScreen('activity');
      const outcome = await settle(signed.broadcast, statusOf(item));
      record(id, outcome);
      notify(outcomeNotice[outcome.status]);
      setRevision(current => current + 1);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  async function rebroadcast(item: Receipt) {
    const broadcast = rebroadcasts.current.get(item.id);
    if (!broadcast || sending.current) return;
    sending.current = true;
    setBusy(true);
    try {
      const outcome = await settle(broadcast, statusOf(item));
      record(item.id, outcome);
      notify(outcome.status === 'pending' ? 'Resubmitted the same transaction.'
        : outcome.status === 'unknown' ? 'Broadcast still unacknowledged. Check the existing transaction ID.'
          : outcomeNotice[outcome.status]);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  const key = `${network.id}:${account?.id}:${asset.id}`;
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">G33K</div>
        <nav aria-label="Wallet navigation">{routes.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-current={screen === id ? 'page' : undefined} disabled={busy} onClick={() => navigate(id)}>
            <Icon size={19} /><span>{label}</span>
          </button>
        ))}</nav>
        <div className="sidebar-footer"><span className="testnet-label"><span /> Testnet only</span><small>Session wallet</small></div>
      </aside>
      <main className="wallet-main">
        <header className="wallet-header">
          <div className="mobile-brand brand">G33K</div>
          <div className="header-selects">
            <label><span className="sr-only">Network</span><select disabled={busy} value={networkId} onChange={event => {
              setNetworkId(event.target.value as NetworkId); setAssetId(''); setManualIndex('');
            }}>{networks.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}</select></label>
            <label><span className="sr-only">Account</span><select disabled={busy || !account} value={accountIndex} onChange={event =>
              setSelected({ ...selected, [familyKey]: Number(event.target.value) })}>
              {visibleAccounts.map(item => <option key={item.id} value={item.index}>Account {item.index + 1}</option>)}
            </select></label>
          </div>
          <span className="testnet-label mobile-testnet"><span /> Testnet only</span>
        </header>
        <div className="workspace">
          {notice && <div className="toast" role="status">{notice}</div>}
          <div className="page-heading" key={screen}>
            <h1>{screen === 'assets' ? 'Your assets' : routes.find(route => route.id === screen)?.label}</h1>
            <p className="muted">{{
              assets: 'View balances and move test assets on your selected network.',
              send: 'Review the details before you send test funds.',
              receive: 'Share your address for this network.',
              activity: 'Transfers made during this session.',
              settings: 'Manage accounts and recovery for this session.',
            }[screen]}</p>
          </div>
          {accountState?.family === familyKey && <p className="error" role="alert">{accountState.message}</p>}
          {!account && screen !== 'activity' && accountState?.family !== familyKey && <p role="status">Preparing account…</p>}
          {screen === 'assets' && account && <>
            <section className="panel overview" aria-label="Selected account">
              <span className="network-tag"><span /> {network.name}</span>
              <h2>Account {account.index + 1}</h2>
              <button className="address-link" title={account.address} onClick={() => network.family === 'bitcoin' ? navigate('receive') : void copy(account.address, notify)}>
                <code>{network.family === 'bitcoin' ? 'View receive address' : short(account.address)}</code>
                {network.family === 'bitcoin' ? <ChevronRight size={15} /> : <Copy size={15} />}
              </button>
              <div className="overview-actions">
                <button className="button primary" onClick={() => navigate('send')}><ArrowUpRight size={19} /> Send</button>
                <button className="button secondary" onClick={() => navigate('receive')}><ArrowDownLeft size={19} /> Receive</button>
              </div>
            </section>
            <section className="asset-section">
              <div className="section-heading"><h2>Balances</h2><button className="button quiet" onClick={() => setRevision(revision + 1)}><RefreshCw size={16} /> Refresh</button></div>
              <div className="panel assets-list">{assets.map(item => (
                <div className="asset-row" key={item.id}>
                  <span className="asset-icon">{item.symbol === 'BTC' ? '₿' : item.symbol.slice(0, 1)}</span>
                  <div className="asset-name"><strong>{item.symbol}</strong><small>{network.name}</small></div>
                  <BalanceValue key={`${account.id}:${item.id}:${revision}`} network={network} account={account} asset={item} seed={session.seed} revision={revision} />
                  <button className="button quiet asset-send" aria-label={`Send ${item.symbol}`} onClick={() => { setAssetId(item.id); navigate('send'); }}><ArrowUpRight size={18} /></button>
                </div>
              ))}</div>
            </section>
            {network.faucet && <a className="faucet" href={network.faucet} target="_blank" rel="noreferrer">Get test funds <ExternalLink size={15} /></a>}
          </>}
          {account && (screen === 'send' || screen === 'receive') && <>
            <label className="asset-picker">Asset<select disabled={busy} value={asset.id} onChange={event => setAssetId(event.target.value)}>
              {assets.map(item => <option key={item.id} value={item.id}>{item.symbol}</option>)}
            </select></label>
            {screen === 'send' ? <Send key={`${network.id}:${account.id}`} network={network} account={account} asset={asset} seed={session.seed} busy={busy} submit={submit}
              hasUncertainTransfer={activity.some(item => item.id.startsWith(`${network.id}:${account.id}:`) && item.status === 'unknown')} />
              : <Receive key={key} network={network} account={account} asset={asset} seed={session.seed} notify={notify} />}
          </>}
          {screen === 'activity' && <div className="panel activity-panel">
            {!activity.length && <p className="muted">No transfers this session. Your submitted transfers will appear here.</p>}
            {activity.map(item => <article className="receipt" key={item.id}>
              <div><strong>{item.summary}</strong><small>{item.network.name}</small>
                {item.reason && <small className="receipt-reason">Rejected: {item.reason}</small>}</div>
              <span className={`status ${item.status}`} aria-live="polite">{labels[item.status]}</span>
              <div className="receipt-links">
                <a href={item.network.explorer(item.hash)} target="_blank" rel="noreferrer">Explorer <ExternalLink size={14} /></a>
                <button className="text-button" onClick={() => void copy(item.hash, notify)}>Copy ID</button>
                {(item.status === 'pending' || item.status === 'unknown') && <button className="text-button" onClick={() => {
                  window.dispatchEvent(new Event(`receipt:${item.id}`));
                }}>Check status</button>}
                {item.status === 'unknown' && rebroadcasts.current.has(item.id) &&
                  <button className="text-button" disabled={busy} onClick={() => void rebroadcast(item)}>Retry same transaction</button>}
              </div>
            </article>)}
          </div>}
          {screen === 'settings' && <>
            <section className="panel settings-panel">
              <h2>Accounts</h2>
              {network.family === 'solana' && <label>Solana derivation<select value={solanaMode} onChange={event => setSolanaMode(event.target.value as SolanaMode)}>
                <option value="standard">Standard</option><option value="legacy">Legacy G33K</option>
              </select></label>}
              <form onSubmit={event => { event.preventDefault(); void addAccount(); }}>
                <label>Derivation index (optional)<input inputMode="numeric" value={manualIndex} onChange={event => setManualIndex(event.target.value)}
                  placeholder="Next available index" /></label>
                <button className="button secondary" disabled={preparingAccount}>{preparingAccount ? 'Deriving account…' : 'Add or restore account'}</button>
              </form>
              {account && visibleAccounts.length > 1 && <button className="button quiet" disabled={preparingAccount} onClick={() => {
                const next = visibleAccounts.find(item => item.id !== account.id)!;
                setSelected(current => ({ ...current, [familyKey]: next.index }));
                setHidden(current => [...current, account.id]);
                notify(`Account hidden. Restore it with derivation index ${account.index}.`);
              }}>Hide selected account</button>}
            </section>
            <section className="panel settings-panel">
              <h2><ShieldCheck size={20} /> Recovery</h2>
              <p className="muted">Keep a written backup. Refreshing the page ends this wallet session.</p>
              {showPhrase && <RecoveryWords words={session.phrase.split(' ')} />}
              <button className="button secondary" onClick={() => setShowPhrase(!showPhrase)}>{showPhrase ? 'Hide phrase' : 'Reveal phrase'}</button>
              {showPhrase && <button className="button quiet" onClick={() => void copy(session.phrase, notify)}><Copy size={16} /> Copy phrase</button>}
            </section>
            <button className="button secondary" onClick={() => setConfirmEnd(true)}><LogOut size={17} /> End session</button>
          </>}
        </div>
      </main>
      {confirmEnd && <ConfirmDialog close={() => setConfirmEnd(false)} confirmation={{
        title: 'End wallet session?', detail: 'Save your recovery phrase and any transaction IDs first.', action: 'End session', accept: endSession,
      }} />}
      {activity.map(item => <ReceiptStatus key={item.id} item={item} update={status => {
        if (item.status === status) return;
        if (status === 'confirmed' || status === 'failed') rebroadcasts.current.delete(item.id);
        setActivity(current => current.map(entry => entry.id === item.id ? { ...entry, status } : entry));
        if (status === 'confirmed') setRevision(current => current + 1);
      }} />)}
    </div>
  );
}
