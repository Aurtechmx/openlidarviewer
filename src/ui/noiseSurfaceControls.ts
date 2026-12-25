/**
 * noiseSurfaceControls.ts
 *
 * How the Analyse panel states returns classed as noise (7, 18) in the DSM and
 * the canopy height, and the DEM package option that leaves them out.
 */
import { el } from './dom';
import {
  CLASS_ORIGIN_TEXT, demZipName, noiseEffect, noiseLeaveOutGap, NOISE_SURFACE_GAP_TEXT, type NoiseEffect, type NoiseFreeSurface, type NoiseSurfaceInput,
} from '../terrain/surface/noiseFreeSurface';
import type { CanopyHeight } from '../terrain/surface/buildDsm';
import type { SurfacePolicy } from '../terrain/export/surfacePolicyRecord';
import type { ClassOrigin } from '../model/PointCloud';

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

/** The height the canopy tile gives its last colour, and what its caption says when that is not the maximum. */
export interface CanopyScale {
  readonly top: number;
  readonly note: string;
}

/**
 * The colour scale of the canopy tile. It ends at the maximum without returns
 * classed as noise where that is known and lower, so a stray return does not
 * leave the rest of the map in one colour. Otherwise it ends at the maximum.
 */
export function canopyScale(s: NoiseFreeSurface, all: Pick<CanopyHeight, 'maxHeightM'>, height: (v: number) => string): CanopyScale {
  const max = Number.isFinite(all.maxHeightM) && all.maxHeightM > 0 ? all.maxHeightM : 1;
  const free = s.available ? s.canopy.maxHeightM : NaN;
  if (!(free > 0 && free < max)) return { top: max, note: '' };
  return { top: free, note: ` Colours run from 0 to ${height(free)}, the maximum without them. Higher cells have the last colour.` };
}

const HELP = 'Writes the DSM and height above ground (CHM) without returns classed as noise. The DTM and evidence rasters stay the same.';

/** What leaving noise out changes in the surface of a result. */
function effectText(e: Extract<NoiseEffect, { available: true }>): string {
  if (e.noiseReturns === 0) return 'No return read is classed as noise, so the heights are the same either way.';
  const high = e.highNoiseReturns ?? 0;
  const kept = e.cellsChanged - e.noiseOnlyCells;
  return `Returns left out: ${count(e.noiseReturns - high)} of class 7 and ${count(high)} of class 18. DSM cells with another height: ${count(kept)}. DSM cells left with no height: ${count(e.noiseOnlyCells)}.`;
}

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
  private _origin: ClassOrigin | null = null;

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
    this._origin = null;
  }

  /** Where the classes of the result came from. */
  setClassOrigin(origin: ClassOrigin | null): void {
    this._origin = origin;
    if (this._result) this.update(this._result, this._scanId);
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
    const gap = noiseLeaveOutGap(e);
    this._available = gap === null;
    this.check.setAttribute('aria-disabled', String(!this._available));
    this._label.className = this._available ? LABEL_CLASS : `${LABEL_CLASS} is-unavailable`;
    if (gap !== null || !e.available) {
      this.check.checked = false;
      this._help.textContent = `Not available. ${NOISE_SURFACE_GAP_TEXT[gap ?? 'not-recorded']}`;
    } else {
      this._help.textContent = [HELP, effectText(e), this._origin ? CLASS_ORIGIN_TEXT[this._origin] : ''].filter(Boolean).join(' ');
    }
  }

  /** What the Export tab says beside the DEM package, or '' when the option is off. */
  exportNote(result: NoiseSurfaceInput): string {
    return this.appliesTo(result) ? 'Leaves out classified noise (7, 18), set in Contour Studio.' : '';
  }

  /** Whether to leave noise out of a package for this result. */
  appliesTo(result: NoiseSurfaceInput): boolean {
    return this.check.checked && noiseLeaveOutGap(noiseEffect(result)) === null;
  }

  /** Which returns the DSM and CHM of a package for this result keep. */
  policyFor(result: NoiseSurfaceInput): SurfacePolicy {
    return this.appliesTo(result) ? 'exclude-noise-7-18' : 'all-returns';
  }

  /** The ZIP name of a DEM package written under `policy`. */
  zipName(basename: string, policy: SurfacePolicy): string {
    return demZipName(basename, policy);
  }
}
