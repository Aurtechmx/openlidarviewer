/**
 * ReportPdfRenderer.ts
 *
 * The pdf-lib-bound PDF emission. Takes a typed `ReportInputs` + a
 * `ReportTemplate` (sections in order), walks the section list, and
 * produces the final PDF Blob.
 *
 * The renderer is **layout-bounded** — each section knows its rough
 * height needs and can request a new page when it overflows, and every
 * wrapped line of text checks its own room (`drawLines`), so a long field
 * breaks across pages instead of running below the footer. The layout is
 * hand-tuned (no full paragraph reflow).
 *
 * Pure of DOM; pdf-lib gives us PDF bytes that we wrap in a Blob.
 * Tests pin the pure-data section builders; the actual render is
 * exercised by the live-build smoke check.
 */

import { PDFDocument, StandardFonts, rgb, type PDFPage, type PDFFont, type PDFImage } from 'pdf-lib';
import { embedSheetFonts } from '../export/sheetKit/fonts';
import type {
  ReportInputs,
  ReportResult,
  ReportSectionId,
  ReportTemplate,
  ReportTemplateId,
  ReportVisualAsset,
} from './types';
import {
  effectiveBranding,
  parseAccentColor,
  resolveTheme,
  isSheetTheme,
  isSheetPalette,
  type ParsedColor,
  type ReportThemePalette,
} from './ReportBranding';
import { buildIdentityLabel } from '../build/buildIdentity';
import { describeAnnotationGroups } from '../render/annotate/annotationClustering';
import type { AnnotationType } from '../render/annotate/types';
import type { FindingTier, ReportFinding, ReportInspectionSummary } from './ReportFindings';
import { pdfInfoDate } from '../pdfInfoDate';
import {
  WIN_ANSI_TRANSLITERATIONS,
  PDF_FIELD_CHAR_CAP,
  capFieldText,
  clipWithSuffix,
  mayCapField,
  omissionMarker,
  pdfParagraphs,
  wrapToWidth,
} from '../winAnsiText';

// ─────────────────────────────────────────────────────────────────────────────
// Layout constants: Letter unless the inputs ask for A4, portrait unless they
// ask for landscape, 0.6 inch margins. The page size is set by `usePage` at the start of each
// render; renders run one at a time (see `renderReportPdf`), so a render
// never sees another's page.
// ─────────────────────────────────────────────────────────────────────────────

let PAGE_WIDTH = 612;          // 8.5 in × 72
let PAGE_HEIGHT = 792;         // 11  in × 72
const MARGIN = 44;             // ~0.6 in
let CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
const FOOTER_HEIGHT = 32;
const BODY_FONT_SIZE = 10;
const HEADER_FONT_SIZE = 14;
const TITLE_FONT_SIZE = 28;

// ─────────────────────────────────────────────────────────────────────────────
// Layout grid
//
// The renderer aligns label / value / status content to a 12-column print
// grid over the content width (524 pt on Letter portrait), with GRID_GUTTER
// between columns. The value column starts on a grid column, so it lines up
// across themes and sections. The grid is a column grid only: body leading is
// BODY_FONT_SIZE plus a fixed 4-pt gap, with no baseline grid.
// ─────────────────────────────────────────────────────────────────────────────
const GRID_COLUMNS = 12;
const GRID_GUTTER = 8;
let GRID_TRACK_WIDTH = (CONTENT_WIDTH - GRID_GUTTER * (GRID_COLUMNS - 1)) / GRID_COLUMNS;

/** Portrait page sizes in points: Letter is 8.5 x 11 in, A4 is 210 x 297 mm, A3 is 297 x 420 mm. */
const PAPER_SIZES: Record<NonNullable<ReportInputs['paper']>, readonly [number, number]> = {
  letter: [612, 792],
  a4: [595.28, 841.89],
  a3: [841.89, 1190.55],
};

/** Set the page for the render about to start: Letter, A4 or A3, turned for landscape. */
function usePage(orientation: ReportInputs['orientation'], paper: ReportInputs['paper']): void {
  const [w, h] = PAPER_SIZES[paper === 'a4' || paper === 'a3' ? paper : 'letter'];
  [PAGE_WIDTH, PAGE_HEIGHT] = orientation === 'landscape' ? [h, w] : [w, h];
  CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;
  GRID_TRACK_WIDTH = (CONTENT_WIDTH - GRID_GUTTER * (GRID_COLUMNS - 1)) / GRID_COLUMNS;
}

/** The render in progress, so the next one waits for it and its page size. */
let rendering: Promise<unknown> = Promise.resolve();

/** x-coordinate for the left edge of column `n` (1-based). */
function gridX(column: number): number {
  return MARGIN + (column - 1) * (GRID_TRACK_WIDTH + GRID_GUTTER);
}

/**
 * The dataset-summary value column's x-coordinate. Held at the pre-grid
 * offset (MARGIN + 120 ≈ 164 pt) so the existing reports render
 * identically across versions; new sections that want grid-aligned
 * columns use `gridX(n)` directly. Calling this out as a constant
 * makes the choice auditable instead of hidden as a magic addition.
 */
const LABEL_VALUE_GUTTER_X = MARGIN + 120;

/** A page-cursor — tracks where the next bit of content goes. */
interface PageCursor {
  page: PDFPage;
  y: number;
}

/** What a drawing helper needs to start a new page partway through a block. */
interface PageContext {
  readonly doc: PDFDocument;
  readonly accent: ParsedColor;
  readonly theme: ReportThemePalette;
  readonly organisation: string | undefined;
}

/** How one run of wrapped lines is set: left edge, face, size, leading, colour. */
interface LineStyle {
  readonly x: number;
  readonly font: PDFFont;
  readonly size: number;
  /** Vertical advance per line; also the room checked before each line. */
  readonly leading: number;
  readonly color: ParsedColor;
}

/** Called on each fresh page a block breaks onto, before its next line is drawn. */
type OnNewPage = (cursor: PageCursor) => PageCursor;

/**
 * The longest a source-metadata section may run, counted in characters with
 * every field charged at least one printed line (100 characters). A file with
 * a few hundred declared fields prints in full; past the budget the remaining
 * fields are left out under a visible marker. 120,000 characters is about
 * 1,200 lines, some 25 pages, so a file that declares thousands of fields
 * (each already capped at PDF_FIELD_CHAR_CAP) cannot add hundreds of pages.
 * A field `mayCapField` protects (a CRS definition, a digest) counts at its
 * full length and is never cut: if it alone would overrun the budget it is
 * left out and counted by the marker, never printed in part.
 */
const SOURCE_METADATA_SECTION_CAP = 120_000;

/** The Scan quality section's one line on a streamed scan, where its facts are not built. */
export const SCAN_QUALITY_STREAMED_NOTE =
  'Left out for a streamed scan: this section is built only for a scan opened without streaming.';

// ─────────────────────────────────────────────────────────────────────────────
// Public entry
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Render a report to a PDF blob. The template determines section order;
 * the inputs supply the data each section needs.
 */
export function renderReportPdf(
  inputs: ReportInputs,
  template: ReportTemplate,
): Promise<ReportResult> {
  const run = rendering.then(() => { usePage(inputs.orientation, inputs.paper); return renderOnPage(inputs, template); });
  rendering = run.catch(() => undefined);
  return run;
}

