# Checkpoints against the terrain

**Analyse › Compare with checkpoints** reads surveyed checkpoints from a CSV file or survey points from a LandXML file and compares each one with the terrain on screen.

## Input

The dialog has one field for each kind of file and holds one file at a time. This section is about a CSV file; the next is about LandXML.

- A delimited text file (comma, semicolon or tab) with a header row. Lines starting with `#` are skipped. A file whose first line holds values, such as `P17,3210000.25,512345.75,82.125,CHK`, is refused with the line number, so that checkpoint is not lost as a header. Decimals are written with a point.
- Columns are mapped by role: ID, X, Y, surveyed Z, and optionally usage, stratum and reference uncertainty. Roles are guessed from the header names and can be changed. X, Y and surveyed Z each need their own column; Compare stays off while two of them are set to the same column.
- A row with no ID is named by its line, such as `line 12`. When its X and Y equal those of another row, it takes the ID of that row, so a place listed twice counts as a repeated ID.
- Choosing another file clears the column mapping, the results, the meaning of the reference uncertainty and the usage chosen for a file with no usage column. Only the last file chosen is read into the dialog.
- X, Y and Z are in the terrain's horizontal coordinate system and unit, with heights in the scan's vertical frame. No datum or unit conversion is applied. The dialog states this before a file is chosen, with the scan's vertical reference when it has one and a note when the scan does not state its height unit. The references of the file itself are not read, so an offset between two vertical references shows in every difference.
- A line with a value past the last named column is not read, because a comma inside a number (`100,75`, `1,250.5`) or a name puts the values after it in the wrong columns. This holds for a remark in a column with no name as well. The reason gives the number of fields found and named, and what to change: name every column, and write numbers with no comma inside. Empty fields at the end of a line are ignored, and a line may leave out the last optional columns. On such a line, a height with a comma inside fills the column left out, such as the uncertainty, and is read as two values. The dialog lists the lines that are not read, and names a line whose values may be one number, before the comparison runs. X and Y are checked this way when most lines have decimals in that column. A comma inside an ID on a line that leaves out its last column is not detected.
- The file is read up to 100,000 checkpoints.
- Terrain in a geographic coordinate system, terrain with no world position, terrain with an unknown horizontal unit, terrain whose height unit differs from its horizontal unit, and Y-up scans are refused.

## LandXML survey points

**Or survey points (LandXML)** reads the `CgPoint` elements of the `CgPoints` groups of a LandXML 1.2 file, in document order, groups inside groups included. The file is only read, in the browser.

**Values.** A point holds northing, easting and elevation, in that order. Northing becomes Y, easting X and elevation Z, so `3210000.25 512345.75 82.125` is X 512345.75, Y 3210000.25, Z 82.125. Numbers are decimal, with an optional exponent.

**Points kept with a reason.** A point with no elevation, with too few or too many values, with a value that is not a finite decimal number, with a comment or an element between its values, with more than 65,536 characters of text, or with a reference to another point (`pntRef`) is listed as not read, with the reason. It counts in the total, and its name still counts when a name repeats.

**What is not read.** Surfaces, breaklines, contours, alignments, survey observations and every other section are left out, and the dialog lists them with their count. Points inside a `Survey` section are among them.

**Refused files.** The whole file is refused, with the reason, when it:

- is larger than 16 MiB, has more than 100,000 points or none, or nests elements deeper than 32 levels;
- has an element with more than 64 attributes, or a name, a reference or an attribute value longer than 65,536 characters;
- is not LandXML 1.2, or has an element or attribute of another namespace. The `xsi` attributes that name a schema are passed over and nothing is fetched;
- has a document type or entity declaration, a processing instruction, or an entity other than the five of XML;
- is not UTF-8, or is not well-formed XML.

