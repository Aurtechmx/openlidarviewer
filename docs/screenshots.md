# Screenshots

Reference images used in the README. The screenshots live in `docs/screenshots/`
and the banner in `docs/assets/`.

All of them use the GURS CLSS 2023 survey of Slovenia (© GURS. Surveying and
Mapping Authority of the Republic of Slovenia, classified point cloud (CLSS),
2023, CC BY 4.0), streamed from the built-in catalogue at High quality:

- Tile GKOT_462_101, Ljubljana's city centre.
- Tile GKOT_433_100, a wooded valley. Its terrain analyses ran on the points
  loaded at the time (8.0M of 19.1M for Flow Pulse and the profile, 5.2M for
  the contours), so the app labels them as previews.

The images are renderings made in OpenLiDARViewer.

## olv-hero.jpg

The README banner. Ljubljana from one camera, coloured by class on the left
and by elevation on the right, with 8.0M of the tile's 15.5M points loaded.
The five cards below are crops of the screenshots on this page.

## viewer-colour.jpg

Ljubljana in an oblique view, in the colours recorded with the survey. The
streaming panel shows the source, its coordinate system and the GURS credit.

## classes.jpg

The same view coloured by class, with the Classes panel listing each class's
share of the points streamed so far.

## measure-distance.jpg

A 552.46 m distance measured across the Ljubljanica river. The file declares
no vertical unit, so the result card says heights are assumed to be in the
horizontal unit.

## flow-pulse.jpg

Flow Pulse on the valley tile, Ground class only, coloured by elevation.
The shaded relief map in the panel and the 3D view both show the drainage
network and the path traced downhill from a picked cell.

## profile-workbench.jpg

A 716.69 m profile across the valley. The chart shows every return in the
strip along the line, 63,677 in all.

## contours.jpg

A close-up of contours in 3D on the valley's ground surface, Ground class only,
coloured by elevation. Index lines are set to Bolder, and the lines are lifted
1 m above the surface on screen only.

## contour-map.jpg

The upper half of the contour map PNG that Contour Studio exports for the
valley: hillshade, 10 m contours, and index lines every 50 m labelled in
metres. The analysis ran on the 5.2M of 19.1M points loaded at the time, so the
map is marked Preview, and contours that are not on measured ground are
dashed.

## contour-map-detail.jpg

A close-up of the same map around the 650 m and 700 m index lines.
