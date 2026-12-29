/**
 * batchDialogHarness.ts: one run of the batch dialog on a fake DOM. It picks
 * the format and the CRS mode, fills in the codes, adds the files and converts
 * them. The reader, the converter and the writers are the real ones. The test
 * mocks `src/io/download`.
 */
import { FakeEl as PillFakeEl } from './exportPanelPillDomFake';
import { settleTicks } from './exportPanelHarness';

class BatchFakeEl extends PillFakeEl {
  files: File[] = [];
  private readonly _on: Record<string, ((e: unknown) => void)[]> = {};
  override addEventListener(type?: string, handler?: (e: never) => void): void { (this._on[type!] ??= []).push(handler as never); }
  fire(type: string): void { for (const h of this._on[type] ?? []) h({ target: this, preventDefault() {}, stopPropagation() {} }); }
}

type Fields = readonly { readonly textContent: string; findByClass(cls: string): unknown[] }[];

/** Types a code into the EPSG field whose label begins with `label`, in the batch dialog or in the Export panel. */
export function typeEpsg(fields: Fields, label: string, code: number): void {
  const input = fields.find((f) => f.textContent.startsWith(label))!.findByClass('olv-bc-input')[0] as { value: string; fire(type: string): void };
  input.value = String(code);
  input.fire('input');
}

export interface BatchRequest {
  /** The label of the format, as `LAS 1.2`. */
  readonly format: string;
  readonly mode: 'Keep' | 'Assign' | 'Reproject';
  readonly source?: number;
  readonly target?: number;
}

export interface BatchRun {
  /** Per file: `done` or `failed`. */
  readonly states: readonly (string | undefined)[];
  readonly produced: readonly { readonly filename: string; readonly bytes: Uint8Array }[];
  /** The text of the results. */
  readonly said: string;
}

export async function runBatchDialog(request: BatchRequest, files: readonly (readonly [name: string, bytes: Uint8Array])[]): Promise<BatchRun> {
  const g = globalThis as unknown as Record<string, unknown>;
  const before = g.document;
  g.document = {
    createElement: (tag: string) => new BatchFakeEl(tag), createElementNS: (_ns: string, tag: string) => new BatchFakeEl(tag),
    querySelector: () => new BatchFakeEl('span'), activeElement: null, addEventListener() {}, removeEventListener() {},
  };
  try {
    const { BatchConverter } = await import('../../src/ui/BatchConverter');
    const dialog = new BatchConverter(new BatchFakeEl('div') as unknown as HTMLElement) as unknown as { element: BatchFakeEl; _convert(): Promise<void>; _produced: BatchRun['produced'] };
    const all = (cls: string): BatchFakeEl[] => dialog.element.findByClass(cls) as BatchFakeEl[];
    const pick = (pill: string): void => { all('olv-bc-pill').find((p) => p.textContent.startsWith(pill))!.fire('click'); };
    pick(request.format);
    const input = all('olv-file-input')[0]!;
    input.files = files.map(([name, bytes]) => new File([bytes.slice()], name));
    input.fire('change');
    await settleTicks(10);
    pick(request.mode);
    if (request.source !== undefined) typeEpsg(all('olv-bc-field'), 'Source EPSG', request.source);
    if (request.target !== undefined) typeEpsg(all('olv-bc-field'), 'Target EPSG', request.target);
    await dialog._convert();
    return { states: all('olv-bc-file-row').map((r) => r.dataset.state), produced: dialog._produced, said: all('olv-bc-results')[0]!.textContent };
  } finally { g.document = before; }
}
