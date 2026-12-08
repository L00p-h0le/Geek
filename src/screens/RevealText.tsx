import { Fragment, useEffect, useState } from 'react';
import type { CSSProperties } from 'react';

export function RevealText({ text, delay = 0, stagger = 0.03 }: { text: string; delay?: number; stagger?: number }) {
  let index = 0;
  return <>
    <span className="sr-only">{text}</span>
    <span aria-hidden="true">
      {text.split(' ').map((word, wordIndex) => (
        <Fragment key={wordIndex}>
          {wordIndex > 0 && ' '}
          <span className="reveal-word">{[...word].map((character, characterIndex) => (
            <span className="reveal-character" key={characterIndex}
              style={{ '--reveal-delay': `${delay + index++ * stagger}s` } as CSSProperties}>{character}</span>
          ))}</span>
        </Fragment>
      ))}
    </span>
  </>;
}

const scrambleCharacters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

function RecoveryWord({ word }: { word: string }) {
  const frames = word.length * 2;
  const [reducedMotion] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [frame, setFrame] = useState(reducedMotion ? frames : 0);
  useEffect(() => {
    if (reducedMotion) return;
    let tick = 0;
    const timer = window.setInterval(() => {
      tick++;
      setFrame(tick);
      if (tick === frames) window.clearInterval(timer);
    }, 30);
    return () => window.clearInterval(timer);
  }, [frames, reducedMotion]);

  const displayed = [...word].map((character, index) => index < Math.floor(frame / 2)
    ? character
    : scrambleCharacters[(character.charCodeAt(0) + index * 11 + frame * 13) % scrambleCharacters.length],
  ).join('');

  return <span className="phrase-word">
    <span className="sr-only">{word}</span>
    <span className="phrase-scramble" aria-hidden="true">{displayed}</span>
    <span className="phrase-static" aria-hidden="true">{word}</span>
  </span>;
}

export function RecoveryWords({ words }: { words: string[] }) {
  return <ol className="phrase-grid" role="list">{words.map((word, index) => (
    <li key={`${index}:${word}`}><span className="phrase-index">{index + 1}</span><RecoveryWord word={word} /></li>
  ))}</ol>;
}
