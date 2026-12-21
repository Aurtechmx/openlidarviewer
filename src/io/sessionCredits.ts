/**
 * sessionCredits.ts: the source credits a saved project holds, and putting them
 * back on the layers they belong to.
 *
 * A credit returns to a layer only by source: the same address without
 * credentials and query, or the same content fingerprint. A name is never
 * enough, so a local file that shares a tile's name gets none. A project with
 * no credit list leaves each layer the credit its own address gives. An imported project's
 * credits are kept for the rest of the app session, so a matching scan opened
 * after the import gets them too.
 */
import { bindSource, canonicalSource, creditLine, parseSourceCredit, sourceAddressOf, sourceCreditsOf, type SourceCredit } from '../model/sourceCredit';

export interface SessionSourceCredit {
  /** For a reader of the file. Never used to match. */
  readonly layerName: string;
  /** The layer's address without credentials and query, when it was opened from one. */
  readonly address?: string;
  readonly contentFingerprint?: string;
  readonly credits: readonly SourceCredit[];
}

/** The layer facts this reads. */
interface CreditedLayer {
  readonly name: string;
  readonly sourceDigest?: string | null;
}

/** The viewer surface the open layers are read from. */
interface LayerScene {
  readonly streamingCloud?: CreditedLayer | null;
  clouds?(): readonly string[];
  getCloud?(id: string): CreditedLayer | undefined;
}

/** Every open layer, streamed and loaded. */
export function openLayersOf(v: LayerScene): (CreditedLayer | null | undefined)[] {
  return [v.streamingCloud, ...(v.clouds?.() ?? []).map((id) => v.getCloud?.(id))];
}

const MAX_ENTRIES = 256;
const MAX_CREDITS = 16;

export function sessionCreditsOf(layers: ReadonlyArray<CreditedLayer | null | undefined>): SessionSourceCredit[] {
  return layers.flatMap((l) => {
    const credits = sourceCreditsOf(l);
    if (!l || credits.length === 0) return [];
    const address = sourceAddressOf(l);
    return [{ layerName: l.name, ...(address ? { address } : {}), ...(l.sourceDigest ? { contentFingerprint: l.sourceDigest } : {}), credits }];
  });
}

/** Read the list from a file. Entries that are not credits are left out. */
export function parseSessionCredits(raw: unknown): SessionSourceCredit[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_ENTRIES).flatMap((r: unknown) => {
    if (typeof r !== 'object' || r === null) return [];
    const e = r as Record<string, unknown>;
    const credits = Array.isArray(e.credits)
      ? e.credits.slice(0, MAX_CREDITS).map(parseSourceCredit).filter((c): c is SourceCredit => c !== null)
      : [];
    if (credits.length === 0) return [];
    const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v.slice(0, 2048) : null);
    const address = str(e.address), print = str(e.contentFingerprint);
    return [{ layerName: str(e.layerName) ?? '', ...(address ? { address: canonicalSource(address) } : {}), ...(print ? { contentFingerprint: print } : {}), credits }];
  });
}

/** Put a project's credits back on the open layers they belong to. */
export function restoreSessionCredits(saved: readonly SessionSourceCredit[] | undefined, layers: ReadonlyArray<CreditedLayer | null | undefined>): void {
  if (!saved?.length) return;
  for (const layer of layers) {
    if (!layer) continue;
    const address = sourceAddressOf(layer);
    // Addresses are kept without their query, so two files behind one address
    // can share it. Content fingerprints that differ mean different files.
    const match = saved.find((s) => (s.contentFingerprint && layer.sourceDigest
      ? s.contentFingerprint === layer.sourceDigest
      : address !== null && s.address === address));
    if (!match) continue;
    const own = sourceCreditsOf(layer);
    // What the catalog says now stands; the project fills in what it does not know.
    const credits = own.length === 0
      ? match.credits
      : own.map((c) => {
        const m = match.credits.find((x) => x.source === c.source);
        return m && c.period === null ? { ...c, period: m.period } : c;
      });
    if (credits.map(creditLine).join() !== own.map(creditLine).join()) bindSource(layer, address, credits);
  }
}

/** Credits of the projects imported in this app session. */
let imported: SessionSourceCredit[] = [];

/** Keep a project's credits for scans opened after it was imported. */
export function rememberSessionCredits(saved: readonly SessionSourceCredit[] | undefined): void {
  if (!saved?.length) return;
  imported = [...saved, ...imported].slice(0, MAX_ENTRIES);
}

/** Put the credits of projects imported earlier on a layer that has just opened. */
export function applyImportedCredits(layers: ReadonlyArray<CreditedLayer | null | undefined>): void {
  restoreSessionCredits(imported, layers);
}

/** Forget them. For tests. */
export function forgetImportedCredits(): void {
  imported = [];
}
