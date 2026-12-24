# Threat model and attack surface

OpenLiDARViewer runs entirely in the browser. There is no server, no account, no
database, and no telemetry, so whole classes of risk (stolen server credentials,
backend injection, data-at-rest exposure) do not apply. This document lists the
surface that does exist and how each part is handled.

## External inputs (the attack surface)

1. User-opened files (LAS/LAZ/E57/PLY/PCD/PTX/OBJ/GLB and so on). Parsed in Web
   Workers, bounded, and failed closed on malformed input. File contents are
   data, never code; nothing in a file is executed.
2. User-supplied remote URLs (COPC `.copc.laz`, EPT `ept.json`, 3D Tiles
   `tileset.json`, GeoTIFF image layers). Validated before any network request: the checks require
   `https` (`http` is accepted only when the page itself is served from
   localhost), cap the length, and refuse loopback, private, link-local, CGNAT
   and metadata hosts (including `169.254.169.254`). The Content-Security-Policy restricts
   `connect-src` to `self` and `https:`.
3. URL parameters and the embed `postMessage` API. Treated as untrusted input;
   no path leads to dynamic code execution. A page that frames the viewer chooses
   the viewer's URL, so the URL can ask for a parent but cannot authorise one (see
   "Framing and the embed bridge" below).

## Threats and mitigations

Server-side request forgery via a remote URL is handled by the URL validators
above, which run before the fetch, and the CSP. The validators reject
unsupported schemes, embedded credentials, and literal private-network
hosts (localhost, private/link-local/CGNAT IPv4, and unsafe/mapped-private IPv6),
and remote point-cloud fetches use `credentials: 'omit'` with `redirect: 'error'`.
This is a syntactic, pre-fetch check: it does not resolve or pin DNS, so a
public-looking hostname that resolves (or later re-resolves) to a private address
is bounded by the browser (its CORS, Private Network Access controls, and the
`connect-src` CSP) not by this client-side validation. OLV does not claim to be
SSRF-proof or to guarantee a public destination.

Cross-site scripting is handled by a strict Content-Security-Policy that allows no
`unsafe-eval`. The app's own code does not use `eval` or `new Function`. The
shipped glTF chunk still contains loaders.gl's `loadLibrary` eval path and the
`gstatic.com` and `raw.githubusercontent.com` Draco decoder URLs; `loadGltf`
turns that path off and decodes Draco with the decoder bundled in the app, so
that code does not run, and the policy would block both. The few places where
the app turns a string into markup take static markup or markup built from
numbers. A lint rule scans the source for markup sinks and fails when a
user-data value (a file name, CRS WKT, annotation text) reaches one, or when a
sink appears that is not on its list. The rule is a heuristic, not a proof.

Framing and the embed bridge. The viewer sets `frame-ancestors 'self'` through
the headers in `public/_headers` and `public/.htaccess`, which keeps other sites
from framing it where those headers are sent. A static host that cannot send
headers (GitHub Pages, a bucket host) cannot restrict embedding that way, and
the bridge's `?embedParent=` / `?embedOrigins=` parameters are written by
whoever frames the page, so the URL cannot authorise a parent. The viewer
therefore decides for itself:

- A same-origin parent is trusted. Any other parent is trusted only if the
  deployer compiled its origin into the build with `OLV_EMBED_ORIGINS` (empty
  by default). The URL parameters can only narrow that list.
- As with `frame-ancestors`, the rules hold for every page above the viewer.
  When the browser reports the framing origins (`location.ancestorOrigins`),
  each must be trusted, so a trusted page framed by another site does not
  carry the viewer into that site.
- A framed page that no rule allows runs in safe mode: it does not start,
  posts no `ready` message, ignores every message, and shows a notice with a
  link to open the viewer in its own tab.
- Without `ancestorOrigins` (Firefox), the viewer reads upward from a
  same-origin parent and shows the notice when a page above it is on another
  origin or cannot be read, listed or not.
- A cross-origin direct parent on a non-empty list is identified by the origin
  of each message: an unlisted framing page gets no bridge, but its viewer
  still starts, and the pages above that parent are not checked. A host that
  cannot send headers and wants the notice there must set the list to the
  origins it expects.

