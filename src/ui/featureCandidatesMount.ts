/**
 * featureCandidatesMount.ts — the review surface for extracted feature candidates.
 *
 * The building-footprint and conductor-fit cores propose candidates; this is
 * where a person reviews them. It loads as one split chunk the first time a
 * layer is found to carry building- or wire-classified points, so a session that
 * never opens such data loads none of it. The only route in is
 * `loadFeatureCandidatesMount()` in `lazyChunks.ts`.
 *
 * WHAT THIS SURFACE PROMISES, AND WHAT IT REFUSES TO. Every row is a DERIVED
 * CANDIDATE, never a detected building or a surveyed conductor. It is a proposal
 * from classified points, and when that classification was the viewer's own
 * heuristic rather than the file's, the header says so — a candidate over a
 * guess is a guess. Measures are shown in the source unit always, and in metres
 * only when the linear unit is known; a candidate never invents a metric figure.
 * Nothing here claims a footprint is a building outline of record, and nothing
 * asserts a cadastral or survey accuracy.
 *
 * A conductor is ONE fit over ALL wire-classified points: the core reports a
 * single span and sag, or declines when the points are not linear enough to be a
 * conductor. It is labelled as a parabolic fit, not a calibrated catenary.
 *
 * The review decisions live in a `CandidateReviewStore`, keyed by each
 * candidate's geometry-derived id, so a re-open re-attaches a judgment to the
 * thing it was made about rather than to a list position.
 */

import type { PointCloud } from '../model/PointCloud';
import {
  buildFeatureExtractionInput,
  type FeatureExtractionInput,
} from '../app/featureExtractionInput';
import {
  extractBuildingCandidates,
  extractConductorCandidate,
  type BuildingCandidate,
  type ConductorCandidate,
} from '../features/FeatureExtractionService';
import { CandidateReviewStore, type CandidateStatus } from '../features/candidateReview';
import { footprintsToGeoJson } from '../features/footprintGeoJson';
import { describeWithheldRead, type WithheldReadCounts } from '../science/withheldCounts';
import { methodRef, methodTag } from '../science/methodRegistry';
import { triggerDownload } from '../io/download';
import { LonLatConversionError, type LocalToLonLatSourceZ } from '../export/lonLatMapper';
import { lonLatUpAxisRefusal } from '../export/scanFootprint';
import type { SpatialUpAxis } from '../geo/SpatialContext';
import { spatialUpAxisOf, upFrameRefusal, type LayerUpFrame } from '../geo/frame/layerUpFrame';
import { el } from './dom';

export interface MountFeatureCandidatesOptions {
  readonly cloud: PointCloud;
  /**
   * Source frame -> WGS 84 lon/lat, origin restore included: the same converter
   * the RFC 7946 contour GeoJSON uses, built from the RESOLVED CRS so a user's
   * correction is honoured. Null when the frame cannot be converted, and the
   * footprint export then refuses rather than writing local numbers into
   * degree fields.
   */
  readonly toLonLat: LocalToLonLatSourceZ | null;
  /**
   * The mapper's own reason when `toLonLat` is null (an unsupported CRS, or a
   * datum such as NAD27 that needs a transformation OLV does not apply yet).
   */
  readonly lonLatRefusal?: string | null;
  /**
   * Metres per source unit from the RESOLVED frame, or undefined when the frame
   * states none. The extraction had derived this from `cloud.metadata.crs` — the
   * file's DECLARATION — so a scan the user re-declared kept producing areas and
   * spans in the rejected unit while the rest of the app used the correction.
   */
  readonly unitToMetres?: number;
  /**
   * Metres per source unit on the VERTICAL axis, for the conductor sag and fit
   * residual. Defaults to {@link unitToMetres}, which is every single-unit CRS.
   */
  readonly verticalUnitToMetres?: number;
  /** The RESOLVED frame's label, for GeoJSON provenance. Never the declared one. */
  readonly crsLabel: string | null;
  /**
   * The scan's up-axis. Extraction itself is axis-aware, but its 2D output goes
   * to a converter whose contract is X = easting, Y = northing, so a geographic
   * export from a non-Z-up scan is refused rather than placed from the wrong pair.
   */
  readonly upAxis: SpatialUpAxis;
  /**
   * The layer's resolved up frame, when the host has it. It decides which pair
   * of stored axes is the ground plane and, when it is unresolved, replaces the
   * launcher with the reason.
   */
  readonly upFrame?: LayerUpFrame | null;
  /** Where the launcher card is rendered. */
  readonly launcherHost: HTMLElement;
  /** The container the review list is rendered into, revealed on launch. */
  readonly reviewHost: HTMLElement;
  /** Reveals `reviewHost`. */
  readonly onLaunch: () => void;
}