**Frame.** The dialog shows the units, coordinate systems, zones and standard errors the file declares. The operator then confirms five things, none of them filled in: the horizontal system, the vertical reference, the order of the values, the unit of X and Y, and the unit of heights. Compare stays off until each one is given, and says what is missing.

| Unit | Metres |
| --- | --- |
| metre | 1 |
| international foot | 0.3048 |
| US survey foot | 1200/3937 |

Coordinates are converted to the unit of the terrain with these factors. Values already in that unit are used as read. Nothing else is transformed. Compare is refused when:

- the file declares both metric and imperial units, two linear units, two values for one attribute of its coordinate system, or point groups in two zones;
- a declared unit does not belong to its block: feet for X, Y or heights under `Metric`, or metres under `Imperial`;
- it declares a unit other than the three above, or the unit chosen is not the one it declares. A height unit of `feet` allows either foot. When the file names no unit, the unit of its EPSG code or definition decides for X and Y, and the `Metric` or `Imperial` block for both;
- its EPSG code is a geographic, geocentric or vertical system, a system in the other foot than its unit, or any code but the scan's. The code is read from `epsgCode`, as digits, `EPSG:` with digits, a URN or a web address of the EPSG register, and from `ogcWktCode`. Two different codes are refused. A compound code is not compared with the scan's;
- it names a horizontal datum other than the scan's, or two different ones. NAD27, NAD83, WGS84, ETRS89 (with RGF93), GDA94, GDA2020, NZGD2000, CGCS2000 and OSGB36 are recognised in `horizontalDatum`, `datum`, the names of the coordinate system and `ogcWktCode`;
- it names a vertical reference that is recognised and differs from the scan's, or two that differ from each other. `verticalDatum`, `verticalCoordinateSystemName` and the vertical part of `ogcWktCode` are each compared;
- the operator answers that the horizontal system, the vertical reference or the order is another one or not known.

Any other name, a zone or a projection given by name, a compound code and an `epsgCode` in another form are shown and not checked, and neither is a code when the scan's system has none. The operator's confirmation is then the only check.

**Roles.** Every point starts with no role. The operator gives a role to one point, to the ticked points or to all points. Names and descriptions are listed and suggest nothing. A point with no role, like a line whose usage cannot be read, never enters the figures, and it blocks the share and the accuracy figures when an independent point has the same name. A point with no name is listed as `(no name, point 3)`; it can have any role but independent, because its name cannot be compared with the others.

**Uncertainty.** `elevationStdError` is used only when the operator chooses what the reference uncertainty states. It is converted with the unit of heights. The choice is cleared when a LandXML file is chosen and when a CSV file takes the place of one.

**Outputs.** The figures, both CSV files, `summary.json` and the review work as with a CSV file, with coordinates in the unit of the terrain. `line` is the place of the point in the file, from 1, and the review names it Point. The ZIP has a third file, `survey-points.json`:

| Field | Content |
| --- | --- |
| `schemaVersion`, `format`, `fileName`, `fileSha256` | `1`, `LandXML 1.2`, and the name and SHA-256 of the file. |
| `declaredByFile` | The units and coordinate system attributes as written in the file. `fileLocation`, and any value with a local path or a private web address, is replaced by a note that it is not recorded. |
| `confirmedByOperator` | The horizontal system, vertical reference, order, units and uncertainty meaning the operator gave. |
| `conversion` | The unit of the terrain and the factors applied. |
| `notRead` | Sections left out, with their count. |
| `points` | Every point as written: place, name, description, coordinates, standard error, role, and the reason when it was not read. A description with a local path or a private web address is replaced by the same note. |

This file holds names and positions, as `checkpoint-v2.csv` does. A review package carries neither. Its checkpoint summary gains a warning that states the units and that the operator confirmed the frame.

## Placement

Each checkpoint is placed on the terrain grid by the cell that contains it, the same placement the exported DEM uses:

```
col = floor((X − originX − originH1) / cell)
row = floor((Y − originY − originH2) / cell)
```

