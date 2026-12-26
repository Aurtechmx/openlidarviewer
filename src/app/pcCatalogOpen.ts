/**
 * pcCatalogOpen.ts: open a Planetary Computer catalog pick.
 *
 * The Azure Blob host refuses an unsigned range request (HTTP 409), so a pick
 * signs the asset URL first and then opens the signed URL. The signed URL
 * lasts about an hour.
 *
 * A pick takes ownership of the open ({@link createOpenOwnership}) and passes
 * that claim's signal to the signing request. A newer open (another catalog
 * row, a local file, a direct URL) takes ownership as it starts, which aborts
 * the pending signing. A signing result that arrives after that is dropped:
 * the pick rejects as superseded, so the catalog row frees itself quietly,
 * and it never opens its tile or writes the drop zone over the newer scan.
 *
 * The returned promise is the tile's open, so the catalog row settles on its
 * own outcome. It rejects when the tile was refused or failed. An open the
 * user cancels resolves, so the row is free again without a message.
 */
import type { PcStacItem } from '../io/catalog/planetaryComputer';
import { createOpenOwnership, openSuperseded } from './openOwnership';
import { recordCatalogueCrs } from './pcCatalogueCrs';

export interface PcCatalogOpenDeps {
  /** Sign a raw blob URL; rejects with an AbortError once `signal` aborts. */
  sign: (href: string, signal: AbortSignal) => Promise<string>;
  /** True while any open is loading. */
  isLoading: () => boolean;
  /** Open the signed URL through the remote-URL router. Resolves when the user cancels, too. */
  openUrl: (url: string) => Promise<void>;
  /** Clear the catalog's "Opening" status once the open ended without a failure. */
  markLoaded: () => void;
  /** The drop zone's error toast. */
  showError: (message: string) => void;
  /** Told when the item's catalogue EPSG could not be recorded; the open goes on. */
  onCrsRecordFailed?: (err: unknown) => void;
}

export interface PcCatalogOpener {
  /** Called by every accepted open as it starts, so a pending pick stops. */
  claimOpen(): void;
  /** Record the item's catalogue EPSG for its own stream, then sign and open its asset URL. */
  pick(item: PcStacItem): Promise<void>;
}

export const PC_OPEN_BUSY = 'Already loading. Cancel the current load first.';

export function createPcCatalogOpener(deps: PcCatalogOpenDeps): PcCatalogOpener {
  const ownership = createOpenOwnership();
  return {
    claimOpen: () => { ownership.claim(); },
    async pick(item: PcStacItem): Promise<void> {
      try { recordCatalogueCrs(item); } catch (err) { deps.onCrsRecordFailed?.(err); }
      const claim = ownership.claim();
      const busy = new Error(PC_OPEN_BUSY);
      let started = false;
      try {
        const signed = await deps.sign(item.assetUrl, claim.signal);
        if (!claim.owns()) throw openSuperseded();
        if (deps.isLoading()) throw busy; // the open would only toast and resolve: this tile would not open
        started = true; // from here the open is this tile's own, and takes ownership itself
        await deps.openUrl(signed);
        deps.markLoaded();
      } catch (err) {
        // A newer open took over before this tile started: drop the result without a word.
        if (!started && !claim.owns()) throw openSuperseded();
        const raw = err instanceof Error ? err.message : 'Failed to open the PC tile.';
        // A signing failure reads "PC unavailable", a streaming failure "this file is bad".
        const message = raw.includes('SAS')
          ? `Couldn't authorise the Planetary Computer asset (${raw}). The host may be temporarily unavailable.`
          : raw;
        // A refused open, or a failure while another open loads, leaves that open's progress and Cancel alone.
        if (err !== busy && !deps.isLoading()) deps.showError(message);
        throw new Error(message, { cause: err });
      }
    },
  };
}