export interface MountedFeatureCandidates {
  readonly dispose: () => void;
}

/** A length or area in metres, or in source units when it has no metric value. */
export function measureText(source: number, metric: number | null, unitSuffix: 'm' | 'm²'): string {
  if (metric !== null) return `${metric.toFixed(2)} ${unitSuffix}`;
  return `${source.toFixed(2)} ${unitSuffix === 'm²' ? '(square source units)' : '(source units)'}`;
}

/**
 * Render the launcher and wire the review list behind it.
 *
 * Extraction runs on the first launch, not on mount, so a layer whose launcher
 * is never pressed costs one card.
 */
export function mountFeatureCandidates(
  opts: MountFeatureCandidatesOptions,
): MountedFeatureCandidates {
  const { cloud, launcherHost, reviewHost, onLaunch } = opts;
  const review = new CandidateReviewStore();
  // A CRS label for the GeoJSON provenance, or null when the scan is not
  // georeferenced. Prefer the EPSG code, else the CRS's own best-effort name.
  // A geographic export needs BOTH a convertible frame and a Z-up one.
  const axisRefusal = lonLatUpAxisRefusal(opts.upFrame ? spatialUpAxisOf(opts.upFrame) : opts.upAxis);
  const toLonLat = axisRefusal === null ? opts.toLonLat : null;
  // Provenance label only: which frame the extraction ran in. The coordinates
  // written are lon/lat, so this is never a coordinate declaration.
  const crsLabel = opts.crsLabel;
  let built = false;

  const card = el('div', { className: 'olv-feature-launcher' });
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', 'Feature candidates');
  card.append(el('div', { className: 'olv-feature-launcher-head', text: 'Feature Candidates' }));
  card.append(
    el('div', {
      className: 'olv-feature-launcher-title',
      text: 'Propose footprints and conductors from classified points',
    }),
  );

  // Read the building/wire points once, here, so the gate that showed this
  // launcher (any classification present) is separated from the specific fact.
  // The resolved frame is authoritative even when it states no unit: the metric
  // twins then read as unknown rather than reverting to the file's declaration.
  // With no building- or wire-classified points there is nothing to propose,
  // so the launcher renders nothing. A later Classify run bumps the epoch the
  // host keys its remount on, and the card appears when it has something.
  const input = buildFeatureExtractionInput(cloud, {
    metresPerUnit: opts.unitToMetres ?? null,
    verticalMetresPerUnit: opts.verticalUnitToMetres ?? null,
  }, opts.upFrame);
  // A layer with no up axis has no ground plane to propose footprints on. Say
  // so, rather than offering nothing and leaving the absence unexplained.
  const upRefusal = upFrameRefusal(opts.upFrame ?? null);
  if (!input && upRefusal) {
    card.append(el('p', { className: 'olv-feature-launcher-message', text: `Feature candidates not available: ${upRefusal}` }));
    launcherHost.replaceChildren(card);
    return {
      dispose: () => {
        launcherHost.replaceChildren();
        reviewHost.replaceChildren();
      },
    };
  }
  if (!input) {
    launcherHost.replaceChildren();
    return {
      dispose: () => {
        launcherHost.replaceChildren();
        reviewHost.replaceChildren();
      },
    };
  }

  const counts = `${input.buildingPoints.length.toLocaleString('en-US')} building-classified, ${input.conductorPoints.length.toLocaleString('en-US')} wire-classified point(s)`;
  card.append(el('div', { className: 'olv-feature-launcher-fact', text: counts }));
  card.append(
    el('p', {
      className: 'olv-feature-launcher-message',
      text: 'Each result is a derived candidate for review, not a detected building or surveyed conductor.',
    }),
  );

  const button = el('button', {
    className: 'olv-feature-launcher-action',
    text: 'Extract candidates',
    title: 'Group the classified points into candidate footprints for review. Nothing is accepted until you say so.',
  });
  button.type = 'button';
  button.addEventListener('click', () => {
    if (!built) {
      built = true;
      // The export refusal names the real obstacle: the up-axis first, then the
      // mapper's own reason (a datum it will not treat as WGS 84).
      const exportRefusal = axisRefusal ?? (toLonLat ? null : opts.lonLatRefusal ?? null);
      reviewHost.replaceChildren(buildReview(input, review, crsLabel, toLonLat, exportRefusal));
    }
    onLaunch();
  });
  card.append(button);

  launcherHost.replaceChildren(card);

  return {
    dispose: () => {
      launcherHost.replaceChildren();
      reviewHost.replaceChildren();
    },
  };
}