`originX, originY` is the scan's world origin and `originH1, originH2` the grid's lower-left corner. Rows run north. A checkpoint on a cell edge belongs to the cell above or to the right of it, so a checkpoint on the grid's left or lower edge is inside and one on its right or upper edge is outside. The cell's height is read as it is, with no interpolation between cells. The difference is terrain minus survey.

A coordinate written on an edge, such as 500000.3 on a 0.1 m grid, is not exact in binary, so the quotient inside `floor` can land a few units in the last place below the whole number and pick the cell to the left. A quotient q within

```
4 · ε · ((|X| + |originX| + |originH1|) / cell + |q|)
```

of a whole number, with ε = 2⁻⁵² the double-precision machine epsilon, is taken as that whole number before `floor`. The bound is the rounding of one subtraction and one division at those magnitudes: at 500000 on a 0.1 m grid it is about 4 × 10⁻⁹ of a cell, so a checkpoint 1 mm from an edge keeps its side. Y uses the same rule with `originY` and `originH2`.

## Status

| Status | Meaning |
| --- | --- |
| height | The cell has a height, measured or interpolated (the results say which). |
| no height | The cell is inside the grid but has no height. |
| outside | The position is outside the grid. |
| not read | The line could not be read; the reason is shown. |

## Usage

Only checkpoints whose usage is `independent` enter the accuracy figures. A usage column may hold `independent`, `control`, `registration`, `parameter-tuning` or `manual-correction`; `check`, `checkpoint` and `chk` read as independent and `gcp` as control. Any other value leaves the checkpoint out of the figures. With no usage column, every checkpoint is either left out or declared independent in the dialog.

## Figures

- **Eligible:** independent checkpoints inside the grid. A checkpoint over a cell with no height stays in this count and never enters a figure as zero.
- **Within tolerance:** eligible checkpoints with |difference| at or under the tolerance, out of all eligible. The comparison allows |difference| the rounding of the sums that produced it, 4 · ε times the sum of the tolerance and the magnitudes of the terrain height, surveyed height, cell height and world origin height. 100.00 − 99.85 is within a 0.15 tolerance; 0.1501 is not. The dialog says how many checkpoints count as within only through that allowance. The share counts independent checkpoints with or without a height, which differs from the CSV column `eligible`. No share is given when the ID of any of them repeats, is also listed with another usage, or is on a line whose usage cannot be read.
- **Two sets of checkpoints, two checks:** the share covers every eligible checkpoint, and the accuracy figures cover the eligible checkpoints with a height. The rule about IDs is applied to each set on its own. When the disputed ID belongs only to checkpoints with no height, the accuracy figures are given and the share is not.
- **Accuracy:** RMSE, mean (with a 95 % interval), median, NMAD and the 95th percentile of |difference| over the eligible checkpoints with a height, computed by `src/validation/checkpointAccuracy.ts`. Figures need at least 20 checkpoints, pooled and per stratum. Repeated IDs, or a reference uncertainty that cannot be read, give no figure.
- **Measured cells only:** when the pooled figure is reported and at least one of its checkpoints is on an interpolated cell, the dialog also shows the same figures over the checkpoints on measured cells, with the same minimum of 20, and the count of those checkpoints within the tolerance out of the checkpoints with a height on measured cells. With fewer than 20 it gives the count and no figure. It is not computed when the pooled figure is refused. Cells are interpolated where the scan has no ground returns, so checkpoints on measured cells are not a random share of the checkpoints, and the gap between the two figures is not a measure of interpolation error. This figure is not written to the results CSV; the `cell_height` and `eligible` columns give the rows it covers.
- **Results CSV:** one row per checkpoint in file order; the columns are listed below. Compare and both saves refuse once the terrain on screen has changed since the dialog opened. A new terrain analysis of the same scan counts as a change, with the same settings or not. The dialog, both saves and the review package summary read the same comparison object, so their counts agree, and a save takes only the comparison made last.

