/**
 * profileExportFlow.ts: one profile's sheet export, from the dialog to the
 * file. The Measurements panel and the docked workbench both run it, so there
 * is one assembly of the sheet's inputs: what a second one drops is the CRS,
 * the unit system and the provenance record, which a reader of the file cannot
 * recover from anywhere else.
 */
import { exportLocale } from '../i18n/exportLocale';
import { loadProfilePdf } from '../lazyChunks';
import type { ProfileSheetFields } from '../model/deliverableFields';
import type { DisplayUnits } from '../render/measure/format';
import type { MeasurementSummary } from '../render/measure/MeasureController';
import type { ProfileSheetExtras } from '../render/measure/profileSheetStyled';
import type { GroundComparison } from '../render/measure/groundComparisonDisplay';
import { safeEntryName } from '../export/safeText';
import { profileExportFileName, safeFileStem } from '../render/measure/profileSummary';
import { profilePdfInputFor, withSheetStyle, type ProfileExportContext } from './profilePdfInput';
import { openProfileExportDialog, type ProfileExportChoice } from './profileExportDialog';
import { sameBytes, type SheetBuild } from './sheetPreview';

/** What the sheet is made from, read together at one moment. */
export interface ProfileExportSource {
  readonly summary: MeasurementSummary;
  readonly context: ProfileExportContext | null;
  readonly unitSystem: DisplayUnits;
}

/** A reason the export cannot be made, in words for the user. */
export class ProfileExportRefusal extends Error {
  override readonly name = 'ProfileExportRefusal';
}

export interface ProfileExportRequest {
  /**
   * Read the profile, its frame and its units together. Called when the dialog
   * opens and again as Export is pressed, before anything is awaited: the
   * dialog can be open for minutes, and the sheet is of the profile as it is
   * then. Throws a {@link ProfileExportRefusal} when it cannot be exported.
   */
  readonly capture: () => ProfileExportSource;
  readonly extras: (s: MeasurementSummary) => Promise<ProfileSheetExtras | null>;
  /** The profile's current ground comparison from the workbench, or null when none is drawn or it was taken down. */
  readonly groundComparison?: (s: MeasurementSummary) => GroundComparison | null;
  readonly fields: ProfileSheetFields | undefined;
  /** The measurement itself: unexported details are held against it and go when it does. */
  readonly draftOwner?: object;
  /** Keep the profile's own words on its measurement. */
  readonly saveFields?: (f: ProfileSheetFields) => void;
  readonly download: (blob: Blob, name: string) => void;
  readonly returnFocusTo?: HTMLElement | null;
}

/** The download name for what the user typed: safe, one .pdf, the default when nothing is left of it. */
export function pdfFileName(typed: string, fallback: string): string {
  const stem = safeFileStem(typed.trim().replace(/\.pdf$/i, '')).replace(/^\.+|\.+$/g, '').slice(0, 120);
  return stem === '' ? fallback : safeEntryName(`${stem}.pdf`, fallback);
}

/**
 * Ask, preview, then save the previewed sheet. Resolves false when the user
 * closed the dialog without exporting.
 *
 * Every preview of one dialog carries the same generated time, read as it
 * opens, so the same settings make the same bytes. Export builds the sheet
 * once more from the profile as it is then: the same bytes save the file the
 * user reviewed; different bytes mean the profile changed, and the new page is
 * shown for review instead of saved unseen.
 */
export async function exportProfileSheet(r: ProfileExportRequest): Promise<boolean> {
  const { summary: s, context, unitSystem } = r.capture();
  const fallback = profileExportFileName(context?.scanName, s.name, 'pdf') ?? `${safeFileStem(s.name) || 'profile'}-profile.pdf`;
  const chart = s.profileChart ?? [];
  // The clock is read HERE, at the app boundary. The builder takes the stamp
  // as a parameter so the same sheet is the same bytes.
  const generatedAt = new Date();
  // Pages made without the returns, plan strip and crossings because reading
  // them failed. Export makes such a page the same way, so a read that works
  // again later does not pass for a changed profile.
  const extrasFailed = new WeakSet<Uint8Array>();
  const buildWith = async (c: ProfileExportChoice, skipExtras: boolean): Promise<SheetBuild> => {
    const now = r.capture();
    // The choice between metres and feet stands only while the unit is known.
    const units = now.unitSystem === 'unverified' || c.unitSystem === 'unverified' ? now.unitSystem : c.unitSystem;
    const { buildProfilePdf } = await loadProfilePdf();
    let failed = false;
    const input = await withSheetStyle(
      profilePdfInputFor(now.summary, { context: now.context, unitSystem: units, generatedAt }),
      skipExtras ? async () => null : () => r.extras(now.summary),
      () => { failed = true; },
    );
    const ground = r.groundComparison?.(now.summary) ?? null;
    const fitNotes: string[] = [];
    const bytes = await buildProfilePdf({ ...input, groundComparison: ground, deliverable: c.deliverable, locale: exportLocale(), paper: c.paper, orientation: c.orientation, background: c.background, fitNotes });
    // The same rule as the PNG and the returns: a comparison taken down or replaced mid-build is not printed.
    if (ground && r.groundComparison?.(now.summary) !== ground) throw new ProfileExportRefusal('The ground comparison changed while this page was made. Change any setting to make it again.');
    if (failed || skipExtras) extrasFailed.add(bytes);
    return { bytes, notes: fitNotes };
  };
  const build = (c: ProfileExportChoice): Promise<SheetBuild> => buildWith(c, false);
  return openProfileExportDialog({
    profileName: s.name, scanName: context?.scanName ?? null, lengthM: chart[chart.length - 1]?.distance ?? 0,
    unitSystem, ...(s.profileFoot ? { foot: s.profileFoot } : {}), fields: r.fields ?? {}, defaultFileName: fallback, returnFocusTo: r.returnFocusTo, draftOwner: r.draftOwner,
  }, {
    build,
    save: async (shown, c, closed) => {
      const shownFailed = extrasFailed.has(shown.bytes);
      const again = await buildWith(c, shownFailed);
      // Closed while the sheet was checked: the user changed their mind.
      if (closed()) return;
      if (!sameBytes(again.bytes, shown.bytes)) {
        if (!shownFailed && extrasFailed.has(again.bytes)) throw new ProfileExportRefusal('The returns, plan strip and crossings could not be read this time. Check the new page, then export.');
        throw new ProfileExportRefusal('The profile changed since this page was made. Check the new page, then export.');
      }
      r.saveFields?.(c.fields);
      r.download(new Blob([shown.bytes as BlobPart], { type: 'application/pdf' }), pdfFileName(c.fileName, fallback));
    },
  });
}
