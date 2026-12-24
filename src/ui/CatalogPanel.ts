/**
 * src/ui/CatalogPanel.ts
 *
 * The public-LiDAR picker that lives in the empty state. It has three
 * jobs:
 *   1. Surface a curated dropdown of hand-vetted public dataset URLs, each
 *      with the date it was last checked.
 *   2. Offer a coordinate-based "search by location" over Microsoft
 *      Planetary Computer's public STAC 3DEP-COPC catalog, for US points.
 *   3. Hold "Find surveys for this area", the search of the same catalog by
 *      an outline and dates (`areaSearch.ts`, loaded when it is opened).
 *   On Open (or on a search hit) it hands the chosen URL to `onPickUrl`.
 *   The caller (main.ts) routes it through `handleRemoteUrl`, which
 *   detects COPC vs. EPT and dispatches to the matching streaming path.
 *
 * Everything streamy — opening the COPC, hierarchy descent, point
 * rendering — happens above this component in `main.ts`. The panel is
 * DOM plus the curated-locations data file plus the lazy-loaded
 * Planetary Computer client. It does no street-address geocoding.
 *
 * Why a curated picker instead of an address input
 * ─────────────────────────────────────────────────
 * The viewer does not ship a "type any street address" workflow.
 * Two prior attempts hit hard limits:
 *   - USGS TNM Products API only surfaces legacy non-streamable LAZ —
 *     zero `.copc.laz` URLs across the bboxes we tested. The address-
 *     based catalog returned tiles that wouldn't open.
 *   - Geocoder-based dispatch tied user experience to Nominatim
 *     accuracy + 3DEP's incomplete COPC migration. Most addresses
 *     produced "no coverage" responses.
 *
 * So address geocoding was removed. What remains is the curated list
 * (URLs we have verified, so first-time users see streaming work on the
 * first click) and a coordinate search against Planetary Computer for
 * the US case. Power users paste their own COPC URL into the dedicated
 * field below the picker.
 *
 * Privacy contract
 * ────────────────
 * - No street-address geocoder request fires.
 * - The curated dropdown fires no request until Open; then the only
 *   network activity is the EPT manifest GET (for EPT URLs) or COPC
 *   HEAD + range read (for COPC URLs) — the same requests the
 *   open-from-URL field has always made.
 * - The location search sends a bbox query to Planetary Computer's
 *   public STAC, and one request per further result page, only when the user runs it. Opening a result sends one
 *   more request, to Planetary Computer's SAS `/sign` endpoint with that
 *   asset's blob URL, before the streaming open.
 * - The area search sends the box and dates it lists, only on its Search.
 *   The outline and the file it came from stay on the device.
 * - The `?notelemetry=1` URL flag disables the whole lookup, curated
 *   dropdown and both searches, since a per-tile fetch is a
 *   categorical access event the user may opt out of.
 */

import { el } from './dom';
import {
  CURATED_LOCATIONS,
  curatedFormatText,
  curatedSizeBytes,
  curatedUsageCategory,
  getCuratedLocation,
  type CuratedLocation,
} from '../io/catalog/curatedLocations';
import type { PcStacItem } from '../io/catalog/planetaryComputer';
import type { Sample } from './Stage';
import { loadAreaSearch, loadPlanetaryComputerCatalog } from '../lazyChunks';
import type { AreaSearch } from './areaSearch';
import type { DrawnAreas } from '../app/drawnSearchAreas';
import { watchNextAlert } from './alertWatch';
import { parseLatLonPair } from './coordinatePair';

/**
 * The default hint under the dropdown, shown until a location is picked. The
 * count and the formats come from the records.
 */
const CATALOG_HINT =
  `${curatedFormatText()} from European national programmes, with publisher and `
  + 'licence shown. For your own COPC or EPT URL, use the field below.';

/** A record's own hint, and when its address last answered. No later check is implied. */
const locationHint = (loc: CuratedLocation): string =>
  `${loc.hint} Address last checked on ${loc.verifiedAt}; the host can move or remove the file.`;