## Results CSV

| Column | Content |
| --- | --- |
| `line` | Line number in the checkpoint file. For LandXML, the place of the point in the file. |
| `id`, `x`, `y`, `surveyed_z`, `usage`, `stratum` | As read from the file. An unreadable usage is written as `not read: ` and the text. On a line with more fields than the header names, `x`, `y`, `surveyed_z` and `stratum` are empty, and `id` is the line number unless the ID is the first column. |
| `status` | `returned`, `nodata`, `outside` or `rejected`. |
| `terrain_z` | Terrain height at the checkpoint, empty with no height. |
| `terrain_minus_survey` | Terrain minus survey, empty with no height. |
| `cell_height` | `measured` or `interpolated`, empty with no height. |
| `eligible` | `yes` for an independent checkpoint with a height. |
| `in_accuracy` | `yes` when the checkpoint entered an accuracy figure that was reported. When the figure is refused, every row is `no`. |
| `accuracy_status` | On eligible rows, `reported` or the reason the figure was refused: `insufficient` (fewer than 20), `duplicate-id`, `leakage` (the ID is also listed with another usage), `unknown-usage`, `invalid-reference-sigma` or `no-valid-residuals`. Empty on other rows. |
| `within_tolerance` | `yes` or `no`, empty with no tolerance or no height. |
| `problem` | On a `rejected` row, why the line was not read. Empty on other rows. |

Heights and differences are written to three decimals, or to one more decimal than the tolerance is written with when that is more, so a 0.125 tolerance gives four. A difference that would round to the tolerance but lies outside it is written with as many more decimals as show it outside, so −0.1501 against 0.15 is −0.1501 and not −0.150. A checkpoint with no height is never written as zero.

## Review on scan

The dialog lists every checkpoint in file order, 100 to a page. **Review on scan** closes it and lists them in a panel beside the scan, largest |difference| first and those with no difference last. Equal ones stay in file order, and the list can be put in file order. A row is known by its place in the file, since IDs can repeat.

- **Filters:** what the terrain gives (measured cell, interpolated cell, no height in the cell, outside the terrain, not read), usage, and within or past the tolerance. The panel states how many checkpoints of the file are listed. The order and the filters choose what is listed and marked. No count, figure or file changes with them.
- **Differences** are written with their sign, unit and side, such as `+0.200 m above` for a terrain above the survey. The scan's points and the terrain store heights above the scan's origin as 32-bit floats, so a difference no larger than that rounding is shown as `same height`: 0.00012 m or less for a terrain 1,000 m above the origin. The results files keep the difference as computed. A checkpoint with no height has no difference and none is shown.
- **Markers:** a triangle at the surveyed position points up when the terrain is above it and down when it is below, a disc marks the same height, and a ring marks a cell with no height. With a height, a square marks the terrain height on the same X and Y, a line joins the two, and the cell the comparison read is outlined at that height. A checkpoint outside the terrain or not read has no marker, and the panel says why. Markers are drawn through the scan and keep their size on screen.
- **Selecting:** a row centres its marker and keeps the zoom. In Walk and Fly the camera stays where it stands and turns to the marker. A marker selects its row and leaves the view as it is. When several checkpoints lie at one place, they are offered with their line numbers. The arrow, Page Up, Page Down, Home and End keys move through the list, Enter selects, and **Select the marker nearest the view centre** goes from the scan to the list.
- **When it ends:** a new terrain result, a class edit, another coordinate system or a closed scan removes the panel and the markers. So does a change of file, columns, usage, uncertainty meaning or tolerance in the dialog, which also turns the saves off until Compare is pressed.
- **Closing:** Escape closes the panel, or first puts away the checkpoints offered at one place. The comparison is kept.
- **Beside Inspect terrain:** the two panels share the right edge, one above the other. On a phone the inspection folds to a bar at the foot of the screen and the review stands above it.
- A scan that names no coordinate system has the list and no markers.

