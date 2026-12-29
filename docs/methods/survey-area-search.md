# Find surveys for this area

**Find surveys for this area** is a section of the public LiDAR picker on the start screen, and a command in the palette. It asks Microsoft Planetary Computer for tiles of the `3dep-lidar-copc` collection (USGS 3DEP, United States) in a bounding box and a range of days, and compares each tile with the area on the device.

A tile that meets the area is a tile whose stated outline does. It is not a check that points cover the area, and no share of coverage is given.

## The area

- A GeoJSON file with one polygon, read under the rules of [Analyse by boundary](boundary-summary.md#the-boundary-file): one ring, no holes, longitude and latitude on WGS 84.
- An area measured and closed on the open scan. Its vertices go through the conversion the KML export uses, so the scan needs a coordinate system that conversion supports, height as its third axis, and to be the only scan open. The conversion's note on datum and accuracy is shown with the area. An area with a corner that cannot be in the scan's UTM zone is refused with the reason. An edge drawn straight on the grid is halved until each piece is at most 1 km long and its middle is within 0.01 m of the straight line in longitude and latitude, at most 16 times. An outline that needs more than 4,096 vertices is refused.

A drawn area is a copy of its drawing. When a corner moves, the drawing is deleted or reopened, another scan is opened, or the scan closes or gets another coordinate system or place, the area is dropped with its list and any running search, and the section says so. **Use a drawn area** reads it again.

An outline that crosses or touches itself, encloses no area, leaves longitude -180 to 180 or latitude -90 to 90, or crosses 180 degrees of longitude is refused with the reason.

## What is sent

The section lists what **Search** sends before it is pressed: the provider and collection, the bounding box and the dates. The box is the extent of the outline, each side moved outward to 5 decimals of a degree, about a metre. For a rectangle aligned with the axes the box is close to the area itself.

The outline, the file, its name and the scan are not sent. The provider sees the network address of the request. The search follows the provider's next-page links on the same server only, up to 20 pages of 50 records, and those requests repeat the box and the dates.

**Open** on a tile sends that tile's address to the provider's signing service and then reads the tile from its host. No signing request is made before Open.

## Dates

Days are UTC. A range holds its first day from midnight and its last day up to the midnight that ends it. The provider is asked with that closing midnight included, and a tile dated exactly at it is left out on the device. Either day can be empty.

A tile acquired over a period is kept when any of the period is in the range. A tile with no acquisition date, or with one that has no time zone, no end, or an end before its start, is kept, marked and counted. The dates on which a catalogue entry was added or changed are shown apart, when they can be read, and never stand in for an acquisition date.

## Comparing a tile with the area

| Listed as | Meaning |
| --- | --- |
| Meets the area | The outline of the tile and the area share some area: they cross, or one holds the other. |
| Touches the boundary only | They share points or stretches of boundary and no area. |
| Unconfirmed | The tile states no usable outline, one that is no simple polygon, or an extent across 180 degrees. Its bounding box meets the area. The reason is given. |

A tile clear of the area, or an area inside a hole of the tile, is counted and not listed. A record that cannot be read, or that belongs to another collection, is counted as not readable.

The comparison is exact for the coordinates as they are stored. A double is a whole number over a power of two, so the coordinates of both polygons are scaled by one power of two and compared as whole numbers of any size, with no tolerance and no rounding. Two edges that cross inside both prove a shared area. Otherwise all meeting points are vertices, so each edge is split at the vertices that lie on it and the middle of each piece is placed inside, outside or on the outline of the other polygon. On a shared stretch the two polygons share area when both have their inside on the same side of it. A polygon may have 10,000 vertices.

An edge is the straight line between its vertices in longitude and latitude, as RFC 7946 sets it. Tile outlines are as accurate as the catalogue states them.

`tests/fixtures/polygon-relation` holds 544 pairs of polygons with their relation, worked out by a script that cuts the plane into strips in exact fractions. The 421 pairs with whole-number coordinates were also compared with GEOS.

## The drawing

A drawing above the list shows the searched outline, the outline of each listed tile and, hatched, where no listed tile lies over the area. It has no background map and makes no request. Longitude is scaled by the cosine of the area's middle latitude.

- Each part of a tile is filled by the even-odd rule, so a hole is open. A tile listed as unconfirmed is drawn by its extent with a dashed line, and the key says so.
- Pointing at or choosing a tile marks its row, and the other way round. A click takes the tile with the smallest extent at that place, and another click there takes the next one. The drawing is one Tab stop: arrow keys go through the tiles and Enter goes to **Open** in the row.
- The text below names the parts of the area (north-west to south-east) with a gap. It looks at a grid of 32 to 128 places along the longer side and compares each place with the outlines as the catalogue states them. When it finds no gap it gives the number of places, since a smaller gap can be missed. Parts that only an extent reaches are named apart.
- At most 1,000 tiles and 12,000 tile vertices are drawn. Past that number of vertices the outlines are drawn coarser and the hatching can leave out a narrow gap, and past that number of tiles the rest are counted and no gap is marked. Pointing and the search for gaps always use the outlines as the catalogue states them.
- After a search that did not finish, the text says that a tile can be missing.

The drawing shows outlines. It does not show where a tile has points.

## Partial results

A search is marked partial when a later page fails, a next-page link points to another server or repeats, the page limit is reached, or a record cannot be read. The banner gives the first reason. A partial list, empty or not, does not show that an area has no survey. A complete empty list speaks for this collection only, and for the days asked for only: with a range of days set, the result names them and says that other days were not searched. The provider leaves out tiles of other days itself, so the count of tiles outside the dates holds only those it returned.

A change of area or dates stops a running search and clears the list. Closing the dialog, or opening a scan from the start screen, stops a running search too. A tile that is being opened goes on. A search that fails or is cancelled leaves the earlier list of the same area and dates. When a tile does not open, the list stays and the button of that tile reads Try again.
