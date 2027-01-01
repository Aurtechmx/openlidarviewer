# Screenshots

Select an image to open the full resolution file. The [project overview](../README.md) shows some of the same images.

The screenshots were made with v0.7.3. The banner and all screenshots but the
checkpoint example use the GURS CLSS 2023 survey of Slovenia (© GURS. Surveying and
Mapping Authority of the Republic of Slovenia, classified point cloud (CLSS),
2023, CC BY 4.0), streamed from the built-in catalogue at High quality:

- Tile GKOT_462_101, Ljubljana's city centre. Flow Pulse and the profile ran
  on the 6.9M of 15.5M points loaded at the time.
- Tile GKOT_433_100, a wooded valley, for the contours, Inspect terrain and the
  review package. The contours ran on the 7.7M of 19.1M points loaded at the
  time, and Inspect terrain with 6.0M loaded.

Analyses on part of a scan are labelled as previews in the app.

The images are renderings made in OpenLiDARViewer.

## Banner

[View the banner](assets/olv-hero.jpg)

The README banner. Ljubljana from one camera, coloured by class on the left
and by elevation on the right, with 8.0M of the tile's 15.5M points loaded.
The split view was taken with v0.7.2. The five cards below it are crops of
screenshots on this page.

## Ljubljana city centre in its survey colours

[![Ljubljana city centre in its survey colours](screenshots/viewer-colour.jpg)](screenshots/viewer-colour.jpg)

Ljubljana in an oblique view, in the colours recorded with the survey. The
streaming panel shows the source, its coordinate system and the GURS credit.

## Ljubljana coloured by class

[![Ljubljana coloured by class](screenshots/classes.jpg)](screenshots/classes.jpg)

The same view coloured by class, with the Classes panel listing each class's
share of the points streamed so far.

## Measuring a distance

[![Measuring a distance](screenshots/measure-distance.jpg)](screenshots/measure-distance.jpg)

A 549.29 m distance measured across the Ljubljanica river. The file declares
no vertical unit, so the result card says heights are assumed to be in the
horizontal unit.

## Flow Pulse on Ljubljana

[![Flow Pulse on Ljubljana](screenshots/flow-pulse.jpg)](screenshots/flow-pulse.jpg)

Flow Pulse on Ljubljana, Ground class only, coloured by elevation. The panel
shows the shaded relief map with the drainage network and the figures for the
run: 64,333 cells read, 127 outlets, and at least 461,916 m² for the largest
drainage area.

## Drainage below the castle hill

[![Drainage below the castle hill](screenshots/flow-pulse-3d.jpg)](screenshots/flow-pulse-3d.jpg)

The same drainage network in 3D, from the castle hill down to the river.

## Drainage through the streets

[![Drainage through the streets](screenshots/flow-pulse-detail.jpg)](screenshots/flow-pulse-detail.jpg)

A close-up of drainage following the streets. The gaps are buildings, which
are not part of the ground surface.

## Profile Workbench across the river

[![Profile Workbench across the river](screenshots/profile-workbench.jpg)](screenshots/profile-workbench.jpg)

A 710.50 m profile (709.25 m horizontal) from the streets, across the river,
to the castle hill, rising 42.12 m between the picked points. The chart shows
the loaded returns in a 5 m strip either side of the line, 34,118 in all,
coloured by height.

## The full profile section

[![The full profile section](screenshots/profile-chart.jpg)](screenshots/profile-chart.jpg)

The full section from the same profile.

## Roofs and trees in the profile

[![Roofs and trees in the profile](screenshots/profile-detail.jpg)](screenshots/profile-detail.jpg)

A close-up of the section between about 165 m and 465 m along the line.

## Contours on a hillside

[![Contours on a hillside](screenshots/contours.jpg)](screenshots/contours.jpg)

A close-up of contours in 3D on the wooded valley's ground surface, Ground class only,
coloured by elevation. Index lines are set to Bolder, and the lines are lifted
1 m above the surface on screen only.

## Contour map of the valley

[![Contour map of the valley](screenshots/contour-map.jpg)](screenshots/contour-map.jpg)

The upper half of the contour map PNG that Contour Studio exports for the
valley: hillshade, 10 m contours, and index lines every 50 m labelled in
metres. The analysis ran on the 7.7M of 19.1M points loaded at the time, so the
map is marked Preview, and contours that are not on measured ground are
dashed.

## Labelled index contours

[![Labelled index contours](screenshots/contour-map-detail.jpg)](screenshots/contour-map-detail.jpg)

A close-up of the same map around the 650 m and 700 m index lines.

## Inspect terrain on the valley

[![Inspect terrain on the valley](screenshots/inspect-terrain.jpg)](screenshots/inspect-terrain.jpg)

One of the 6,886 groups listed for the valley: 8,359 measured cells on a wooded
slope, with a largest reconstruction residual of 4.016 m. The outline sits at the
height of the terrain grid.

## A review package

[![A review package](screenshots/review-package.jpg)](screenshots/review-package.jpg)

The same group saved as a finding and packed for another person. The panel lists
what the file holds and checks its four files against their recorded SHA-256. The
scan is not included; the package holds its web address.

## Comparing terrain with checkpoints

[![Comparing terrain with checkpoints](screenshots/checkpoints.jpg)](screenshots/checkpoints.jpg)

Terrain from a lidar survey of Marsh Island compared with 104 surveyed
checkpoints. 101 of them lie over a cell with a height, and their differences
have an RMSE of 0.029 m. This describes the terrain at these checkpoints and is
not a survey accuracy class. Data: U.S. Geological Survey, public domain,
[doi.org/10.5066/P19TLXVG](https://doi.org/10.5066/P19TLXVG).

## A GeoTIFF image under a scan

[![A GeoTIFF image under a scan](screenshots/image-layer.jpg)](screenshots/image-layer.jpg)

Ljubljana's buildings in their survey colours over a shaded relief GeoTIFF. The
relief was made with GDAL from the terrain that the viewer exported for the same
tile.
