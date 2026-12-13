# Public LiDAR: verified-dataset picker

The start screen offers two ways to load public LiDAR without typing a URL: a
curated list of checked COPC and EPT datasets, and a coordinate search that asks
Microsoft Planetary Computer for US 3DEP COPC tiles near a point. Both stream
through the same pipeline as the Open from URL field. No account is required.

## What the picker does

The section "or pick a verified public LiDAR dataset" lists the datasets,
smallest first, each with a size tag (file size for COPC, point count for EPT)
and a short hint. Open streams the chosen dataset. After the start screen is
gone, Open public dataset… in the command palette shows the same list.

## Search by location

Below the dropdown, a "search by location" control (US only, backed by Planetary
Computer) takes coordinates of a US point, or a city pick that auto-fills them,
and asks Microsoft Planetary Computer's public STAC `3dep-lidar-copc` catalog for
COPC tiles near that point. Matching tiles open through the same COPC path.

There is no street-address box and no geocoder. The search sends a small
bounding box around the chosen point to Microsoft's public catalog, not to an
OpenLiDARViewer server, and only when you run it.

## Datasets in the curated list

The shipped list currently holds 6 entries. Two European national programmes
come from FLAI's Open LiDAR Data (Switzerland's swissSURFACE3D and Slovenia's
GURS, each on a verified open licence) on a public EU object-store bucket. The US datasets
(San Francisco, the Channel Islands, Boulder and the north Front Range, Grand Canyon) sit on the USGS and Hobu
west-coast buckets. Sizes run from an 84 MB single COPC file up to
multi-billion-point EPT scans.

Every entry was checked before shipping, with a CORS preflight, a HEAD for size,
and a ranged read of the LAS header. Each entry carries the date of that check.
A host can move or remove a file, so the date says when the URL last answered,
not that it answers now.

Each record also states who published the data, who mirrors it, its licence as a
normalized identity, its format, its native EPSG where one is recorded, and the
document those values were transcribed from. Unknown fields read `unknown`. The
Swiss tile is under the swisstopo free geodata terms.

## Privacy contract

- The location search sends a bounding box to Microsoft Planetary Computer only
  when you run it. The curated list sends no request until Open, and then only a
  direct GET to the public bucket.
- `?notelemetry=1` disables the whole public-LiDAR lookup. With the flag set, the
  panel shows a one-line "lookup is disabled" notice in place of the dropdown and
  search.
- A dataset selection records one categorical event in `localStorage`. The
  counter never leaves the device, and the selected URL never leaves it beyond
  the HTTP GET to the bucket.
- Opening a search result sends the tile URL to Microsoft's signing service
  before the tile is requested.
- Each host receives the connection's IP address and the requested URLs, and
  may keep them in its access logs under its own policy.

## What the picker does not do

- No global coverage. The coordinate search covers US 3DEP COPC only; for
  anything else, paste a `.copc.laz` or `ept.json` URL into the field above the
  picker.
- No OpenLiDARViewer server and no proxy: every request goes straight to a public
  data source, so a catalog that blocks browser requests cannot be reached.
- No API keys, and no caching beyond the browser's own HTTP cache.

## Preparing your own COPC

To host a scan publicly, a small PDAL pipeline is usually enough:

1. Crop with `filters.crop` to the area of interest.
2. Merge sibling tiles with `pdal merge` so the result is one file.
3. Reproject with `filters.reprojection` if downstream consumers expect a
   different CRS.
4. Convert with `writers.copc` to emit a `.copc.laz` ready for range-served
   streaming.

PDAL documentation is at <https://pdal.io/>. Host the file on a range- and
CORS-capable server and paste its URL into the Open from URL field.
