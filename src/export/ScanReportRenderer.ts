/**
 * ScanReportRenderer.ts
 *
 * Composites a small "scan report" card into the bottom-right corner of an
 * exported PNG so the artifact carries its own context — what the export is,
 * what cloud it was shot from, how big the scene was, what mode rendered it,
 * and when it was produced. Without this card, the four Studio modes
 * (especially Height Map / Intensity / Class Map) lose meaning the moment
 * the file leaves the viewer.
 *
 * The composite path: decode the snapshot Blob into a 2-D canvas, draw a
 * translucent card with a header + key-value rows, re-encode to a Blob. Pure
 * 2-D canvas drawing — no three.js, no WebGPU.
 *
 * Card position: bottom-right by default. The card auto-sizes to its
 * content and never exceeds 40% of the canvas width.
 */

import { cssColor, sheetTokens, type SheetRgb } from './sheetKit/tokens';
import { sheetStyle, type SheetStyleChoice } from './sheetKit/sessionStyle';
import { exportLocale } from '../i18n/exportLocale';
import { classScopeBannerText, localizeScanReport } from './localizeCard';

/** One row of the report — a label/value pair. */
export interface ScanReportRow {
  readonly label: string;
  readonly value: string;
}

/** The full set of fields the exporter feeds in. */
export interface ScanReportData {
  /** Bold title shown at the top of the card (mode label, e.g. "Height Map"). */
  readonly title: string;
  /** Scan name — defaults to the cloud filename. */
  readonly scanName: string;
  /** Key-value detail rows. Order is preserved. */
  readonly rows: readonly ScanReportRow[];
  /** Footer line — typically "OpenLiDARViewer · YYYY-MM-DD HH:MM". */
  readonly footer: string;
}

/** Card placement on the canvas. */
export type ScanReportCorner = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';

// Card sizing — all values are nudged 20% above the baseline baseline so
// the report reads clearly on a full-resolution export. Bumping these
// constants is the single knob; the rest of the layout is computed.
const PADDING = 19;       // 16 × 1.2
const TITLE_SIZE = 19;    // 16 × 1.2
const NAME_SIZE = 16;     // 13 × 1.2 (rounded up)
const ROW_SIZE = 14;      // 12 × 1.2 (rounded down)
const FOOTER_SIZE = 13;   // 11 × 1.2 (rounded up)
const ROW_GAP = 7;        //  6 × 1.2
const SECTION_GAP = 12;   // 10 × 1.2
/** The card's ink: Classic is the translucent dark card every earlier image carried. */
interface CardInk { readonly bg: string; readonly stroke: string; readonly primary: string; readonly secondary: string; readonly accent: string }
const CLASSIC_CARD: CardInk = {
  bg: 'rgba(10, 14, 22, 0.86)', stroke: 'rgba(255, 255, 255, 0.12)', primary: '#f4f6fa', secondary: '#a8b0bc', accent: '#4f9dff',
};

/** The card in a sheet style, so a Studio image matches the session's other exports. */
export function cardInk(style: SheetStyleChoice | null | undefined): CardInk {
  if (style !== 'light' && style !== 'dark') return CLASSIC_CARD;
  const t = sheetTokens(style);
  const rgba = (c: SheetRgb, a: number): string => `rgba(${c.map((v) => Math.round(v * 255)).join(', ')}, ${a})`;
  return { bg: rgba(t.panel, 0.9), stroke: rgba(t.rule, 1), primary: cssColor(t.ink), secondary: cssColor(t.dim), accent: cssColor(t.accent) };
}

/**
 * Decode a PNG Blob into an `HTMLImageElement` so a 2-D canvas can draw it.
 * Used internally by {@link composeScanReportOntoBlob} and exported so
 * callers can drive their own compositing.
 */
export function blobToImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (e) => {
      URL.revokeObjectURL(url);
      reject(new Error(`blobToImage: failed to decode (${String(e)})`));
    };
    img.src = url;
  });
}

/**
 * Measure the card layout — width and height in pixels — without drawing.
 * Useful both for the layout pass below and for callers that want to know
 * how much space the card will take before positioning anchors.
 */
