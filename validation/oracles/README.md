# Pinned validation oracles

Records carry `containerPinning: "not-executed"` until they are re-run in the
pinned image. `scripts/verify-oracle-versions.mjs` checks that cited tool
versions match the pins and that each tool runs.

## Contents

| File | What it is |
| --- | --- |
| `Dockerfile` | The image. Base pinned by digest, packages by lock. |
| `conda-linux-64.lock` | 209 conda packages, each a URL with its sha256. |
| `requirements-pypi.txt` | `laszip` bindings, hash-pinned, the one thing conda-forge does not package. |
| `npm/package.json`, `npm/package-lock.json` | `3d-tiles-validator@0.6.1`, isolated from the project's own manifest. |
| `wbt-settings.json` | The WhiteboxTools settings the image installs read-only. |
| `oracle-pins.json` | Every pin in one machine-readable file. The guard reads `oracleVersions`. |
| `solve-lock.mjs` | Regenerates the lock and the conda half of the pins. |
| `record-oracle-versions.mjs` | Writes the `environment` block a reference run records. |
| `entrypoint.sh` | Records the environment, then runs the command. |

## Build and run

```sh
docker build --platform=linux/amd64 --build-arg BUILT_AT=$(date -u +%F) \
  -t olv-oracles:1 validation/oracles

# what the oracles are
docker run --rm --platform=linux/amd64 olv-oracles:1

# a reference run, recording its environment first
docker run --rm --platform=linux/amd64 -v "$PWD":/repo -w /repo \
  -e OLV_ORACLE_ENV_OUT=/repo/oracle-environment.json \
  olv-oracles:1 node scripts/run-pdal-reference.mjs
```

The platform is set explicitly. conda-forge's PDAL stops at 2.7.2 for
`linux-aarch64`, and the version the records cite, 2.10.2, exists for
`linux-64` only, so on an arm64 host the image runs under emulation rather than
with a different PDAL.

## What is pinned

| Oracle | Version | Pinned by |
| --- | --- | --- |
| base image | `mambaorg/micromamba:2.9.0-debian13-slim` | `sha256:1c1922d3417931f17fb45ec7306e83fcaf58c7af2324ffe242448557b78bdd9f` |
| PDAL | 2.10.2 | conda lock, `pdal-2.10.2-hc364b38_0` |
| GDAL | 3.13.1 | conda lock, `libgdal-core-3.13.1-hd345f60_8` |
| WhiteboxTools binary | 2.4.0 | conda lock, `whitebox_tools-2.4.0-py312h0ccc70a_2` |
| whitebox wrapper | 2.3.6 | conda lock, `whitebox-2.3.6-pyhd8ed1ab_0` |
| laspy | 2.7.0 | conda lock |
| lazrs | 0.8.2 | conda lock |
| laszip bindings | 0.3.0 | PyPI wheel sha256 |
| Node | 22.23.2 | conda lock |
| 3d-tiles-validator | 0.6.1 | `npm/package-lock.json` |

## Pitfalls the image works around

### The whitebox package does not ship the binary

On first import it fetches
`https://www.whiteboxgeo.com/WBT_Linux/WhiteboxTools_linux_amd64.zip`, a URL
with no version or checksum, and the downloader verifies no hash, so pinning
`whitebox==2.3.6` pins the wrapper alone. Upstream's GitHub releases v2.0.0
through v2.4.0 carry no binary assets. The image installs conda-forge's
`whitebox_tools`, built from source and hashed in the lock, and never reaches
that URL. The wrapper is 2.3.6 and the binary reports 2.4.0; the binary is what
computes.

### WBT_PATH only skips the download

It makes the wrapper's downloader
return early, and nothing else. The wrapper still sets its executable
directory to its own package directory and chdirs there before running
`./whitebox_tools`, so the image links the binary into that directory as well.

### settings.json changes output bytes

It sits beside the executable and persists `compress_rasters` (default true) and
`max_procs` (default -1), both of which change output bytes. The copy shipped
inside the Python package carries the upstream author's home directory as
`working_directory`. The image writes it deterministically and read-only. Two
limits remain.
WhiteboxTools applies `--max_procs` per tool rather than globally, so
`max_procs: 1` has to be verified for each tool a study uses. The Python
wrapper reads `settings.json` from the current working directory at construction
time, not from beside the executable, so a reference run should leave no
`settings.json` in its working directory.

### Only one of the two LAZ backends is independent of WhiteboxTools

lazrs and WhiteboxTools both wrap laz-rs, the same upstream decoder, so a
laspy-with-lazrs result compared against WhiteboxTools is one implementation
compared against itself. LASzip is a separate codebase. Both backends are
installed, and `record-oracle-versions.mjs` records which were available and
which laspy picked, since that decides whether a leg is cross-implementation.

### Node 22, not 26

`3d-tiles-validator@0.6.1` pulls in `better-sqlite3@11.10.0`, which has no
prebuilt binary for Node 26 and falls back to a node-gyp build that fails.

## What is not in the image