/** Build the review list element from the extraction input. */
function buildReview(
  input: FeatureExtractionInput,
  review: CandidateReviewStore,
  crsLabel: string | null,
  toLonLat: LocalToLonLatSourceZ | null,
  axisRefusal: string | null,
): HTMLElement {
  const root = el('div', { className: 'olv-feature-review' });

  if (input.classificationIsDerived) {
    root.append(
      el('p', {
        className: 'olv-feature-note olv-feature-derived',
        text: 'These candidates are built on the viewer’s own heuristic classification, not on classes from the file, so each candidate rests on a guessed class.',
      }),
    );
  }

  const buildings = extractBuildingCandidates(
    input.buildingPoints,
    input.buildingGrid,
    input.unit,
  );
  const conductor = extractConductorCandidate(
    input.conductorPoints, input.unit, input.up, undefined, input.verticalUnit,
  );
  const conductors = conductor ? [conductor] : [];

  const w = input.withheld;
  if (typeof w.withheldExcluded === 'number' && w.withheldExcluded > 0) {
    root.append(el('p', { className: 'olv-feature-note olv-feature-withheld', text: `Building and wire points: ${describeWithheldRead(w)}` }));
  }
  root.append(renderBuildingSection(buildings, review, crsLabel, toLonLat, axisRefusal, w));
  root.append(renderConductorSection(conductors, input.conductorPoints.length, review));
  return root;
}

function statusChips(
  id: string,
  review: CandidateReviewStore,
  row: HTMLElement,
): HTMLElement {
  const chips = el('div', { className: 'olv-feature-chips' });
  const paint = (): void => {
    const status: CandidateStatus = review.statusOf(id);
    row.dataset.status = status;
    for (const [value, btn] of entries) {
      btn.classList.toggle('is-active', value === status);
      btn.setAttribute('aria-pressed', value === status ? 'true' : 'false');
    }
  };
  const entries: ReadonlyArray<readonly [CandidateStatus, HTMLButtonElement]> = (
    [
      ['accepted', 'Accept'],
      ['review', 'Pending'],
      ['rejected', 'Reject'],
    ] as ReadonlyArray<readonly [CandidateStatus, string]>
  ).map(([value, label]) => {
    const tip =
      value === 'accepted'
        ? 'Mark this candidate as accepted.'
        : value === 'rejected'
          ? 'Mark this candidate as rejected.'
          : 'Reset this candidate to pending: no decision recorded yet.';
    const btn = el('button', { className: 'olv-feature-chip', text: label, tip });
    btn.type = 'button';
    btn.addEventListener('click', () => {
      if (value === 'accepted') review.accept(id);
      else if (value === 'rejected') review.reject(id);
      else review.reset(id);
      paint();
    });
    chips.append(btn);
    return [value, btn] as const;
  });
  paint();
  return chips;
}