export function measureScanReport(
  ctx: CanvasRenderingContext2D,
  data: ScanReportData,
  options: { maxWidth?: number } = {},
): { width: number; height: number; rowLayout: number[] } {
  ctx.save();
  ctx.font = `600 ${TITLE_SIZE}px system-ui, -apple-system, sans-serif`;
  const titleW = ctx.measureText(data.title).width;
  ctx.font = `${NAME_SIZE}px system-ui, -apple-system, sans-serif`;
  const nameW = ctx.measureText(data.scanName).width;
  ctx.font = `${ROW_SIZE}px system-ui, -apple-system, sans-serif`;
  // Each row is `label: value` with the value right-aligned. The widest
  // label + the widest value (plus a separator gap) drive the card width.
  let labelMax = 0;
  let valueMax = 0;
  const rowLayout: number[] = [];
  for (const row of data.rows) {
    const lw = ctx.measureText(`${row.label}`).width;
    const vw = ctx.measureText(`${row.value}`).width;
    if (lw > labelMax) labelMax = lw;
    if (vw > valueMax) valueMax = vw;
    rowLayout.push(lw);
  }
  ctx.font = `${FOOTER_SIZE}px system-ui, -apple-system, sans-serif`;
  const footerW = ctx.measureText(data.footer).width;
  ctx.restore();

  // Row width = label + gap + value, with at least 14 px gap between them.
  // 29 = 24 × 1.2 — the label-to-value gap scales with the rest of the card.
  const rowWidth = labelMax + 29 + valueMax;
  const contentWidth = Math.max(titleW, nameW, rowWidth, footerW);
  let width = contentWidth + PADDING * 2;
  if (options.maxWidth && width > options.maxWidth) width = options.maxWidth;

  // Vertical layout: padding + title + name + section-gap + rows + section-gap + footer + padding.
  const rowsHeight = data.rows.length === 0
    ? 0
    : data.rows.length * ROW_SIZE + (data.rows.length - 1) * ROW_GAP;
  const height =
    PADDING +
    TITLE_SIZE +
    4 +
    NAME_SIZE +
    SECTION_GAP +
    rowsHeight +
    SECTION_GAP +
    FOOTER_SIZE +
    PADDING;

  return { width, height, rowLayout };
}

/**
 * Draw the report card into `ctx` at the requested corner of the canvas.
 * `ctx.canvas` provides the canvas bounds we anchor against.
 */
