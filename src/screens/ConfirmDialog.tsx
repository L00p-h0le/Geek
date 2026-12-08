import { useEffect, useId, useRef } from 'react';

export interface Confirmation {
  title: string;
  detail: string;
  action: string;
  accept: () => void;
}

export function ConfirmDialog({ confirmation, close }: { confirmation: Confirmation; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const detailId = useId();

  useEffect(() => {
    const element = dialog.current;
    const previous = document.activeElement;
    element?.showModal();
    cancel.current?.focus();
    return () => {
      element?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  return <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={detailId} onCancel={event => {
    event.preventDefault();
    close();
  }}>
    <h2 id={titleId}>{confirmation.title}</h2>
    <p id={detailId} className="muted">{confirmation.detail}</p>
    <div className="dialog-actions">
      <button className="button secondary" ref={cancel} onClick={close}>Cancel</button>
      <button className="button primary" onClick={() => { close(); confirmation.accept(); }}>{confirmation.action}</button>
    </div>
  </dialog>;
}