/**
 * The curated entry the start screen promotes as its one-click demo.
 *
 * It must be a record whose licence the tree actually records, which a
 * test enforces. Everything the button shows is derived from that record
 * rather than restated here, so the size the cellular-data gate checks
 * cannot drift from the object being fetched.
 */
export const DEMO_SAMPLE_ID = 'flai-ch-swisssurface3d-2022';

/**
 * The "Try a sample scan" dataset, built from its catalog record.
 *
 * main.ts used to declare this object itself, with its own copy of the
 * URL and display name, so a correction to the catalog left the start
 * screen streaming the old object and nothing could see the divergence.
 * It lives beside the picker because the two surface the same record and
 * must not be able to disagree about it. Only the button copy is local.
 *
 * Undefined when the catalog no longer carries the entry: Stage then
 * hides the button rather than offering a dead URL.
 */
export function buildCuratedDemoSample(): Sample | undefined {
  const loc = getCuratedLocation(DEMO_SAMPLE_ID);
  if (!loc) return undefined;
  return {
    id: loc.id,
    label: `${loc.label}, ${loc.sizeLabel}`,
    detail: `${loc.displayName}, via ${loc.mirrorProvider} · streams over your network, nothing uploaded`,
    url: loc.streamUrl,
    name: loc.displayName,
    sizeBytes: curatedSizeBytes(loc),
    sizeLabel: loc.sizeLabel,
  };
}

/** A distance that is not zero is never shown as 0 km. */
function kmText(km: number): string {
  if (km > 0 && km < 0.1) return 'under 0.1 km';
  return `${km < 10 ? km.toFixed(1) : Math.round(km)} km`;
}

export interface CatalogPanelOptions {
  /**
   * Called when the user picks a curated dataset. The caller is
   * responsible for routing the dataset's `streamUrl` into the EPT /
   * COPC streaming pipeline — typically `handleRemoteUrl(url)` in main.
   * `usageCategory` is the counter suffix for this pick, computed here
   * from the record that was picked. The caller records what it is
   * handed: it has the URL but not the entry behind it, and the
   * previous arrangement had it guess, filing every pick — European
   * COPC tiles included — as a US EPT dataset.
   */
  readonly onPickUrl: (url: string, displayName: string, usageCategory: string) => void | Promise<unknown>;
  /**
   * Optional pre-warm hook. Fired when the user changes the dropdown
   * selection (signalling intent), letting main.ts kick off the lazy
   * EPT / streaming chunk fetches before the explicit Open click. The
   * callback is fire-and-forget; failures are swallowed.
   */
  readonly onPickIntent?: (url: string) => void;
  /**
   * v0.3.6 PC STAC integration. Called when the user picks a result
   * from the "Search by location" panel. main.ts uses the item's
   * EPSG to short-circuit CRS resolution (skipping a ~500-700 ms LAS
   * VLR probe), then dispatches the assetUrl through handleRemoteUrl.
   * Falls back to onPickUrl when omitted. A returned promise is the open:
   * the tapped row says so until it settles (see `_openResult`). It must
   * reject when the tile did not open, a refused "already loading" included.
   */
  readonly onPickPcItem?: (item: PcStacItem) => void | Promise<unknown>;
  /** The closed areas of the open scan, for the area search. */
  readonly drawnAreas?: () => Promise<DrawnAreas>;
  /**
   * True when the user opted out of remote queries via
   * `?notelemetry=1`. The panel renders a kind explanation instead of
   * its picker surface.
   */
  readonly suppressed?: boolean;
}

/** A search result being opened: its row, where its outcome is shown, and how to stop listening for it. */
interface OpeningResult {
  readonly row: HTMLButtonElement;
  readonly status: HTMLElement;
  /** Show (true) or clear (false) "Opening…" on the row. `failed` says the open ended without the tile. */
  readonly mark: (on: boolean, failed?: boolean) => void;
  /** True when the handoff returned a promise: only that promise settles this open. */
  owned: boolean;
  stop: () => void;
}

/**
 * The words for a handoff that threw or rejected, or null for an open the host
 * dropped because a newer open took over (an AbortError): that row just frees.
 */
