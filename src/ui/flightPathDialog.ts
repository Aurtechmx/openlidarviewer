/**
 * flightPathDialog.ts: choose a flight path CSV, and remove the one shown.
 */
import { el } from './dom';
import { openModal, type ModalHandle } from './Modal';

export interface FlightPathDialogDeps {
  /** Read, place and draw the chosen file; resolves to the status line to show. */
  readonly open: (file: File, signal?: AbortSignal) => Promise<string>;
  /** The status of the path shown now, or null when none is shown. */
  readonly current: () => string | null;
  readonly remove: () => void;
  /** The dialog was closed while the file `name` was read. */
  readonly notOpened: (name: string) => void;
}

export function openFlightPathDialog(d: FlightPathDialogDeps): ModalHandle {
  const intro = el('p', {
    className: 'olv-modal-text',
    text: 'Draw a flight path from a CSV file with a header row naming X, Y and Z (or easting, northing and altitude), and optionally a segment column. The coordinates must be in the scan’s coordinate system and units; nothing is reprojected. The path is drawn over the scan only and enters no measurement, terrain run or count.',
  });
  const file = el('input', { type: 'file', ariaLabel: 'Choose a flight path CSV file' });
  file.accept = '.csv,.txt,text/csv,text/plain';
  const status = el('p', { className: 'olv-modal-text', text: d.current() ?? 'No flight path shown.' });
  status.setAttribute('role', 'status');
  const remove = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Remove path', title: 'Take the flight path off the view' });
  const close = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Close', title: 'Close' });
  remove.disabled = d.current() === null;
  let pending: AbortController | null = null;
  let reading = '';
  const cancelRead = () => {
    pending?.abort();
    pending = null;
  };
  file.addEventListener('change', () => {
    const f = file.files?.[0];
    if (!f) return;
    file.value = '';
    cancelRead();
    const ctl = new AbortController();
    pending = ctl;
    reading = f.name;
    status.textContent = 'Reading the file…';
    void d.open(f, ctl.signal).then((line) => {
      if (pending !== ctl) return;
      pending = null;
      status.textContent = line;
      remove.disabled = d.current() === null;
    });
  });
  remove.addEventListener('click', () => {
    cancelRead();
    d.remove();
    status.textContent = 'No flight path shown.';
    remove.disabled = true;
  });
  const body = el('div', { className: 'olv-flight-path-dialog' }, [intro, file, status]);
  const footer = el('div', { className: 'olv-modal-actions' }, [remove, close]);
  const handle = openModal({ title: 'Flight path', body, footer, onClose: () => { if (pending) d.notOpened(reading); cancelRead(); } });
  close.addEventListener('click', () => handle.close());
  return handle;
}
