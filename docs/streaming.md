# Streaming (COPC + EPT)

OpenLiDARViewer opens COPC (Cloud Optimized Point Cloud) and EPT (Entwine Point Tile) datasets through a shared streaming pipeline. Neither format is ever read or decoded whole: only the parts the current view needs are fetched, decoded, and uploaded to the GPU. The two formats share one scheduler, renderer and picking path. Remote reads retry brief faults and time out a request that hangs. Measured figures are in [benchmarks.md](benchmarks.md).

## What COPC is

A COPC file is a LAZ 1.4 file whose points are organised into a clustered octree, with a small index (the COPC `info` VLR and a hierarchy of 32-byte entries) that locates any node's compressed chunk without scanning the file. It is the point-cloud equivalent of a Cloud Optimized GeoTIFF.

## How a COPC scan opens

1. Detect. The viewer confirms the file is COPC from its first bytes.
2. Read the metadata. The LAS 1.4 header and the `info` VLR give the octree cube, the point spacing, the scale and offset, and where the hierarchy lives, from one small range read. Header records that run past its 16 KiB take one more read, up to 1 MiB.
3. Read the hierarchy, an index of a few tens of kilobytes even for a multi-gigabyte cloud. It is read up to a 4,096-page cap; a hierarchy that exceeds the cap is reported incomplete. So is one that lists a page or a node twice or under a page of another key, or gives two nodes overlapping byte ranges.
4. Stream. A coarse view renders almost immediately, and a view-dependent scheduler loads finer nodes as the camera moves.

## The streaming engine

Every fetch is a range read: a header, a hierarchy page, or one node's compressed chunk. Each tick the scheduler culls the octree to the view, loads visible nodes coarse-first within the point budget, evicts the rest, and cancels work for nodes that left the view. LAZ decompression runs in a worker. Resident points are capped by a quality-based budget, and the cache of compressed chunks by bytes.

The colour modes, Eye Dome Lighting, adaptive point sizing and both the WebGPU and WebGL 2 backends work on a streamed scan. Resident nodes keep their full per-point attributes, so measuring, annotating, Inspect and the live probe report the same coordinates and attributes (intensity, classification, return, GPS time and point-source id) as on a static scan. Snapping needs points in memory and is unavailable. Measurements carry no trust dot, because there are no resident points to grade against. Class editing and the Classify actions need a fully loaded scan.

## The streaming panel

While a COPC scan is open, a panel shows the load phase (detecting, reading metadata, reading hierarchy, loading the coarse view, refining, ready), the live node and point counts, and the cache size. A view that could not load shows an exclamation mark on Load. When nodes in view are left out, the panel says how many and why: the point target is reached, or it is lowered for a low frame rate.

The scan summary's Extent row gives width × depth × height in metres when the CRS states its units, so a foot CRS is converted, as the Root node spacing row is. A geocentric CRS, Web Mercator, World Mercator, PDC Mercator, Mercator 41 and any other Mercator grid more than 1% off true scale at the scan keep width and depth in source units, because their metres are not ground metres, and a geocentric Z span is not a height. With no stated unit the extent stays in source units and says so. The row's tooltip gives the reason.

The controls:

- Colour: RGB (when the data carries colour), Height, Intensity, and Class for COPC and EPT. A 3D Tiles tileset adds Normal when its tiles carry normals.
- Quality: Low, Balanced, or High; raises or lowers the point budget.
- Check full cloud: samples the whole octree rather than only what is on screen and shows summary lines for density and extent. A label says whether the result is exact or a sample of the cloud.
- Pause / Resume: stop or resume loading new detail.
- Clear cache: drop the cached compressed chunks.
- Retry missing tiles: request again the tiles and index pages that could not load. It shows only while there are some, below a line that counts them. It is not offered for a COPC page that is damaged, for a hierarchy page that contradicts the others, or when the file on the server changed.

`?debug=1` adds a streaming section to the diagnostics overlay. It shows
node counts by state (visible, queued, loading, resident) and displayed against
source points, with cache and GPU estimates and the scheduler tick time.

