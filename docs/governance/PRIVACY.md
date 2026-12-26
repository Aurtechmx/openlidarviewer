# Viewer privacy

## Files and network requests

OpenLiDARViewer processes files you open from your device in your browser.
Opening a local scan, measuring it and creating an export do not upload the
scan or measurements. The viewer has no usage analytics or telemetry service.

The viewer downloads its application files from the site serving it. When you
open a remote dataset, sample or image layer, it requests the file or the tiles
needed for the view directly from its host. Each host receives the connection's
IP address and the requested URLs.

When you run a location search in the public LiDAR catalogue, the viewer sends
a geographic bounding box centred on the coordinates you entered to Microsoft
Planetary Computer. Find surveys for this area sends the bounding box round your
area and the dates you gave, as the section lists them before Search; the outline
stays on the device. Opening a result sends the tile URL to Microsoft's signing
service and then requests the tile from its host. Add `?notelemetry=1` to the
viewer URL to disable the public catalogue and local usage counters. You can
still choose to open a remote dataset or sample.

## The hosted viewer

The OpenLiDARViewer project runs the viewer at app.openlidarviewer.org on a
web hosting service. The project does not collect, keep or review access logs.
The hosting service may record standard server logs, including IP addresses,
under its own privacy policy. A copy of the viewer hosted elsewhere is run by
whoever hosts it. Send privacy questions to info@aurtech.mx.

## What the browser keeps

- While session recovery is enabled, the viewer saves session information,
  including scan names, measurements, annotations and views, in IndexedDB or,
  when available as a fallback, local storage. This includes
  session work that waits for a scan that is not open. When recovery next
  starts, it removes entries last saved more than seven days earlier. Entries
  can remain on disk while the viewer is closed. Choose "Clear recovery data"
  in Help to erase the recovery entries.
- For large local scans the viewer can store indexed point tiles on disk in
  the browser's origin-private file system. It can also keep computed terrain
  there for reuse across sessions. Clearing recovery data leaves these tile
  and terrain caches in place.
- When a compressed archive (`.las.gz`, `.zip` or `.tar.gz`) decompresses to
  more than 1 GiB, the viewer writes a full decompressed copy of its scan to the
  same file system and deletes it when the scan closes. A closed tab or a crash
  can leave the copy on disk; the viewer deletes it the next time it starts.
- The viewer keeps settings such as theme and navigation preferences, and the
  local usage counts that Session Stats shows.
- The viewer keeps the sheet style (Light, Dark or
  Classic) chosen for exports in local storage. When you ask it to, it also
  keeps the company, logo and people details for export sheets there.
- A session file records the sheet style. It does not record the company, logo
  and people details. It does record the job details you enter (project, client,
  location, date and status) and the text you enter on a profile sheet, with
  the names in its revision rows. A review package carries a saved session, so
  it can hold the same details.
- A saved session file and a review package keep a remote scan's URL without
  its user name, password, query string and fragment, so a key or token in
  one of those parts is not written to them. The host and path stay, and so
  does an S3 `versionId` in the query.
- A service worker caches viewer files. Choosing "Make available offline"
  saves a more complete copy for offline use, and "Remove offline copy"
  removes it.
- If you choose to create a report signing key, the browser stores
  a non-exportable private key in IndexedDB. Signed reports include the public
  key and its identifier. Someone who receives two signed reports can tell
  whether the same key signed them.

To remove the viewer's browser-stored data, including point tiles, terrain and
the signing key, clear site data for this viewer's origin in your browser.
Files you explicitly downloaded or shared are separate copies. The Session log
lives in tab memory and a reload clears it. You can copy or export it yourself.

## Warranty

See sections 15 and 16 of the [GNU AGPL](../../LICENSE) for the warranty terms.
