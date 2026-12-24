/**
 * legacyOptIns.ts
 *
 * The Export panel's LAS 1.2 opt-in boxes. Each allows one loss the LAS 1.2
 * write refuses by default. A box is shown once a refusal or a check for the
 * open format and scan names it, so the user can tick it and export again, and
 * the class wrap box also while the live preview names it. A tick allows the loss for
 * that format and scan only: when either changes, every box is cleared and
 * hidden again.
 */

import { el } from '../dom';
import {
  LEGACY_ACQUISITION_LOSS_HINT,
  LEGACY_ACQUISITION_LOSS_OPT_IN,
  LEGACY_CLASS_REINTERPRETATION_HINT,
  LEGACY_CLASS_REINTERPRETATION_OPT_IN,
  LEGACY_CLASS_WRAP_OPT_IN,
  LEGACY_OVERLAP_DROP_HINT,
  LEGACY_OVERLAP_DROP_OPT_IN,
  LEGACY_RETURN_CLAMP_HINT,
  LEGACY_RETURN_CLAMP_OPT_IN,
  type ConvertOptions,
} from '../../convert/types';

/** The request flags these boxes set. */
type LegacyAllowances = Required<Pick<ConvertOptions,
  | 'allowLegacyClassWrap'
  | 'allowLegacyReturnClamp'
  | 'allowLegacyAcquisitionLoss'
  | 'allowLegacyClassReinterpretation'
  | 'allowLegacyOverlapDrop'>>;

export type LegacyFlag = keyof LegacyAllowances;

interface OptIn {
  readonly flag: LegacyFlag;
  readonly label: string;
  readonly hint: string;
  /** About the classes, so it means nothing while no classification is written. */
  readonly classes: boolean;
}

const OPT_INS: readonly OptIn[] = [
  {
    flag: 'allowLegacyClassWrap',
    label: LEGACY_CLASS_WRAP_OPT_IN,
    hint: 'LAS 1.2 keeps 5 bits of class, so 33 is written as 1 and 64 as 0. Unticked, such a file is refused.',
    classes: true,
  },
  { flag: 'allowLegacyReturnClamp', label: LEGACY_RETURN_CLAMP_OPT_IN, hint: LEGACY_RETURN_CLAMP_HINT, classes: false },
  { flag: 'allowLegacyAcquisitionLoss', label: LEGACY_ACQUISITION_LOSS_OPT_IN, hint: LEGACY_ACQUISITION_LOSS_HINT, classes: false },
  { flag: 'allowLegacyClassReinterpretation', label: LEGACY_CLASS_REINTERPRETATION_OPT_IN, hint: LEGACY_CLASS_REINTERPRETATION_HINT, classes: true },
  // Flags are written even when the classification is omitted.
  { flag: 'allowLegacyOverlapDrop', label: LEGACY_OVERLAP_DROP_OPT_IN, hint: LEGACY_OVERLAP_DROP_HINT, classes: false },
];

export class LegacyOptIns {
  /** One row per box, in the order the panel lists them. */
  readonly rows: readonly HTMLElement[];
  private readonly _rows = new Map<LegacyFlag, HTMLElement>();
  private readonly _boxes = new Map<LegacyFlag, HTMLInputElement>();
  private readonly _ticked = new Set<LegacyFlag>();
  /** The boxes a refusal named for {@link _for}. */
  private readonly _named = new Set<LegacyFlag>();
  /** The format and scan the ticks and the named boxes belong to. */
  private _for: string | null = null;

  /** `onChange` runs after a box is ticked or unticked. */
  constructor(onChange: () => void) {
    for (const o of OPT_INS) {
      const row = el('div', { className: 'olv-export-fullres' });
      row.classList.add('olv-hidden');
      const label = el('label', { className: 'olv-export-fullres-label' });
      const box = el('input', { className: 'olv-export-fullres-box', type: 'checkbox' }) as HTMLInputElement;
      box.addEventListener('change', () => {
        if (box.checked) this._ticked.add(o.flag);
        else this._ticked.delete(o.flag);
        onChange();
      });
      label.append(box, el('span', { text: o.label }));
      row.append(label, el('span', { className: 'olv-export-fullres-hint', text: o.hint }));
      this._rows.set(o.flag, row);
      this._boxes.set(o.flag, box);
    }
    this.rows = [...this._rows.values()];
  }

  /** Clear every tick and forget the named boxes when `key` is another format or scan. */
  sync(key: string): void {
    if (key === this._for) return;
    this._for = key;
    this._named.clear();
    this.clearTicks();
  }

  /** Untick every box, keeping the named ones in view. True when one was ticked. */
  clearTicks(): boolean {
    const any = this._ticked.size > 0;
    this._ticked.clear();
    for (const box of this._boxes.values()) box.checked = false;
    return any;
  }

  /** Keep in view each box a LAS 1.2 refusal for `key` names. */
  noteRefusal(key: string, message: string): void {
    this.sync(key);
    for (const o of OPT_INS) if (message.includes(`"${o.label}"`)) this._named.add(o.flag);
  }

  /** Keep in view the boxes of `flags`, which a check for `key` found needed. */
  noteFlags(key: string, flags: readonly LegacyFlag[]): void {
    this.sync(key);
    for (const flag of flags) this._named.add(flag);
  }

  /**
   * Show the named boxes for `key`, and the class wrap box while the preview
   * names it. The class boxes stay hidden while no classification is written.
   */
  render(key: string, state: { readonly writesClasses: boolean; readonly wrapPreviewed: boolean }): void {
    this.sync(key);
    for (const o of OPT_INS) {
      const named = this._named.has(o.flag) || (o.flag === 'allowLegacyClassWrap' && state.wrapPreviewed);
      this._rows.get(o.flag)!.classList.toggle('olv-hidden', !named || (o.classes && !state.writesClasses));
    }
  }

  /** Whether the class wrap box is ticked; the live preview reads it. */
  get wrapAllowed(): boolean {
    return this._ticked.has('allowLegacyClassWrap');
  }

  /** The request flags, as ticked for `key`. */
  allowances(key: string): LegacyAllowances {
    this.sync(key);
    const on = (flag: LegacyFlag): boolean => this._ticked.has(flag);
    return {
      allowLegacyClassWrap: on('allowLegacyClassWrap'),
      allowLegacyReturnClamp: on('allowLegacyReturnClamp'),
      allowLegacyAcquisitionLoss: on('allowLegacyAcquisitionLoss'),
      allowLegacyClassReinterpretation: on('allowLegacyClassReinterpretation'),
      allowLegacyOverlapDrop: on('allowLegacyOverlapDrop'),
    };
  }
}