## Opening a remote COPC scan

The same range reads work over HTTP `Range:` requests, so a COPC file can stream from a URL:

- the Open from URL field on the start screen;
- Open from URL… in the command palette, which replaces the open scan;
- a `?copc=<url>` link, which opens the dataset on startup (see *The `?copc=` link* below).

A `HEAD` probe first checks that the host supports range requests; if not, the load fails at once with the reason.

## The `?copc=` link

`?copc=<url>` takes a COPC file, an EPT dataset or a 3D Tiles tileset. The
last segment of the URL's path decides which: `ept.json` opens as EPT,
`tileset.json` as 3D Tiles, and anything else as COPC. The query and fragment
of the dataset URL are not part of that test.

- The viewer asks first. A dialog names the host the link points at, and
  only the host, not the rest of the URL. Nothing is requested from that
  host until you choose Open. Cancel leaves the viewer empty.
- A URL that fails the checks below is refused with the reason, and no
  dialog is shown.
- The viewer reads the dataset URL from the page's query string, which
  decodes it once. A `&` ends the value, `+` becomes a space and `%xx`
  sequences are decoded. A dataset URL that holds `&`, `+`, `%` or `#`
  must be percent-encoded, for example with `encodeURIComponent`:

  ```text
  https://app.openlidarviewer.org/?copc=https%3A%2F%2Fdata.example.org%2Fsite.copc.laz%3Fsig%3Dabc%26se%3D2026
  ```

- Copy view link does not carry the dataset URL. It links to the page
  without its query string.

## Remote URL checks

Every remote entry (the Open from URL field, the `?copc=` link and a catalog
pick; COPC, EPT and 3D Tiles alike) checks the URL before any request:

- `https://` only. Plain `http://` is accepted only when the viewer page
  itself is served from `localhost`, `127.0.0.1` or `[::1]`.
- At most 2048 characters.
- No user name or password in the URL (`user:pass@host`).
- A public host. The private and loopback cases are listed under
  *Remote-host requirements* below.
- An EPT URL must end in `/ept.json` and a 3D Tiles URL in `/tileset.json`.

## What a saved file keeps of a remote URL

The stream reads the URL as it was entered, query string included. A saved
session, its data credits and a review package keep the address without the
user name, password, fragment and query string, so a key or token in the
query (`?key=`, `?token=`, `?sig=`) is not written to the file. This holds
for built-in catalog addresses too. The one parameter kept is an S3
`versionId` made of letters, digits, `.`, `_` and `-`, which names an object
version and grants no access. Reading a session or review package drops the
query from each address in it as well.

A session restores over a remote scan without asking when the address
without its query, the fingerprint of the header and root hierarchy page, and
the server's strong ETag match the session. Two URLs that differ only in
their query share one saved address, so the fingerprint and the ETag tell
them apart. For a scan whose URL needs a key, open the URL with its key
again, then import the session.

## Remote-host requirements

- A remote host must be range- and CORS-capable. Streaming a COPC file
  from a URL needs the server to honour HTTP `Range:` requests *and* to allow
  cross-origin requests (CORS). Most static hosts and object stores
  do; an arbitrary web server may not. When a host cannot stream,
  the message names the cause: a CORS-blocked or unreachable host, a host with
  no range support, or one that ignored the range and returned the whole file.
- Remote URLs (COPC, EPT and 3D Tiles) must use a public host. Host names that
  are a bare single label (`intranet`), end in a private-network suffix (`.localhost`,
  `.local`, `.internal`, `.lan`, `.home.arpa`, `.intranet`, `.corp`, `.private`,
  `.localdomain`), or are loopback, private, link-local, shared, multicast or
  reserved IP addresses are refused. The check reads the text of the host: a
  public name whose DNS record points at a private address is not refused.
- For EPT, every sub-resource must send the CORS headers (see *Hosting an EPT dataset*). A CDN that strips CORS headers from static sub-paths shows a CORS error.

