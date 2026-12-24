/**
 * remoteImageDialog.ts: ask for the web address of a GeoTIFF and open it.
 *
 * Nothing is requested while the address is typed: only Open sends a request.
 * Closing the dialog stops an open in progress.
 */
import { el } from './dom';
import { openModal, type ModalHandle } from './Modal';

export interface RemoteImageDialogDeps {
  /** Checks the address without requesting it. */
  readonly validate: (raw: string) => { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string };
  /** Opens the image; resolves to null once it is a layer or was stopped, else to the reason it is not. */
  readonly open: (url: string, signal: AbortSignal) => Promise<string | null>;
}

export function openRemoteImageDialog(d: RemoteImageDialogDeps): ModalHandle {
  const intro = el('p', {
    className: 'olv-modal-text',
    text: 'Draw a GeoTIFF from a web address under the scan. The image must be in the scan’s coordinate system, and its host must allow range requests and cross-origin access from this site. Only the parts in view are requested, from this browser, as the view moves.',
  });
  const privacy = el('p', {
    className: 'olv-modal-text',
    text: 'Nothing is requested until you choose Open. The address is not saved: the image is left out of sessions and review packages, and is not opened again on its own.',
  });
  const input = el('input', { className: 'olv-modal-input', type: 'url', ariaLabel: 'Web address of the GeoTIFF' });
  input.placeholder = 'https://';
  input.autocomplete = 'off';
  input.spellcheck = false;
  const field = el('label', { className: 'olv-remote-image-field' }, [el('span', { text: 'Web address (https)' }), input]);
  const status = el('p', { className: 'olv-modal-text olv-remote-image-status' });
  status.setAttribute('role', 'status');
  status.id = 'olv-remote-image-status';
  input.setAttribute('aria-describedby', status.id);
  const cancel = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Cancel', title: 'Close without opening an image' });
  const go = el('button', { className: 'olv-modal-btn olv-modal-cta', text: 'Open', title: 'Request the image and draw it' });

  let running: AbortController | null = null;
  const say = (text: string, refused = false): void => {
    status.textContent = text;
    input.setAttribute('aria-invalid', String(refused));
  };
  const start = async (): Promise<void> => {
    if (running) return;
    const checked = d.validate(input.value.trim());
    if (!checked.ok) {
      say(checked.reason, true);
      input.focus();
      return;
    }
    const mine = new AbortController();
    running = mine;
    go.disabled = true;
    go.title = 'The image is being opened';
    say('Opening the image…');
    const reason = await d.open(checked.url, mine.signal).catch(() => 'The image could not be opened.');
    if (mine.signal.aborted) return;
    running = null;
    if (reason === null) return handle.close();
    go.disabled = false;
    go.title = 'Request the image and draw it';
    say(reason, true);
    input.focus();
  };
  const handle = openModal({
    title: 'Open remote image layer',
    body: el('div', { className: 'olv-remote-image-dialog' }, [intro, privacy, field, status]),
    footer: el('div', { className: 'olv-modal-actions' }, [cancel, go]),
    onClose: () => running?.abort(),
  });
  cancel.addEventListener('click', () => handle.close());
  go.addEventListener('click', () => void start());
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    void start();
  });
  input.focus();
  return handle;
}