export function drawScanReport(
  ctx: CanvasRenderingContext2D,
  data: ScanReportData,
  corner: ScanReportCorner = 'bottom-right',
  margin = 24,
  style: SheetStyleChoice | null = null,
): void {
  const ink = cardInk(style);
  // Cap the card at 48% of the canvas width (was 40%) — the Studio
  // 20%-larger card needs the extra headroom on narrower viewports.
  const maxCardWidth = Math.floor(ctx.canvas.width * 0.48);
  const { width, height } = measureScanReport(ctx, data, { maxWidth: maxCardWidth });

  // Anchor the card to the requested corner with a `margin` inset.
  let x = ctx.canvas.width - width - margin;
  let y = ctx.canvas.height - height - margin;
  if (corner === 'bottom-left') x = margin;
  if (corner === 'top-right') y = margin;
  if (corner === 'top-left') { x = margin; y = margin; }

  ctx.save();

  // Card background — rounded translucent dark with a 1-px hairline border.
  ctx.fillStyle = ink.bg;
  ctx.strokeStyle = ink.stroke;
  ctx.lineWidth = 1;
  roundRect(ctx, x, y, width, height, 8);
  ctx.fill();
  ctx.stroke();

  // Accent stripe down the left edge — visual cue this is the report card.
  ctx.fillStyle = ink.accent;
  ctx.fillRect(x, y, 3, height);

  // Title (bold).
  let cy = y + PADDING + TITLE_SIZE;
  ctx.fillStyle = ink.primary;
  ctx.font = `600 ${TITLE_SIZE}px system-ui, -apple-system, sans-serif`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillText(data.title, x + PADDING, cy);

  // Scan name (secondary).
  cy += 4 + NAME_SIZE;
  ctx.fillStyle = ink.secondary;
  ctx.font = `${NAME_SIZE}px system-ui, -apple-system, sans-serif`;
  // Truncate the name if it overflows.
  const nameMax = width - PADDING * 2;
  let name = data.scanName;
  if (ctx.measureText(name).width > nameMax) {
    while (name.length > 4 && ctx.measureText(`${name}…`).width > nameMax) {
      name = name.slice(0, -1);
    }
    name = `${name}…`;
  }
  ctx.fillText(name, x + PADDING, cy);

  // Rows — left-aligned label, right-aligned value.
  cy += SECTION_GAP;
  ctx.font = `${ROW_SIZE}px system-ui, -apple-system, sans-serif`;
  for (const row of data.rows) {
    cy += ROW_SIZE;
    ctx.fillStyle = ink.secondary;
    ctx.textAlign = 'left';
    ctx.fillText(row.label, x + PADDING, cy);
    ctx.fillStyle = ink.primary;
    ctx.textAlign = 'right';
    ctx.fillText(row.value, x + width - PADDING, cy);
    cy += ROW_GAP;
  }
  // Undo the trailing ROW_GAP so the section spacing is correct below.
  if (data.rows.length > 0) cy -= ROW_GAP;

  // Footer (small, secondary, left-aligned).
  cy += SECTION_GAP + FOOTER_SIZE;
  ctx.fillStyle = ink.secondary;
  ctx.font = `${FOOTER_SIZE}px system-ui, -apple-system, sans-serif`;
  ctx.textAlign = 'left';
  ctx.fillText(data.footer, x + PADDING, cy);

  ctx.restore();
}

/**
 * The full compositing pipeline used by every Studio exporter: take a PNG
 * Blob (the WYSIWYG snapshot from `adapter.snapshot()`), decode it onto a
 * 2-D canvas, draw the scan report in the requested corner, re-encode to a
 * PNG Blob.
 *
 * Robustness: if the Blob fails to decode (rare — browser-side issue) the
 * function returns the input Blob unchanged rather than throwing, so an
 * export that succeeded at the GL layer still produces an artifact even if
 * the report compositing breaks.
 */
export async function composeScanReportOntoBlob(
  source: Blob,
  data: ScanReportData,
  corner: ScanReportCorner = 'bottom-right',
): Promise<Blob> {
  let img: HTMLImageElement;
  try {
    img = await blobToImage(source);
  } catch (err) {
    console.warn('[export] scan-report composite skipped — image decode failed:', err);
    return source;
  }

  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return source;
  ctx.drawImage(img, 0, 0);
  // In the session's sheet style and export language, as the other drawn exports are.
  drawScanReport(ctx, localizeScanReport(data, exportLocale()), corner, 24, sheetStyle());

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      // A scratch canvas: give its pixels back now (iOS counts canvas memory until collection).
      canvas.width = 0; canvas.height = 0;
      if (b) resolve(b);
      else reject(new Error('composeScanReportOntoBlob: canvas.toBlob returned null'));
    }, 'image/png');
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Class-scope banner (escape-hatch closure for filtered raster exports)
// ─────────────────────────────────────────────────────────────────────────────

const BANNER_BG = 'rgba(180, 90, 20, 0.92)';   // amber — reads as a caveat
const BANNER_TEXT = '#ffffff';
const BANNER_FONT_SIZE = 16;
const BANNER_PAD_X = 16;
const BANNER_PAD_Y = 9;
const BANNER_MARGIN = 18;

/**
 * Draw a class-scope caveat banner across the top-centre of the canvas — e.g.
 * "Class filter active — Ground + Building · 2 of 5 classes". Called by the
 * Studio compose path only while a filter hides at least one class, so a
 * filtered raster carries its own disclosure and can't masquerade as a
 * full-cloud image. Pure 2-D canvas drawing — no three.js, no WebGPU.
 */
