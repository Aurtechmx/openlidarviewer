/**
 * areaReceiptCheck.ts
 *
 * "Check a receipt": open an area receipt JSON and repeat its analysis against
 * the open COPC scan, then list each check as same or different, and what the
 * receipt states and no check compares. Refused when the scan is not the
 * receipt's source or the receipt contradicts itself. Loaded on first use.
 */

import type { AnalysePanel } from '../ui/AnalysePanel';
import type { ChunkDecoder } from '../io/copc/copcChunkDecode';
import { parseAreaReceipt } from '../terrain/export/areaReceipt';
import { receiptContradiction } from '../terrain/export/areaReceiptPlan';
import { differenceLine, notCheckedText, type ReplayCheck } from './areaReceiptReplay';
import { isReplayRefusal, MAX_RECEIPT_BYTES, replayReceipt, replayScanOf, unidentifiedSource, type ReplayViewer } from './receiptReplayService';
import { chunkFailureText, chunkReloadAction, classifyLoadError } from './staleChunkReload';
import { el } from '../ui/dom';

/** How long a cancelled pick waits for a change that may follow it. */
const PICK_CANCEL_GRACE_MS = 1000;

type ReceiptCheckOutcome =
  | { readonly kind: 'refused'; readonly message: string }
  /** Not a refusal: the check broke. The cause is in the console, not in the message. */
  | { readonly kind: 'failed'; readonly message: string; readonly staleChunk: boolean }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'stopped' }
  | { readonly kind: 'done'; readonly same: boolean; readonly checks: readonly ReplayCheck[]; readonly notChecked: readonly string[]; readonly notes: readonly string[] };

/** Repeat a receipt's analysis on the open scan. Every way it can end is a value, not a throw. */
export async function checkReceiptText(
  text: string,
  viewer: ReplayViewer,
  signal: AbortSignal,
  decoderOverride?: ChunkDecoder,
): Promise<ReceiptCheckOutcome> {
  const refused = (message: string): ReceiptCheckOutcome => ({ kind: 'refused', message });
  const scan = replayScanOf(viewer, 'Close it, then check the receipt again.', decoderOverride);
  if ('refusal' in scan) return refused(scan.refusal);
  let receipt;
  try { receipt = parseAreaReceipt(text); } catch (e) { return refused(e instanceof Error ? e.message : String(e)); }
  const problem = unidentifiedSource(receipt, scan) ?? receiptContradiction(receipt);
  if (problem) return refused(problem);
  // The scan can be closed and another opened while the check runs. The check
  // then stops at its next chunk, and its result is never shown as being about
  // the scan open now.
  const scanChanged = (): boolean => viewer.streamingCloud !== scan.cloud;
  try {
    const r = await replayReceipt(receipt, scan, { signal, scanChanged });
    if (signal.aborted) return { kind: 'cancelled' };
    if (scanChanged()) return { kind: 'stopped' };
    return { kind: 'done', same: r.same, checks: r.checks, notChecked: r.notChecked, notes: r.notes };
  } catch (e) {
    if (signal.aborted) return { kind: 'cancelled' };
    if (scanChanged()) return { kind: 'stopped' };
    if (isReplayRefusal(e)) return refused(e.message);
    console.error('OpenLiDARViewer: receipt check failed.', e);
    if (classifyLoadError(e) === 'stale-chunk') return { kind: 'failed', staleChunk: true, message: chunkFailureText('The receipt check') };
    return { kind: 'failed', staleChunk: false, message: 'Receipt not checked: the check could not be run. Try again, and reload the page if it keeps failing.' };
  }
}

