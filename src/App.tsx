import { useEffect, useState } from 'react';
import { generateMnemonic, mnemonicToSeed, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { ArrowLeft, ArrowRight, Copy, Eye, EyeOff, LockKeyhole } from 'lucide-react';
import { ConfirmDialog } from './screens/ConfirmDialog';
import type { Confirmation } from './screens/ConfirmDialog';
import { RecoveryWords, RevealText } from './screens/RevealText';
import { copy } from './screens/clipboard';
import { WalletScreen } from './screens/WalletScreen';
import { message } from './wallet/model';
import type { SolanaMode } from './wallet/model';

type Step = 'welcome' | 'backup' | 'verify' | 'restore';
interface Session {
  phrase: string;
  seed: Uint8Array;
  mode: SolanaMode;
}

const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');

/** Three distinct word positions, in order, so the backup check can't be passed by memorizing fixed slots. */
function pickPositions() {
  const picked = new Set<number>();
  const random = new Uint32Array(1);
  while (picked.size < 3) {
    crypto.getRandomValues(random);
    picked.add(random[0] % 12);
  }
  return [...picked].sort((a, b) => a - b);
}

export default function App() {
  const [step, setStep] = useState<Step>('welcome');
  const [draft, setDraft] = useState('');
  const [answers, setAnswers] = useState<string[]>(['', '', '']);
  const [visible, setVisible] = useState(false);
  const [legacy, setLegacy] = useState(false);
  const [working, setWorking] = useState(false);
  const [clipboardStatus, setClipboardStatus] = useState('');
  const [error, setError] = useState('');
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [session, setSession] = useState<Session | null>(null);
  const [positions, setPositions] = useState(pickPositions);

  // Nothing is stored, so reloading or closing the tab loses an open session or an unverified new phrase.
  // Browsers show their own "Leave site?" text; custom messages are ignored.
  const atRisk = session !== null || step === 'backup' || step === 'verify';
  useEffect(() => {
    if (!atRisk) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true; // Older browsers show the prompt only when this is set.
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [atRisk]);

  function start() {
    try {
      setDraft(generateMnemonic(wordlist));
      setPositions(pickPositions());
      setClipboardStatus('');
      setAnswers(['', '', '']);
      setVisible(false);
      setError('');
      setLegacy(false);
      setStep('backup');
    } catch (cause) {
      setError(message(cause));
    }
  }

  async function unlock(phrase: string, mode: SolanaMode) {
    setError('');
    if (!validateMnemonic(phrase, wordlist)) {
      setError('Enter a valid English BIP39 recovery phrase, in order.');
      return;
    }
    setWorking(true);
    try {
      const seed = await mnemonicToSeed(phrase);
      setSession({ phrase, seed, mode });
      setDraft('');
      setAnswers(['', '', '']);
      setStep('welcome');
    } catch (cause) {
      setError(message(cause));
    } finally {
      setWorking(false);
    }
  }

  if (session) {
    return <WalletScreen session={session} endSession={() => {
      session.seed.fill(0);
      setSession(null);
      setVisible(false);
    }} />;
  }

  const words = draft.split(' ');
  return (
    <div className="onboard-shell">
      <header className="onboard-header">
        <div className="onboard-bar">
          <span className="brand"><RevealText text="G33K" /></span>
          {step !== 'welcome' && <span className="testnet-label"><span /> Testnet only</span>}
        </div>
      </header>
      <main className={`onboard-main ${step === 'welcome' ? 'welcome' : ''}`} key={step}>
        {step === 'welcome' ? (
          <div className="welcome-hero">
            <h1 className="welcome-title"><RevealText text="Welcome to G33K" delay={0.5} stagger={0.05} /></h1>
            <p className="welcome-subtitle"><RevealText text="Your personalized Wallet Generator" delay={1.5} /></p>
            <div className="welcome-actions">
              <button className="button primary" onClick={start}>Generate Seed Phrase</button>
              <button className="button primary" onClick={() => { setStep('restore'); setError(''); }}>Restore wallet</button>
            </div>
          </div>
        ) : (
          <>
            <button className="button quiet" disabled={working} onClick={() => {
              const reset = () => { setDraft(''); setVisible(false); setError(''); setStep('welcome'); };
              if (step === 'backup' || step === 'verify') {
                setConfirmation({ title: 'Discard this wallet?', detail: 'This clears the newly generated recovery phrase and returns to the start.', action: 'Discard wallet', accept: reset });
              } else {
                reset();
              }
            }}><ArrowLeft size={17} /> Back</button>
            {step === 'backup' && (
              <>
                <div className="recovery-heading">
                  <h1>Recovery Phrase</h1>
                  <p className="muted">Write the 12 words down in order so you can restore this wallet after the session ends.</p>
                </div>
                <div className="phrase-panel">
                  {visible ? <RecoveryWords words={words} />
                    : <p className="phrase-hidden muted"><LockKeyhole size={17} /> Your recovery phrase is hidden.</p>}
                  <div className="phrase-actions">
                    <button className="button quiet" onClick={() => { setVisible(!visible); setClipboardStatus(''); }}>
                      {visible ? <EyeOff size={17} /> : <Eye size={17} />}{visible ? 'Hide phrase' : 'Reveal phrase'}
                    </button>
                    {visible && <button className="button quiet" onClick={() => void copy(draft, setClipboardStatus)}>
                      <Copy size={17} /> Copy phrase
                    </button>}
                    <button className="button quiet phrase-regenerate" onClick={() => {
                      setConfirmation({ title: 'Replace recovery phrase?', detail: 'The current phrase will be cleared and a new wallet generated.', action: 'Replace phrase', accept: start });
                    }}>Regenerate</button>
                  </div>
                  {visible && clipboardStatus && <p className="clipboard-status" role="status">{clipboardStatus}</p>}
                </div>
                <p className="recovery-warning">Anyone with this phrase can control your wallet. Keep it private.</p>
                <div className="onboard-actions recovery-next">
                  <button className="button primary" disabled={!visible} onClick={() => { setVisible(false); setStep('verify'); }}>Verify backup <ArrowRight size={17} /></button>
                </div>
              </>
            )}
            {step === 'verify' && (
              <form onSubmit={event => {
                event.preventDefault();
                if (!positions.every((position, index) => normalize(answers[index]) === words[position])) {
                  setError('These words don’t match. Check your written backup and try again.');
                  return;
                }
                void unlock(draft, 'standard');
              }}>
                <h1>Verify your backup</h1>
                <p className="muted">Enter the requested words from your written copy.</p>
                <div className="verify-grid">{positions.map((position, index) => (
                  <label key={position}>Word {position + 1}
                    <input autoComplete="off" autoCapitalize="none" spellCheck={false} type="password" required value={answers[index]}
                      onChange={event => setAnswers(current => current.map((answer, i) => i === index ? event.target.value : answer))} />
                  </label>
                ))}</div>
                <div className="onboard-actions">
                  <button className="button primary" disabled={working}>{working ? 'Opening wallet…' : 'Open wallet'} <ArrowRight size={17} /></button>
                  <button type="button" className="button secondary" disabled={working} onClick={() => { setError(''); setStep('backup'); }}>Review phrase</button>
                </div>
              </form>
            )}
            {step === 'restore' && (
              <form onSubmit={event => { event.preventDefault(); void unlock(normalize(draft), legacy ? 'legacy' : 'standard'); }}>
                <h1>Restore your wallet</h1>
                <p className="muted">Enter your English recovery phrase. G33K keeps it in this tab for the current session.</p>
                <label className="restore-label">Recovery phrase
                  <textarea rows={4} autoComplete="off" autoCapitalize="none" spellCheck={false} required value={draft}
                    onChange={event => setDraft(event.target.value)} />
                </label>
                <label className="checkbox"><input type="checkbox" checked={legacy} onChange={event => setLegacy(event.target.checked)} />
                  Restore legacy G33K Solana addresses
                </label>
                <button className="button primary" disabled={working}>{working ? 'Restoring…' : 'Restore wallet'} <ArrowRight size={17} /></button>
              </form>
            )}
          </>
        )}
        {error && <p className="error" role="alert">{error}</p>}
      </main>
      <footer className="onboard-footer">
        <div className="onboard-bar"><span>G33K v0.2.0</span><span>HD Wallet Generator</span></div>
      </footer>
      {confirmation && <ConfirmDialog confirmation={confirmation} close={() => setConfirmation(undefined)} />}
    </div>
  );
}