export function drawClassScopeBanner(
  ctx: CanvasRenderingContext2D,
  scopeStamp: string,
): void {
  const stamp = scopeStamp.trim();
  if (stamp.length === 0) return; // full / unfiltered view — draw nothing.
  const label = classScopeBannerText(stamp, exportLocale());

  ctx.save();
  ctx.font = `600 ${BANNER_FONT_SIZE}px system-ui, -apple-system, sans-serif`;
  const textW = ctx.measureText(label).width;
  const bannerW = Math.min(
    textW + BANNER_PAD_X * 2,
    Math.max(0, ctx.canvas.width - BANNER_MARGIN * 2),
  );
  const bannerH = BANNER_FONT_SIZE + BANNER_PAD_Y * 2;
  const x = Math.round((ctx.canvas.width - bannerW) / 2);
  const y = BANNER_MARGIN;

  // Pill background with a hairline border, mirroring the report card chrome.
  ctx.fillStyle = BANNER_BG;
  ctx.strokeStyle = CLASSIC_CARD.stroke;
  ctx.lineWidth = 1;
  roundRect(ctx, x, y, bannerW, bannerH, 8);
  ctx.fill();
  ctx.stroke();

  // Centred label, truncated with an ellipsis if it would overflow the pill.
  ctx.fillStyle = BANNER_TEXT;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const maxText = bannerW - BANNER_PAD_X * 2;
  let drawn = label;
  if (ctx.measureText(drawn).width > maxText) {
    while (drawn.length > 4 && ctx.measureText(`${drawn}…`).width > maxText) {
      drawn = drawn.slice(0, -1);
    }
    drawn = `${drawn}…`;
  }
  ctx.fillText(drawn, ctx.canvas.width / 2, y + bannerH / 2 + 1);
  ctx.restore();
}

/** The credits the drawn sources ask for, small at the bottom right, whole: the type shrinks to fit the image. */
function drawSourceCredits(ctx: CanvasRenderingContext2D, credits: readonly string[]): void {
  const room = ctx.canvas.width - 2 * CREDIT_PAD;
  credits.forEach((c, i) => {
    ctx.save();
    const font = (px: number): string => `500 ${px}px system-ui, -apple-system, sans-serif`;
    ctx.font = font(CREDIT_FONT);
    const size = Math.max(6, Math.min(CREDIT_FONT, (CREDIT_FONT * room) / Math.max(1, ctx.measureText(c).width)));
    ctx.font = font(size);
    const w = ctx.measureText(c).width, y = ctx.canvas.height - CREDIT_PAD - (credits.length - 1 - i) * (CREDIT_FONT + 8);
    ctx.fillStyle = 'rgba(8, 12, 22, 0.72)';
    ctx.fillRect(ctx.canvas.width - CREDIT_PAD - w - 6, y - size - 4, w + 12, size + 8);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(c, ctx.canvas.width - CREDIT_PAD, y);
    ctx.restore();
  });
}
const CREDIT_FONT = 13;
const CREDIT_PAD = 12;

/**
 * Compose a class-scope banner onto a PNG Blob — decode, draw the banner,
 * re-encode. The Studio export pipeline calls this after the scan-report card
 * is composited, but only while a filter is active. With an empty stamp the
 * input Blob is returned unchanged, so an unfiltered export is byte-identical
 * to before. Decode failures return the input Blob (an export that succeeded
 * at the GL layer still produces an artifact).
 */
export async function composeClassScopeBannerOntoBlob(
  source: Blob,
  scopeStamp: string,
  credits: readonly string[] = [],
): Promise<Blob> {
  if (scopeStamp.trim().length === 0 && credits.length === 0) return source;

  let img: HTMLImageElement;
  try {
    img = await blobToImage(source);
  } catch (err) {
    console.warn('[export] class-scope banner skipped — image decode failed:', err);
    return source;
  }

  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx) return source;
  ctx.drawImage(img, 0, 0);
  drawClassScopeBanner(ctx, scopeStamp);
  drawSourceCredits(ctx, credits);

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      // A scratch canvas: give its pixels back now (iOS counts canvas memory until collection).
      canvas.width = 0; canvas.height = 0;
      if (b) resolve(b);
      else reject(new Error('composeClassScopeBannerOntoBlob: canvas.toBlob returned null'));
    }, 'image/png');
  });
}

