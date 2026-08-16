/**
 * Modal open/close + a shared confirm dialog. askConfirm() is required before every
 * paid mode and any ante-style toggle turning ON (§8). The confirm modal sits at a
 * higher z-index than the buy modal so a buy→confirm chain reads correctly.
 */
import { sw, sweepDom } from './social';

let _open: string | null = null;

export function currentModal(): string | null {
  return _open;
}

export function openModal(id: string): void {
  document.querySelectorAll('.modal.show').forEach((m) => m.classList.remove('show'));
  const el = document.getElementById(id);
  if (!el) return;
  el.classList.add('show');
  document.getElementById('scrim')!.classList.add('show');
  sweepDom(el); // re-sweep restricted words after any dynamic content
  _open = id;
}

export function closeModal(): void {
  document.querySelectorAll('.modal.show').forEach((m) => m.classList.remove('show'));
  document.getElementById('scrim')!.classList.remove('show');
  _open = null;
}

export interface ConfirmOpts {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
}

export function askConfirm(opts: ConfirmOpts): Promise<boolean> {
  return new Promise((resolve) => {
    document.getElementById('confirm-title')!.textContent = sw(opts.title);
    document.getElementById('confirm-body')!.textContent = sw(opts.message);
    const ok = document.getElementById('confirm-ok') as HTMLButtonElement;
    const no = document.getElementById('confirm-cancel') as HTMLButtonElement;
    ok.textContent = sw(opts.confirmLabel ?? 'Confirm');
    no.textContent = sw(opts.cancelLabel ?? 'Cancel');
    openModal('m-confirm');
    const done = (v: boolean) => {
      ok.onclick = null;
      no.onclick = null;
      closeModal();
      resolve(v);
    };
    ok.onclick = () => done(true);
    no.onclick = () => done(false);
  });
}
