/**
 * imageLayerRow.ts: an image layer's row in the Layers section, and the
 * standalone preview for an image that cannot be placed over the scan. With
 * several image layers the rows are listed top first and each says its place.
 */
import { el } from './dom';
import { openModal } from './Modal';

export interface ImageLayerRowState {
  readonly placed: boolean;
  readonly reason: string | null;
  readonly visible: boolean;
  readonly opacity: number;
  /** The layer info line, when it changes after the row is built. */
  readonly detail?: string;
}

export interface ImageLayerRow {
  readonly element: HTMLElement;
  setState(s: ImageLayerRowState): void;
  /** Place `fromTop` (1 is drawn on top) among `count` image layers. */
  setPosition(fromTop: number, count: number): void;
  /** For an image drawn in windows: what the view lacks, and whether a window could not be read. */
  setWindows(s: { readonly text: string; readonly failed: boolean }): void;
}

export interface ImageLayerRowOptions {
  readonly name: string;
  readonly detail: string;
  readonly onVisible: (visible: boolean) => void;
  readonly onOpacity: (opacity: number) => void;
  readonly onFit: () => void;
  readonly onRemove: () => void;
  /** Present for an image drawn in windows. */
  readonly windows?: {
    /** Read the windows that failed again. */
    readonly onRetry: () => void;
    /** Take the stretch from the view. Absent for 8-bit images, which are drawn as stored. */
    readonly onRestretch?: () => void;
  };
}

const RESTRETCH_TITLE = 'Set black and white from the values in view';

export function buildImageLayerRow(o: ImageLayerRowOptions): ImageLayerRow {
  const show = el('input', { type: 'checkbox', ariaLabel: `Show ${o.name}` });
  show.checked = true;
  const opacity = el('input', { type: 'range', ariaLabel: `Opacity of ${o.name}` });
  opacity.min = '0';
  opacity.max = '100';
  opacity.step = '5';
  opacity.value = '100';
  const fit = el('button', { className: 'olv-modal-btn olv-modal-cancel olv-modal-btn-small', text: 'Fit', title: 'Frame the view on the image' });
  const remove = el('button', { className: 'olv-modal-btn olv-modal-cancel olv-modal-btn-small', text: 'Remove', title: 'Remove the image layer' });
  const note = el('div', { className: 'olv-image-layer-note' });
  const detail = el('div', { className: 'olv-image-layer-detail' });
  const restretch = o.windows?.onRestretch ? el('button', { className: 'olv-modal-btn olv-modal-cancel olv-modal-btn-small', text: 'Restretch', title: RESTRETCH_TITLE }) : null;
  const retry = o.windows ? el('button', { className: 'olv-modal-btn olv-modal-cancel olv-modal-btn-small', text: 'Retry', title: 'Read the hatched windows again' }) : null;
  const status = o.windows ? el('span', { className: 'olv-image-layer-status' }) : null;
  status?.setAttribute('role', 'status');
  if (retry) retry.hidden = true;
  const windows = o.windows ? el('div', { className: 'olv-image-layer-windows' }, [status!, retry!]) : null;
  let placed = true;
  const syncRestretch = (): void => {
    if (!restretch) return;
    restretch.disabled = !placed || !show.checked;
    const placedTitle = show.checked ? RESTRETCH_TITLE : 'Show the image to stretch it';
    restretch.title = placed ? placedTitle : 'The image is not shown over the scan';
  };
  syncRestretch();
  let label = 'Image layer';
  let info = o.detail;
  const paint = (): void => {
    detail.textContent = `${label} · ${info}`;
  };
  paint();
  const element = el('div', { className: 'olv-image-layer' }, [
    el('div', { className: 'olv-image-layer-head' }, [show, el('span', { className: 'olv-image-layer-name', text: o.name, title: o.detail })]),
    detail,
    el('div', { className: 'olv-image-layer-controls' }, [el('span', { text: 'Opacity' }), opacity, ...(restretch ? [restretch] : []), fit, remove]),
    ...(windows ? [windows] : []),
    note,
  ]);
  show.addEventListener('change', () => {
    syncRestretch();
    o.onVisible(show.checked);
  });
  restretch?.addEventListener('click', () => o.windows?.onRestretch?.());
  retry?.addEventListener('click', () => o.windows?.onRetry());
  opacity.addEventListener('input', () => o.onOpacity(Number(opacity.value) / 100));
  fit.addEventListener('click', o.onFit);
  remove.addEventListener('click', o.onRemove);
  return {
    element,
    setState(s) {
      show.checked = s.visible;
      opacity.value = String(Math.round(s.opacity * 100));
      placed = s.placed;
      syncRestretch();
      fit.disabled = !s.placed;
      note.textContent = s.placed ? '' : `Not shown over the scan: ${s.reason ?? ''}`;
      note.hidden = s.placed;
      if (s.detail !== undefined) info = s.detail;
      paint();
    },
    setWindows({ text, failed }) {
      if (!status || !retry) return;
      if (status.textContent !== text) status.textContent = text;
      // Keep the keyboard in the row when the focused button goes away.
      if (!failed && document.activeElement === retry) (fit.disabled ? remove : fit).focus();
      retry.hidden = !failed;
    },
    setPosition(fromTop, count) {
      label = count < 2 ? 'Image layer' : `Image layer ${fromTop} of ${count}${fromTop === 1 ? ', drawn on top' : ''}`;
      paint();
    },
  };
}

/** Show an image on its own, with the reason it is not placed over the scan. `notes` says how it is drawn. */
export function openImagePreview(name: string, image: { width: number; height: number; rgba: Uint8ClampedArray }, reason: string, notes: readonly string[] = []): void {
  const canvas = el('canvas', { className: 'olv-image-preview' });
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0);
  const body = el('div', { className: 'olv-image-preview-body' }, [
    el('p', { text: `${reason} The image is shown on its own and is not placed over the scan.` }),
    ...notes.map((n) => el('p', { text: `${n.charAt(0).toUpperCase()}${n.slice(1)}.` })),
    canvas,
  ]);
  const close = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Close', title: 'Close the preview' });
  const handle = openModal({ title: name, body, footer: el('div', { className: 'olv-modal-actions' }, [close]) });
  close.addEventListener('click', () => handle.close());
}
