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
}

export interface ImageLayerRowOptions {
  readonly name: string;
  readonly detail: string;
  readonly onVisible: (visible: boolean) => void;
  readonly onOpacity: (opacity: number) => void;
  readonly onFit: () => void;
  readonly onRemove: () => void;
}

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
  let label = 'Image layer';
  let info = o.detail;
  const paint = (): void => {
    detail.textContent = `${label} · ${info}`;
  };
  paint();
  const element = el('div', { className: 'olv-image-layer' }, [
    el('div', { className: 'olv-image-layer-head' }, [show, el('span', { className: 'olv-image-layer-name', text: o.name, title: o.detail })]),
    detail,
    el('div', { className: 'olv-image-layer-controls' }, [el('span', { text: 'Opacity' }), opacity, fit, remove]),
    note,
  ]);
  show.addEventListener('change', () => o.onVisible(show.checked));
  opacity.addEventListener('input', () => o.onOpacity(Number(opacity.value) / 100));
  fit.addEventListener('click', o.onFit);
  remove.addEventListener('click', o.onRemove);
  return {
    element,
    setState(s) {
      show.checked = s.visible;
      opacity.value = String(Math.round(s.opacity * 100));
      fit.disabled = !s.placed;
      note.textContent = s.placed ? '' : `Not shown over the scan: ${s.reason ?? ''}`;
      note.hidden = s.placed;
      if (s.detail !== undefined) info = s.detail;
      paint();
    },
    setPosition(fromTop, count) {
      label = count < 2 ? 'Image layer' : `Image layer ${fromTop} of ${count}${fromTop === 1 ? ', drawn on top' : ''}`;
      paint();
    },
  };
}

/** Show an image on its own, with the reason it is not placed over the scan. */
export function openImagePreview(name: string, image: { width: number; height: number; rgba: Uint8ClampedArray }, reason: string): void {
  const canvas = el('canvas', { className: 'olv-image-preview' });
  canvas.width = image.width;
  canvas.height = image.height;
  canvas.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image.rgba), image.width, image.height), 0, 0);
  const body = el('div', { className: 'olv-image-preview-body' }, [
    el('p', { text: `${reason} The image is shown on its own and is not placed over the scan.` }),
    canvas,
  ]);
  const close = el('button', { className: 'olv-modal-btn olv-modal-cancel', text: 'Close', title: 'Close the preview' });
  const handle = openModal({ title: name, body, footer: el('div', { className: 'olv-modal-actions' }, [close]) });
  close.addEventListener('click', () => handle.close());
}