Hosts that cannot restrict embedding need `OLV_EMBED_ORIGINS` in addition to
headers. A `load-file` command is capped at 256 MiB and must be a plain
`ArrayBuffer`; a receiver cannot tell a transferred buffer from a cloned one, so
the cap bounds the decode, not the delivery.

Session files are untrusted input. A `.olvsession` over 64 MiB is refused before
it is read. A project frame with more than 512 layers or a session with more
than 20,000 measurements is refused rather than truncated, and so is one whose
identifier, name or annotation title is longer than its cap (256, 1,024 and 512
characters; a note is bounded by the file size alone). A session's coordinate
system is restored only when the file records it as a user-confirmed override. It
applies to the open scan for the app session, a toast names the CRS and unit, and
it is written to this device's CRS store only if the user chooses Keep or confirms
it in the Inspector. The analysis-history chain in a session is an unkeyed SHA-256
fold: a pass shows it is self-consistent, not who wrote it. The measurement
overlay draws at most 400 labels per frame and says when it left some out.

Supply-chain compromise is handled by `npm audit` on every change, a shipped
SBOM, reviewed dependency updates, and no post-install scripts in CI
(`npm ci --ignore-scripts`).

Tampered downloads are handled by the `SHA256SUMS` manifest and the
`release:verify` chain from the signed tag to the commit to each asset digest;
see the [security policy](../.github/SECURITY.md).

Report integrity has two layers. Every integrity report carries an unkeyed
SHA-256 digest over its body. A match shows the digest agrees with the contents,
which catches accidental edits; anyone who edits a figure can recompute it, so
it is a self-consistency check, not a signature.

A user can also sign a report ("Sign this report" in the Export panel). The
signature is ECDSA P-256 with SHA-256 over the same canonical body the digest
covers, plus the algorithm id, the key id, the signer's claimed time, the app
version, an optional signer label and the digest. The private key is created in
the browser as a non-extractable WebCrypto key and stored in IndexedDB; no key
leaves the device, and nothing is sent over the network.

A verifier detects any change to the report's figures or signed metadata made
after signing, and a signature copied onto another report fails. It covers the parsed values, not the file's bytes, so
whitespace, key order and number spelling can differ without a figure changing.
A file that repeats a member name, writes the signature in a non-canonical form
or carries extra members in the public key is refused. A signature that is valid for the key inside
the report reads as "signed, signer unverified" until the reader supplies a
public key or key id and it matches.

The signature does not protect the following:

- Identity. It shows that the holder of a key signed the report. The signer
  label is free text and is shown as unverified.
- Time. The signing time is the signer's own clock, recorded as a claim.
- Source. The verifier compares `sourceSha256` with a source file only when
  the reader picks one. A match shows only that the file's bytes have that
  SHA-256. A report with no digest, or one made from several sources, cannot
  be checked.
- Correctness. A signed report can hold wrong numbers.
- Removal. Deleting the signature field leaves a report that verifies as an
  unsigned one, so a reader who expects a signature must check that it is
  present.
- A compromised browser profile, extension or page script can ask the stored key
  to sign anything. The key cannot be read out, but it can be used.
- Linking. Every signed report carries the key id and public key, so anyone
  holding two signed reports can tell the same key signed both. Deleting the
  key and creating a new one gives a new key id.
- Private windows. A private window forgets the key when it closes.
- Key loss. Clearing site data deletes the key. Reports signed earlier still
  verify against their embedded public key; a new key has a different key id.

Scientific-integrity failure is the project's highest-value risk: a coordinate
that looks reasonable but belongs to the wrong unit, axis, CRS, vertical
reference or datum fails silently. It is handled by the fail-closed coordinate-integrity model
(see [limitations.md](limitations.md#coordinate-systems), "Coordinate systems"), which withholds a metric claim unless the unit and frame are
known.

## Critical paths to protect

The CRS and coordinate pipeline, where a wrong number misplaces a deliverable
without any error; the remote-fetch validators; and the streaming scheduler.
