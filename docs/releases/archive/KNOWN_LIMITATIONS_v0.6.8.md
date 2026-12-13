# Known limitations: OpenLiDARViewer v0.6.8

## No evidence promotion in this release

The register holds 34 claims: 2 at E1, 6 at E2, 9 at E3 and 17 at E4. No product
is at E5, and none moved in this release. One was added: generalized contours are now
their own claim at E2, because the cross-implementation study behind the CONTOURS
E4 ran on the analytical geometry and a simplified line is not covered by it. No field holdout has been run in this release. A product
reaches E5 only against surveyed field reference, and nothing here is that.

## Code that ships but is not reachable

The registration stack (`registrationModel`, `planarIcp`, `generalIcp`,
`rigidSolve`, `tiePointAlignment`, `transformStore`) and the stockpile
area-weighted volume estimator are implemented and tested, and no user path
reaches them. They are recorded in `docs/validation/unreachable-modules.json`,
which a lint enforces, so they are inventory rather than a delivered feature. Do
not read the registration work as epoch alignment you can run.

Three provenance modules are in the same state: the scientific artifact passport
(`scientificArtifactPassport`), the evidence boundary inspector
(`evidenceBoundaryInspector`) and the DTM surface digest (`dtmProductDigest`).
No export constructs a passport, no interface renders the inspector, and no
delivered surface is passed to the digest. The report and manifest digests that do ship
are unaffected and remain real.

## Touch is verified on one engine

Pinch, rotate and two-finger gestures are exercised end to end on Chromium only.
The WebKit and Firefox legs skip those specs. The gesture arithmetic is
unit-tested independently of any engine, so what is unverified is the
integration, not the maths.

## Firefox and WebKit are advisory in CI

The blocking browser gate is Chromium. Firefox and WebKit run the full
deterministic suite; their results are reported but do not block a
release. Both were green on the commit this document describes.

## Remaining measurement basis limitations

- The Analyse ground density and its quality-level chip derive from the resident
  gather, while the Scan Report back-scales to the declared count. The two
  disagree by roughly the stride factor. Both are labelled with their basis; the
  numbers are not reconciled.
- The boundary share seeds its search from every non-measured cell, so on a
  sparse tile most of what it calls boundary is stride gap.
- The oriented bounding box derived by principal components overstates length on
  an elongated footprint. It is labelled unvalidated rather than presented as a
  measurement.
- Three unit defects that were recorded here are now fixed, and all three fail
  closed on an unresolved linear unit rather than presenting a metric figure.
  A measurement CSV or GeoJSON named its columns `length_m`, `area_m2` and
  `volume_m3` whatever the scan's unit turned out to be, so a row printed the
  `units-unverified` retraction in its evidence field while the column name
  still asserted metres to any program parsing the header; with no resolved
  scale those columns are now `length_source`, `area_source2` and
  `volume_source3`. The floor-plan wall band is a physical slice 0.7 to 1.8 m
  above the detected floor, and an inert scale of 1 applied those metres to
  source coordinates, so a foot-unit capture traced skirting at roughly 0.21 to
  0.55 m instead of wall. That changed which points were analysed, not merely
  how they were labelled, so the plan is refused outright until the CRS is
  confirmed. The grid and contour-interval recommender reads extent and relief
  that are in source units and picks from metre ladders, which sized a foot
  capture about 3.3 times too large; those inputs are converted now, and the
  recommendation is withheld entirely when no scale resolves.

The first three would each move a published verdict, so they are recorded here rather than changed in this release. The unit defects were changed, because a
figure labelled in a unit it is not in is a false statement rather than a
verdict.

## What the refusals withhold

- A floor plan is refused for a scan whose linear unit never resolved, which
  includes every local-frame interior capture without a CRS. The wall slice is
  a physical band 0.7 to 1.8 m above the floor and cannot be placed in an
  unknown unit. There is no control yet for declaring a unit without declaring
  a CRS, so a metre-unit phone capture loses the plan until one is added.
- The hold-out validation refuses when the train-only classifier finds no
  ground in the training subset. On a very sparse cloud the whole-cloud
  classifier can find ground where the train-only one does not; no figure is
  reported in that case, and no whole-cloud figure stands in for it.
- A scan with no resolved linear unit reports no ground-return density, no USGS
  3DEP density-floor comparison, no metre RMSEz, NVA or VVA, and no ground
  window or radius for the complexity figures. Those are metric statements over
  source-unit coordinates. One residual stays: the TPI radius is chosen from a
  10 m target divided by the raw cell size, so on such a frame the window is
  sized by a number of unknown unit. The radius in cells is reported beside
  every TPI figure and the ground distance is withheld; changing the selection
  would move a computed figure, which this release does not do.
- Contour, DEM and package exports carry the evidence status of the
  least-supported product they contain, and every one of them contains the DTM,
  which is at E4 with E5 required. The "Internal validation" badge is therefore
  not reachable for any export in this release; a contour cut from a DTM cannot
  be better supported than the DTM.

## The shell has little headroom

The eager bundle measures 804 KiB against an 812 KiB ceiling, above its own
warning threshold. The ceiling moved from 800 to 812 in this release; what grew
is the frame-freshness wiring described below.

## Frame freshness

A coordinate-system change now invalidates a running terrain analysis, a running
classification derive, an in-flight full-cloud grade and a captured space or
object measurement. It also marks a completed derived classification stale,
because the classifier converts physical thresholds into source units, so those
classes only mean what they say in the frame they were derived under. The
classes are kept and the analyses built on them go stale; nothing is discarded.

New work placed while several layers are mounted is stamped in the project
frame, which is the frame its coordinates were already in. A terrain export
whose contributing layers disagree on their origin publishes no world origin at
all, rather than anchoring the combined surface to whichever layer was active.

## Multi-layer mounting is enabled

Physical multi-layer mounting ships enabled. Two georeferenced layers declaring
the same projected CRS mount into one shared project frame at their real
separation, non-destructively, and each boundary recovers the world coordinate
in the frame it names. For far-apart mounts the Float32 residual on the GPU grows with separation. The
mount-precision gate refuses a placement past 1 mm, so one that cannot hold a
millimetre never mounts. Incompatible layers carry no placement and stay in
their own frame.

## No cross-CRS reprojection

Unchanged from prior releases. Scans must share a coordinate reference system to
be compared; the viewer refuses rather than approximating.

## A correction to the v0.6.7 limitations

`KNOWN_LIMITATIONS_v0.6.7.md` records `HOLDOUT-RMSE` and `NVA-VVA` as recomputed
in base R 4.4.1. The two study manifests those claims rest on,
`ACCURACY-RMSE-R-RESIDUALS` and `ACCURACY-NVA95-R-RESIDUALS`, both record
`R version 4.6.1 (2026-06-24)`, and both already did so at the v0.6.7 tag, so
the prose was wrong on the day it shipped. The version that ran is 4.6.1.
`MEAS-PROFILE` cites R 4.4.1, which its own manifest confirms, and is
unaffected. The v0.6.7 file is left as it was published.

## Inherited limits

Everything in `KNOWN_LIMITATIONS_v0.6.7.md` that is not listed above still
applies.
