/**
 * profileStationView.ts: the returns behind one station of the profile in the
 * Profile Workbench. A pick marks them on a surface of its own over the plot
 * and states in words how the station height was made.
 *
 * Nothing here is exported, saved or put on a sheet. The marks are painted on
 * a pick and when the plot's box changes, never on a pointer move.
 */
import { heightLabel, type VerticalReference } from '../geo/height';
import { DEGENERATE_HORIZONTAL_LENGTH } from '../render/measure/profileGeometry';
import { formatStation } from '../render/measure/profileSummary';
import { formatCount } from '../render/measure/profileProvenance';
import { accountForStation, type StationAccount } from '../render/measure/profileStationReads';
import { profileDataToScreen, profileScreenToData } from '../render/measure/profileViewTransform';
import { watchComparison, type ComparisonWatch } from './groundComparisonWatch';
import type { FootKind } from '../render/measure/format';
import type { ProfileSectionResult } from '../render/measure/profileSectionSeam';
import type { ProfileChartSample, UnitSystem, Vec3 } from '../render/measure/types';
import type { ProfileWorkbenchStations } from '../ui/ProfileWorkbench';
import type { WorkbenchPlotFrame } from './profileWorkbenchSection';

/** The stations of a profile. A new sampling gives a new `samples` array. */
export interface ProfileStationSeries {
  readonly samples: readonly ProfileChartSample[];
  /** The percentile they were reduced with, 0 to 100, or null when not recorded. */
  readonly percentile: number | null;
}

/** How the dock writes a chainage and a height. */
export interface StationUnits {
  readonly unitToMetres: number | null;
  readonly system: UnitSystem;
  readonly foot: FootKind;
  readonly heightUnit: string | null;
  readonly reference: VerticalReference;
  /** Added to a project-frame height, as the plot adds it. */
  readonly datum: number;
}

const LINE_CHANGED = 'The line or corridor changed after this section was read. Re-read the section, then pick a station.';
const ENDED = 'The station was let go: the profile, its corridor or the visible scans changed. Pick a station again.';
const NO_STATIONS = 'This profile has no stations.';

/** What one station was made from, in words. `fileRead` is whether Read from the file can read the corridor. */
export function stationText(series: ProfileStationSeries, index: number, account: StationAccount, units: StationUnits, fileRead = false): string {
  const at = series.samples[index]!;
  const chainage = units.unitToMetres !== null
    ? formatStation(at.distance * units.unitToMetres, units.system, units.foot)
    : `chainage ${at.distance.toFixed(3)}`;
  const num = (h: number): string => (h + units.datum).toFixed(3);
  const where = `Station ${index + 1} of ${series.samples.length} at ${chainage}.`;
  const height = Number.isFinite(at.height) ? `${heightLabel(units.reference)} ${num(at.height)}${units.heightUnit ? ` ${units.heightUnit}` : ''}` : null;
  if (account.state === 'unstated') {
    // A saved profile can lack the percentile or the counts.
    const why = at.count == null ? 'this profile records no return count for the station'
      : series.percentile === null ? 'this profile records no percentile'
      : `the returns read for this section do not give exactly this height and count${fileRead ? '. Read from the file gives the returns of every station' : ''}`;
    return `${where} ${height ? `${height}. ` : ''}Its returns cannot be stated: ${why}.`;
  }
  const left = `Left out: ${formatCount(account.leftByClass)} by class, ${account.withheld === null ? 'Withheld not known' : `${formatCount(account.withheld)} Withheld`}.`;
  if (account.state === 'empty' || !account.between) return `${where} It has no returns. ${left}`;
  const [lo, hi] = account.between, n = account.members.length;
  const from = lo.rank === hi.rank
    ? `the height at rank ${formatCount(lo.rank)}`
    : `between ${num(lo.height)} (rank ${formatCount(lo.rank)}) and ${num(hi.height)} (rank ${formatCount(hi.rank)})`;
  return `${where} ${height}: percentile ${series.percentile} of ${formatCount(n)} ${n === 1 ? 'return' : 'returns'}, ${from}, ranked from the smallest height. ${left}`;
}

/** Said when scans whose returns are in the section are hidden. */
function hiddenText(names: readonly string[]): string {
  return names.length === 0 ? '' : ` This section includes returns of ${names.length === 1 ? 'a hidden scan' : 'hidden scans'}: ${names.join(', ')}.`;
}

/** The 2D operations the marks use. */
interface MarkContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  globalAlpha: number;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
}

const BAND_COLOUR = 'rgb(255, 255, 255)';
const RETURN_COLOUR = 'rgb(255, 122, 217)';
/** Side of a marked return, CSS pixels: larger than a plotted one, so the mark is not colour alone. */
const RETURN_PX = 4;

export interface StationViewOptions {
  readonly section: ProfileSectionResult;
  /** The line and corridor the section was read along. */
  readonly line: { readonly a: Vec3; readonly b: Vec3; readonly corridorWidth: number | null };
  /** The line and corridor the profile has, or null when the profile is gone. */
  readonly lineNow: () => StationViewOptions['line'] | null;
  readonly series: () => ProfileStationSeries | null;
  /** Changes when a scan is shown, hidden, opened or closed. */
  readonly sourcesKey: () => string;
  /** Names of the scans with returns in the section that are hidden. */
  readonly hiddenScans: () => readonly string[];
  /** Whether the section is of loaded streamed points and Read from the file can read the corridor. */
  readonly fileReadOffered: () => boolean;
  readonly units: () => StationUnits;
  readonly frame: () => WorkbenchPlotFrame | null;
  readonly panel: ProfileWorkbenchStations;
  readonly canvas: HTMLElement;
  /** Subscribe to clicks on the plot, in its own CSS pixels. */
  readonly onClick: (pick: (x: number, y: number) => void) => () => void;
}