/**
 * Helper — a rounded-corner rect path for `fill` + `stroke`. Inline here so
 * the ScanReportRenderer is self-contained.
 */
function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * Pretty-print a number with locale separators, capped to a sensible
 * precision. Exporters use this to format point counts in the report.
 */
export function formatInt(n: number): string {
  return n.toLocaleString('en-US');
}

/**
 * Format a metre value with appropriate precision: km for big footprints,
 * m for moderate, cm for fine. Exporters use this for footprint dimensions.
 */
export function formatMetres(m: number): string {
  if (m >= 1000) return `${(m / 1000).toFixed(2)} km`;
  if (m >= 10) return `${m.toFixed(1)} m`;
  if (m >= 1) return `${m.toFixed(2)} m`;
  return `${(m * 100).toFixed(1)} cm`;
}

/** Coarse linear unit a scan's coordinates are expressed in. */
export type LinearUnit = 'metre' | 'foot' | 'unknown';

/**
 * Resolve a CRS unit string (as returned by `adapter.crsLabel().unit` — e.g.
 * "metre", "US survey foot", "ft") to a coarse {@link LinearUnit}. An absent or
 * unrecognised unit collapses to `unknown`, which formats as metres (the
 * standing default), matching the map-sheet PDF's behaviour.
 */
export function linearUnitOf(unit: string | null | undefined): LinearUnit {
  if (!unit) return 'unknown';
  const u = unit.toLowerCase();
  if (u.includes('foot') || u.includes('feet') || u === 'ft') return 'foot';
  if (u.includes('met') || u === 'm') return 'metre';
  return 'unknown';
}

/**
 * Short axis label: `ft` for foot scans, `m` for metre scans, `units` when the
 * CRS did not resolve. An unresolved unit is not metres, and labelling it `m`
 * asserts a scale nobody verified — the same rule the vertical suffix helper
 * (`verticalUnitSuffix` in units.ts) applies on the vertical axis. `units`
 * keeps every call site printable; no label renders empty.
 */
export function linearUnitLabel(unit: LinearUnit): 'm' | 'ft' | 'units' {
  if (unit === 'foot') return 'ft';
  return unit === 'metre' ? 'm' : 'units';
}

/**
 * Format a length given in the scan's NATIVE units, labelled with the correct
 * unit. Coordinates are stored native (not pre-converted to metres), so a
 * foot-CRS value must read "ft", never "m". Foot values stay in feet (no km/cm
 * regrouping, which only makes sense for metres); metre units use the metre
 * formatter. An unresolved unit reads "units" and is not regrouped either —
 * km/cm prefixes would assert the metre scale the CRS never established,
 * matching {@link linearUnitLabel}.
 */
export function formatLinear(value: number, unit: LinearUnit): string {
  if (unit === 'foot') {
    return Math.abs(value) >= 10 ? `${value.toFixed(1)} ft` : `${value.toFixed(2)} ft`;
  }
  if (unit === 'unknown') {
    return Math.abs(value) >= 10 ? `${value.toFixed(1)} units` : `${value.toFixed(2)} units`;
  }
  return formatMetres(value);
}

/**
 * Format a signed ELEVATION in native CRS units — two decimals, sign kept.
 * `formatLinear` is for lengths (it switches to cm below 1 m and so would
 * print −7.86 m as "-786.0 cm"); a height on a datum is not a length.
 */
export function formatElevation(value: number, unit: LinearUnit): string {
  const suffix = unit === 'foot' ? 'ft' : unit === 'unknown' ? 'units' : 'm';
  return `${value.toFixed(2)} ${suffix}`;
}

/**
 * Format a YYYY-MM-DD HH:MM UTC timestamp, with the zone named. The footer
 * of every scan report. Pure function for testability.
 */
export function formatTimestamp(d: Date): string {
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(
    d.getUTCHours(),
  )}:${pad(d.getUTCMinutes())} UTC`;
}
