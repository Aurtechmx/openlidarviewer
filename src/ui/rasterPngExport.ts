/**
 * rasterPngExport.ts: encode a canvas as a PNG, hand it to the browser, and say
 * on the control what happened. Each stage (preparation, encoding, handoff) is
 * timed apart and recorded as a performance measure.
 */
import { el } from './dom';
import { triggerDownload } from '../io/download';

/** An encode that has not answered by then is reported, and a smaller image offered. */
const PNG_SLOW_MS = 15_000;

const PNG_MEASURE = 'olv-png-';

/** The browser gave no image, or the encode threw. */
export class PngEncodeError extends Error {}

interface PngSavePorts {
  readonly download?: (blob: Blob, filename: string) => void;
  readonly now?: () => number;
  /** Adds what the saved file carries beyond the pixels, after the encode. */
  readonly finish?: (blob: Blob) => Promise<Blob>;
}

/** Record one finished stage where the browser keeps measures. */
export function recordPngStage(stage: 'prepare' | 'encode' | 'handoff', start: number, end: number): void {
  try {
    performance.measure(`${PNG_MEASURE}${stage}`, { start, end });
  } catch { /* a browser without measure options keeps the export */ }
}

/** Encode `canvas` and save it as `filename`. `cancelled` is read before the handoff. */
export async function saveCanvasPng(
  canvas: Pick<HTMLCanvasElement, 'toBlob' | 'width' | 'height'>,
  filename: string,
  cancelled: () => boolean = () => false,
  ports: PngSavePorts = {},
): Promise<boolean> {
  const now = ports.now ?? (() => performance.now());
  const started = now();
  const blob = await new Promise<Blob | null>((resolve, reject) => {
    try {
      canvas.toBlob(resolve, 'image/png');
    } catch (err) {
      reject(new PngEncodeError(err instanceof Error ? err.message : String(err)));
    }
  });
  const encoded = now();
  recordPngStage('encode', started, encoded);
  if (!blob) throw new PngEncodeError(`The browser could not encode a ${canvas.width} × ${canvas.height} image.`);
  const file = ports.finish ? await ports.finish(blob) : blob;
  if (cancelled()) return false;
  const finished = now();
  (ports.download ?? triggerDownload)(file, filename);
  recordPngStage('handoff', finished, now());
  return true;
}

interface PngExportControl {
  readonly element: HTMLElement;
  /** Run the export; a newer run replaces it. */
  run(): Promise<void>;
}

/**
 * The status line and retry beside an export button. `save` makes and saves the
 * image, at the native cell grid when `native`; it resolves to false when
 * `cancelled` turned true first.
 */
export function pngExportControl(
  button: HTMLButtonElement,
  save: (native: boolean, cancelled: () => boolean) => Promise<boolean | void>,
  slowMs: number = PNG_SLOW_MS,
): PngExportControl {
  const label = button.textContent ?? '';
  const line = el('span');
  line.setAttribute('role', 'status');
  line.setAttribute('aria-live', 'polite');
  const retry = el('button', { className: 'olv-analyse-surface-dl', text: 'Export at native size' });
  retry.hidden = true;
  retry.title = 'Save the map with one pixel per grid cell. A smaller image to encode.';
  const element = el('div', { className: 'olv-analyse-caption' }, [line, retry]);
  let latest = 0;

  const attempt = async (native: boolean): Promise<void> => {
    const mine = ++latest;
    const current = (): boolean => mine === latest;
    button.disabled = true;
    button.textContent = 'Exporting…';
    button.setAttribute('aria-busy', 'true');
    retry.hidden = true;
    line.textContent = native ? 'Encoding the PNG at native size.' : 'Encoding the PNG.';
    const slow = setTimeout(() => {
      if (!current()) return;
      line.textContent = 'The PNG is still being encoded. You can wait, or export a smaller image.';
      retry.hidden = native;
    }, slowMs);
    try {
      // The busy state is painted before the image holds the page.
      await new Promise((r) => setTimeout(r, 0));
      const saved = await save(native, () => !current());
      if (current()) {
        line.textContent = saved === false ? '' : 'The PNG was handed to the browser to save.';
        retry.hidden = true;
      }
    } catch (err) {
      console.error('OpenLiDARViewer: the PNG export failed.', err);
      if (current()) {
        line.textContent = `The PNG could not be exported. ${err instanceof PngEncodeError ? err.message : ''}`.trim();
        retry.hidden = false;
      }
    } finally {
      clearTimeout(slow);
      if (current()) {
        button.disabled = false;
        button.textContent = label;
        button.removeAttribute('aria-busy');
      }
    }
  };
  retry.addEventListener('click', () => void attempt(true));
  return { element, run: () => attempt(false) };
}