export interface StationView {
  /** Write and draw the picked station again: the units or the plot's box changed. */
  refresh(): void;
  /** Let the picked station go. */
  clear(): void;
  release(): void;
}

/** Wire the station picks of one section to its panel. */
export function attachStationView(o: StationViewOptions): StationView {
  const { section, panel } = o;
  let on = false;
  let picked: { readonly index: number; readonly series: ProfileStationSeries; readonly account: StationAccount } | null = null;
  let watch: ComparisonWatch | null = null;
  let marked = false;

  const lineKey = (l: StationViewOptions['line'] | null): string => JSON.stringify(l && [l.a, l.b, l.corridorWidth]);
  const readAlong = lineKey(o.line);

  function paint(): void {
    if (!picked && !marked) return;
    const { canvas } = panel;
    const ctx = canvas.getContext('2d') as MarkContext | null;
    if (!ctx) return;
    // Cleared whole and without a frame: a plot composed while collapsed has none.
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    marked = false;
    const frame = o.frame();
    if (!picked || !frame) return;
    const { width, height } = frame.viewport;
    const dpr = frame.viewport.devicePixelRatio;
    const w = Math.max(1, Math.round(width * dpr)), h = Math.max(1, Math.round(height * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    marked = true;
    const { index, series, account } = picked;
    const at = series.samples[index]!;
    const length = section.frame.horizontalLength, half = length / (series.samples.length - 1) / 2;
    const { datum } = o.units();
    const p = new Float64Array(2);
    const x = (chainage: number): number => { profileDataToScreen(frame.view, frame.viewport, chainage, 0, p); return p[0]!; };
    ctx.fillStyle = BAND_COLOUR;
    ctx.globalAlpha = 0.12;
    const left = x(Math.max(0, at.distance - half));
    ctx.fillRect(left, 0, Math.max(1, x(Math.min(length, at.distance + half)) - left), height);
    ctx.globalAlpha = 0.8;
    ctx.fillRect(x(at.distance) - 0.5, 0, 1, height);
    const reads = section.stationReads;
    if (account.state !== 'used' || !reads) return;
    ctx.fillStyle = RETURN_COLOUR;
    ctx.globalAlpha = 1;
    // One mark per pixel: a dense station holds far more returns than its band has pixels.
    const cols = Math.ceil(width) + 1, done = new Uint8Array(cols * (Math.ceil(height) + 1));
    for (const i of account.members) {
      profileDataToScreen(frame.view, frame.viewport, reads.chainage[i]!, reads.height[i]! + datum, p);
      const px = Math.round(p[0]!), py = Math.round(p[1]!);
      if (px < 0 || py < 0 || px > width || py > height || done[py * cols + px]) continue;
      done[py * cols + px] = 1;
      ctx.fillRect(px - RETURN_PX / 2, py - RETURN_PX / 2, RETURN_PX, RETURN_PX);
    }
    // The station height, across the band.
    profileDataToScreen(frame.view, frame.viewport, at.distance, at.height + datum, p);
    ctx.fillStyle = BAND_COLOUR;
    ctx.fillRect(p[0]! - 9, p[1]! - 1, 18, 2);
  }

  function letGo(text: string | null): void {
    watch?.stop();
    watch = null;
    picked = null;
    panel.say(text);
    paint();
  }

  function pick(index: number): void {
    const series = o.series();
    if (!series || series.samples.length < 2 || section.frame.horizontalLength < DEGENERATE_HORIZONTAL_LENGTH) return letGo(NO_STATIONS);
    if (lineKey(o.lineNow()) !== readAlong) return letGo(LINE_CHANGED);
    if (!section.stationReads) return letGo(null);
    const i = Math.min(series.samples.length - 1, Math.max(0, index));
    watch?.stop();
    picked = { index: i, series, account: accountForStation(series.samples, i, series.percentile, section.frame, section.stationReads) };
    const sources = o.sourcesKey();
    watch = watchComparison(() => {
      const live = o.series();
      return live?.samples === series.samples && live.percentile === series.percentile && lineKey(o.lineNow()) === readAlong && o.sourcesKey() === sources ? null : ENDED;
    }, letGo);
    refresh();
  }

  function step(by: 1 | -1): void {
    // A pick whose profile has changed is let go, not stepped from.
    if (watch?.check()) return;
    pick(picked ? picked.index + by : by > 0 ? 0 : (o.series()?.samples.length ?? 1) - 1);
  }

  function refresh(): void {
    if (picked) panel.say(stationText(picked.series, picked.index, picked.account, o.units(), o.fileReadOffered()) + hiddenText(o.hiddenScans()));
    paint();
  }

  const onKey = (ev: Event): void => {
    const { key } = ev as KeyboardEvent;
    if (!on || (key !== 'PageDown' && key !== 'PageUp')) return;
    ev.preventDefault();
    step(key === 'PageDown' ? 1 : -1);
  };
  o.canvas.addEventListener('keydown', onKey);
  const offClick = o.onClick((x, y) => {
    const frame = o.frame(), series = o.series();
    if (!on || !frame) return;
    const at = new Float64Array(2);
    profileScreenToData(frame.view, frame.viewport, x, y, at);
    pick(Math.round((at[0]! / section.frame.horizontalLength) * ((series?.samples.length ?? 1) - 1)));
  });
  panel.bind({
    toggle: (shown) => {
      on = shown;
      if (!on) letGo(null);
    },
    step,
  });

  return {
    refresh,
    clear: () => letGo(null),
    release: () => {
      letGo(null);
      panel.bind(null);
      o.canvas.removeEventListener('keydown', onKey);
      offClick();
    },
  };
}