async function renderOnPage(
  inputs: ReportInputs,
  template: ReportTemplate,
): Promise<ReportResult> {
  const doc = await PDFDocument.create();
  // `showInWindowTitleBar` sets the ViewerPreferences DisplayDocTitle flag, so a
  // screen reader / PDF viewer announces the report title rather than the raw
  // filename. setLanguage tags the document language for correct pronunciation.
  // (A full tagged-structure tree for section-level navigation is out of reach
  // with this PDF library; these are the honest, supported accessibility hooks.)
  doc.setTitle(inputs.cover.title, { showInWindowTitleBar: true });
  doc.setLanguage('en-US');
  doc.setAuthor(inputs.branding.author ?? 'OpenLiDARViewer');
  doc.setCreator(`OpenLiDARViewer Report Engine v${buildIdentityLabel()}`);
  doc.setProducer('pdf-lib (lazy chunk)');
  // Pin the Info-dictionary dates from the cover's own export timestamp.
  // pdf-lib defaults CreationDate and ModDate to the wall clock at `create()`,
  // so two identical builds either side of a second boundary stop being
  // byte-identical. See src/pdfInfoDate.ts.
  const infoStamp = pdfInfoDate(inputs.cover.exportedAt);
  doc.setCreationDate(infoStamp);
  doc.setModificationDate(infoStamp);

  const branding = effectiveBranding(inputs.branding);
  // The sheet themes are set in Figtree, as the other drawn exports are; the
  // other themes keep the standard fonts, embedded as they always were.
  const sheetFonts = isSheetTheme(branding.theme) ? await embedSheetFonts(doc) : null;
  const helvetica = sheetFonts ? sheetFonts.sans : await doc.embedFont(StandardFonts.Helvetica);
  const helveticaBold = sheetFonts ? sheetFonts.sansBold : await doc.embedFont(StandardFonts.HelveticaBold);
  // Per-template cover / section accent. `effectiveBranding` backfills
  // `accentColor` with the single app default whenever the caller supplied
  // none — which quietly erased each template's design DNA, so every template
  // rendered the SAME accent and only the cover tag chip changed. Seed the
  // effective accent from the template's design key (survey-summary → green,
  // technical-report → blue) UNLESS the user explicitly supplied an
  // `accentColor`, in which case their choice always wins. A blank / whitespace
  // value counts as "not supplied" and falls through to the template default.
  const userAccent = inputs.branding.accentColor;
  const accent =
    typeof userAccent === 'string' && userAccent.trim().length > 0
      ? parseAccentColor(userAccent)
      : designKeyFor(inputs.templateId).defaultAccent;
  // Resolved theme palette: page background, body/muted text, rule colour,
  // row tint, accent-stripe toggle. The renderer reads these instead of
  // hard-coded RGB values.
  const theme = resolveTheme(branding.theme);

  // Logo (optional) is embedded once and reused across pages.
  let logoImage: PDFImage | undefined;
  if (branding.logoDataUrl) {
    try {
      logoImage = await embedDataUrl(doc, branding.logoDataUrl);
    } catch {
      // Best-effort — a malformed logo data URL is dropped silently so
      // the rest of the report still renders. Surfaced to the user via
      // a console warning in the caller, not here (this module is pure).
      logoImage = undefined;
    }
  }

  // The renderer state — the page cursor advances through the document.
  let cursor: PageCursor = startNewPage(doc, accent, theme, branding.organisation);

  // Per-section error isolation. A single bad section — a corrupt visual
  // blob, an annotation row with malformed coordinates, a font-embedding
  // hiccup — would historically abort the whole render, leaving the user
  // with no PDF at all. With the isolation pass, the failed section is
  // skipped, the failure is logged with the section id for diagnosis, and
  // the rest of the report continues to render. The user gets a partial
  // PDF (clearly marked in the cover metadata if the failure was the cover
  // itself) rather than nothing.
  const failedSections: ReportSectionId[] = [];
  for (const section of template.sections) {
    try {
      cursor = await renderSection(
        section, inputs, cursor, doc, accent, theme,
        helvetica, helveticaBold, logoImage, branding.organisation,
      );
    } catch (err) {
      failedSections.push(section);
      // Surface the per-section failure to the caller's console so it can
      // be investigated, but don't surface to the user — the partial PDF
      // they get is more useful than a hard error in nearly every case.
      const reason = err instanceof Error ? err.message : String(err);
      console.warn(
        `[report] section "${section}" failed to render and was skipped: ${reason}`,
      );
      // A failed section may have already drawn part of itself below the
      // pre-section cursor (that content cannot be recalled), and the
      // reverted cursor would let the NEXT section draw over it — the
      // page-1 overlap bug this catch used to cause. Resuming on a fresh
      // page guarantees no subsequent text can land on partially-drawn
      // content, at the cost of one extra page in this failure-only path.
      cursor = startNewPage(doc, accent, theme, branding.organisation);
    }
  }

  // Stamp page numbers in the footer of every page that was added. The
  // optional footer note (e.g. a project code) is appended
  // above the standard line on each page.
  stampFooterPageNumbers(doc, helvetica, theme, branding.footerNote);

  const bytes = await doc.save();
  // pdf-lib returns Uint8Array<ArrayBufferLike> which TS conservatively
  // unions with SharedArrayBuffer; the runtime never returns one. Copy
  // into a fresh ArrayBuffer-backed Uint8Array so Blob's BlobPart
  // constraint is satisfied without a runtime cost beyond the memcpy.
  const owned = new Uint8Array(bytes.byteLength);
  owned.set(bytes);
  const blob = new Blob([owned], { type: 'application/pdf' });
  return {
    blob,
    mimeType: 'application/pdf',
    pages: doc.getPageCount(),
    templateId: inputs.templateId,
    failedSections,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Section dispatcher
// ─────────────────────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────────────────────
// Per-template design DNA
//
// Two templates, two distinct covers. The user-reported "all reports look
// the same" bug was driven partly by a shared hardcoded title; the deeper
// design-excellence issue was that even with different titles, each
// template surfaced an identical layout + accent. This map gives every
// template a short tag (rendered as a small chip on the cover) and a
// default accent that the cover renderer uses when the user has not
// overridden via `branding.accentColor`. The eye reads a Survey Summary
// and a Technical Report as different documents even before reading the
// title.
//
// Colour choices are intentionally drawn from a single hue family with
// good print contrast against both light and dark themes. Each is
// readable as a 6-pt-wide rail on white and as a tinted block on
// near-black.
// ─────────────────────────────────────────────────────────────────────────────

interface TemplateDesignKey {
  /** Short, uppercase tag rendered as a chip on the cover (≤ 16 chars). */
  readonly tag: string;
  /** Default accent — used when the user hasn't supplied `branding.accentColor`. */
  readonly defaultAccent: ParsedColor;
}

const TEMPLATE_DESIGN_KEYS: Record<ReportTemplateId, TemplateDesignKey> = {
  'survey-summary': {
    tag: 'SURVEY',
    defaultAccent: { r: 0.20, g: 0.55, b: 0.32 }, // surveyor green
  },
  'technical-report': {
    tag: 'TECHNICAL',
    defaultAccent: { r: 0.13, g: 0.45, b: 0.78 }, // engineer blue
  },
  'scan-qa': {
    tag: 'SCAN QA',
    defaultAccent: { r: 0.52, g: 0.36, b: 0.72 }, // QA violet
  },
};

function designKeyFor(templateId: ReportTemplateId): TemplateDesignKey {
  return (
    TEMPLATE_DESIGN_KEYS[templateId] ?? {
      tag: 'REPORT',
      defaultAccent: { r: 0.0, g: 0.7, b: 1.0 },
    }
  );
}

async function renderSection(
  section: ReportSectionId,
  inputs: ReportInputs,
  cursor: PageCursor,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  logo: PDFImage | undefined,
  organisation: string | undefined,
): Promise<PageCursor> {
  switch (section) {
    case 'cover':
      return renderCover(cursor, inputs, doc, accent, theme, body, bold, logo, organisation);
    case 'inspection-summary':
      return renderInspectionSummary(cursor, inputs, doc, accent, theme, body, bold, organisation);
    case 'dataset-summary':
      return renderDatasetSummary(cursor, inputs, doc, accent, theme, body, bold, organisation);
    case 'provenance':
      return renderProvenance(cursor, inputs, doc, accent, theme, body, bold, organisation);
    case 'provenance-compact':
      return renderProvenance(cursor, inputs, doc, accent, theme, body, bold, organisation, {
        compact: true,
      });
    case 'source-metadata':
      return renderSourceMetadata(cursor, inputs, doc, accent, theme, body, bold, organisation);
    case 'source-quality':
      return renderScanQuality(cursor, inputs, doc, accent, theme, body, bold, organisation);
    case 'terrain-summary':
      return renderTerrainSummary(cursor, inputs, doc, accent, theme, body, bold, organisation);
    case 'visuals':
      return renderVisuals(cursor, inputs, doc, accent, theme, body, bold, organisation);
    case 'annotations':
      return renderAnnotations(cursor, inputs, doc, accent, theme, body, bold, organisation);
    case 'measurements':
      return renderMeasurements(cursor, inputs, doc, accent, theme, body, bold, organisation);
    case 'technical-notes':
      return renderTechnicalNotes(cursor, inputs, doc, accent, theme, body, bold, organisation);
    case 'footer':
      // Footer is stamped per-page in stampFooterPageNumbers; nothing
      // section-specific to do here, but we keep the slot in the
      // template list so a future renderer can add e.g. a colophon.
      return cursor;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Page helpers
// ─────────────────────────────────────────────────────────────────────────────

function startNewPage(
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  _organisation: string | undefined,
): PageCursor {
  const page = doc.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  // Paint the theme's page background first so dark themes render legibly.
  // Light themes have a near-white page background, so this is effectively
  // a no-op visually.
  page.drawRectangle({
    x: 0, y: 0, width: PAGE_WIDTH, height: PAGE_HEIGHT,
    color: rgb(theme.pageBackground.r, theme.pageBackground.g, theme.pageBackground.b),
  });
  // Accent stripe down the left edge — uniform branding across pages.
  // The minimal-engineering theme omits the stripe for an austere look.
  if (theme.drawAccentStripe) {
    page.drawRectangle({
      x: 0, y: 0, width: 3, height: PAGE_HEIGHT,
      color: rgb(accent.r, accent.g, accent.b),
    });
  }
  // Footer hairline.
  page.drawRectangle({
    x: MARGIN, y: FOOTER_HEIGHT,
    width: CONTENT_WIDTH, height: 0.5,
    color: rgb(theme.rule.r, theme.rule.g, theme.rule.b),
  });
  // Footer text (organisation left, "OpenLiDARViewer" right) is drawn by
  // renderFooterText in the page-number pass at the end.
  return { page, y: PAGE_HEIGHT - MARGIN };
}

function ensureSpace(
  cursor: PageCursor,
  needed: number,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  organisation: string | undefined,
): PageCursor {
  if (cursor.y - needed < FOOTER_HEIGHT + 16) {
    return startNewPage(doc, accent, theme, organisation);
  }
  return cursor;
}

/**
 * Break `text` into lines no wider than `maxWidth` at `size`, measuring with
 * the real font metrics. Words that are themselves wider than `maxWidth`
 * (a long unbroken token / URL) are hard-broken character-by-character so the
 * loop always terminates and nothing is silently clipped at the page edge.
 *
 * A line break in the text starts a new line (a blank source line stays a
 * blank line), and tabs and other whitespace become spaces (`pdfParagraphs`),
 * so neither reaches the WinAnsi fallback as '?'. Each paragraph is then run
 * through `sanitiseForPdf` so the width measurement matches what actually
 * gets drawn (the WinAnsi substitutions change string length — e.g. "≥" →
 * ">=").
 */
function wrapText(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const measure = (t: string): number => font.widthOfTextAtSize(t, size);
  const lines = pdfParagraphs(text).flatMap((p) => {
    const wrapped = wrapToWidth(sanitiseForPdf(p), measure, maxWidth);
    return wrapped.length > 0 ? wrapped : [''];
  });
  return lines.length > 0 ? lines : [''];
}

/**
 * `text` for a single drawn line: line breaks, tabs and other control
 * whitespace become spaces, so they never print as '?'. Ordinary spaces,
 * doubled ones included, are kept as they are.
 */
function oneLine(text: string): string {
  return text.replace(/[\t\n\v\f\r\u2028\u2029]+/g, ' ');
}

/**
 * Keep-with-next space for a small section: the heading band plus every
 * wrapped line of a short body block. Sections that render only a
 * placeholder ask for exactly this much, so they stay on the current page
 * whenever they genuinely fit and break as ONE unit when they don't —
 * never an orphaned heading at a page bottom, and never a near-empty page
 * holding a two-line block that had room on its predecessor.
 */
function sectionKeepTogetherSpace(text: string, body: PDFFont): number {
  const lines = wrapText(text, body, BODY_FONT_SIZE, CONTENT_WIDTH).length;
  return (
    HEADER_FONT_SIZE + 18 +                 // heading + its spacing
    lines * (BODY_FONT_SIZE + 4) +          // each wrapped body line
    10                                      // trailing section gap
  );
}

function drawSectionHeader(
  cursor: PageCursor,
  text: string,
  accent: ParsedColor,
  bold: PDFFont,
): PageCursor {
  const clean = sanitiseForPdf(text);
  cursor.page.drawText(clean, {
    x: MARGIN, y: cursor.y - HEADER_FONT_SIZE,
    size: HEADER_FONT_SIZE, font: bold,
    color: rgb(accent.r, accent.g, accent.b),
  });
  return { page: cursor.page, y: cursor.y - HEADER_FONT_SIZE - 14 };
}

/**
 * Draw pre-wrapped `lines` down the page. Before each line the remaining room
 * is checked, and a line that would cross the footer band goes to a new page
 * instead, where `onNewPage` (when given) draws the "(continued)" label first.
 * Every multi-line block in this renderer goes through here, so no wrapped
 * line can land below the footer however long the text is.
 */
function drawLines(
  cursor: PageCursor,
  lines: readonly string[],
  style: LineStyle,
  ctx: PageContext,
  onNewPage?: OnNewPage,
): PageCursor {
  const color = rgb(style.color.r, style.color.g, style.color.b);
  for (const line of lines) {
    const next = ensureSpace(cursor, style.leading, ctx.doc, ctx.accent, ctx.theme, ctx.organisation);
    if (next !== cursor) cursor = onNewPage ? onNewPage(next) : next;
    cursor.page.drawText(line, {
      x: style.x, y: cursor.y - style.size,
      size: style.size, font: style.font, color,
    });
    cursor = { page: cursor.page, y: cursor.y - style.leading };
  }
  return cursor;
}

/**
 * Wrap `text` to the right margin from `style.x` and draw it through
 * {@link drawLines}. With `cap`, a field longer than PDF_FIELD_CHAR_CAP is cut
 * there and followed by a muted marker line that states how many characters
 * were left out, so a cut is always visible on the page.
 */
function drawWrappedField(
  cursor: PageCursor,
  text: string,
  style: LineStyle,
  body: PDFFont,
  ctx: PageContext,
  opts: { readonly cap: boolean; readonly onNewPage?: OnNewPage },
): PageCursor {
  const field = opts.cap ? capFieldText(text) : { text, omitted: 0 };
  const width = PAGE_WIDTH - MARGIN - style.x;
  cursor = drawLines(cursor, wrapText(field.text, style.font, style.size, width), style, ctx, opts.onNewPage);
  if (field.omitted > 0) {
    const markerStyle: LineStyle = { ...style, font: body, color: ctx.theme.mutedText };
    cursor = drawLines(
      cursor, wrapText(omissionMarker(field.omitted), body, style.size, width), markerStyle, ctx, opts.onNewPage,
    );
  }
  return cursor;
}

/**
 * The one-line "<label> (continued)" repeated at the top of a page when a
 * value breaks across pages, in the muted label colour, so the reader can see
 * whose value the page opens with. A long label is shortened to one line.
 */
function continuedLabel(label: string, bold: PDFFont, ctx: PageContext, x: number = MARGIN): OnNewPage {
  const text = clipWithSuffix(
    sanitiseForPdf(label), ' (continued)',
    (t) => bold.widthOfTextAtSize(t, BODY_FONT_SIZE), PAGE_WIDTH - MARGIN - x,
  );
  const muted = rgb(ctx.theme.mutedText.r, ctx.theme.mutedText.g, ctx.theme.mutedText.b);
  return (cursor) => {
    cursor.page.drawText(text, {
      x, y: cursor.y - BODY_FONT_SIZE,
      size: BODY_FONT_SIZE, font: bold, color: muted,
    });
    return { page: cursor.page, y: cursor.y - BODY_FONT_SIZE - 4 };
  };
}

interface BodyLineOptions {
  readonly indent?: number;
  /** Repeat this label as "(continued)" when the text breaks across pages. */
  readonly continued?: { readonly label: string; readonly bold: PDFFont };
}

function drawBodyLine(
  cursor: PageCursor,
  text: string,
  body: PDFFont,
  ctx: PageContext,
  opts: BodyLineOptions = {},
): PageCursor {
  // Wrap to the content width so long lines (the provenance disclaimer, free
  // notes) flow onto further lines instead of running off the right margin,
  // and onto further pages instead of running off the bottom.
  const x = MARGIN + (opts.indent ?? 0);
  const style: LineStyle = {
    x, font: body, size: BODY_FONT_SIZE, leading: BODY_FONT_SIZE + 4, color: ctx.theme.bodyText,
  };
  return drawWrappedField(cursor, text, style, body, ctx, {
    cap: false,
    onNewPage: opts.continued ? continuedLabel(opts.continued.label, opts.continued.bold, ctx) : undefined,
  });
}

/**
 * Draw the cross-section profile as a small vector chart: a framed box with the
 * elevation polyline, self-normalised to the box so the units are immaterial.
 * Vector (not a rasterised image), so it stays sharp at any print zoom.
 */
function drawProfileChart(
  cursor: PageCursor,
  chart: ReadonlyArray<{ readonly distance: number; readonly height: number }>,
  theme: ReportThemePalette,
  accent: ParsedColor,
  doc: PDFDocument,
  body: PDFFont,
  organisation: string | undefined,
): PageCursor {
  const CHART_W = 240;
  const CHART_H = 56;
  const PAD = 5;
  // Reserve room for the chart box plus the not-to-scale disclosure beneath it.
  cursor = ensureSpace(cursor, CHART_H + 26, doc, accent, theme, organisation);
  const x0 = MARGIN + 12;
  const top = cursor.y;
  const bottom = top - CHART_H;
  const rule = rgb(theme.rule.r, theme.rule.g, theme.rule.b);

  // Bounds of the covered samples. The builder passes an uncovered sample as a
  // NaN height, which marks a gap in the line.
  let dMin = Infinity, dMax = -Infinity, hMin = Infinity, hMax = -Infinity;
  for (const s of chart) {
    if (!Number.isFinite(s.distance) || !Number.isFinite(s.height)) continue;
    if (s.distance < dMin) dMin = s.distance;
    if (s.distance > dMax) dMax = s.distance;
    if (s.height < hMin) hMin = s.height;
    if (s.height > hMax) hMax = s.height;
  }
  const dSpan = dMax - dMin || 1;
  const hSpan = hMax - hMin || 1;

  // Frame (left + bottom axes).
  cursor.page.drawLine({ start: { x: x0, y: top }, end: { x: x0, y: bottom }, thickness: 0.5, color: rule });
  cursor.page.drawLine({ start: { x: x0, y: bottom }, end: { x: x0 + CHART_W, y: bottom }, thickness: 0.5, color: rule });

  const sx = (d: number): number => x0 + PAD + ((d - dMin) / dSpan) * (CHART_W - 2 * PAD);
  const sy = (h: number): number => bottom + PAD + ((h - hMin) / hSpan) * (CHART_H - 2 * PAD);
  const covered = (i: number): boolean =>
    i >= 0 && i < chart.length && Number.isFinite(chart[i].distance) && Number.isFinite(chart[i].height);
  let prev: { x: number; y: number } | null = null;
  for (let i = 0; i < chart.length; i++) {
    const s = chart[i];
    // A gap lifts the pen: the next covered sample starts a new run, so no
    // segment is drawn across missing data.
    if (!covered(i)) {
      prev = null;
      continue;
    }
    const pt = { x: sx(s.distance), y: sy(s.height) };
    if (prev) {
      cursor.page.drawLine({
        start: prev, end: pt, thickness: 0.9,
        color: rgb(accent.r, accent.g, accent.b),
      });
    } else if (!covered(i + 1)) {
      // A covered sample with a gap (or the end) on both sides is a run of
      // one. It has no segment, so it is drawn as a dot rather than vanishing.
      cursor.page.drawCircle({ x: pt.x, y: pt.y, size: 1.2, color: rgb(accent.r, accent.g, accent.b) });
    }
    prev = pt;
  }
  // Honesty disclosure — the box is vertically auto-fit, so its slope is an
  // arbitrary vertical exaggeration. Without this, a reader could eyeball a
  // grade off a distorted curve. The real horizontal length, Δh and grade are
  // printed in the summary row above; the dedicated Profile sheet carries a
  // scaled, measurable section. (Convention: an undisclosed VE is the single
  // most common way a profile thumbnail misleads.)
  const caption =
    'Schematic section: vertical scale auto-fit (exaggerated), not to scale. ' +
    'Read length and grade from the values above, not off the curve.';
  const capY = bottom - 9;
  let y = capY;
  for (const line of wrapText(caption, body, BODY_FONT_SIZE - 2, PAGE_WIDTH - MARGIN - x0)) {
    cursor.page.drawText(line, {
      x: x0, y: y - (BODY_FONT_SIZE - 2),
      size: BODY_FONT_SIZE - 2, font: body,
      color: rgb(theme.mutedText.r, theme.mutedText.g, theme.mutedText.b),
    });
    y -= BODY_FONT_SIZE - 1;
  }
  return { page: cursor.page, y: y - 4 };
}

function drawLabelValueRow(
  cursor: PageCursor,
  label: string,
  value: string,
  body: PDFFont,
  bold: PDFFont,
  ctx: PageContext,
  /**
   * Cap the label and value at PDF_FIELD_CHAR_CAP. Only for file-derived
   * fields (declared source metadata) whose label `mayCapField` allows; text
   * the user typed and app-written rows are always printed whole.
   */
  cap = false,
): PageCursor {
  const labelField = cap ? capFieldText(label) : { text: label, omitted: 0 };
  const cleanLabel = sanitiseForPdf(oneLine(labelField.text));
  const labelX = gridX(1);
  const leading = BODY_FONT_SIZE + 4;
  const labelStyle: LineStyle = {
    x: labelX, font: bold, size: BODY_FONT_SIZE, leading, color: ctx.theme.mutedText,
  };
  // A value that breaks across pages opens the new page with its label.
  const onNewPage = continuedLabel(cleanLabel, bold, ctx, labelX);
  // Does the bold label fit before the value column with a 6-pt gap? Wide
  // labels (the provenance "Typical density (USGS QL2)" rows) used to overrun
  // the value at LABEL_VALUE_GUTTER_X — the label and value collided. When the
  // label is too wide, drop the value onto its own indented line below it.
  const labelWidth = bold.widthOfTextAtSize(cleanLabel, BODY_FONT_SIZE);
  const inlineFits = labelField.omitted === 0 && labelX + labelWidth + 6 <= LABEL_VALUE_GUTTER_X;

  if (inlineFits) {
    // Label and the first value line share the row; the value wraps within
    // its column to the right margin.
    cursor = ensureSpace(cursor, leading, ctx.doc, ctx.accent, ctx.theme, ctx.organisation);
    cursor.page.drawText(cleanLabel, {
      x: labelX, y: cursor.y - BODY_FONT_SIZE,
      size: BODY_FONT_SIZE, font: bold,
      color: rgb(ctx.theme.mutedText.r, ctx.theme.mutedText.g, ctx.theme.mutedText.b),
    });
    const valueStyle: LineStyle = {
      x: LABEL_VALUE_GUTTER_X, font: body, size: BODY_FONT_SIZE, leading, color: ctx.theme.bodyText,
    };
    return drawWrappedField(cursor, value, valueStyle, body, ctx, { cap, onNewPage });
  }

  // Light and Dark: the label wraps inside its own column and the value
  // starts beside its first line, so a key and its value read on one row.
  // A label too long for three lines in its column keeps the layout below.
  if (isSheetPalette(ctx.theme) && labelField.omitted === 0) {
    const labelColW = LABEL_VALUE_GUTTER_X - labelX - 6;
    const labelLines = wrapText(cleanLabel, bold, BODY_FONT_SIZE, labelColW);
    if (labelLines.length <= 3) {
      cursor = ensureSpace(cursor, leading * labelLines.length, ctx.doc, ctx.accent, ctx.theme, ctx.organisation);
      const top = cursor;
      const labelBottom = drawLines(top, labelLines, labelStyle, ctx);
      const valueStyle: LineStyle = {
        x: LABEL_VALUE_GUTTER_X, font: body, size: BODY_FONT_SIZE, leading, color: ctx.theme.bodyText,
      };
      const after = drawWrappedField(top, value, valueStyle, body, ctx, { cap, onNewPage });
      return after.page === labelBottom.page && labelBottom.y < after.y ? labelBottom : after;
    }
  }
  // Label too wide: it wraps across the content width (capped like the value
  // when the row is capped), and the value flows below it, indented one grid
  // track.
  cursor = drawWrappedField(cursor, label, labelStyle, body, ctx, { cap });
  const valueStyle: LineStyle = {
    x: gridX(2), font: body, size: BODY_FONT_SIZE, leading, color: ctx.theme.bodyText,
  };
  return drawWrappedField(cursor, value, valueStyle, body, ctx, { cap, onNewPage });
}

// ─────────────────────────────────────────────────────────────────────────────
// Sections
// ─────────────────────────────────────────────────────────────────────────────

function renderCover(
  cursor: PageCursor,
  inputs: ReportInputs,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  logo: PDFImage | undefined,
  organisation: string | undefined,
): PageCursor {
  const ctx: PageContext = { doc, accent, theme, organisation };
  // Template design DNA — drives the small uppercase tag chip rendered
  // above the title so each of the six templates produces a visually
  // distinct cover even before the reader gets to the title.
  const dk = designKeyFor(inputs.templateId);

  // ── Cover left-rail — the "one bold move" the cover earns ────────────
  // A 4-pt-wide accent stripe runs from the top of the page down 220 pt,
  // anchored at the inner edge of the left margin. The rail is the visual
  // signature of the document — eyes read it before any text. Combined
  // with the per-template accent colour, two reports side by side are
  // instantly distinguishable even at a glance.
  cursor.page.drawRectangle({
    x: MARGIN - 16, y: cursor.y - 220,
    width: 4, height: 220,
    color: rgb(accent.r, accent.g, accent.b),
  });

  // Logo (optional) at the top-left, scaled to a 48-pt height.
  if (logo) {
    const scale = 48 / logo.height;
    cursor.page.drawImage(logo, {
      x: MARGIN, y: cursor.y - 48,
      width: logo.width * scale, height: 48,
    });
    cursor = { page: cursor.page, y: cursor.y - 64 };
  }
  // Template tag chip — small, uppercase, accent-coloured. Asymmetric
  // pre-title placement reinforces the left-rail and primes the eye for
  // the title beneath.
  cursor.page.drawText(sanitiseForPdf(dk.tag), {
    x: MARGIN, y: cursor.y - 9,
    size: 9, font: bold,
    color: rgb(accent.r, accent.g, accent.b),
  });
  cursor = { page: cursor.page, y: cursor.y - 18 };
  // Big title.
  cursor.page.drawText(sanitiseForPdf(inputs.cover.title), {
    x: MARGIN, y: cursor.y - TITLE_FONT_SIZE,
    size: TITLE_FONT_SIZE, font: bold,
    color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
  });
  cursor = { page: cursor.page, y: cursor.y - TITLE_FONT_SIZE - 4 };
  // Subtitle.
  if (inputs.cover.subtitle) {
    cursor.page.drawText(sanitiseForPdf(inputs.cover.subtitle), {
      x: MARGIN, y: cursor.y - 14,
      size: 14, font: body,
      color: rgb(theme.mutedText.r, theme.mutedText.g, theme.mutedText.b),
    });
    cursor = { page: cursor.page, y: cursor.y - 20 };
  }
  // Accent rule under the title.
  cursor.page.drawRectangle({
    x: MARGIN, y: cursor.y - 4,
    width: 80, height: 2,
    color: rgb(accent.r, accent.g, accent.b),
  });
  cursor = { page: cursor.page, y: cursor.y - 30 };

  // Cover metadata block — dataset / organisation / author / exported.
  cursor = drawLabelValueRow(cursor, 'Dataset',     inputs.cover.datasetName, body, bold, ctx);
  if (inputs.branding.organisation) {
    cursor = drawLabelValueRow(cursor, 'Organisation', inputs.branding.organisation, body, bold, ctx);
  }
  if (inputs.branding.author) {
    cursor = drawLabelValueRow(cursor, 'Author',     inputs.branding.author, body, bold, ctx);
  }
  cursor = drawLabelValueRow(
    cursor, 'Exported', formatTimestamp(inputs.cover.exportedAt), body, bold, ctx,
  );
  // optional project-metadata rows, one per provided field.
  // Rendered after the standard block so the cover stays clean when no
  // project metadata was supplied.
  const pm = inputs.branding.projectMetadata;
  if (pm) {
    if (pm.client)    cursor = drawLabelValueRow(cursor, 'Client',    pm.client,    body, bold, ctx);
    if (pm.project)   cursor = drawLabelValueRow(cursor, 'Project',   pm.project,   body, bold, ctx);
    if (pm.phase)     cursor = drawLabelValueRow(cursor, 'Phase',     pm.phase,     body, bold, ctx);
    if (pm.reference) cursor = drawLabelValueRow(cursor, 'Reference', pm.reference, body, bold, ctx);
    if (pm.date)      cursor = drawLabelValueRow(cursor, 'Date',      pm.date,      body, bold, ctx);
  }
  return cursor;
}

/** Status-dot colour for a finding tier. Paired ALWAYS with text, never the
 * sole carrier of meaning — the value / detail line conveys the finding on its
 * own, so the dot stays a scanning aid (colourblind-safe by construction). */
function tierColor(tier: FindingTier): ParsedColor {
  switch (tier) {
    case 'met':     return { r: 0.16, g: 0.55, b: 0.30 }; // green
    case 'caution': return { r: 0.85, g: 0.55, b: 0.10 }; // amber
    case 'unknown': return { r: 0.55, g: 0.57, b: 0.60 }; // grey
    case 'info':    return { r: 0.30, g: 0.50, b: 0.72 }; // muted blue
  }
}

/** One finding: status dot + bold label, value, optional detail + source. */
function drawFinding(
  cursor: PageCursor,
  finding: ReportFinding,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
): PageCursor {
  cursor = ensureSpace(cursor, 34, doc, accent, theme, organisation);
  const ctx: PageContext = { doc, accent, theme, organisation };
  const dotX = MARGIN + 4;
  const textX = MARGIN + 16;
  const lineWidth = PAGE_WIDTH - MARGIN - textX;
  const dot = tierColor(finding.tier);
  // Status dot, vertically centred on the label line.
  cursor.page.drawEllipse({
    x: dotX, y: cursor.y - BODY_FONT_SIZE + 3, xScale: 3, yScale: 3,
    color: rgb(dot.r, dot.g, dot.b),
  });
  // Label (bold) + value on the same line; value sits after the label. When
  // the pair is wider than the line, the label wraps and the value wraps
  // below it, so neither runs past the right margin.
  const cleanLabel = sanitiseForPdf(oneLine(finding.label));
  const cleanValue = sanitiseForPdf(oneLine(finding.value));
  const labelW = bold.widthOfTextAtSize(cleanLabel, BODY_FONT_SIZE);
  const valueX = textX + labelW + 8;
  const leading = BODY_FONT_SIZE + 4;
  const onNewPage = continuedLabel(cleanLabel, bold, ctx, textX);
  if (valueX + body.widthOfTextAtSize(cleanValue, BODY_FONT_SIZE) <= PAGE_WIDTH - MARGIN) {
    cursor.page.drawText(cleanLabel, {
      x: textX, y: cursor.y - BODY_FONT_SIZE,
      size: BODY_FONT_SIZE, font: bold,
      color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
    });
    cursor.page.drawText(cleanValue, {
      x: valueX, y: cursor.y - BODY_FONT_SIZE,
      size: BODY_FONT_SIZE, font: body,
      color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
    });
    cursor = { page: cursor.page, y: cursor.y - leading };
  } else {
    cursor = drawWrappedField(
      cursor, finding.label,
      { x: textX, font: bold, size: BODY_FONT_SIZE, leading, color: theme.bodyText },
      body, ctx, { cap: false },
    );
    cursor = drawWrappedField(
      cursor, finding.value,
      { x: textX, font: body, size: BODY_FONT_SIZE, leading, color: theme.bodyText },
      body, ctx, { cap: false, onNewPage },
    );
  }
  // Detail line(s), wrapped + indented under the label.
  if (finding.detail) {
    cursor = drawLines(
      cursor,
      wrapText(finding.detail, body, BODY_FONT_SIZE - 1, lineWidth),
      { x: textX, font: body, size: BODY_FONT_SIZE - 1, leading: BODY_FONT_SIZE + 2, color: theme.mutedText },
      ctx, onNewPage,
    );
  }
  if (finding.source) {
    cursor = drawLines(
      cursor,
      wrapText(`source: ${finding.source}`, body, BODY_FONT_SIZE - 2, lineWidth),
      { x: textX, font: body, size: BODY_FONT_SIZE - 2, leading: BODY_FONT_SIZE, color: theme.mutedText },
      ctx, onNewPage,
    );
  }
  return { page: cursor.page, y: cursor.y - 4 };
}

/**
 * Small horizontal density bar: measured all-returns density drawn against the
 * USGS QL pulse-density floors as context, with labelled tick marks. Drawn
 * only when the summary carries a `densityBar` (an airborne delivery), so the
 * graphic never implies a standard that doesn't apply to this capture type;
 * the caption states that nothing is graded.
 */
function drawDensityBar(
  cursor: PageCursor,
  bar: NonNullable<ReportInspectionSummary['densityBar']>,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
): PageCursor {
  cursor = ensureSpace(cursor, 46, doc, accent, theme, organisation);
  const x0 = MARGIN + 16;
  const barW = 300;
  const barH = 8;
  const maxThresh = bar.thresholds.reduce((m, t) => Math.max(m, t.value), 0);
  const scaleMax = Math.max(bar.measured, maxThresh) * 1.15 || 1;
  const top = cursor.y - 4;
  const rule = rgb(theme.rule.r, theme.rule.g, theme.rule.b);

  // Caption — names the floors and states that nothing is graded.
  cursor.page.drawText(sanitiseForPdf(bar.caption), {
    x: x0, y: top - BODY_FONT_SIZE + 2, size: BODY_FONT_SIZE - 1, font: bold,
    color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
  });
  const barTop = top - BODY_FONT_SIZE - 4;
  const barBottom = barTop - barH;
  // Track.
  cursor.page.drawRectangle({
    x: x0, y: barBottom, width: barW, height: barH,
    color: rgb(theme.rowTint.r, theme.rowTint.g, theme.rowTint.b),
    borderColor: rule, borderWidth: 0.5,
  });
  // Filled to measured.
  const fillW = Math.max(0, Math.min(1, bar.measured / scaleMax)) * barW;
  cursor.page.drawRectangle({
    x: x0, y: barBottom, width: fillW, height: barH,
    color: rgb(accent.r, accent.g, accent.b),
  });
  // Threshold ticks + labels.
  for (const t of bar.thresholds) {
    const tx = x0 + Math.min(1, t.value / scaleMax) * barW;
    cursor.page.drawLine({
      start: { x: tx, y: barBottom - 2 }, end: { x: tx, y: barTop + 2 },
      thickness: 0.8, color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
    });
    cursor.page.drawText(`${t.label} (${t.value})`, {
      x: tx - 8, y: barBottom - 11, size: BODY_FONT_SIZE - 3, font: body,
      color: rgb(theme.mutedText.r, theme.mutedText.g, theme.mutedText.b),
    });
  }
  // Measured readout at the bar end.
  cursor.page.drawText(`${bar.measured.toFixed(1)} ${sanitiseForPdf(bar.unit)}`, {
    x: x0 + barW + 8, y: barBottom - 1, size: BODY_FONT_SIZE - 1, font: bold,
    color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
  });
  return { page: cursor.page, y: barBottom - 16 };
}

/**
 * The Inspection summary — a scannable findings card synthesised from the
 * dataset metadata + provenance. Leads the report with what the scan IS and
 * what it does NOT establish, so a reviewer gets the verdict in a couple of
 * seconds instead of reading the whole metadata table.
 */
function renderInspectionSummary(
  cursor: PageCursor,
  inputs: ReportInputs,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
): PageCursor {
  const ctx: PageContext = { doc, accent, theme, organisation };
  const summary = inputs.summary;
  if (!summary) return cursor;
  cursor = ensureSpace(cursor, 70, doc, accent, theme, organisation);
  cursor = drawSectionHeader(cursor, 'Inspection summary', accent, bold);
  // Headline — the one-line characterisation, wrapped.
  for (const line of wrapText(summary.headline, bold, BODY_FONT_SIZE + 1, CONTENT_WIDTH)) {
    cursor = ensureSpace(cursor, 16, doc, accent, theme, organisation);
    cursor.page.drawText(line, {
      x: MARGIN, y: cursor.y - (BODY_FONT_SIZE + 1),
      size: BODY_FONT_SIZE + 1, font: bold,
      color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
    });
    cursor = { page: cursor.page, y: cursor.y - (BODY_FONT_SIZE + 1) - 6 };
  }
  cursor = { page: cursor.page, y: cursor.y - 4 };
  // Findings.
  for (const f of summary.findings) {
    cursor = drawFinding(cursor, f, doc, accent, theme, body, bold, organisation);
  }
  // Density bar (only when QL applies).
  if (summary.densityBar) {
    cursor = { page: cursor.page, y: cursor.y - 4 };
    cursor = drawDensityBar(cursor, summary.densityBar, doc, accent, theme, body, bold, organisation);
  }
  // Caveats — what the report does not establish.
  cursor = { page: cursor.page, y: cursor.y - 2 };
  for (const c of summary.caveats) {
    cursor = ensureSpace(cursor, 24, doc, accent, theme, organisation);
    // Same marker column and text indent as the findings above.
    cursor.page.drawEllipse({
      x: MARGIN + 4, y: cursor.y - BODY_FONT_SIZE + 3, xScale: 2, yScale: 2,
      color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
    });
    cursor = drawBodyLine(cursor, c, body, ctx, { indent: 16 });
  }
  return { page: cursor.page, y: cursor.y - 12 };
}

function renderDatasetSummary(
  cursor: PageCursor,
  inputs: ReportInputs,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
): PageCursor {
  const ctx: PageContext = { doc, accent, theme, organisation };
  cursor = ensureSpace(cursor, 60 + inputs.datasetRows.length * 14, doc, accent, theme, organisation);
  cursor = drawSectionHeader(cursor, 'Dataset summary', accent, bold);
  for (const row of inputs.datasetRows) {
    cursor = ensureSpace(cursor, 16, doc, accent, theme, organisation);
    cursor = drawLabelValueRow(cursor, row.label, row.value, body, bold, ctx);
  }
  return { page: cursor.page, y: cursor.y - 14 };
}

/**
 * Terrain analysis — the session's terrain figures, laid out as the dataset
 * summary is, under one note that names their basis. Omitted when no terrain
 * analysis ran.
 */
async function renderTerrainSummary(
  cursor: PageCursor,
  inputs: ReportInputs,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
): Promise<PageCursor> {
  const t = inputs.terrainSummary;
  if (!t || t.rows.length === 0) return cursor;
  const ctx: PageContext = { doc, accent, theme, organisation };
  cursor = ensureSpace(cursor, sectionKeepTogetherSpace(t.note, body) + t.rows.length * 14, doc, accent, theme, organisation);
  cursor = drawSectionHeader(cursor, 'Terrain analysis', accent, bold);
  cursor = drawBodyLine(cursor, t.note, body, ctx);
  cursor = { page: cursor.page, y: cursor.y - 4 };
  for (const row of t.rows) {
    cursor = ensureSpace(cursor, 16, doc, accent, theme, organisation);
    cursor = drawLabelValueRow(cursor, row.label, row.value, body, bold, ctx);
  }
  return { page: cursor.page, y: cursor.y - 14 };
}

/**
 * Provenance fingerprint — capture-type classifier output. Auto-
 * computed (zero user action) and varies per scan, so this section
 * gives a fresh export per-template differentiation even when no
 * measurements / annotations / visuals have been captured yet.
 *
 * Renders:
 *  - Capture-type label + confidence badge (e.g. "Aerial / airborne
 *    LiDAR (ALS) — medium confidence")
 *  - "Signals" list — why the classifier picked this type
 *  - Literature-derived accuracy bounds, each with its source paper
 *  - The honest-hedge disclaimer the classifier always emits
 *
 * v0.5.5 P12 — `opts.compact` (the `provenance-compact` section, Survey
 * Summary) renders ONLY the capture-type headline + the disclaimer. The
 * signal list and the "Expected ranges for this capture type" block are
 * Technical Report detail; the compact form names the capture type
 * without restating the evidence chain.
 *
 * Skipped silently when `inputs.provenance` is omitted — templates
 * that don't include the `provenance` section don't pay for it.
 */
function renderProvenance(
  cursor: PageCursor,
  inputs: ReportInputs,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
  opts?: { readonly compact?: boolean },
): PageCursor {
  const ctx: PageContext = { doc, accent, theme, organisation };
  cursor = ensureSpace(cursor, 60, doc, accent, theme, organisation);
  cursor = drawSectionHeader(cursor, 'Provenance', accent, bold);
  if (!inputs.provenance) {
    cursor = drawBodyLine(
      cursor,
      'No provenance fingerprint available for this scan.',
      body,
      ctx,
    );
    return { page: cursor.page, y: cursor.y - 10 };
  }
  const p = inputs.provenance;
  // Headline: capture type + confidence chip.
  cursor = drawLabelValueRow(
    cursor,
    'Capture type',
    `${p.label}: ${p.confidence} confidence`,
    body,
    bold,
    ctx,
  );
  cursor = { page: cursor.page, y: cursor.y - 6 };
  // Signals — bullet list of the cues that drove the classification.
  // Compact form (Survey Summary) skips the detail blocks entirely.
  if (!opts?.compact && p.signals.length > 0) {
    cursor = ensureSpace(cursor, 16 + p.signals.length * 14, doc, accent, theme, organisation);
    cursor.page.drawText('Signals', {
      x: MARGIN, y: cursor.y - BODY_FONT_SIZE,
      size: BODY_FONT_SIZE, font: bold,
      color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
    });
    cursor = { page: cursor.page, y: cursor.y - BODY_FONT_SIZE - 4 };
    for (const sig of p.signals) {
      cursor = ensureSpace(cursor, 14, doc, accent, theme, organisation);
      cursor = drawBodyLine(cursor, `• ${sig}`, body, ctx);
    }
    cursor = { page: cursor.page, y: cursor.y - 4 };
  }
  // Literature-cited accuracy bounds — the Research-Derived ribbon.
  const boundsShown = !opts?.compact && p.bounds.length > 0;
  if (boundsShown) {
    cursor = ensureSpace(cursor, 16 + p.bounds.length * 28, doc, accent, theme, organisation);
    cursor.page.drawText('Expected ranges for this capture type (literature): not measured on this scan', {
      x: MARGIN, y: cursor.y - BODY_FONT_SIZE,
      size: BODY_FONT_SIZE, font: bold,
      color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
    });
    cursor = { page: cursor.page, y: cursor.y - BODY_FONT_SIZE - 4 };
    for (const b of p.bounds) {
      cursor = ensureSpace(cursor, 30, doc, accent, theme, organisation);
      cursor = drawLabelValueRow(cursor, b.label, b.value, body, bold, ctx);
      // Sanitised like every other drawn string. A citation glyph outside
      // WinAnsi ("Ruzgienė") used to throw HERE, aborting the section after
      // its heading + signals were already drawn — and the reverted cursor
      // let the next section draw over them (the page-1 overlap bug).
      cursor.page.drawText(sanitiseForPdf(`source: ${b.source}`), {
        x: MARGIN + 12, y: cursor.y - BODY_FONT_SIZE,
        size: BODY_FONT_SIZE - 1, font: body,
        color: rgb(theme.mutedText.r, theme.mutedText.g, theme.mutedText.b),
      });
      cursor = { page: cursor.page, y: cursor.y - BODY_FONT_SIZE - 6 };
    }
  }
  // The classifier always emits a disclaimer. One written for the bounds
  // (a fingerprint that has some) speaks about ranges, so it is drawn only
  // when the ranges are; the compact form leaves both out.
  if (boundsShown || p.bounds.length === 0) {
    cursor = ensureSpace(cursor, 26, doc, accent, theme, organisation);
    cursor = drawBodyLine(cursor, p.disclaimer, body, ctx);
  }
  return { page: cursor.page, y: cursor.y - 10 };
}

/**
 * v0.5.4 — "Declared source metadata": the file's own metadata declarations,
 * verbatim. Standard-schema fields first, then the extension-namespace
 * fields under their own sub-heading. The section leads with the honesty
 * disclosure (declared by the file, not verified by OpenLiDARViewer) and is
 * OMITTED ENTIRELY when the file declares nothing — an empty shell would
 * imply the viewer looked for metadata and vouches for its absence.
 */
function renderSourceMetadata(
  cursor: PageCursor,
  inputs: ReportInputs,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
): PageCursor {
  const ctx: PageContext = { doc, accent, theme, organisation };
  const sm = inputs.sourceMetadata;
  if (!sm || (sm.standard.length === 0 && sm.extensions.length === 0)) return cursor;
  cursor = ensureSpace(cursor, 72, doc, accent, theme, organisation);
  cursor = drawSectionHeader(cursor, 'Declared source metadata', accent, bold);
  cursor = drawBodyLine(
    cursor,
    'The fields below are quoted verbatim from the source file\'s own ' +
      'metadata: declared by the file, not verified by OpenLiDARViewer.',
    body,
    ctx,
  );
  cursor = { page: cursor.page, y: cursor.y - 4 };
  // Section budget (see SOURCE_METADATA_SECTION_CAP): fields past it are
  // counted and named by one marker line instead of printed.
  let budget = SOURCE_METADATA_SECTION_CAP;
  let omittedFields = 0;
  const fits = (f: { readonly name: string; readonly value: string }): boolean => {
    const cappable = mayCapField(f.name);
    const len = (t: string): number => (cappable ? Math.min(t.length, PDF_FIELD_CHAR_CAP) : t.length);
    const cost = Math.max(100, len(f.name) + len(f.value));
    if (omittedFields > 0 || cost > budget) {
      omittedFields++;
      return false;
    }
    budget -= cost;
    return true;
  };
  for (const f of sm.standard) {
    if (!fits(f)) continue;
    cursor = ensureSpace(cursor, 16, doc, accent, theme, organisation);
    cursor = drawLabelValueRow(cursor, f.name, f.value, body, bold, ctx, mayCapField(f.name));
  }
  if (sm.extensions.length > 0 && omittedFields === 0) {
    cursor = ensureSpace(cursor, 30, doc, accent, theme, organisation);
    cursor = { page: cursor.page, y: cursor.y - 4 };
    cursor.page.drawText('Extension fields (file-declared)', {
      x: MARGIN, y: cursor.y - BODY_FONT_SIZE,
      size: BODY_FONT_SIZE, font: bold,
      color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
    });
    cursor = { page: cursor.page, y: cursor.y - BODY_FONT_SIZE - 4 };
    // Extension namespaces disclosed once, compactly, rather than per row.
    const uris = [...new Set(sm.extensions.map((f) => f.namespaceUri).filter(Boolean))];
    if (uris.length > 0) {
      cursor = drawBodyLine(cursor, `Namespace: ${uris.join(', ')}`, body, ctx, { indent: 4 });
    }
    for (const f of sm.extensions) {
      if (!fits(f)) continue;
      cursor = ensureSpace(cursor, 16, doc, accent, theme, organisation);
      cursor = drawLabelValueRow(cursor, f.name, f.value, body, bold, ctx, mayCapField(f.name));
    }
  } else {
    omittedFields += sm.extensions.length;
  }
  if (omittedFields > 0) {
    cursor = drawBodyLine(
      cursor,
      `[… ${omittedFields.toLocaleString('en-US')} more declared fields omitted from this PDF]`,
      body, ctx,
    );
  }
  return { page: cursor.page, y: cursor.y - 14 };
}

function renderScanQuality(
  cursor: PageCursor,
  inputs: ReportInputs,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
): PageCursor {
  const ctx: PageContext = { doc, accent, theme, organisation };
  const q = inputs.scanQuality;
  if (!q) {
    if (inputs.scanQualityOmitted !== 'streamed') return cursor;
    cursor = ensureSpace(cursor, 40, doc, accent, theme, organisation);
    cursor = drawSectionHeader(cursor, 'Scan quality', accent, bold);
    cursor = drawBodyLine(cursor, SCAN_QUALITY_STREAMED_NOTE, body, ctx);
    return { page: cursor.page, y: cursor.y - 8 };
  }
  cursor = ensureSpace(cursor, 90, doc, accent, theme, organisation);
  cursor = drawSectionHeader(cursor, 'Scan quality', accent, bold);
  cursor = drawBodyLine(
    cursor,
    'A summary of what the loaded scan establishes about itself. Every line ' +
      'below is read off the cloud; the boundary of the report is stated at the end.',
    body,
    ctx,
  );
  cursor = { page: cursor.page, y: cursor.y - 4 };

  // Coordinate quality — the georeferencing verdict and its two sub-facts.
  cursor = ensureSpace(cursor, 48, doc, accent, theme, organisation);
  cursor = drawLabelValueRow(cursor, 'Coordinate reference', q.coordinateHeadline, body, bold, ctx);
  cursor = drawLabelValueRow(cursor, 'Position', q.positionLabel, body, bold, ctx);
  cursor = drawLabelValueRow(cursor, 'Height', q.heightLabel, body, bold, ctx);

  // Classification provenance.
  cursor = ensureSpace(cursor, 16, doc, accent, theme, organisation);
  cursor = drawLabelValueRow(cursor, 'Classification', q.classificationNote, body, bold, ctx);

  // Attributes the cloud carries.
  if (q.attributes.length > 0) {
    const carried = q.attributes.filter((a) => a.present).map((a) => a.name);
    const absent = q.attributes.filter((a) => !a.present).map((a) => a.name);
    cursor = ensureSpace(cursor, 16, doc, accent, theme, organisation);
    cursor = drawLabelValueRow(cursor, 'Attributes present', carried.length > 0 ? carried.join(', ') : 'none', body, bold, ctx);
    if (absent.length > 0) {
      cursor = drawLabelValueRow(cursor, 'Attributes absent', absent.join(', '), body, bold, ctx);
    }
  }

  // The boundary of the report — always shown, one line each.
  cursor = ensureSpace(cursor, 30, doc, accent, theme, organisation);
  cursor = { page: cursor.page, y: cursor.y - 4 };
  cursor.page.drawText('This report does not establish', {
    x: MARGIN, y: cursor.y - BODY_FONT_SIZE,
    size: BODY_FONT_SIZE, font: bold,
    color: rgb(theme.bodyText.r, theme.bodyText.g, theme.bodyText.b),
  });
  cursor = { page: cursor.page, y: cursor.y - BODY_FONT_SIZE - 4 };
  for (const caveat of q.caveats) {
    cursor = ensureSpace(cursor, 16, doc, accent, theme, organisation);
    cursor = drawBodyLine(cursor, `• ${caveat}`, body, ctx, { indent: 2 });
  }
  return { page: cursor.page, y: cursor.y - 14 };
}

async function renderVisuals(
  cursor: PageCursor,
  inputs: ReportInputs,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
): Promise<PageCursor> {
  const ctx: PageContext = { doc, accent, theme, organisation };
  // Section appears even when empty so the template's intended structure is
  // visible; the placeholder names the panel that saves rasters. Keep-
  // with-next: the empty block reserves exactly heading + placeholder.
  const vPlaceholder =
    'No raster visuals in this report. Height, intensity and classification images can be saved from Image export in the Export / Convert panel.';
  cursor = ensureSpace(
    cursor,
    inputs.visuals.length === 0 ? sectionKeepTogetherSpace(vPlaceholder, body) : 60,
    doc, accent, theme, organisation,
  );
  cursor = drawSectionHeader(cursor, 'Visuals', accent, bold);
  if (inputs.visuals.length === 0) {
    cursor = drawBodyLine(cursor, vPlaceholder, body, ctx);
    return { page: cursor.page, y: cursor.y - 10 };
  }
  for (const v of inputs.visuals) {
    const embedded = await embedVisual(doc, v);
    if (!embedded) continue;
    // Scale to fit content width, capping the height so a single visual
    // never dominates a page.
    const aspect = embedded.height / embedded.width;
    const w = Math.min(CONTENT_WIDTH, embedded.width);
    const h = Math.min(w * aspect, PAGE_HEIGHT - FOOTER_HEIGHT - MARGIN - 60);
    cursor = ensureSpace(cursor, h + 30, doc, accent, theme, organisation);
    cursor.page.drawImage(embedded, {
      x: MARGIN, y: cursor.y - h,
      width: w, height: h,
    });
    cursor = { page: cursor.page, y: cursor.y - h - 6 };
    cursor.page.drawText(sanitiseForPdf(v.caption), {
      x: MARGIN, y: cursor.y - BODY_FONT_SIZE,
      size: BODY_FONT_SIZE, font: body,
      color: rgb(theme.mutedText.r, theme.mutedText.g, theme.mutedText.b),
    });
    cursor = { page: cursor.page, y: cursor.y - BODY_FONT_SIZE - 12 };
  }
  return cursor;
}

function renderAnnotations(
  cursor: PageCursor,
  inputs: ReportInputs,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
): PageCursor {
  const ctx: PageContext = { doc, accent, theme, organisation };
  // Keep-with-next (see renderMeasurements).
  const aPlaceholder =
    'No annotations on this scan. Use the Annotate tool on the tool dock to add them.';
  cursor = ensureSpace(
    cursor,
    inputs.annotations.length === 0 ? sectionKeepTogetherSpace(aPlaceholder, body) : 60,
    doc, accent, theme, organisation,
  );
  cursor = drawSectionHeader(cursor, `Annotations (${inputs.annotations.length})`, accent, bold);
  if (inputs.annotationsWithheld) {
    cursor = ensureSpace(cursor, sectionKeepTogetherSpace(inputs.annotationsWithheld, body), doc, accent, theme, organisation);
    cursor = drawBodyLine(cursor, inputs.annotationsWithheld, body, ctx);
  }
  if (inputs.annotations.length === 0) {
    cursor = drawBodyLine(cursor, aPlaceholder, body, ctx);
    return { page: cursor.page, y: cursor.y - 10 };
  }
  // Grouping summary — same line the live Annotations panel shows, so the
  // deliverable opens with the shape of the notes (totals, categories, areas).
  const groupSummary = describeAnnotationGroups(
    inputs.annotations.map((a) => ({ type: a.type as AnnotationType, localPosition: a.position })),
  );
  if (groupSummary) cursor = drawBodyLine(cursor, groupSummary, body, ctx);
  for (const a of inputs.annotations) {
    cursor = ensureSpace(cursor, 36, doc, accent, theme, organisation);
    // Title + type badge, wrapped. The title and note are the user's own
    // text, so they are never capped (as technical notes are not): a long
    // note adds pages instead of losing text.
    cursor = drawWrappedField(
      cursor, `${oneLine(a.title)}  [${a.type}]`,
      { x: MARGIN, font: bold, size: BODY_FONT_SIZE, leading: BODY_FONT_SIZE + 2, color: theme.bodyText },
      body, ctx, { cap: false },
    );
    // A note that is only whitespace has nothing to print.
    if (a.note && a.note.trim() !== '') {
      cursor = drawBodyLine(cursor, a.note, body, ctx, {
        continued: { label: oneLine(a.title), bold },
      });
    }
    // Label the coordinate FRAME so a render-local fallback is never presented
    // as a surveyed location. `world` names the CRS when the annotation carries
    // one; anything else is the scan's render-local anchor.
    let frameLabel: string;
    if (a.frame === 'world') {
      frameLabel = a.crs ? `world · ${a.crs}` : 'world';
    } else {
      frameLabel = 'render-local';
    }
    cursor = drawBodyLine(
      cursor,
      `Position (${frameLabel}): ${a.position.x.toFixed(3)}, ${a.position.y.toFixed(3)}, ${a.position.z.toFixed(3)}`,
      body,
      ctx,
    );
    cursor = { page: cursor.page, y: cursor.y - 6 };
  }
  return cursor;
}

function renderMeasurements(
  cursor: PageCursor,
  inputs: ReportInputs,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
): PageCursor {
  const ctx: PageContext = { doc, accent, theme, organisation };
  // Keep-with-next: an empty section is a heading + a short placeholder —
  // reserve exactly that, so the block stays with its predecessor whenever
  // it fits and never splits across the break.
  const mPlaceholder =
    'No measurements taken. Use the Measure tool on the tool dock to record distances, areas, or volumes before exporting.';
  cursor = ensureSpace(
    cursor,
    inputs.measurements.length === 0 ? sectionKeepTogetherSpace(mPlaceholder, body) : 60,
    doc, accent, theme, organisation,
  );
  cursor = drawSectionHeader(cursor, `Measurements (${inputs.measurements.length})`, accent, bold);
  if (inputs.measurementsWithheld) {
    cursor = ensureSpace(cursor, sectionKeepTogetherSpace(inputs.measurementsWithheld, body), doc, accent, theme, organisation);
    cursor = drawBodyLine(cursor, inputs.measurementsWithheld, body, ctx);
  }
  if (inputs.measurements.length === 0) {
    cursor = drawBodyLine(cursor, mPlaceholder, body, ctx);
    return { page: cursor.page, y: cursor.y - 10 };
  }
  for (const m of inputs.measurements) {
    // v0.3.10 Profile-as-Deliverable — profile rows expand into a
    // multi-line block when `profileExtras` is present. Estimate the
    // vertical space needed before drawing so a row never splits
    // across a page boundary.
    const extras = m.profileExtras;
    let rowH = 16;
    if (extras) {
      rowH = 16 + 12 * 4 + (extras.coverageCaveat ? 12 : 0) + (extras.chart ? 68 : 0);
    }
    if (m.note) rowH += 28;
    if (m.support) rowH += 28;
    cursor = ensureSpace(cursor, rowH, doc, accent, theme, organisation);
    cursor = drawLabelValueRow(cursor, `${m.kind} · ${m.name}`, m.value, body, bold, ctx);
    if (m.note) cursor = drawLabelValueRow(cursor, '  note', m.note, body, bold, ctx);
    if (m.support) cursor = drawLabelValueRow(cursor, '  support grade', m.support, body, bold, ctx);
    if (extras) {
      cursor = drawLabelValueRow(cursor, '  summary', extras.summary, body, bold, ctx);
      cursor = drawLabelValueRow(cursor, '  stations', extras.stations, body, bold, ctx);
      cursor = drawLabelValueRow(cursor, '  interval', extras.stationInterval, body, bold, ctx);
      cursor = drawLabelValueRow(cursor, '  slopes', extras.slopeSummary, body, bold, ctx);
      if (extras.coverageCaveat) {
        cursor = drawLabelValueRow(cursor, '  coverage', extras.coverageCaveat, body, bold, ctx);
      }
      if (extras.chart && extras.chart.length >= 2) {
        cursor = drawProfileChart(cursor, extras.chart, theme, accent, doc, body, organisation);
      }
    }
  }
  // Footer caveat — civil/survey users need to see "this is not
  // survey-grade unless validated" once at the bottom of the
  // measurements section. v0.3.10 Profile-as-Deliverable stream.
  if (inputs.measurements.some((m) => m.kind === 'profile')) {
    cursor = ensureSpace(cursor, 14, doc, accent, theme, organisation);
    cursor = drawBodyLine(
      cursor,
      'Profile measurements are for visual inspection. Treat them as ' +
        'survey-grade only when validated against ground truth + procedures.',
      body,
      ctx,
    );
  }
  return { page: cursor.page, y: cursor.y - 10 };
}

/**
 * Keep every drawn string WinAnsi-encodable. pdf-lib's
 * StandardFonts.Helvetica is WinAnsi (CP1252)-encoded; characters outside
 * its repertoire throw "WinAnsi cannot encode" at draw time, and the
 * per-section error path would then drop the whole section. Sanitising
 * up-front keeps that path for genuine bugs.
 *
 * WinAnsi genuinely COVERS the typographic glyphs an engineering report
 * needs — ×, ÷, ±, ², ³, °, ·, §, µ, em/en dashes, ellipsis, curly quotes,
 * bullets — so those pass through untouched and print as themselves (the
 * pre-v0.5.4 ASCII fallbacks "m^2", "--", "1.96 x" are gone). Only glyphs
 * WinAnsi truly lacks are mapped: comparison operators to ASCII, Greek to
 * names, and Latin-Extended letters from cited author names to their base
 * letters. Anything else becomes '?' so the substitution stays visible.
 *
 * Exported for the glyph-substitution unit tests.
 */
/** CP1252 keeps these beyond Latin-1, so this sheet prints them as written. */
const CP1252_EXTRAS = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';

/**
 * The shared table's entries this sheet actually needs: the symbols CP1252
 * cannot encode. Entries WinAnsi already has (×, the dashes, the curly quotes)
 * are left alone, since this sheet prints them verbatim.
 */
const SHARED_SYMBOLS_RE = new RegExp(
  `[${Object.keys(WIN_ANSI_TRANSLITERATIONS)
    .filter((ch) => ch.codePointAt(0)! > 0xff && !CP1252_EXTRAS.includes(ch))
    .join('')}]`,
  'g',
);

export function sanitiseForPdf(input: string): string {
  return (
    input
      // Operators and Greek WinAnsi genuinely lacks come from the shared table,
      // so a glyph added there is covered on this sheet too. Applied ahead of
      // the letter transliterations below, which this sheet needs and the other
      // sheets do not: cited author names carry Latin-Extended letters.
      .replace(SHARED_SYMBOLS_RE, (ch) => WIN_ANSI_TRANSLITERATIONS[ch] ?? ch)
      // Latin-Extended letters that appear in cited author names
      // (e.g. "Ruzgienė") — transliterated to their base letter rather
      // than degraded to '?'. This list covers the Latin-Extended-A
      // letters realistically seen in survey/remote-sensing citations.
      .replaceAll(/[ĀĄ]/g, 'A').replaceAll(/[āą]/g, 'a')
      .replaceAll(/[ĆĈĊČ]/g, 'C').replaceAll(/[ćĉċč]/g, 'c')
      .replaceAll(/[ĒĖĘĚ]/g, 'E').replaceAll(/[ēėęě]/g, 'e')
      .replaceAll(/[ĜĞĠĢ]/g, 'G').replaceAll(/[ĝğġģ]/g, 'g')
      .replaceAll(/[ĨĪĮİ]/g, 'I').replaceAll(/[ĩīįı]/g, 'i')
      .replaceAll(/[ĹĻĽŁ]/g, 'L').replaceAll(/[ĺļľł]/g, 'l')
      .replaceAll(/[ŃŅŇ]/g, 'N').replaceAll(/[ńņň]/g, 'n')
      .replaceAll(/[ŌŐ]/g, 'O').replaceAll(/[ōő]/g, 'o')
      .replaceAll(/[ŔŖŘ]/g, 'R').replaceAll(/[ŕŗř]/g, 'r')
      .replaceAll(/[ŚŜŞ]/g, 'S').replaceAll(/[śŝş]/g, 's')
      .replaceAll(/[ŢŤ]/g, 'T').replaceAll(/[ţť]/g, 't')
      .replaceAll(/[ŨŪŬŮŰŲ]/g, 'U').replaceAll(/[ũūŭůűų]/g, 'u')
      .replaceAll(/[ŹŻ]/g, 'Z').replaceAll(/[źż]/g, 'z')
      // Fallback: any remaining codepoint outside pdf-lib Helvetica's
      // WinAnsi repertoire — printable ASCII, the Latin-1 supplement, and
      // the CP1252 punctuation block (dashes, ellipsis, quotes, bullet,
      // €, ‰, ™, Š/š, Ž/ž, Œ/œ, Ÿ, ƒ, †, ‡, ‹›, ‚„, ˆ, ˜) — is
      // replaced with '?'. The section keeps rendering and the
      // substitution stays visible so the user can clean up the source.
      // Known symbols (>=, arrows, Greek used in formulas) transliterate to
      // their ASCII stand-ins first, so a warning quoting a threshold reads
      // as text rather than as a question mark.
      .replace(/[^\x20-\x7E\xA0-\xFF€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/g,
        (ch) => WIN_ANSI_TRANSLITERATIONS[ch] ?? '?')
  );
}

// v0.5.5 P12 — the Acceptance Checklist renderer (v0.3.6) was removed with
// the `scan-acceptance` template: its checklist was metadata-only presence
// rows, the same title-overpromising defect the consolidation fixes. It
// returns behind real cloud-sampled checks (density / void map / NPS /
// RMSE, Lohani & Ghosh 2017) once the analysis seam lands.

function renderTechnicalNotes(
  cursor: PageCursor,
  inputs: ReportInputs,
  doc: PDFDocument,
  accent: ParsedColor,
  theme: ReportThemePalette,
  body: PDFFont,
  bold: PDFFont,
  organisation: string | undefined,
): PageCursor {
  const ctx: PageContext = { doc, accent, theme, organisation };
  // Keep-with-next (see renderMeasurements): the empty block reserves
  // exactly heading + placeholder, and a short notes body reserves its
  // first line with the heading.
  const nPlaceholder =
    'No technical notes were recorded for this scan.';
  cursor = ensureSpace(
    cursor,
    inputs.technicalNotes ? 60 : sectionKeepTogetherSpace(nPlaceholder, body),
    doc, accent, theme, organisation,
  );
  cursor = drawSectionHeader(cursor, 'Technical notes', accent, bold);
  if (!inputs.technicalNotes) {
    cursor = drawBodyLine(cursor, nPlaceholder, body, ctx);
    return { page: cursor.page, y: cursor.y - 10 };
  }
  // Split on newlines; each line wraps to the content width. The notes are the author's own document, bounded as a whole by the
  // engine's MAX_TECHNICAL_NOTES_BYTES, so they are not capped per field.
  // Each wrapped line checks its own room, and a page the notes continue
  // onto opens with "Technical notes (continued)".
  const continued = { label: 'Technical notes', bold };
  for (const line of inputs.technicalNotes.split('\n')) {
    cursor = drawBodyLine(cursor, line, body, ctx, { continued });
  }
  return cursor;
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

async function embedVisual(doc: PDFDocument, asset: ReportVisualAsset): Promise<PDFImage | null> {
  try {
    const bytes = new Uint8Array(await asset.blob.arrayBuffer());
    // PNG is the Studio's exclusive output format; pdf-lib's
    // embedPng is the right call.
    return await doc.embedPng(bytes);
  } catch {
    return null;
  }
}

function embedDataUrl(doc: PDFDocument, dataUrl: string): Promise<PDFImage> {
  const match = /^data:image\/(png|jpeg|jpg);base64,(.+)$/i.exec(dataUrl);
  if (!match) throw new Error('Branding logo: only PNG / JPEG data URLs are supported.');
  const isPng = match[1].toLowerCase() === 'png';
  const bytes = base64ToBytes(match[2]);
  return isPng ? doc.embedPng(bytes) : doc.embedJpg(bytes);
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number): string => n.toString().padStart(2, '0');
  // UTC with the zone named, the same form the map sheet prints.
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ` +
         `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}

/**
 * Pass over every page after the document is built, stamping the page
 * number + total count in the footer. Done in a second pass so the total
 * is known.
 *
 * accepts a theme so the footer text colour matches the page
 * palette (dark themes need light footer text), and an optional
 * `footerNote` that's rendered above the standard line for compliance /
 * footer / project-code annotations.
 */
function stampFooterPageNumbers(
  doc: PDFDocument,
  body: PDFFont,
  theme: ReportThemePalette,
  footerNote: string | undefined,
): void {
  const pages = doc.getPages();
  const total = pages.length;
  for (let i = 0; i < total; i++) {
    const standardLine = `OpenLiDARViewer · ${i + 1} of ${total}`;
    pages[i].drawText(sanitiseForPdf(standardLine), {
      x: MARGIN, y: 12,
      size: 9, font: body,
      color: rgb(theme.mutedText.r, theme.mutedText.g, theme.mutedText.b),
    });
    if (footerNote) {
      pages[i].drawText(sanitiseForPdf(footerNote), {
        x: MARGIN, y: 22,
        size: 8, font: body,
        color: rgb(theme.mutedText.r, theme.mutedText.g, theme.mutedText.b),
      });
    }
  }
}