function renderBuildingSection(
  buildings: readonly BuildingCandidate[],
  review: CandidateReviewStore,
  crsLabel: string | null,
  toLonLat: LocalToLonLatSourceZ | null,
  axisRefusal: string | null,
  withheld?: WithheldReadCounts,
): HTMLElement {
  const section = el('div', { className: 'olv-feature-section' });
  section.append(
    el('h4', { text: `Building footprints: ${buildings.length} candidate(s)` }),
  );
  section.append(
    el('p', {
      className: 'olv-feature-note',
      text: 'Connected regions of building-classified points. A region can be trees or noise that survived classification; it is not asserted to be a building.',
    }),
  );
  if (buildings.length === 0) {
    section.append(el('p', { className: 'olv-feature-empty', text: 'No footprint candidates. Building extraction found nothing to review.' }));
    return section;
  }
  section.append(
    el('p', {
      className: 'olv-feature-note',
      text: 'The area counts whole grid cells, so it can be far from the true area when a region is only a few cells wide.',
    }),
  );
  for (const b of buildings) {
    const row = el('div', { className: 'olv-feature-row' });
    row.append(el('div', { className: 'olv-feature-id', text: b.id }));
    row.append(
      el('div', {
        className: 'olv-feature-measure',
        text: `Area ${measureText(b.areaSource, b.areaM2, 'm²')} in ${b.cellCount} ${b.cellCount === 1 ? 'cell' : 'cells'} of ${measureText(b.cellSizeSource, b.cellSizeM, 'm')}`,
      }),
    );
    row.append(statusChips(b.id, review, row));
    section.append(row);
  }
  section.append(buildFootprintExport(buildings, review, crsLabel, toLonLat, axisRefusal, withheld));
  return section;
}

/**
 * The GeoJSON FeatureCollection for the ACCEPTED building footprints, or null
 * when none are accepted. Pure: maps each accepted candidate to the exporter's
 * input and stamps the CRS + the registered method tag. The exporter itself
 * hard-codes the derived-candidate labelling, so this can never emit an
 * unreviewed candidate (the accepted-filter) nor a certified outline.
 */
export function acceptedFootprintGeoJson(
  buildings: readonly BuildingCandidate[],
  review: CandidateReviewStore,
  crsLabel: string | null,
  toLonLat: LocalToLonLatSourceZ | null,
  /** What extraction read; recorded in the file when a Withheld point was left out. */
  withheld?: WithheldReadCounts,
): ReturnType<typeof footprintsToGeoJson> | null {
  const accepted = review.accepted(buildings);
  if (accepted.length === 0) return null;
  // No converter, no file. Extraction works in the recentred frame, so writing
  // those coordinates out is only meaningful once they are put back where they
  // belong; without a reprojection they would leave as local numbers under a
  // georeferenced label. The scan-footprint KML refuses on the same rule.
  if (!toLonLat) return null;
  const ll = (x: number, y: number): { x: number; y: number } => {
    const [lon, lat] = toLonLat([x, y, 0]);
    return { x: lon, y: lat };
  };
  const ringOf = (b: BuildingCandidate): { x: number; y: number }[] => {
    const ring = b.ring.map((p) => ll(p.x, p.y));
    const lons = ring.map((p) => p.x);
    if (Math.max(...lons) - Math.min(...lons) > 180) {
      throw new LonLatConversionError(`Footprint ${b.id} crosses the 180° meridian (the date line), and this export does not split a footprint there.`);
    }
    return ring;
  };
  return footprintsToGeoJson(
    accepted.map((b) => ({
      ring: ringOf(b),
      areaSource: b.areaSource,
      areaM2: b.areaM2,
      cellSizeSource: b.cellSizeSource,
      cellSizeM: b.cellSizeM,
      // The centroid travels with the ring, in the same frame as the ring.
      centroidX: ll(b.centroid[0], b.centroid[1]).x,
      centroidY: ll(b.centroid[0], b.centroid[1]).y,
      id: b.id,
    })),
    {
      sourceCrsLabel: crsLabel,
      method: methodTag(methodRef('olv.feature.building-footprint')),
      withheld,
      datumCaveat: toLonLat.datumCaveat ?? null,
    },
  );
}

