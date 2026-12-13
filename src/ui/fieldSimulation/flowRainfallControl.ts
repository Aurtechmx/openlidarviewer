/**
 * flowRainfallControl.ts — the Flow Pulse Lab's rainfall intensity and runoff
 * coefficient controls.
 *
 * Two sliders and a preset picker: rainfall intensity in mm/h (1 to 200,
 * default 25) and the rational method's runoff coefficient C (0.05 to 1),
 * with presets that are midpoints of published ranges. The control only
 * reports the setting; the Lab turns it into peak flows and the drawn network
 * (see `rationalDischarge.ts`). A line under the sliders says what the map
 * draws at this setting, or that the estimate is withheld.
 *
 * With a catchment outlet set, a small table under that line compares three
 * intensities at the outlet: the slider's, and two the user can edit, which
 * start at half and double it until edited. The area and C are stated once
 * above the rows; the map keeps drawing the slider's setting.
 */

import { el } from '../dom';
import {
  RAINFALL_MAX_MM_H, RAINFALL_MIN_MM_H, RAINFALL_STEP_MM_H, RUNOFF_C_MAX, RUNOFF_C_MIN, RUNOFF_C_STEP,
  RUNOFF_PRESETS, clampRainfall, compareIntensities, formatRunoffC, peakFlowCompareText, presetOf,
  type PeakFlowEstimate, type RainfallSetting,
} from '../../simulation/flowPulse/rationalDischarge';

/** What the comparison reads at the selected outlet. */
export interface RainfallComparisonSource {
  /** The area and C (or why the area is withheld), stated once above the rows. */
  readonly basis: string;
  /** The peak flow at the outlet for an intensity, at the same area and C. */
  readonly estimate: (intensityMmH: number) => PeakFlowEstimate;
}

export interface RainfallControl {
  readonly element: HTMLElement;
  /** The setting on the sliders now. */
  setting(): RainfallSetting;
  /** Show what the map draws at this setting, or that the estimate is withheld. */
  setNote(text: string, withheld: boolean): void;
  /** Compare rainfall at the selected outlet; null hides the comparison. */
  setComparison(source: RainfallComparisonSource | null): void;
}

/** An intensity as typed or shown: whole numbers plain, else one decimal. */
function intensityText(v: number): string {
  return String(Number(v.toFixed(1)));
}

/**
 * The comparison table: the slider's intensity, then two editable ones. Rows
 * carry their peak flow in m3/s as `data-q-m3s` for tests and tools.
 */
function buildComparison(current: () => number): { element: HTMLElement; render(source: RainfallComparisonSource | null): void } {
  const basis = el('p', { className: 'olv-flow-rain-compare-basis' });
  const initial = compareIntensities(current());
  const edited = [false, false];
  let source: RainfallComparisonSource | null = null;
  const inputs = initial.map((v, k) => {
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'olv-flow-rain-compare-input';
    input.min = String(RAINFALL_MIN_MM_H);
    input.max = String(RAINFALL_MAX_MM_H);
    input.step = 'any';
    input.value = intensityText(v);
    input.setAttribute('aria-label', `Rainfall to compare, row ${k + 2}, in mm/h`);
    input.addEventListener('input', () => {
      const n = Number(input.value);
      if (input.value.trim() === '' || !Number.isFinite(n)) return;
      edited[k] = true;
      render(source);
    });
    input.addEventListener('change', () => {
      // On leaving the field, show the value the row was computed at; a cleared
      // field goes back to following the slider.
      const n = Number(input.value);
      const typed = input.value.trim() !== '' && Number.isFinite(n);
      if (!typed) edited[k] = false;
      input.value = intensityText(clampRainfall({ intensityMmH: typed ? n : compareIntensities(current())[k]!, runoffC: 1 }).intensityMmH);
      render(source);
    });
    return input;
  });
  const cells = [0, 1, 2].map(() => ({ i: el('td', { className: 'olv-flow-rain-compare-i' }), q: el('td', { className: 'olv-flow-rain-compare-q' }) }));
  const rows = cells.map((c) => el('tr', { className: 'olv-flow-rain-compare-row' }, [c.i, c.q]));
  cells[1]!.i.append(inputs[0]!, ' mm/h');
  cells[2]!.i.append(inputs[1]!, ' mm/h');
  const table = el('table', { className: 'olv-flow-rain-compare-table' }, [
    el('thead', {}, [el('tr', {}, [el('th', { text: 'Rainfall' }), el('th', { text: 'Peak flow' })])]),
    el('tbody', {}, rows),
  ]);
  const element = el('div', { className: 'olv-flow-rain-compare' }, [basis, table]);
  element.hidden = true;

  /** The intensity a row reads: the slider for the first, else the typed value, clamped. */
  const intensityAt = (k: number): number => {
    if (k === 0) return current();
    const input = inputs[k - 1]!;
    const n = Number(input.value);
    const fallback = compareIntensities(current())[k - 1]!;
    return clampRainfall({ intensityMmH: Number.isFinite(n) && input.value.trim() !== '' ? n : fallback, runoffC: 1 }).intensityMmH;
  };

  function render(next: RainfallComparisonSource | null): void {
    source = next;
    element.hidden = next === null;
    if (!next) return;
    // Until edited, the extra rows follow half and double the slider.
    const fresh = compareIntensities(current());
    inputs.forEach((input, k) => { if (!edited[k]) input.value = intensityText(fresh[k]!); });
    basis.textContent = `Compare rainfall at this outlet: ${next.basis.replace(/\.$/, '')}.`;
    cells[0]!.i.textContent = `${intensityText(current())} mm/h (current)`;
    cells.forEach((c, k) => {
      const e = next.estimate(intensityAt(k));
      c.q.textContent = peakFlowCompareText(e);
      if (e.ok) rows[k]!.dataset.qM3s = String(e.qM3s);
      else delete rows[k]!.dataset.qM3s;
    });
  }
  return { element, render };
}