What is selected, filtered or marked is not written to the CSV, the ZIP, a saved session or a review package. The picture in a review package is taken without the markers, and the preview says so. The picture and the packaged session keep the camera, so they show the place the view is centred on. **Save a snapshot** and the image exports show the markers when they are on the scan.

## CSV and summary ZIP

**Save CSV and summary (ZIP)** writes `checkpoint-v2.csv` and `summary.json` in one ZIP, beside the results CSV, which it does not change. Points from LandXML add `survey-points.json`. The files are UTF-8 with no byte-order mark. Before the ZIP is downloaded, the summary is checked against its schema and for figures that contradict each other, and every count is taken again from the text of the CSV; a disagreement stops the save and is shown in the dialog.

`checkpoint-v2.csv` has the columns above, then:

| Column | Content |
| --- | --- |
| `schema_version` | `2`. |
| `row_index` | Place of the row in the file, from 0. |
| `eligible_for_tolerance` | `yes` for an independent checkpoint inside the grid, with or without a height: the denominator of the share within the tolerance. |
| `has_height` | `yes` when the cell has a height. |
| `terrain_z_raw`, `terrain_minus_survey_raw` | The height and the difference as computed, unrounded, empty with no height. |

`summary.json` has the fields below and no others.

| Field | Content |
| --- | --- |
| `schemaVersion`, `methodVersion` | `2`, and the version of the method `olv.validation.checkpoint-comparison`. |
| `comparisonId` | Made from the SHA-256 of the method version, terrain, coordinate system, unit, tolerance, uncertainty meaning and checkpoint rows. The same inputs give the same ID. |
| `sourceId` | `sha256:` and the scan's whole-file SHA-256, or `session:` and an ID that holds only until the page is reloaded, when the scan has no whole-file SHA-256. |
| `terrainId` | Made from the SHA-256 of the grid's heights, cell support, selection, cell size, position, coordinate system and units. |
| `crs`, `unit`, `tolerance` | The frame of the comparison; `tolerance` is null when none was given. |
| `counts` | `total`, `rejected`, `outside`, `otherInGrid` (inside the grid, not declared independent), `declaredInGrid`, `returnedDeclared` (with a height), `missingDeclared` (no height), `measured`, `interpolated`, `withinTolerance` (null when no share is given) and `reportedRows` (rows in the pooled figure). |
| `toleranceStatus`, `accuracyStatus` | `reported`, `refused` or `unavailable`, with a reason code when not reported. |
| `accuracy` | The figures pooled, per stratum and over measured cells only, or null. |

The summary holds no checkpoint IDs or coordinates and no list of differences. The median, the 90th and 95th percentiles and the largest |difference| in `accuracy` are each the value of one checkpoint, given without its ID. The summary also holds the stratum names of the file.

A review package can carry the summary when the author ticks **Checkpoint summary**; stratum names are then written as `stratum-1`, `stratum-2` and so on unless the author also ticks the names. When the scan states no height unit, the summary says so and names the unit its heights were taken in. It is offered while the terrain it was made on is on screen, and only for terrain made from one scan. One record holds at most 1 MiB. A checkpoint file with thousands of strata can go past that; the create dialog then gives the reason and leaves the summary out.

## Limitations

- The figures describe this terrain at these checkpoints. They are not a survey accuracy class.
- An interpolated cell's height comes from nearby measured cells, so its difference describes the interpolation as well as the ground. The pooled figures include these checkpoints. Each row says which kind of cell it is, and the dialog also shows a figure over measured cells only when it has at least 20 checkpoints; that figure covers only those checkpoints.
- The frame of a LandXML file is checked as far as the file declares it. Vertical references and the horizontal datums listed above are recognised by name; the name of a projection or a zone is not. Where nothing is recognised, a wrong confirmation is not detected.