/**
 * The "Export accepted (GeoJSON)" control. The accepted set is recomputed at
 * click time from the live review store, so it never ships an unreviewed or
 * since-rejected candidate. A status line reports what happened rather than
 * downloading an empty file.
 */
function buildFootprintExport(
  buildings: readonly BuildingCandidate[],
  review: CandidateReviewStore,
  crsLabel: string | null,
  toLonLat: LocalToLonLatSourceZ | null,
  /** Why no geographic export is possible: the up-axis or the datum. */
  axisRefusal: string | null,
  withheld?: WithheldReadCounts,
): HTMLElement {
  const wrap = el('div', { className: 'olv-feature-export' });
  const status = el('div', { className: 'olv-feature-export-status', text: '' });
  const button = el('button', {
    className: 'olv-feature-export-action',
    text: 'Export accepted (GeoJSON)',
    title: 'Write only the candidates you accepted, as GeoJSON in the scan coordinate reference system.',
  });
  button.type = 'button';
  button.title = 'Download the ACCEPTED building-footprint candidates as RFC 7946 GeoJSON. Derived candidates, not surveyed outlines.';
  button.addEventListener('click', () => {
    // Two different refusals. Reporting "accept a candidate first" for a
    // georeferencing failure would send the user to do something that cannot
    // help, so the frame is checked on its own and says what is actually wrong.
    if (!toLonLat) {
      // Two different reasons, and sending the user to fix the CRS when the real
      // problem is the up-axis would waste their time.
      status.textContent = axisRefusal
        ?? 'Not exported: this scan has no coordinate reference system that can be '
          + 'converted to longitude and latitude, and GeoJSON positions are defined '
          + 'in WGS 84. Assign or correct the CRS, then export.';
      return;
    }
    let geojson: ReturnType<typeof acceptedFootprintGeoJson>;
    try {
      geojson = acceptedFootprintGeoJson(buildings, review, crsLabel, toLonLat, withheld);
    } catch (e) {
      // A corner outside the grid of the scan's zone has no longitude and latitude.
      if (!(e instanceof LonLatConversionError)) throw e;
      status.textContent = `Not exported. ${e.message}`;
      return;
    }
    if (!geojson) {
      status.textContent = 'No accepted footprints to export: accept at least one candidate first.';
      return;
    }
    const blob = new Blob([JSON.stringify(geojson, null, 2)], { type: 'application/geo+json' });
    triggerDownload(blob, 'building-footprint-candidates.geojson');
    status.textContent = `Exported ${geojson.features.length} accepted footprint candidate(s).`;
  });
  wrap.append(button, status);
  return wrap;
}

function renderConductorSection(
  conductors: readonly ConductorCandidate[],
  wirePointCount: number,
  review: CandidateReviewStore,
): HTMLElement {
  const section = el('div', { className: 'olv-feature-section' });
  section.append(el('h4', { text: `Conductor fit: ${conductors.length} candidate(s)` }));
  section.append(
    el('p', {
      className: 'olv-feature-note',
      text: 'A single parabolic fit over all wire-classified points: a small-sag approximation, not a calibrated catenary. The fit is declined when the points are not linear enough to be one span.',
    }),
  );
  if (conductors.length === 0) {
    section.append(
      el('p', {
        className: 'olv-feature-empty',
        text:
          wirePointCount > 0
            ? 'Wire points were present but did not fit a single conductor span.'
            : 'No wire-classified points. Wire extraction needs a classification that marks wires.',
      }),
    );
    return section;
  }
  for (const c of conductors) {
    const row = el('div', { className: 'olv-feature-row' });
    row.append(el('div', { className: 'olv-feature-id', text: c.id }));
    row.append(
      el('div', {
        className: 'olv-feature-measure',
        text: `Span ${measureText(c.spanSource, c.spanM, 'm')} · sag ${measureText(c.sagSource, c.sagM, 'm')} · linearity ${c.linearity.toFixed(3)} · RMS ${measureText(c.residualRmsSource, c.residualRmsM, 'm')}`,
      }),
    );
    row.append(statusChips(c.id, review, row));
    section.append(row);
  }
  return section;
}