/** The result as a short list: one line per check, with both values when they differ, then what was not checked. */
function receiptCheckView(outcome: ReceiptCheckOutcome, onClose: () => void): HTMLElement {
  const close = el('button', { className: 'olv-mp-profile-pdf', text: 'Close', ariaLabel: 'Close the receipt check' });
  close.addEventListener('click', onClose);
  const box = el('div', { className: 'olv-caveat olv-receipt-check' });
  box.setAttribute('role', 'status');
  if (outcome.kind === 'refused') {
    box.append(el('p', { text: `Receipt not checked: ${outcome.message}` }), close);
    return box;
  }
  if (outcome.kind === 'failed') {
    box.append(el('p', { text: outcome.message }));
    const reload = outcome.staleChunk ? chunkReloadAction() : undefined;
    if (reload) {
      const again = el('button', { className: 'olv-mp-profile-pdf', text: reload.label });
      again.addEventListener('click', reload.onClick);
      box.append(again);
    }
    box.append(close);
    return box;
  }
  if (outcome.kind === 'cancelled') {
    box.append(el('p', { text: 'Receipt check cancelled.' }), close);
    return box;
  }
  if (outcome.kind === 'stopped') {
    box.append(el('p', { text: 'Receipt check stopped: the scan changed.' }), close);
    return box;
  }
  const { checks } = outcome;
  const notChecked = notCheckedText(outcome.notChecked);
  const head = outcome.same
    ? `Receipt check: all ${checks.length} checks came out the same on this scan.`
    : `Receipt check: ${checks.filter((c) => !c.same).length} of ${checks.length} checks differ on this scan.`;
  const list = el('ul', {}, [
    ...checks.map((c) => el('li', {
      className: c.same ? 'olv-receipt-same' : 'olv-receipt-differs',
      text: c.same ? `${c.name}: same` : differenceLine(c),
    })),
    ...notChecked.lines.map((text) => el('li', { text })),
  ]);
  box.append(el('p', { text: `${head} ${notChecked.summary}` }), ...outcome.notes.map((text) => el('p', { text })), list, close);
  return box;
}

interface ReceiptCheckDeps {
  readonly getViewer: () => ReplayViewer;
  readonly showPanel: () => Promise<Pick<AnalysePanel, 'element'>>;
  readonly toast: (message: string) => void;
  /** Ask for the receipt file; resolves null when none was chosen. */
  readonly pickFile?: () => Promise<File | null>;
}

function pickJson(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = el('input', { className: 'olv-receipt-input' }) as HTMLInputElement;
    input.type = 'file';
    input.accept = '.json,application/json';
    input.hidden = true;
    const done = (f: File | null): void => { input.remove(); resolve(f); };
    input.addEventListener('change', () => done(input.files?.[0] ?? null));
    // Firefox can fire cancel just before change for one pick, so a cancel settles
    // as "none chosen" only after a grace in which a change still wins.
    input.addEventListener('cancel', () => {
      input.remove();
      setTimeout(() => done(input.files?.[0] ?? null), PICK_CANCEL_GRACE_MS);
    });
    document.body.append(input);
    input.click();
  });
}

/** The check in progress, stopped when another one starts. */
let running: AbortController | null = null;

/** Run the action: pick the receipt, repeat it with a Cancel control, show the checks on the Analyse panel. */
export async function checkAreaReceipt(deps: ReceiptCheckDeps): Promise<void> {
  const file = await (deps.pickFile ?? pickJson)();
  if (!file) return;
  if (file.size > MAX_RECEIPT_BYTES) {
    deps.toast('Receipt not checked: the file is too large to be an area receipt.');
    return;
  }
  // Read before anything is put on the panel, so a failed read leaves no strip behind.
  let text: string;
  try { text = await file.text(); } catch {
    deps.toast('Receipt not checked: the file could not be read.');
    return;
  }
  const panel = (await deps.showPanel()).element;
  running?.abort();
  panel.querySelector('.olv-receipt-check')?.remove();
  const controller = new AbortController();
  running = controller;
  const cancel = el('button', { className: 'olv-mp-profile-pdf', text: 'Cancel', ariaLabel: 'Cancel the receipt check' });
  cancel.addEventListener('click', () => controller.abort());
  const strip = el('div', { className: 'olv-caveat olv-receipt-check' }, [el('span', { text: `Repeating ${file.name} on the open scan.` }), cancel]);
  strip.setAttribute('role', 'status');
  panel.prepend(strip);
  const outcome = await checkReceiptText(text, deps.getViewer(), controller.signal);
  if (running === controller) running = null;
  const view = receiptCheckView(outcome, () => view.remove());
  strip.replaceWith(view);
}