function openFailureText(err: unknown): string | null {
  if ((err as { name?: unknown } | null)?.name === 'AbortError') return null;
  return err instanceof Error && err.message ? err.message : 'The tile could not be opened.';
}

/**
 * The catalog search panel. Pure DOM — owns its root, exposes a
 * `mount()` for callers and a `dispose()` for the empty-state teardown.
 */
export class CatalogPanel {
  readonly root: HTMLElement;

  private readonly _select: HTMLSelectElement;
  private readonly _submit: HTMLButtonElement;
  private readonly _hint: HTMLElement;
  private readonly _status: HTMLElement;
  private readonly _results: HTMLElement;
  private readonly _onPickUrl: (url: string, displayName: string, usageCategory: string) => void | Promise<unknown>;
  private readonly _onPickIntent?: (url: string) => void;
  private readonly _onPickPcItem?: (item: PcStacItem) => void | Promise<unknown>;
  private readonly _drawnAreas?: () => Promise<DrawnAreas>;
  private readonly _suppressed: boolean;
  /** In-flight STAC search controller, if any — supports user cancel. */
  private _pcAbort: AbortController | null = null;
  /** Frees the point search's form after its search was stopped from outside it. */
  private _pcStopped: () => void = () => {};
  /** The area search, once its section was opened. */
  private _areaSearch: AreaSearch | null = null;
  /** The search result being opened, until that open settles. */
  private _opening: OpeningResult | null = null;