Any conforming `.copc.laz` from PDAL, untwine or another COPC writer opens the same way, locally or from a range- and CORS-capable URL.

## EPT (Entwine Point Tile)

EPT is the open hierarchical-point-tile format produced by Entwine and consumed by many of the same tools that read COPC. Where COPC packs an octree into a single LAZ file with an internal hierarchy, EPT spreads it across a directory tree: a top-level `ept.json` manifest, an `ept-hierarchy/` directory of small JSON files describing the octree, and an `ept-data/` directory of one tile per node (either raw `binary` records or self-contained `.laz` files).

EPT streams through the same pipeline as COPC, so the colour modes and streaming controls behave the same. Some tools read COPC only; [copc.md](copc.md#ept) lists them. Both `binary` and LAZ tiles are decoded. Open an `…/ept.json` URL in the Open from URL field or with a `?copc=` link. Failures name the cause: CORS, manifest 404, manifest 5xx, malformed manifest, hierarchy or tile fetch failure, or network down. A dataset whose hierarchy lists no tile with points is refused, and the open scan stays.

### Hosting an EPT dataset

For an EPT to stream cleanly into the viewer, the host must serve:

- `ept.json`: the manifest
- `ept-hierarchy/*.json`: the octree hierarchy
- `ept-data/*`: the tiles (`.bin` for `binary`, `.laz` for `laszip`)

All three need an `Access-Control-Allow-Origin` header that allows the viewer's origin. A CDN can cache every file for a long time: `ept.json` changes only when the dataset is rebuilt, and the hierarchy and tiles never change for a given dataset.

### Producing an EPT dataset

The canonical writer is [Entwine](https://entwine.io). A typical build from a directory of LAS/LAZ files:

```bash
entwine build -i ./input/*.laz -o ./out/my-dataset
```

Upload the output directory to a CORS-enabled host and open its `ept.json` URL.

### Retries and timeouts

Remote COPC and EPT reads share these rules:

- Per-attempt request timeout: defaults to 20 seconds; an attempt that hangs is cancelled and retried.
- Bounded retries: up to three retries on transient transport faults (408, 429, 5xx, network errors).
- Permanent client errors (404 in particular) are not retried, and the message names the error at once.
- Cancel during a load stops every EPT request in flight.

A host that is still unreachable after the retries fails with a message naming the cause.

In an open scan, a tile that fails to load or decode is tried up to four times, with a growing wait between attempts, and downloaded again each time. After that the panel counts it as missing and offers Retry missing tiles, which gives it four more tries. A COPC tile the server answers with another ETag, modification date or file size than the one opened has the same four tries, and its bytes are not used: servers behind one address can name an unchanged file differently. If the last try is answered that way too, the panel says that the file on the server changed and offers no retry. The same retry runs once each time the browser reports that it is back online. There is no other automatic retry.

A COPC hierarchy page or an EPT hierarchy file that does not load leaves the nodes it indexes unknown. The panel counts it as an index page and says the view may be incomplete, and the same retry reads it again. For a COPC page that is damaged, or a page that contradicts the others, the panel says that its part of the scan is left out and offers no retry. If the file on the server changed, the panel says to open it again and offers no retry. A tileset reads every `tileset.json` and subtree before it opens; if one does not load, the open is refused.

## Limits

- An EPT hierarchy of more than 2,000,000 nodes is read up to that point. The scene is missing the rest and the open reports it. An EPT manifest schema of more than 64 attributes is refused.
- A COPC hierarchy entry for a data node larger than 128 MiB is dropped.
- When the header records (VLRs) of a COPC file run past 1 MiB, or the read past the first 16 KiB fails, only the first 16 KiB of the file are read for them. The Coordinate system section says so. The Export panel and the written file say when the coordinate system records, the Extra Bytes record or the class descriptions could not be read.
- A streamed COPC, EPT or 3D Tiles source is open one at a time. Opening one closes the stream already open and every static layer.
- The full list is in [limitations.md](limitations.md#streamed-sources).
