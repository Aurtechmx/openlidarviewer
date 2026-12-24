/**
 * noiseSurfaceControls.ts
 *
 * How the Analyse panel states returns classed as noise (7, 18) in the DSM and
 * the canopy height, and the DEM package option that leaves them out.
 */
import { el } from './dom';
import {
  demZipName, noiseEffect, NOISE_SURFACE_GAP_TEXT, type NoiseFreeSurface, type NoiseSurfaceInput,
} from '../terrain/surface/noiseFreeSurface';
import type { CanopyHeight } from '../terrain/surface/buildDsm';

/** The texts noise adds to the surface tiles. All empty when it changes no above-ground height. */
export interface NoiseHeightNote {
  /** Follows the maximum above-ground height, on the same line. */
  readonly afterMax: string;
  /** Its own line under the heights. */
  readonly line: string;
  /** Follows the canopy tile's caption. */
  readonly caption: string;
}

const NO_NOTE: NoiseHeightNote = { afterMax: '', line: '', caption: '' };

const count = (n: number): string => n.toLocaleString('en-US');
/** "1 return read has no class", "5 returns read have no class". */
const noClassText = (n: number): string => (n === 1 ? '1 return read has no class' : `${count(n)} returns read have no class`);

/** What the tiles say about noise beside the heights in `all`; `height` prints a height with its unit. */
export function noiseHeightNote(s: NoiseFreeSurface, all: Pick<CanopyHeight, 'p95HeightM' | 'maxHeightM'>, height: (v: number) => string): NoiseHeightNote {
  if (!s.available) {
    // The package option states that a scan has no classes to tell noise by.
    if (s.gap === 'no-classes' || s.gap === 'not-classified') return NO_NOTE;
    const line = s.noiseReturns
      ? `These heights may include returns classed as noise (7, 18). The maximum without them is not known. ${NOISE_SURFACE_GAP_TEXT[s.gap]}`
      : NOISE_SURFACE_GAP_TEXT[s.gap];
    return { afterMax: '', line, caption: s.noiseReturns ? '. May include returns classed as noise (7, 18).' : '' };
  }
  if (s.heightCellsChanged === 0) return NO_NOTE;
  const shown = (v: number): string => (Number.isFinite(v) ? height(v) : 'none');
  const max = shown(s.canopy.maxHeightM);
  const p95 = shown(s.canopy.p95HeightM);
  const cells = `${count(s.heightCellsChanged)} ${s.heightCellsChanged === 1 ? 'cell' : 'cells'}`;
  const noClass = s.noClassReturns ? ` ${noClassText(s.noClassReturns)}, and both figures keep ${s.noClassReturns === 1 ? 'it' : 'them'}.` : '';
  const caption = '. Includes returns classed as noise (7, 18).';
  if (max === shown(all.maxHeightM)) {
    const p95Note = p95 === shown(all.p95HeightM) ? '' : ` The p95 without them is ${p95}.`;
    return { afterMax: '', line: `Returns classed as noise (7, 18) change ${cells}. The maximum reads the same without them.${p95Note}${noClass}`, caption };
  }
  return {
    afterMax: ` · max without noise ${max}`,
    line: `The p95 and max include returns classed as noise (7, 18), which change ${cells}.${noClass}`,
    caption,
  };
}

const HELP = 'Writes the DSM and canopy height (CHM) without returns classed as noise. The DTM and evidence rasters stay the same.';

const LABEL_CLASS = 'olv-analyse-layer-toggle';
let helpIds = 0;

/**
 * "Leave out classified noise (7, 18)" for the DEM package. Off by default.
 * When it cannot run it stays focusable (aria-disabled) and its description
 * is the reason.
 */
export class DemNoiseOption {
  readonly check: HTMLInputElement;
  readonly elements: readonly HTMLElement[];
  private readonly _label: HTMLElement;
  private readonly _help: HTMLElement;
  private _available = false;
  /** The scan and result the choice was made for. */
  private _scanId: string | null = null;
  private _result: NoiseSurfaceInput | null = null;

  /** `onChange` runs after the user changes the choice. */
  constructor(onChange?: () => void) {
    this.check = document.createElement('input');
    this.check.type = 'checkbox';
    this.check.checked = false;
    this.check.addEventListener('click', (e) => { if (!this._available) e.preventDefault(); });
    this.check.addEventListener('change', () => onChange?.());
    this._label = el('label', { className: LABEL_CLASS });
    this._label.append(this.check, el('span', { text: 'Leave out classified noise (7, 18)' }));
    this._help = el('p', { className: 'olv-analyse-dem-option-help', text: HELP });
    this._help.id = `olv-dem-noise-help-${++helpIds}`;
    this.check.setAttribute('aria-describedby', this._help.id);
    this.elements = [this._label, this._help];
  }

  /** Forget the choice and the result it was made for. */
  clear(): void {
    this.check.checked = false;
    this._scanId = null;
    this._result = null;
  }

  /**
   * Offer the option for a result, or turn it off and say why it cannot run.
   * The choice stays for a new run of the same scan only.
   */
  update(result: NoiseSurfaceInput, scanId: string | null = null): void {
    if (result !== this._result && (scanId === null || scanId !== this._scanId)) this.check.checked = false;
    this._result = result;
    this._scanId = scanId;
    const e = noiseEffect(result);
    this._available = e.available;
    this.check.setAttribute('aria-disabled', String(!e.available));
    this._label.className = e.available ? LABEL_CLASS : `${LABEL_CLASS} is-unavailable`;
    if (!e.available) {
      this.check.checked = false;
      this._help.textContent = `Not available. ${NOISE_SURFACE_GAP_TEXT[e.gap]}`;
    } else {
      const same = e.noiseReturns === 0 ? ' No return read is classed as noise, so the heights are the same either way.' : '';
      const noClass = e.noClassReturns ? ` ${noClassText(e.noClassReturns)} and ${e.noClassReturns === 1 ? 'stays' : 'stay'} in.` : '';
      this._help.textContent = `${HELP}${same}${noClass}`;
    }
  }

  /** What the Export tab says beside the DEM package, or '' when the option is off. */
  exportNote(result: NoiseSurfaceInput): string {
    return this.appliesTo(result) ? 'Leaves out classified noise (7, 18), set in Contour Studio.' : '';
  }

  /** Whether to leave noise out of a package for this result. */
  appliesTo(result: NoiseSurfaceInput): boolean {
    return this.check.checked && noiseEffect(result).available;
  }

  /** The ZIP name of a DEM package written with or without noise. */
  zipName(basename: string, noiseLeftOut: boolean): string {
    return demZipName(basename, noiseLeftOut);
  }
}