  constructor(options: CatalogPanelOptions) {
    this._onPickUrl = options.onPickUrl;
    this._onPickIntent = options.onPickIntent;
    this._onPickPcItem = options.onPickPcItem;
    this._drawnAreas = options.drawnAreas;
    this._suppressed = options.suppressed === true;

    const title = el('label', {
      className: 'olv-catalog-title',
      text: 'or pick a verified public LiDAR dataset',
    });

    this._select = el('select', {
      className: 'olv-catalog-select',
      ariaLabel: 'Curated public LiDAR location',
      tip: 'Stream a verified public LiDAR dataset instead of opening a file.',
    }) as HTMLSelectElement;
    // Leading placeholder option so first paint reads as a prompt, not
    // as an already-picked default.
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Pick a location…';
    placeholder.disabled = true;
    placeholder.selected = true;
    this._select.append(placeholder);
    for (const loc of CURATED_LOCATIONS) {
      const opt = document.createElement('option');
      opt.value = loc.id;
      // Render label + size inline (e.g. "City block · 77 MB" or
      // "Grand Canyon NP ★ · 22.4B pts") so the user can pick by
      // network budget without opening the hint. Native <option>
      // elements can't carry styled spans, so we fold both into the
      // text content with a · separator.
      opt.textContent = `${loc.label} · ${loc.sizeLabel}`;
      this._select.append(opt);
    }

    this._submit = el('button', {
      className: 'olv-catalog-btn',
      text: 'Open',
      title: 'Open the selected public LiDAR dataset',
    });
    this._submit.type = 'submit';
    this._submit.disabled = true;

    this._hint = el('span', {
      className: 'olv-catalog-hint',
      text: CATALOG_HINT,
    });

    this._status = el('div', { className: 'olv-catalog-status' });
    this._results = el('div', { className: 'olv-catalog-results' });

    if (options.suppressed) {
      const suppressed = el('div', {
        className: 'olv-catalog-suppressed',
        text:
          'Public-LiDAR lookup is disabled while ?notelemetry=1 is set. ' +
          'Remove the flag to query public catalogs.',
      });
      this.root = el('div', { className: 'olv-catalog' }, [title, suppressed]);
      this._select.disabled = true;
      this._submit.disabled = true;
      return;
    }

    const form = el('form', { className: 'olv-catalog-form' }, [
      el('div', { className: 'olv-catalog-controls' }, [this._select, this._submit]),
      this._hint,
    ]);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      this._open();
    });
    // Enable the Open button + update the hint as soon as a real
    // location is picked. Auto-fire would feel jumpy on accidental
    // dropdown taps, so we require an explicit Open click — but we DO
    // fire the pre-warm intent now, which lets main.ts kick off the
    // lazy streaming-chunk fetches behind the user's think-time. By the
    // time they click Open, the chunks are usually already cached.
    this._select.addEventListener('change', () => {
      const id = this._select.value;
      const loc = id ? getCuratedLocation(id) : undefined;
      this._submit.disabled = loc === undefined;
      this._hint.textContent = loc ? locationHint(loc) : CATALOG_HINT;
      if (loc && this._onPickIntent) {
        try { this._onPickIntent(loc.streamUrl); } catch { /* fire-and-forget */ }
      }
    });

    // v0.3.6: STAC search by location. Borrowed from the maplibre-gl-
    // usgs-lidar plugin's bbox-search pattern, minus the basemap
    // dependency — we don't need a map to ask the user for a lat/lon.
    // The whole feature lazy-loads the planetaryComputer module on
    // first Search click so the curated-only path stays free.
    const pcSection = this._buildPcSearch();

    this.root = el('div', { className: 'olv-catalog' }, [
      title,
      form,
      this._status,
      this._results,
      pcSection,
      this._buildAreaSearch(),
    ]);
  }

  /** The "Find surveys for this area" disclosure. Its form loads when it is first opened; nothing is searched then. */
  private _buildAreaSearch(): HTMLElement {
    const loading = el('p', { className: 'olv-area-line' });
    loading.setAttribute('role', 'status');
    const details = el('details', { className: 'olv-empty-formats olv-area-search-disclosure' });
    details.append(el('summary', { className: 'olv-empty-formats-summary', text: 'Find surveys for this area (US only: Planetary Computer)' }), loading);
    let asked = false;
    details.addEventListener('toggle', () => {
      if (!details.open || asked) return;
      asked = true;
      loading.textContent = 'Loading the area search.';
      loadAreaSearch().then((m) => {
        this._areaSearch = m.createAreaSearch({
          open: (button, item, title, status, mark) => this._openResult(button, item, title, status, mark),
          release: (list) => this._releaseOpening(list),
          drawnAreas: this._drawnAreas,
          explain: (raw) => this._friendlyPcError(raw),
        });
        loading.remove();
        details.append(this._areaSearch.element);
      }).catch(() => {
        asked = false;
        loading.textContent = 'The area search could not load. Close this section and open it again, or reload the page.';
      });
    });
    return details;
  }

  /**
   * Build the Planetary Computer "Search by location" disclosure. Two
   * inputs (lat, lon), a Search button, an inline status line, and a
   * results list that renders each PC STAC item as a button. Each
   * button click triggers the EPSG short-circuit + handleRemoteUrl
   * dispatch via the `onPickPcItem` callback (or falls back to
   * onPickUrl when omitted).
   */
  private _buildPcSearch(): HTMLElement {
    const summary = el('summary', {
      className: 'olv-empty-formats-summary',
      text: 'Search by location (US only: Planetary Computer)',
    });
    // Discoverability. The previous helper didn't
    // explain what to type or that PC 3DEP only covers the US. The new
    // helper states the constraint up front; quick-pick city chips below
    // fill the lat/lon for users who don't carry coordinates in their head.
    const helper = el('p', {
      className: 'olv-empty-section-caption',
      text:
        'Live USGS 3DEP LiDAR (US only). Enter coordinates of a US location, ' +
        'or pick a city below to auto-fill.',
    });

    const latInput = el('input', {
      className: 'olv-catalog-input',
      type: 'number',
      ariaLabel: 'Latitude',
    });
    latInput.placeholder = 'Latitude: e.g. 40.0';
    latInput.step = 'any';
    latInput.min = '-90';
    latInput.max = '90';

    const lonInput = el('input', {
      className: 'olv-catalog-input',
      type: 'number',
      ariaLabel: 'Longitude',
    });
    lonInput.placeholder = 'Longitude: e.g. -105.27';
    lonInput.step = 'any';
    lonInput.min = '-180';
    lonInput.max = '180';

    const submit = el('button', {
      className: 'olv-catalog-btn',
      text: 'Search',
      title: 'Search Planetary Computer for 3DEP COPC tiles near this point',
    });
    submit.type = 'submit';

    // Quick-pick city chips — auto-fill the lat/lon inputs so first-time
    // users have a one-tap way to see real results. The four chosen here
    // each have dense, recent 3DEP coverage (verified at release time).
    const cities: readonly { readonly name: string; readonly lat: number; readonly lon: number }[] = [
      { name: 'Denver', lat: 39.74, lon: -104.99 },
      { name: 'Manhattan', lat: 40.78, lon: -73.97 },
      { name: 'San Francisco', lat: 37.78, lon: -122.42 },
      { name: 'Grand Canyon', lat: 36.06, lon: -112.11 },
    ];
    const quickPicks = el('div', { className: 'olv-catalog-quickpicks' });
    for (const c of cities) {
      const chip = el('button', {
        className: 'olv-catalog-quickpick',
        type: 'button',
        text: c.name,
        title: `Auto-fill coordinates for ${c.name} (${c.lat}, ${c.lon})`,
      });
      chip.addEventListener('click', () => {
        clearResults();
        latInput.value = String(c.lat);
        lonInput.value = String(c.lon);
        // Move focus to the Search button so Enter fires the search.
        submit.focus();
      });
      quickPicks.append(chip);
    }

    const status = el('div', { className: 'olv-catalog-status' });
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const results = el('div', { className: 'olv-catalog-results' });
    // A result belongs to the place it was searched for: another place drops it and its request.
    const clearResults = (): void => {
      this._cancelPoint();
      this._releaseOpening(results);
      results.replaceChildren();
      status.textContent = '';
      status.classList.remove('is-error');
      submit.disabled = false;
      submit.textContent = 'Search';
    };
    this._pcStopped = () => {
      status.textContent = 'The search was stopped.';
      submit.disabled = false;
      submit.textContent = 'Search';
    };
    latInput.addEventListener('input', clearResults);
    lonInput.addEventListener('input', clearResults);
    // A copied map point is one line ("39.74, -104.99"). A number field refuses
    // it whole, so a pair pasted into either field fills both.
    const pastePair = (event: Event): void => {
      const pair = parseLatLonPair((event as ClipboardEvent).clipboardData?.getData('text') ?? '');
      if (!pair) return;
      event.preventDefault();
      clearResults();
      latInput.value = String(pair.lat);
      lonInput.value = String(pair.lon);
    };
    latInput.addEventListener('paste', pastePair);
    lonInput.addEventListener('paste', pastePair);

    const form = el('form', { className: 'olv-catalog-form' }, [
      el('div', { className: 'olv-catalog-controls' }, [latInput, lonInput, submit]),
      quickPicks,
      status,
      results,
    ]);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const lat = Number.parseFloat(latInput.value);
      const lon = Number.parseFloat(lonInput.value);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
        status.textContent = 'Enter a numeric latitude and longitude.';
        return;
      }
      if (lat < -90 || lat > 90 || lon < -180 || lon > 180) {
        status.textContent = 'Latitude must be -90..90 and longitude -180..180.';
        return;
      }
      void this._runPcSearch(lat, lon, submit, status, results);
    });

    // Distinct disclosure class so the chevron signals "expandable
    // search tool" rather than "expandable text list" — the formats
    // disclosure (olv-empty-formats) above uses the same <details>
    // element for plain text, which would confuse the user (Gestalt
    // similarity violation). A cyan accent border-left distinguishes
    // the active tool surface.
    const details = el('details', { className: 'olv-empty-formats olv-pc-search-disclosure' });
    details.append(summary, helper, form);
    return details;
  }

  /**
   * Fire a PC STAC search by lat/lon and render the results inline.
   * Cancels any in-flight search on a repeat submit. Maps any error
   * to a one-line plain-English message in the status area.
   */
  private async _runPcSearch(
    lat: number,
    lon: number,
    submit: HTMLButtonElement,
    status: HTMLElement,
    results: HTMLElement,
  ): Promise<void> {
    this._pcAbort?.abort();
    const abort = (this._pcAbort = new AbortController());
    const current = (): boolean => this._pcAbort === abort && !abort.signal.aborted;
    submit.disabled = true;
    submit.textContent = 'Searching…';
    status.textContent = '';
    status.classList.remove('is-error');
    this._releaseOpening(results);
    results.replaceChildren();
    try {
      // Reached through lazyChunks so the live transform can't scramble
      // the import specifier (see lazyChunks.ts).
      const mod = await loadPlanetaryComputerCatalog();
      const found = await mod.searchCovering({ lat, lon, signal: abort.signal });
      if (!current()) return;
      const { items } = found;
      const unfinished = found.complete ? '' : ` The search did not finish: ${found.problem}.`;
      const extents = items.filter((i) => !i.footprint).length;
      const covering = items.length - extents;
      const tiles = (n: number): string => `${n} tile${n === 1 ? '' : 's'}`;
      if (items.length > 0) {
        const sure = covering > 0 ? `Found ${tiles(covering)} covering this point${found.complete ? ', newest survey first' : ''}.` : 'No tile is confirmed to cover this point.';
        const maybe = extents > 0 ? ` ${tiles(extents)} ${extents === 1 ? 'states' : 'state'} only an extent around it, so coverage is unverified.` : '';
        status.textContent = `${sure}${maybe}${unfinished}`;
        for (const item of items) results.append(this._pcResult(item, null, status));
      } else {
        status.textContent = found.complete
          ? 'No survey tile in this catalog covers this point.'
          : `No covering tile in the results read so far.${unfinished} This is not a confirmed gap.`;
        const near = el('button', { className: 'olv-catalog-btn', type: 'button', text: 'Show nearby tiles', tip: 'List tiles around the point that do not cover it.' });
        near.addEventListener('click', () => void this._showNearby(lat, lon, near, status, results));
        results.append(near);
      }
    } catch (err) {
      if (!current()) return;
      status.textContent = this._friendlyPcError(err instanceof Error ? err.message : String(err ?? ''));
    } finally {
      // Only the current search owns the button.
      if (current()) {
        this._pcAbort = null;
        submit.disabled = false;
        submit.textContent = 'Search';
      }
    }
  }

  /** Tiles that do not cover the point, with their distance, only when asked for. */
  private async _showNearby(lat: number, lon: number, near: HTMLButtonElement, status: HTMLElement, results: HTMLElement): Promise<void> {
    this._pcAbort?.abort();
    const abort = (this._pcAbort = new AbortController());
    near.disabled = true;
    status.classList.remove('is-error');
    try {
      const mod = await loadPlanetaryComputerCatalog();
      const { items, total, complete, problem } = await mod.searchNearby({ lat, lon, signal: abort.signal });
      if (this._pcAbort !== abort) return;
      results.replaceChildren(...items.map((i) => this._pcResult(i, mod.itemDistanceKm(i, lat, lon), status)));
      const unfinished = complete ? '' : ` The search did not finish: ${problem}.`;
      const shown = total > items.length ? `Nearest ${items.length} of ${total} tiles` : `${items.length} tile${items.length === 1 ? '' : 's'}`;
      status.textContent = (items.length > 0
        ? `${shown} near this point. None is confirmed to cover it.`
        : complete ? 'No survey tile within about 5 km of this point.' : 'No nearby tile in the results read so far.') + unfinished;
    } catch (err) {
      near.disabled = false;
      if (this._pcAbort !== abort) return;
      status.textContent = this._friendlyPcError(err instanceof Error ? err.message : String(err ?? ''));
    } finally {
      if (this._pcAbort === abort) this._pcAbort = null;
    }
  }

  /** One result row. `km` is its distance when it does not cover the searched point. */
  private _pcResult(item: PcStacItem, km: number | null, status: HTMLElement): HTMLButtonElement {
    const title = item.title ?? item.id;
    const start = item.datetime?.start?.slice(0, 10), end = item.datetime?.end?.slice(0, 10);
    const bbox = `${item.bbox[1].toFixed(2)}°N ${item.bbox[0].toFixed(2)}°E → ` +
      `${item.bbox[3].toFixed(2)}°N ${item.bbox[2].toFixed(2)}°E`;
    const detail = [
      km === null ? null : `${kmText(km)} away`,
      item.footprint ? null : 'Extent only, unverified',
      start ? `Surveyed ${start}${end && end !== start ? ` to ${end}` : ''}` : 'Survey date not stated',
      item.source.toUpperCase(),
      item.epsg ? `EPSG:${item.epsg}` : null,
      bbox,
    ].filter(Boolean).join(' · ');
    const detailLine = el('span', { className: 'olv-catalog-result-detail', text: detail });
    const btn = el('button', {
      className: 'olv-catalog-result',
      type: 'button',
      tip: 'Load this catalogue dataset into the viewer.',
    }, [
      el('div', { className: 'olv-catalog-result-main' }, [
        el('span', { className: 'olv-catalog-result-name', text: title }),
      ]),
      detailLine,
    ]);
    btn.addEventListener('click', () => this._openResult(btn, item, title, status, (on) => {
      detailLine.textContent = on ? 'Opening…' : detail;
    }));
    return btn;
  }

  /**
   * Hand a result's tile to the host, and say so on its row until that open
   * settles. A repeat tap on that row is ignored, so it does not start the
   * same open twice.
   *
   * The open runs in the host. When the handoff returns a promise, the open
   * settles on that promise and nothing else, so another open's outcome can
   * never end it. The host can return nothing; that open settles on what the
   * panel is told anyway: `markLoaded()` when the scan attaches (or the open
   * is cancelled), `showOpenError()` for a failure the host routes here, and
   * the drop zone's alert node, which is where the host writes a failed
   * result open. A failure is shown in the search's own status line.
   *
   * An open can also never report back (a host that does not answer), so
   * nothing else is held: the other rows stay usable, and a tap on one of
   * them, or a new search, takes over from the open that went quiet. The
   * open taken over from is no longer followed: its late outcome is dropped.
   */
  private _openResult(row: HTMLButtonElement, item: PcStacItem, title: string, status: HTMLElement, mark: OpeningResult['mark']): void {
    if (this._opening?.row === row) return;
    this._dropOpening();
    const opening: OpeningResult = { row, status, mark, owned: false, stop: () => {} };
    this._opening = opening;
    mark(true);
    row.setAttribute('aria-disabled', 'true');
    status.classList.remove('is-error');
    // Armed before the handoff, which may write the alert before it returns.
    opening.stop = watchNextAlert((text) => this._settleOpen(text, opening));
    let handed: unknown;
    try {
      handed = this._onPickPcItem ? this._onPickPcItem(item) : this._onPickUrl(item.assetUrl, title, 'pc-stac');
    } catch (err) {
      this._settleOpen(openFailureText(err), opening);
      return;
    }
    if (handed instanceof Promise) {
      // This open has its own outcome: stop hearing the page-wide alert node.
      opening.stop();
      opening.stop = () => {};
      opening.owned = true;
      handed.then(() => this._settleOpen(null, opening), (err) => this._settleOpen(openFailureText(err), opening));
    }
  }

  /**
   * End `which` open: free its row, and say a failure. False when it is not the
   * open in progress. With no `which`, only an open without its own promise is
   * ended: that is the call from `markLoaded()` and `showOpenError()`.
   */
  private _settleOpen(failure: string | null, which: OpeningResult | null = this._opening?.owned ? null : this._opening): boolean {
    if (!which || which !== this._opening) return false;
    this._dropOpening(failure !== null);
    if (failure !== null) {
      which.status.textContent = failure;
      which.status.classList.add('is-error');
    }
    return true;
  }

  /** Stop following the open in progress, if any, and free its row. */
  private _dropOpening(failed = false): void {
    const o = this._opening;
    if (!o) return;
    this._opening = null;
    o.stop();
    o.mark(false, failed);
    o.row.setAttribute('aria-disabled', 'false');
  }

  /** Stop following the open in progress when its row is in `list`. The two searches each hold their own rows. */
  private _releaseOpening(list: HTMLElement): void {
    if (this._opening && list.contains(this._opening.row)) this._dropOpening();
  }

  /** Map raw PC STAC errors to a one-line plain-English status message. */
  private _friendlyPcError(raw: string): string {
    const lower = raw.toLowerCase();
    if (lower.includes('cors') || lower.includes('cross-origin')) {
      return 'Couldn\'t reach Planetary Computer (CORS).';
    }
    if (lower.includes('failed to fetch') || lower.includes('networkerror') || lower.includes('load failed')) {
      return 'Couldn\'t reach Planetary Computer: check your connection.';
    }
    if (lower.includes('malformed collection') || lower.includes('invalid json')) {
      return 'Planetary Computer sent a reply that is not a result list, so the search cannot tell whether any tiles match.';
    }
    if (lower.includes('http 4') || lower.includes('http 5')) {
      return 'Planetary Computer returned an error. Try again in a moment.';
    }
    return `Search failed: ${raw}`;
  }

  /**
   * Programmatic entry — open a curated dataset by id. Used by tests +
   * deep links. Honours the same `?notelemetry=1` suppression as the
   * UI path.
   */
  searchFor(id: string): void {
    if (this._suppressed) return;
    const loc = getCuratedLocation(id);
    if (!loc) {
      this._setStatus(`No curated dataset matches "${id}".`);
      return;
    }
    this._select.value = loc.id;
    this._submit.disabled = false;
    this._open();
  }

  /** Stop any running search, by point or by area. The page calls it when the panel goes out of view. A tile being opened goes on. */
  cancel(): void {
    this._areaSearch?.cancel();
    if (this._cancelPoint()) this._pcStopped();
  }

  /** Stop the point search. False when none was running. */
  private _cancelPoint(): boolean {
    if (!this._pcAbort) return false;
    this._pcAbort.abort();
    this._pcAbort = null;
    return true;
  }

  /** Free DOM event listeners (the form's listener is removed with the node). */
  dispose(): void {
    this.cancel();
    this._areaSearch?.dispose();
    this._dropOpening();
    this.root.remove();
  }

  private _open(): void {
    const id = this._select.value;
    const loc = id ? getCuratedLocation(id) : undefined;
    if (!loc) {
      this._setStatus('Pick a dataset to begin.');
      this._results.replaceChildren();
      return;
    }
    this._setStatus(`Opening ${loc.displayName}…`, 'opening');
    this._results.replaceChildren();
    // Direct handoff — main.ts wires this into `handleRemoteUrl` which
    // detects the EPT manifest by URL pattern and routes to the EPT
    // streaming path. No catalog query, no geocoder, no bbox-vs-COPC
    // mismatch.
    Promise.resolve(this._onPickUrl(loc.streamUrl, loc.displayName, curatedUsageCategory(loc.streamUrl)))
      .catch((err: unknown) => console.error('OpenLiDARViewer: could not open the curated stream.', err));
  }

  /**
   * Surface a failed open in the catalog itself. Without this the fetch error
   * was reported elsewhere (the drop zone) while the catalog kept reading
   * "Opening …" — so a blocked remote fetch (e.g. a bucket that doesn't allow
   * the current origin) looked like a silent hang.
   */
  showOpenError(message: string): void {
    // A search result opening without its own promise reports in the search's own line.
    if (this._settleOpen(message)) return;
    this._setStatus(message, 'error');
  }

  /**
   * Clear the "Opening …" pulse once a dataset has successfully attached.
   * Without a success transition the panel kept pulsing "Opening …" after the
   * scan was already loaded (it only had opening + error states). Clears the
   * text and both state classes so the status returns to neutral/idle. A
   * search result opening on its own promise is left to that promise.
   */
  markLoaded(): void {
    this._settleOpen(null);
    this._setStatus('', 'info');
  }

  private _setStatus(text: string, kind: 'info' | 'opening' | 'error' = 'info'): void {
    this._status.textContent = text;
    this._status.classList.toggle('is-opening', kind === 'opening');
    this._status.classList.toggle('is-error', kind === 'error');
  }
}

