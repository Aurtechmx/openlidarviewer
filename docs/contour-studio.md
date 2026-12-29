# Contour Studio

Contour Studio makes contour exports from an analysed LiDAR scan, in a workspace of its own. Each export carries the evidence grade of the surface it came from.

## The workflow

```text
Load scan → analyze → see terrain readiness → Create Contour Deliverable
          → choose a purpose → review recommendations → export
```

After analysis, a Terrain Products launcher leads the results. Opening it reveals the Contour Studio workspace, top to bottom:

1. The purpose, picked from one list with its description under it.
2. The export bar, led by Contour map sheet (PDF). The Claim line under it says what the exports may claim, why they are previews, and the step that would make them Ready, such as adding a vertical datum. Other caveats fold under All caveats.
3. GeoJSON, DXF and Complete (ZIP), then PNG, SVG, DEM (ZIP) and the Terrain report (PDF), folded. The DEM package options (Include sensitivity, Include attention, Leave out classified noise) sit under the DEM (ZIP) button. The SVG and the PNG drawn from it point their north arrow to grid north. They print the angle of true north under it when the map is placed and in a projected CRS, and OLV has a projection definition for that CRS or can read the projection from its WKT. When the unit in the file contradicts the EPSG code, or the map centre cannot be in the UTM zone, they print the reason in place of the angle.
4. A review bar of recommendations. Its Grid row shows the cell the deliverable is built on, with the recommended grid as advice.
5. Settings and evidence checks, folded: the generalization choice, the deliverable's settings and the six evidence checks.

When contours are blocked, the card still offers Open the DEM package in Export. An export that writes nothing says why on the note line under the exports. Hiding or locking the analysed scan does not stop the exports.

The recommended contour interval on the Contour readiness card is the one the run uses, in the scan's vertical unit; a foot scan adds the metre value, for example "1 ft (0.305 m)". The recommended grid comes from the ground density the panel reports, counting ground returns only.

When the run drew no contour lines, the map sheet, GeoJSON, DXF, Complete (ZIP), PNG and SVG are off, the reason shows under the exports, and the terrain report and the DEM README give the contour interval as none. When no multiple of the finest interval offered (0.1 source units with a measured RMSE, 0.5 without) falls strictly between the lowest and highest point of the ground surface, the Interval row reads "none supportable", and says so when low relief is the only reason. The surface is not blocked for that, and its DEM can still be exported. The launcher card then reads No contour lines for this surface, and the Contours evidence check reads blocked.

In the terrain report, Best for does not name terrain products. On a Good surface analysed in full (not a sample, a clip box or a drawn area) with a known CRS and vertical datum, it names DEM export, measurement and inspection. Any other Good surface reads measurement, inspection and terrain analysis.

## Evidence handling

- Unknown vertical units or a geographic CRS cap the output to cartographic-only; metric contour support is claimed only on a projected metre-based frame, and a source-unit number is never presented as metres.
- Analytical contours are exact isolines of the grid; cartographic contours are generalized for legibility and are never labelled exact.
- A label is never placed on an unsupported span as if it were measured; interpolated spans are marked interpolated.
- Every scientific export gets the same check, which can only downgrade: a product is capped to exploratory when a prerequisite is incomplete and blocked when there is nothing usable. A blocked product writes a diagnostic explanation in place of the deliverable; an exploratory product is watermarked, and the decision is written into each file's provenance.
- Validation is internal (hold-out) only; nothing is survey-grade, and no output asserts certification or standards compliance.

## Purposes

A purpose (Engineering Plan, Survey Review, Terrain Research, Presentation Map, Custom) sets presentation defaults for the settings you have not changed. It never changes what the exports may claim.

## Status and limits

A product that cannot run is disabled, and the reason is shown. The map sheet is also Contour map sheet (PDF) in the Export tab, with the Studio's starting purpose. On the Light and Dark styles the map fills sheet one at a round scale, with the title, the preview notice, the legend and the scale; the data, the accuracy figures, the notes and the purpose appendix follow from sheet two. The dialog's Background choice (Tinted, White, or White, lines only) lets a Light sheet print without the page tint, or without the relief and tint.

When the analysis was built from a display sample or a resident streaming set, the map sheet says so under the accuracy heading and prints the analysed basis; the density reference and accuracy wording follow [What the analysis was built from](terrain-intelligence.md#what-the-analysis-was-built-from). On a placed scan the sheet's orientation arrow reads "Grid N", and its timestamps are in UTC with the zone named.

The WGS 84 contour GeoJSON is refused for a scan on NAD27 or on a datum the viewer cannot confirm, because OLV carries no transformation from that datum to WGS 84; the GeoJSON button is off and shows the reason. When the scan has a CRS, the reason points to Complete (ZIP), which holds the contours as GeoJSON in the source CRS. It is also refused when the scan or a contour cannot be in the UTM zone the scan declares, and when the unit in the file contradicts the EPSG code. In that last case the GeoJSON in Complete (ZIP) keeps the source coordinates with no `crs` member, and its metadata and the README name both units. A scan that declares a local or engineering frame is told its frame has no tie to the Earth, and Complete (ZIP) holds the contours in that frame; its readiness, warnings and terrain report say the frame is not georeferenced rather than calling the CRS unknown.

### When the export is not placed

An export is written in a local frame, not placed in real coordinates, in two cases:

- the run read two or more scans whose origins differ;
- the active scan was not the scan the run read (it was hidden, locked or isolated away when the run started). The exports and the sheet title are then named after the scan that was read.

The Studio shows the step to take. In short: show the scan analysed, hide any other shown scans (or isolate it), make it active and run terrain analysis again; if it was closed, open it first. Showing, hiding, locking or closing a layer during or after the run does not move the export to another scan's origin or rename it. A run that read one scan is placed, also when that scan was moved into the project frame of a scan since closed, and is anchored at the project origin, so its coordinates and .prj match a session that opened only that file.

A run takes its CRS, units and vertical datum from the active scan. It does not read a LAS or LAZ streamed beside it. A run that would leave the active scan out is refused when a scan it would read has a different CRS, unit, vertical datum or vertical unit, and the reason names what differs.

In a local-frame export, Complete (ZIP) and DEM (ZIP) write no CRS onto any file and keep the heights recentred. Every file that names a CRS (the DXF comment block, the SVG metadata, the GeoJSON metadata and Provenance.json, the DEM README, the PNG description, the map sheet and the terrain report) gives the scan's CRS as the source CRS, "not placed (local frame)", and the vertical datum as "heights recentred in the local frame (source: <datum>)". The GeoJSON metadata and Provenance.json also carry `localFrame: true`, keep `verticalDatum` as the source datum, and add that wording as `verticalDatumText`.

The Complete (ZIP) README says which frame the native GeoJSON is in, and names both units when the unit in the file contradicts the EPSG code. In Complete (ZIP), Support.tif codes each cell 2 measured, 1 interpolated or 0 no surface; cells outside the survey also carry 0 and are left out of the README shares.

See `docs/validation/THREATS_TO_VALIDITY.md` for the evidence scope.