const CUSTOM = 'custom';

/** A labelled range input with its value read out beside it. */
function slider(
  label: string, aria: string, tip: string, min: number, max: number, step: number, value: number,
): { row: HTMLElement; input: HTMLInputElement; out: HTMLElement } {
  const input = document.createElement('input');
  input.type = 'range';
  input.className = 'olv-flow-rain-slider';
  input.setAttribute('aria-label', aria);
  input.setAttribute('data-tip', tip);
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.value = String(value);
  const out = el('output', { className: 'olv-flow-rain-value' });
  const row = el('label', { className: 'olv-flow-rain-row' }, [
    el('span', { className: 'olv-flow-rain-label', text: label }),
    input,
    out,
  ]);
  return { row, input, out };
}

/** Build the control; `onChange` runs on every slider or picker move. */
export function buildRainfallControl(initial: RainfallSetting, onChange: (s: RainfallSetting) => void): RainfallControl {
  let current = clampRainfall(initial);
  const intensity = slider(
    'Rainfall intensity', 'Rainfall intensity in millimetres per hour',
    'Rain falling evenly over the catchment, in mm per hour. Lines show where the estimated peak flow reaches 1 L/s.',
    RAINFALL_MIN_MM_H, RAINFALL_MAX_MM_H, RAINFALL_STEP_MM_H, current.intensityMmH,
  );
  const coefficient = slider(
    'Runoff coefficient C', 'Runoff coefficient C, the share of rain that becomes flow',
    'The share of rain that becomes flow; it lumps infiltration and other losses. Presets are midpoints of published ranges.',
    RUNOFF_C_MIN, RUNOFF_C_MAX, RUNOFF_C_STEP, current.runoffC,
  );
  const picker = document.createElement('select');
  picker.className = 'olv-flow-rain-preset';
  picker.setAttribute('aria-label', 'Ground cover preset for C');
  picker.setAttribute('data-tip', 'Pick a ground cover to set C to the midpoint of its published range.');
  for (const p of RUNOFF_PRESETS) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = `${p.label} (C ${formatRunoffC(p.c)})`;
    picker.append(o);
  }
  const custom = document.createElement('option');
  custom.value = CUSTOM;
  custom.textContent = 'Custom C';
  picker.append(custom);
  const presetSource = el('p', { className: 'olv-flow-rain-source' });
  const note = el('p', { className: 'olv-flow-rain-note' });
  const comparison = buildComparison(() => current.intensityMmH);

  const sync = (): void => {
    intensity.out.textContent = `${Math.round(current.intensityMmH)} mm/h`;
    coefficient.out.textContent = `C ${formatRunoffC(current.runoffC)}`;
    const p = presetOf(current);
    picker.value = p ? p.id : CUSTOM;
    presetSource.textContent = p
      ? `${p.label}: C ${p.range[0]} to ${p.range[1]} (${p.source}); the midpoint is used.`
      : 'C set by hand.';
  };
  const commit = (next: RainfallSetting): void => {
    current = clampRainfall(next);
    sync();
    onChange(current);
  };

  intensity.input.addEventListener('input', () => commit({ ...current, intensityMmH: Number(intensity.input.value) }));
  coefficient.input.addEventListener('input', () => commit({ ...current, runoffC: Number(coefficient.input.value), presetId: null }));
  picker.addEventListener('change', () => {
    const p = RUNOFF_PRESETS.find((x) => x.id === picker.value);
    if (!p) { sync(); return; }
    coefficient.input.value = String(p.c);
    commit({ ...current, runoffC: p.c, presetId: p.id });
  });
  sync();

  const element = el('fieldset', { className: 'olv-flow-rain' }, [
    el('legend', { className: 'olv-flow-rain-title', text: 'Rainfall (optional, for the peak-flow estimate)' }),
    intensity.row,
    el('div', { className: 'olv-flow-rain-row' }, [
      el('span', { className: 'olv-flow-rain-label', text: 'Ground cover' }),
      picker,
    ]),
    coefficient.row,
    presetSource,
    note,
    comparison.element,
  ]);

  return {
    element,
    setting: () => current,
    setNote(text, withheld) {
      note.textContent = text;
      note.dataset.withheld = withheld ? 'true' : 'false';
      intensity.input.disabled = withheld;
      coefficient.input.disabled = withheld;
      picker.disabled = withheld;
    },
    setComparison: (source) => comparison.render(source),
  };
}