- GRASS 8.5.0. conda-forge's build requires proj `>=9.7.1,<9.8.0` and
  resolves against libgdal-core 3.12.3, while GDAL 3.13.1 requires proj
  `>=9.8.1,<9.9.0`. They cannot share one environment. A GRASS-only linux-64
  solve is 171 packages and 260 MB of downloads, so it would be a second prefix
  or a second image.
- CloudCompare, unless `--build-arg WITH_CLOUDCOMPARE=1` is passed. Debian
  trixie main, the base image's distribution, carries
  `cloudcompare 2.13.2+git20240821+ds-1`, which runs headless under
  `QT_QPA_PLATFORM=offscreen` with no X server. It is off by default: it costs
  200 packages and 149 MiB of downloads for tools no study uses, and apt
  resolves against whatever trixie serves today, a weaker pin than the hashes
  above. A study that needs M3C2, ICP, CSF, C2C or C2M should turn it on and pin
  the deb versions, ideally from `snapshot.debian.org`.
- SAGA and R. `VRM-SAGA-ANALYTIC` used SAGA 7.8.2 from a QGIS bundle, and
  conda-forge has no saga package. `MEAS-PROFILE-OGR-R-CORRIDOR` used R 4.4.1
  and SpatiaLite 5.1.0, both of which conda-forge packages and either could be
  added at the cost of a larger image. The guard reports both as absent rather
  than failing.

## The guard

```sh
npm run verify:oracle-versions
```

It is a step of the release gate (`scripts/gates.json`, static group, after
`lint:oracle-consensus`) and of the CI workflow. It reads the versions the
records already state, in `validation/cross-implementation/studies/*.study.json`
and in every `environment` block under `validation/`, runs each oracle's own
version command, and compares.

- A tool that is not installed is reported and passed over. Several legs
  already record `status: "failed"` rather than a fabricated reference.
- A tool that is installed and cannot report its version exits non-zero.
- A version that disagrees with a record exits non-zero and names every file
  that would have to change.
- A pin in `oracle-pins.json` that disagrees with a record exits non-zero
  even when no oracle is installed at all, which is the half that runs on a CI
  machine with neither GDAL nor PDAL on it.
- `acceptedHostVersions` in `oracle-pins.json` declares, for an oracle the
  image does not install (R today), the versions the committed records were
  produced with. A host running one of those versions passes; a version outside
  the set fails. Declaring a version there does not put it in the image.

`validation/snapshot/` is skipped: it is a frozen copy of an earlier release.

## Recording the image digest

The `containerPinning` block in `oracle-pins.json` reads `not-executed` until a
maintainer runs

```sh
bash scripts/pin-oracle-image.sh
```

which builds the image, runs the slope protocol
(`PROTO-RASTER-HORN-GDAL-ANALYTIC-DEM`, through `scripts/run-gdaldem-reference.mjs`)
inside it against a scratch copy of the committed tree, writes the run under
`validation/oracles/runs/`, and records the image's content digest, the tag,
the date and the path of that run in the block as `recorded`. The script
refuses to run on a dirty tree or without a reachable Docker daemon, and never
writes into the committed references, which the image does not reproduce byte
for byte (see the last section). `verify:oracle-versions` accepts either state and refuses a recorded
digest whose run is missing, did not execute inside the image, or names a
different image. The build needs about 1.5 GB of disk for the image and up to
2 GB during the build; the run itself writes a few MB.

## Regenerating the lock

```sh
node validation/oracles/solve-lock.mjs          # rewrite the lock and the pins
node validation/oracles/solve-lock.mjs --check  # fail if conda-forge has moved
```

The solve runs on the host and needs no container runtime. It sets
`CONDA_OVERRIDE_GLIBC` and `CONDA_OVERRIDE_LINUX` to the base image's values,
recorded in the lock header, because the solver otherwise reads the virtual
packages of the host, and a macOS host reports no glibc.

Regenerating changes the oracle. Run the guard afterwards, and if a version
moved, either keep the old pin or re-run the affected references and update
every record that cites the old version.

## The image does not reproduce the committed references byte for byte

Measured on 2026-08-22, inside the image, against the committed aspect
reference. The command is the one the study records, `gdaldem aspect
input-dem.asc aspect-gdal.asc -alg Horn -of AAIGrid`, and the GDAL version is
3.13.1 on both sides.

```
comparable cells: 11564
identical cells:  11260
cells differing:  304
max abs diff:     3.05e-05 degrees
mean abs diff:    2.08e-07 degrees
```

Every difference is one float32 unit in the last place at values near 250
degrees. The committed artifact came from a Homebrew macOS arm64 build of GDAL
3.13.1 and this one from a conda-forge linux-64 build of the same version, and
two builds of one version do not agree to the bit. The slope reference produced
by `gdal raster slope` differs from its committed artifact for the same reason.

Adopting the image for a leg therefore means re-running that leg's reference and
updating the sha256 its record carries. A pin across machines can promise the
same version, not the same bytes, and the guard checks the version.
