# Third-Party Notices

OpenLiDARViewer ships with (and links against) a number of
third-party open-source packages and fonts. This document lists each
runtime dependency, its upstream project, and its license. The copyright
lines of every bundled package and the full text of every licence that applies
to them are reproduced in "Copyright notices and full licence texts" at the end
of the file.

OpenLiDARViewer itself is licensed under AGPL-3.0-only from v0.6.7 (MIT through
v0.6.6). The project license does not change the license of any component listed
here. Each component keeps its own license and notice. Every runtime component
is compatible with AGPL-3.0-only: the bundled libraries are MIT, Apache-2.0,
Zlib, or 0BSD, and the fonts are under the SIL Open Font License, all
permissive licenses that AGPL-3.0-only distribution may include. See
[../../LICENSING.md](../../LICENSING.md).

## Runtime dependencies (bundled into the shipped build)

The direct runtime dependencies declared in `package.json` are listed first,
with their upstream projects, declared range, and the version resolved in
`package-lock.json`. The complete bundled set (these plus every transitive
package that ships in the built app) follows in "Complete bundled set",
grouped by license, so attribution covers everything the build carries and not
only the direct entry points.

| Package | Declared range | Resolved | License | Upstream |
| --- | --- | --- | --- | --- |
| three | ^0.187.0 | 0.187.0 | MIT | https://github.com/mrdoob/three.js |
| @loaders.gl/core | ^4.5.5 | 4.5.5 | MIT | https://github.com/visgl/loaders.gl |
| @loaders.gl/gltf | ^4.5.5 | 4.5.5 | MIT | https://github.com/visgl/loaders.gl |
| @loaders.gl/obj | ^4.5.5 | 4.5.5 | MIT | https://github.com/visgl/loaders.gl |
| @loaders.gl/ply | ^4.5.5 | 4.5.5 | MIT | https://github.com/visgl/loaders.gl |
| las-laz-js | 0.26.1 | 0.26.1 | MIT AND Apache-2.0 | https://github.com/brentbuffham/las-laz-js |
| laz-perf | ^0.0.7 | 0.0.7 | Apache-2.0 | https://github.com/hobuinc/laz-perf |
| pdf-lib | ^1.17.1 | 1.17.1 | MIT | https://github.com/Hopding/pdf-lib |
| @pdf-lib/fontkit | 1.1.1 | 1.1.1 | MIT | https://github.com/Hopding/fontkit |
| draco3d | 1.5.9 | 1.5.9 | Apache-2.0 | https://github.com/google/draco |
| pdfjs-dist | 6.5.438 | 6.5.438 | Apache-2.0 | https://github.com/mozilla/pdf.js |
| proj4 | ^2.23.0 | 2.23.0 | MIT | https://github.com/proj4js/proj4js |
| @fontsource/jetbrains-mono | ^5.3.1 | 5.3.1 | OFL-1.1 | https://github.com/JetBrains/JetBrainsMono |

### Complete bundled set (direct and transitive), grouped by license

The list below is the full production dependency set from `sbom.json`
(CycloneDX, generated with `--omit dev --package-lock-only`, so every package
`package-lock.json` installs for production is listed, the optional Node canvas
binding of pdf.js with its build for each platform included, though no part of
that binding is in the browser build): the direct runtime dependencies above
plus every transitive package they pull into the production graph. Versions are
the ones resolved in `package-lock.json` and recorded in `sbom.json`. A few
entries (`@types/*`, `undici-types`) are TypeScript type declarations that carry
no executable code; they belong to the production graph and are listed for
completeness. All of these licenses are permissive and compatible with
AGPL-3.0-only distribution; none require the distributor to relicense.

MIT (42 packages):

- @loaders.gl/core 4.5.5
- @loaders.gl/draco 4.5.5
- @loaders.gl/gltf 4.5.5
- @loaders.gl/images 4.5.5
- @loaders.gl/loader-utils 4.5.5
- @loaders.gl/obj 4.5.5
- @loaders.gl/ply 4.5.5
- @loaders.gl/schema 4.5.5
- @loaders.gl/schema-utils 4.5.5
- @loaders.gl/textures 4.5.5
- @loaders.gl/worker-utils 4.5.5
- @math.gl/core 4.1.1
- @math.gl/types 4.1.1
- @napi-rs/canvas 1.2.1
- @napi-rs/canvas-android-arm64 1.2.1
- @napi-rs/canvas-darwin-arm64 1.2.1
- @napi-rs/canvas-darwin-x64 1.2.1
- @napi-rs/canvas-linux-arm-gnueabihf 1.2.1
- @napi-rs/canvas-linux-arm64-gnu 1.2.1
- @napi-rs/canvas-linux-arm64-musl 1.2.1
- @napi-rs/canvas-linux-riscv64-gnu 1.2.1
- @napi-rs/canvas-linux-x64-gnu 1.2.1
- @napi-rs/canvas-linux-x64-musl 1.2.1
- @napi-rs/canvas-win32-arm64-msvc 1.2.1
- @napi-rs/canvas-win32-x64-msvc 1.2.1
- @pdf-lib/fontkit 1.1.1
- @pdf-lib/standard-fonts 1.0.0
- @pdf-lib/upng 1.0.1
- @probe.gl/env 4.1.1
- @probe.gl/log 4.1.1
- @probe.gl/stats 4.1.2
- @types/geojson 7946.0.16
- @types/node 25.9.8
- json-with-bigint 3.5.12
- ktx-parse 0.7.1
- meshoptimizer 1.3.0
- mgrs 1.0.0
- pdf-lib 1.17.1
- proj4 2.23.0
- three 0.187.0
- undici-types 7.24.6
- wkt-parser 1.9.0

Apache-2.0 (6 packages):

- apache-arrow 21.2.0
- draco3d 1.5.7 (under @loaders.gl/draco)
- draco3d 1.5.9
- flatbuffers 25.9.23
- laz-perf 0.0.7
- pdfjs-dist 6.5.438

MIT AND Zlib (1 package):

- pako 1.0.11 (dual-licensed): both the MIT text and the Zlib text below apply.

MIT AND Apache-2.0 (1 package):

- las-laz-js 0.26.1: the library is MIT; its LAZ decoder and encoder (`src/laz/`, translated from laz-rs and LASzip) are Apache-2.0. Both texts and its NOTICE file are reproduced below.

0BSD (2 packages):

- tslib 1.14.1
- tslib 2.8.1

SIL Open Font License 1.1 (1 package):

- @fontsource/jetbrains-mono 5.3.1

## Vendored font (committed to the repository, bundled into the shipped build)

| Font | Version | License | Files | Derived from |
| --- | --- | --- | --- | --- |
| Olv Font | 2.000 | OFL-1.1 | `src/fonts/olv-font/` (Latin subsets, 400/500/600, with `OFL.txt`) | Poppins, https://github.com/itfoundry/Poppins |

Olv Font is a modified version of Poppins (Copyright 2020 The Poppins Project
Authors) under a different family name, as the SIL Open Font License requires
of a derivative. Its copyright lines and licence text are in the generated
section below.

### Export sheet fonts

The watershed study PDF embeds four static TrueType instances of Newsreader
(Copyright 2020 The Newsreader Project Authors) and Figtree (Copyright 2022 The
Figtree Project Authors), both under the SIL Open Font License 1.1. The other
export sheets embed the two Figtree instances. They are loaded only by the
export chunks. The upstream files are the variable
fonts in the official Google Fonts repository, https://github.com/google/fonts,
commit `e7db6ca603fd4862010383ff17ffd6cc4ffac1c0`, directories `ofl/newsreader`
and `ofl/figtree`, which publish no static files. The four instances were cut
from those variable fonts with fontTools `varLib.instancer` (Newsreader at
optical size 24, weights 400 and 700; Figtree at weights 400 and 700), then
given static family and style names and matching weight flags. No outline was
changed. Neither family declares a Reserved Font Name, so the original
names are kept. The licence files are copied unchanged. Newsreader is a
registered trademark of Production Systems SAS.

| File in `src/export/sheetKit/fonts/` | SHA-256 |
| --- | --- |
| upstream `ofl/newsreader/Newsreader[opsz,wght].ttf` | `8a08d13f8a6c0d51be379a60af84f945f65369a67e509ee3c3bdcc421254d7c1` |
| upstream `ofl/figtree/Figtree[wght].ttf` | `26ad3db9b31ff7dde67a91ff515d022d2f495cd506590699cf264f0bfe6fb714` |
| `newsreader/Newsreader-Regular.ttf` | `765e74dd2b7d22050caac0c65cc7250dfecc3c8defe900d864504162b8435307` |
| `newsreader/Newsreader-Bold.ttf` | `e7744ca5bea23c7a34fd34be942ff68abe0b39f5e8dd13be8a8a426a40a8a3ae` |
| `figtree/Figtree-Regular.ttf` | `115c462e287054b3e1aece95905c3ed6b68cdfae97f51f82c1439a464a2fe2b2` |
| `figtree/Figtree-Bold.ttf` | `aa94bc0590b379b2a69e6299295a66b840a783f997b84d2187fab34b9212bc56` |
| `newsreader/OFL.txt` (upstream, unchanged) | `fdfad38143ec470553cae82a1e45320bdd1b9ec70415d37bd0171051d8a4ded8` |
| `figtree/OFL.txt` (upstream, unchanged) | `140d37233e7f3ce7313798befa9600893bcceaf41a55fa0fa5ad52f7f657a268` |

## Vendored code (committed to the repository, bundled into the shipped build)

| Component | Version | License | Files | Upstream |
| --- | --- | --- | --- | --- |
| spe-check | `spe_check.js` SHA-256 `53229a0e2682fb103097eaef028079a40b6fa1a5f0c78fbf1da2b0b3c4598b6b` | MIT | `src/vendor/spe-check/` (with `LICENSE`) | A. Urias, checker accompanying "Per-Draw Precision Bounds for Large-Coordinate Rendering in WebGL2 and WebGPU" |

`spe_check.mjs` is the ES-module build of the upstream checker, byte-for-byte
as published; it differs from `spe_check.js` only in the export statement.
`olv_preflight.mjs` and the two reference shaders are the upstream adapter and
expressions, unchanged. The `.d.mts` files beside them add type declarations
only. MIT code is compatible with the AGPL-3.0 licence of this project; the
SPDX headers and the MIT licence text are kept.

## Build and development dependencies

The following are used during typecheck, test, lint, or build only.
The full development tools do not ship with the viewer. The build does emit
small pieces of Vite and Rolldown runtime code into the browser bundle. Their
notices are included below.

| Package | Declared range | Resolved | License | Upstream |
| --- | --- | --- | --- | --- |
| typescript | ~7.1.2 | 7.1.2 | Apache-2.0 | https://github.com/microsoft/TypeScript |
| vite | ^8.4.4 | 8.4.4 | MIT | https://github.com/vitejs/vite |
| vitest | ^5.0.5 | 5.1.2 | MIT | https://github.com/vitest-dev/vitest |
| vitepress | 1.6.4 | 1.6.4 | MIT | https://github.com/vuejs/vitepress |
| vite-plugin-javascript-obfuscator | ^3.1.0 | 3.1.0 | MIT | https://github.com/elmesutupu/vite-plugin-javascript-obfuscator |
| @playwright/test | ^1.66.1 | 1.66.1 | Apache-2.0 | https://github.com/microsoft/playwright |
| @types/three | ^0.187.0 | 0.187.0 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped |
| meshoptimizer | 1.3.0 | 1.3.0 | MIT | https://github.com/zeux/meshoptimizer |
| rollup-plugin-visualizer | ^7.3.0 | 7.3.0 | MIT | https://github.com/btd/rollup-plugin-visualizer |
| @vitest/coverage-v8 | ^5.1.2 | 5.1.2 | MIT | https://github.com/vitest-dev/vitest |
| @stryker-mutator/core | ^10.2.0 | 10.2.0 | Apache-2.0 | https://github.com/stryker-mutator/stryker-js |
| @stryker-mutator/vitest-runner | ^10.2.0 | 10.2.0 | Apache-2.0 | https://github.com/stryker-mutator/stryker-js |
| @loaders.gl/las | ^4.5.5 | 4.5.5 | MIT | https://github.com/visgl/loaders.gl |
| @axe-core/playwright | 4.14.1 | 4.14.1 | MPL-2.0 | https://github.com/dequelabs/axe-core-npm |

## Notices for emitted runtime helpers and PDF font metrics
The production chunks named `preload-helper-*.js` and `rolldown-runtime-*.js`
carry code emitted by Vite 8.4.4 and Rolldown 1.5.1. The following are the
upstream notices for Vite core, Rolldown and the components credited by Rolldown.

### Vite core
MIT License

Copyright (c) 2019-present, VoidZero Inc. and Vite contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### Rolldown
MIT License

Copyright (c) 2024-present VoidZero Inc. & Contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

end of terms and conditions

The licenses of externally maintained libraries from which parts of the Software is derived are listed [here](https://github.com/rolldown/rolldown/blob/main/THIRD-PARTY-LICENSE).

### Rolldown third-party notices
The MIT License (MIT)

Copyright (c) 2017 [these people](https://github.com/rollup/rollup/graphs/contributors)

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

---

MIT License

Copyright (c) 2020 Evan Wallace

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

### Upstream credit for PDF font metrics
The README accompanying `@pdf-lib/standard-fonts` 1.0.0 identifies Christopher
Brown's MIT-licensed `afm` as its upstream project and retains this credit:

Copyright 2015–2018 Christopher Brown.
[MIT Licensed](https://chbrown.github.io/licenses/MIT/#2015-2018).

The MIT permission text is reproduced below with the package notices.

### meshoptimizer decoder

The app contains two copies of the meshoptimizer decoder. three 0.187.0 ships
the one from meshoptimizer 1.1 (`examples/jsm/libs/meshopt_decoder.module.js`),
which decodes meshopt-compressed glTF and loads only for such a file.
@loaders.gl/gltf 4.5.5 imports the one from meshoptimizer 1.3.0, which is in the
glTF loader's code. Both carry the licence below.

MIT License

Copyright (c) 2016-2026 Arseny Kapoulkine

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## License texts

The full licence texts, each bundled package's copyright lines, and the NOTICE
file shipped by apache-arrow are reproduced in "Copyright notices and full
licence texts" at the end of this file. That section is generated from the
installed packages. Points it cannot read from the packages themselves:

- laz-perf (the WASM LAZ decoder) and draco3d are Apache-2.0 but their
  published packages ship no LICENSE or NOTICE file; the standard Apache-2.0
  text is reproduced for them and their copyright holders are taken from their
  upstream repositories.
- The @loaders.gl packages from 4.5.5 (except @loaders.gl/schema) and the
  @math.gl packages from 4.1.1 ship no LICENSE file. The LICENSE of each
  upstream repository, at tags v4.5.5 (visgl/loaders.gl) and v4.1.1
  (visgl/math.gl), is kept in `docs/project/upstream-licences/` and reproduced
  with its copyright lines.
- pako is distributed under `(MIT AND Zlib)`. Its own code is Copyright (C)
  2014-2017 Vitaly Puzrin and Andrei Tuputcyn; the zlib algorithms it ports are
  (C) 1995-2017 Jean-loup Gailly and Mark Adler. Both texts are reproduced.
- tslib is 0BSD, which requires no attribution; its text is reproduced anyway.

## Test fixtures (not shipped in the deployed app)

These small files live under `tests/` and are used only by the automated
test suite; they are not part of the published web app.

- `tests/fixtures/profile-paired/`: sixteen CSVs of synthetic corridor points
  for the paired test of the profile sampler
  (`validation/protocols/profile-ground-first-paired-v1.md`), written by
  `scripts/make-profile-paired-fixture.py`. The scene generator and the ground
  filter that labelled them are the code of A. Urias, "Terrain-Dependent Loss of
  Fine Relief in LiDAR Ground Filtering: A Paired Injection-Recovery Test",
  <https://doi.org/10.5281/zenodo.23933963>, released under the MIT License. The
  points are synthetic; no survey data is included.
- `tests/fixtures/synthetic.e57`: project-owned SYNTHETIC E57, generated by
  `scripts/make-e57-fixture.mjs` (deterministic, no third-party data). It
  exercises the reader's exact-decode paths: a single named scan, a Float +
  1-bit Integer prototype, single-precision cartesian decode, and a bit-packed
  invalid-state column. It carries no third-party data, so its assertions run in
  CI independently of any external corpus.
- `tests/bunnyFloat.e57`: the BunnyFloat conformance file from the libE57
  example/test data (http://www.libe57.org/data.html), a single-precision Float
  cartesian profile of 30,571 points. The corpus lists it under "Cartesian
  Points" with no per-file copyright holder; the site notice is © 2010 E57.04
  3D Imaging System File Format project. Released under the libE57 Test Data
  License: free use, reproduction, display, distribution, publication, and
  transmission, with the copyright notice required in copies that are not solely
  in binary form, and the data provided "as is". Full text at
  http://www.libe57.org/data.html (section 17). Used to check the Float decode
  path against the extent the writer declared; not shipped in the deployed app.
- `tests/pumpARowColumnIndexNoInvalidPoints.e57`: a pump-room laser scan
  (gridded, XYZ + intensity + RGB) from the libE57 example/test data
  (http://www.libe57.org/data.html). © 2008 Carnahan-Proctor and Cross, Inc.
  Released under the libE57 Test Data License: free use, reproduction, display,
  distribution, publication, and transmission, with the copyright notice
  required in source (non-binary) copies and the data provided "as is". Full
  text at http://www.libe57.org/data.html (section 17). Used only to exercise
  the E57 reader and the v0.5.7 terrestrial-scan display profile; not shipped in
  the deployed app.
- `tests/fixtures/las-pdal/utm15.las` and `synthetic_test.las`: two
  single-point LAS 1.2 files from the PDAL test corpus
  (https://github.com/PDAL/PDAL, `test/data/las/`), each verified byte-identical
  to upstream. Copyright (c) 2025, Hobu, Inc. (howard@hobu.co), released under
  the BSD 3-Clause licence that covers the PDAL distribution. The upstream
  notice is bundled in `tests/fixtures/las-pdal/LICENSE.txt`; its text is the
  "Overall PDAL license (BSD)" section of
  https://github.com/PDAL/PDAL/blob/master/LICENSE.txt. `utm15.las` carries its
  CRS in GeoTIFF keys rather than WKT and was written by libLAS 1.2 in 2008;
  `synthetic_test.las` carries no CRS. Used to exercise the LAS CRS paths and
  the zero-extent bounding box; not shipped in the deployed app.
- `tests/fixtures/e57-libe57format/`: eleven E57 files from the libE57Format
  test corpus (https://github.com/asmaloney/libE57Format-test-data, `self/`),
  generated by libE57Format itself. Dedicated to the public domain under CC0 1.0
  Universal (https://creativecommons.org/publicdomain/zero/1.0/), which requires
  no attribution. Eight are deliberately malformed or degenerate and exercise
  the reader's refusal paths; `ColouredCubeFloat.e57` and
  `ColouredCubeDouble.e57` hold the same cube at two precisions;
  `PinholeImageWithDistortionParameters.e57` holds three images and no scans.
  `MultipleScansHomogeneousError.e57` and
  `PinholeImageWithDistortionParameters.e57` were taken at commit
  24201531715945ba7d49af6dfcb8e07b6b9b6b7f. Not shipped in the deployed app.
- `tests/fixtures/las-laszip/`: five damaged LAZ streams (`data/broken_*.laz`)
  and `example/5points_14.las` from LASzip
  (https://github.com/LASzip/LASzip, commit
  9b635836400f6cc5b8aba95985de3ed84685d7e2), byte-identical to upstream.
  (c) 2007-2024 rapidlasso GmbH and the LASzip contributors, released under
  the Apache License 2.0 that covers the repository at that commit; the
  upstream `COPYING.txt` is kept beside the files. Used to exercise the LAZ
  refusal paths and the LAS 1.4 header; not shipped in the deployed app.
- `tests/fixtures/las-laspy/`: `unregistered_extra_bytes.las`,
  `1_4_w_evlr.laz`, `simple.laz` and `simple_with_page.copc.laz` from laspy's
  test data (https://github.com/laspy/laspy, `tests/data/`, commit
  b4e14088d24e7e23f72fd9d33d61f63a9668cb74), byte-identical to upstream.
  Copyright (c) 2012 Grant Brown, (c) 2012 Howard Butler, (c) 2020 Thomas
  Montaigu, released under the BSD 2-Clause licence; the upstream
  `LICENSE.txt` is kept beside the files. Used to exercise the LAS and LAZ
  readers and COPC streaming over HTTP; not shipped in the deployed app.
- `tests/fixtures/proj-gie/`: `axisswap.gie`, `unitconvert.gie` and
  `epsg_no_grid.gie` from PROJ's test suite (https://github.com/OSGeo/PROJ,
  `test/gie/`, commit 5fa31c29f0a806568ed7bc76c1a557604db4a804),
  byte-identical to upstream. Released under the MIT/X-style licence that
  covers the PROJ distribution; the upstream `COPYING` is kept beside the
  files. Used to check the coordinate conversions against PROJ's own cases;
  not shipped in the deployed app.
- `tests/fixtures/pcd-pcl/table_scene_mug_stereo_textured.pcd`: an organized
  640 x 480 stereo capture from the Point Cloud Library data repository
  (https://github.com/PointCloudLibrary/data, `tutorials/`, commit
  5c26bdd0591ba150b91858b5c9fe5e91cb39ae86), byte-identical to upstream.
  Copyright (c) 2013, Point Cloud Library (PCL), released under the BSD
  3-Clause licence; the upstream `LICENSE` is kept beside the file. Used to
  exercise the compressed PCD reader; not shipped in the deployed app.
- Generated synthetic fixtures (`tests/fixtures/**` other than the entries
  above, `tests/fixtures/copc/synthCopc.ts`, `public/samples/tiny.*`): created
  by the project, no third-party data; the preferred source for deterministic profile/detection
  tests so coverage does not depend on any external file.
- `tests/fixtures/tiny.las`, `tiny.laz`, `tiny.ply`, and `public/samples/tiny.*`:
  minimal point clouds generated by the project as test/sample fixtures.
  They contain no third-party survey data.

The streamed sample datasets (USGS 3DEP, swisstopo, GURS) are not bundled;
they are fetched from public open-data buckets on user request, with attribution
recorded in `public/credits.html`.

## Derived scientific validation data (committed, not shipped in the deployed app)

The terrain-field comparisons under `validation/terrain-field/` are reproducible
without a multi-gigabyte download because small DERIVED artifacts from public
LiDAR datasets are committed: ground-return crops (`crops/*.f32`, `crops/*.bin`),
their crop manifests, and cross-implementation reference rasters
(`references/*.asc`) plus checkpoint records (`references/*.json`). The RAW source
point clouds are NOT redistributed. Full per-dataset records, including bounds
and checksums, are in `validation/terrain-field/datasets/manifest.json`.

Each entry below gives the source and licence, then the committed derivative paths.
Attribution is a licence condition for the Estonian Land Board data (CC BY 4.0);
the U.S. Government sources are public domain or CC0, listed for
traceability rather than obligation.

### Estonian Land Board National LiDAR, 2020 (tile 568539, Tava area)

- Provider: Estonian Land and Spatial Development Board (Maa-amet)
- Licence: CC BY 4.0, attribution required
- DOI: <https://doi.org/10.5281/zenodo.19232743>
- Changes: OLV cropped the tile and wrote selected points as CSV and binary
  files, and computed grids from them.
- Committed derivatives: `validation/terrain-field/crops/estonia-tava__ground.f32`,
  `crops/estonia-tava.crop.json`, `references/estonia-tava__bincell-dtm.asc`,
  `validation/cross-implementation/pdal-pipeline/fixtures/pc-16-estonia-boreal.csv`,
  `validation/cross-implementation/pdal-pipeline/pdal/pc-16-estonia-boreal__smrf.csv`,
  `validation/cross-implementation/vva-p95/PROTO-VVA-P95-R-QUANTILE-holdout-points.csv`,
  `validation/cross-implementation/vva-p95/PROTO-VVA-P95-R-QUANTILE-reference.json`,
  `validation/cross-implementation/volume-cell-prism/PROTO-VOL-CELL-PRISM-GEOS-points.csv`,
  `validation/cross-implementation/volume-cell-prism/PROTO-VOL-CELL-PRISM-GEOS-reference.json`

### USGS Marsh Island / New Bedford MA UAS survey, 2024 (site 2025-009-FA)

- Provider: U.S. Geological Survey data release
- Licence: CC0 1.0 Universal / public domain (U.S. Government work); no use constraints
- DOI: <https://doi.org/10.5066/P19TLXVG>
- Citation: Over, J.R., Cramer, J.M., Millo, A., Brosnahan, S.M., Ackerman, S.D.,
  and Ganju, N.K., 2024, Topographic, multispectral, and GPS data collected during
  UAS operations at Marsh Island, New Bedford, Massachusetts (ver. 2.0, May 2026),
  USGS data release.
- Committed derivatives: `validation/terrain-field/crops/marsh-island__ground.f32`,
  `references/marsh-island__checkpoints.json`

### USGS AZ Coconino B1 2019 airborne LiDAR (project 19049; task order AZ_CoconinoUSFS_2019_B19)

- Provider: U.S. Geological Survey 3D Elevation Program (3DEP) / The National Map
- Licence: public domain (U.S. Geological Survey / The National Map); no use constraints
- Citation: U.S. Geological Survey, 2020, USGS Lidar Point Cloud
  AZ_CoconinoUSFS_2019_B19 (USGS project 19049; NGTOC task order 140G0219F0247,
  contract G16PC00042): U.S. Geological Survey 3D Elevation Program (3DEP). Public domain.
- Committed derivatives: `validation/terrain-field/crops/coconino__ground.f32`,
  `references/coconino-b19-2019__checkpoints.json`, `references/coconino__matched.json`,
  `references/coconino-slope__bincell-dtm.asc`, `references/coconino-slope__gdaldem-slope.asc`,
  `references/coconino-slope__slope-aspect-spotcheck.json`, and the study records
  under `validation/terrain-field/coconino/`, and
  `validation/cross-implementation/vva-p95/PROTO-VVA-P95-R-QUANTILE-checkpoints.csv` and
  `PROTO-VVA-P95-R-QUANTILE-checkpoint-terrain.csv` beside it

### USGS 3DEP LPC, White Sands NM 2020, tile w3597n3635

- Provider: USGS 3D Elevation Program (3DEP) Lidar Point Cloud
- Licence: public domain (U.S. Government work)
- Committed derivatives: `validation/terrain-field/crops/whitesands-dune__ground.f32`,
  `crops/whitesands-dune.crop.json`, `references/whitesands-dune__bincell-dtm.asc`,
  `references/whitesands-dune__pdal-dtm.asc`,
  `references/whitesands-dune__slope-aspect-spotcheck.json`

### Virginia Tech StREAM Lab Spring 2026 Drone Lidar Survey

- Creators: W. Hession, L. Lehmann, J. Resop and A. Chandel (2026).
- Distributor: OpenTopography. This survey was supported by the Virginia Tech
  Department of Biological Systems Engineering.
- DOI: <https://doi.org/10.5069/G9NZ85W7>
- Licence: [Creative Commons Attribution 4.0 International](https://creativecommons.org/licenses/by/4.0/).
- Changes: OLV cropped and re-encoded the point data, generated a binned
  elevation grid, extracted a reference grid from the published terrain raster,
  traced contour lines on that reference grid, and simplified and smoothed those
  lines with GEOS and GRASS GIS.
- Committed derivatives: `validation/terrain-field/crops/sl-field.bin`,
  `crops/sl-field.crop.json`, `references/sl-field__bincell-dtm.asc`,
  `references/sl-field__published-dtm.asc`,
  `validation/cross-implementation/PROTO-CONTOUR-GENERALIZE-GEOS-GRASS/PROTO-CONTOUR-GENERALIZE-GEOS-GRASS.input-lines.json`,
  `PROTO-CONTOUR-GENERALIZE-GEOS-GRASS.reference-stream-terrain-0p25.json`,
  `PROTO-CONTOUR-GENERALIZE-GEOS-GRASS.reference-stream-terrain-0p5.json` and
  `PROTO-CONTOUR-GENERALIZE-GEOS-GRASS.reference-stream-terrain-1p0.json` beside it

### Referenced but not redistributed

Two further datasets appear in the terrain-field manifest with no committed
derivative of any kind. They are cited for provenance only:

- Hyytiala UAV Point Cloud Demo Dataset 2025. Zenodo (Atherton, J. &
  Miettinen, I. E., 2026), <https://doi.org/10.5281/zenodo.20793895>
- Drone LiDAR of Pangandaran coastal tourism hotspots. Zenodo
  (Syamsuddin et al., 2025), <https://doi.org/10.5281/zenodo.17073404>

## Validation datasets with committed derived files

Statistics and small samples computed from these datasets are committed under
`validation/` and `tests/fixtures/` as validation evidence. They are not shipped in the deployed app. Each entry is
taken from `validation/datasets/dataset-register.yaml`.

### OLV-DS-090: Jemez River Basin Snow-off Lidar Survey (2010)

- Creator: National Center for Airborne Laser Mapping (NCALM), distributed by
  OpenTopography
- Title: Jemez River Basin Snow-off Lidar Survey
- Link: <https://doi.org/10.5069/G9RB72JV>
- Licence: CC BY 4.0, <https://creativecommons.org/licenses/by/4.0/>
- Modified: decode statistics and ground-filter agreement statistics were
  computed from tile `ot_356000_3972000_1.laz`. The intake fixture redistributes
  2,000 subsampled XYZ and intensity records as text.
- Committed derivatives: `validation/intake-corpus/seeds/OLV-DS-090-subsample.txt`,
  `validation/real-scene/decode-stats/OLV-DS-090.json`,
  `validation/real-scene/gf-strata/OLV-DS-090.json`

### OLV-DS-046 and OLV-DS-048: Antiochia ad Cragum UAV LiDAR

- Creator: S. Rector
- Title: UAV LiDAR and trajectory data from Antiochia ad Cragum (1.0.0),
  north-south flights 1 and 2, `quick_pc.laz`
- Link: <https://doi.org/10.5281/zenodo.13864073>
- Licence: CC BY 4.0, <https://creativecommons.org/licenses/by/4.0/>
- Modified: each flight was cropped, ground-filtered and gridded, and the cells
  that both flights cover were compared. The source clouds are not
  redistributed.
- Committed derivatives: `validation/repeatability/antiochia-flight/comparable-cells.csv`,
  `validation/repeatability/antiochia-flight/results.json`

### OLV-DS-040: 3DPC of a gypsum slope in Finestrat, Alicante (Spain)

- Creator: A. Abellan (CREALP) and A. Riquelme (University of Alicante)
- Title: 3DPC of a gypsum slope in Finestrat, Alicante (Spain), 2016 epoch
- Link: <https://doi.org/10.5281/zenodo.7576524>
- Licence: CC BY 4.0, <https://creativecommons.org/licenses/by/4.0/>
- Modified: eighteen points were decoded from `Finestrat_2016.e57` and summary
  statistics were computed over the whole file. The source file is not
  redistributed.
- Committed derivatives: `tests/fixtures/e57-pdal/pdal_sample.csv`,
  `tests/fixtures/e57-pdal/pdal-reference.json`

### OLV-DS-054 and OLV-DS-056: LiDAR Scanners Comparison - Point Clouds

- Creator: Marek Hrdina (Czech University of Life Sciences Prague)
- Title: LiDAR Scanners Comparison - Point Clouds (`LA03mapry.laz`, `GroundTruth.xlsx`)
- Link: <https://doi.org/10.5281/zenodo.15421291>
- Licence: CC BY 4.0, <https://creativecommons.org/licenses/by/4.0/>
- Modified: 2,000 records of `LA03mapry.laz` (source indices 0, 15,783, 31,566 and so on), copied unchanged into a small LAS file with the source header's point format, scale and offset; and the 13 `ReferencePoints` entries of `GroundTruth.xlsx`, rounded to 6 decimals as CSV. Coordinates of selected sample records are also written as CSV. The source files are not redistributed.
- Committed derivatives:
  `tests/fixtures/zenodo-15421291/OLV-DS-054-la03-sample.las`,
  `validation/sphere-accuracy/spheres-epsg5514.csv`,
  `validation/cross-implementation/meas-picks/PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE.cases.csv`,
  `validation/cross-implementation/meas-picks/PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE.reference.csv`,
  `validation/cross-implementation/vva-p95/PROTO-VVA-P95-R-QUANTILE-holdout-points.csv`,
  `validation/cross-implementation/vva-p95/PROTO-VVA-P95-R-QUANTILE-reference.json`,
  `validation/cross-implementation/volume-cell-prism/PROTO-VOL-CELL-PRISM-GEOS-points.csv`,
  `validation/cross-implementation/volume-cell-prism/PROTO-VOL-CELL-PRISM-GEOS-reference.json`

### OLV-DS-117: TauDEM for Bear Creek

- Creator: Cybercastor (Riverscapes Consortium TauDEM project)
- Title: TauDEM for Bear Creek
- Link: <https://doi.org/10.5281/zenodo.8335853>
- Licence: CC BY 4.0, <https://creativecommons.org/licenses/by/4.0/>
- Modified: two 256 x 256 windows of `inputs/dem.tif` and
  `intermediates/pitfill.tif` were cut and re-encoded as JSON (register ids
  OLV-DS-119 and OLV-DS-120). The source archive is not redistributed.
- Committed derivatives:
  `validation/field-simulation/external-references/bear-creek-taudem-fill-A.json`,
  `validation/field-simulation/external-references/bear-creek-taudem-fill-B.json`

### OLV-DS-118: Flow direction and accumulation maps, Reunion island, with the Riviere des Pluies catchment

- Creator: Poncet, N., Leroux, M.-D., Lamy, K., Marpinard, E., Cammas, J.-P.,
  Dubois, C. and Belon, R.
- Title: Flow direction and accumulation maps, streams post-processed from
  BDAlti 25m DEM on Reunion island + Riviere des Pluies catchment boundaries
- Link: <https://doi.org/10.5281/zenodo.18790150>
- Licence: CC BY 4.0, <https://creativecommons.org/licenses/by/4.0/>
- Upstream elevations: IGN BD ALTI 25 m, published by IGN under Licence
  Ouverte 2.0 (Etalab), <https://www.data.gouv.fr/datasets/bd-alti-r-1>.
  The Zenodo depositor does not state the upstream
  licence; the CC BY 4.0 record above is the licence relied on for the derived
  grids.
- Modified: a 589 x 294 window of the elevation, direction and accumulation
  rasters was cut, the catchment polygon was rasterised onto it, and the result
  was re-encoded as JSON (register id OLV-DS-121). The source files are not
  redistributed.
- Committed derivatives:
  `validation/field-simulation/external-references/reunion-pluies-grass.json`

### OLV-DS-122 to OLV-DS-127: RichDEM reference grids

- Creator: Richard Barnes
- Title: RichDEM: Terrain Analysis Software, files `data/garbrecht.dem`,
  `data/pit.dem`, `tests/depressions/testdem1.dem`,
  `tests/depressions/testdem1.all.out`, `tests/flow_accum/testdem1.d8` and
  `tests/flow_accum/testdem1.out` at commit
  `9a1c97bb2529e386451a7dd54768b8b74bb4d620`
- Link: <https://github.com/r-barnes/richdem>
- Licence: GNU General Public License v3.0,
  <https://github.com/r-barnes/richdem/blob/9a1c97bb2529e386451a7dd54768b8b74bb4d620/LICENSE.txt>
- Modified: not modified; the six files are kept byte for byte and read as
  test references. No RichDEM code is included or run.
- Upstream licence text: `validation/field-simulation/richdem-references/LICENSE.txt`
- Committed derivatives: `validation/field-simulation/richdem-references/`

### OLV-DS-093: 2019 USFS Lidar, Rogue River-Siskiyou National Forest, tile 10TDM3449

- Creator: USDA Forest Service and U.S. Geological Survey 3D Elevation Program
- Link: <https://www.fisheries.noaa.gov/inport/item/64356>
- Licence: public domain (work of the U.S. Government); credited as a courtesy

### OLV-DS-180: Contractor vertical accuracy checkpoints, Northern Gulf of Mexico and Atlantic coast, 2012 to 2020

- Creator: Han, M., Enwright, N.M., Gesch, D.B., Stoker, J., Danielson, J.J. and
  Amante, C.J. (2024), U.S. Geological Survey data release
- Link: <https://doi.org/10.5066/P9DQM965>
- Licence: CC0 1.0, <https://creativecommons.org/publicdomain/zero/1.0/>;
  credited as a courtesy
- Modified: the 5,228 DEM minus checkpoint differences and their vegetation
  class were copied from `DEM_accuracy_by_QL_and_LC_Gulf_Atlantic.zip` to CSV,
  and accuracy statistics were computed from them. The zip is not redistributed.
- Committed derivatives:
  `validation/cross-implementation/vva-p95-usgs/PROTO-VVA-P95-USGS-CONTRACTOR-R-residuals.csv`,
  `validation/cross-implementation/vva-p95-usgs/PROTO-VVA-P95-USGS-CONTRACTOR-R-reference.json`

### New York State Southeast Four County 2022 lidar (test excerpts)

- Creator: New York State Office of Information Technology Services, collected under USGS agreement G22AC00442
- Link: <https://gis.ny.gov/lidar>
- Terms: the project metadata states "No restrictions apply to these data" and asks that products derived from them acknowledge the New York State Office of Information Technology Services
- Committed derivative: `tests/fixtures/dem-ny-windows/windows.json` (four 2 m x 2 m windows of ground returns)

## EPSG coordinate-system parameters

OpenLiDARViewer derives OGC WKT for a set of EPSG codes from their published
parameters (`src/io/epsgWkt.ts`, `src/io/epsgWktTable.ts`,
`src/io/epsgProjectedWktTable.ts`, `src/convert/epsg.ts`). The EPSG Geodetic
Parameter Dataset is © International Association of Oil & Gas Producers (IOGP);
see the EPSG Dataset Terms of Use at <https://epsg.org/terms-of-use.html>. IOGP
does not endorse this software, and recipients of the derived parameters are
subject to those terms.

<!-- generated:licence-texts:begin (scripts/gen-third-party-notices.mjs) -->

## Copyright notices and full licence texts

This section is generated from the installed packages and the vendored components by
`scripts/gen-third-party-notices.mjs`. Each bundled package is listed with
the copyright lines from its own licence and NOTICE files and the licence text
that applies to it; each distinct text is reproduced once at the end.

### Bundled packages

#### @fontsource/jetbrains-mono 5.3.1

Licence: OFL-1.1. Text: T1.

- Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono) JetBrainsMono-Italic[wght].ttf: Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)

#### @loaders.gl/core 4.5.5

Licence: MIT. Text: T2. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/loaders.gl-LICENSE.txt.

- Copyright (c) vis.gl contributors
- Copyright (c) 2015 Uber Technologies, Inc.
- Copyright 2011-2018 CesiumJS Contributors

#### @loaders.gl/draco 4.5.5

Licence: MIT. Text: T2. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/loaders.gl-LICENSE.txt.

- Copyright (c) vis.gl contributors
- Copyright (c) 2015 Uber Technologies, Inc.
- Copyright 2011-2018 CesiumJS Contributors

#### @loaders.gl/gltf 4.5.5

Licence: MIT. Text: T2. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/loaders.gl-LICENSE.txt.

- Copyright (c) vis.gl contributors
- Copyright (c) 2015 Uber Technologies, Inc.
- Copyright 2011-2018 CesiumJS Contributors

#### @loaders.gl/images 4.5.5

Licence: MIT. Text: T2. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/loaders.gl-LICENSE.txt.

- Copyright (c) vis.gl contributors
- Copyright (c) 2015 Uber Technologies, Inc.
- Copyright 2011-2018 CesiumJS Contributors

#### @loaders.gl/loader-utils 4.5.5

Licence: MIT. Text: T2. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/loaders.gl-LICENSE.txt.

- Copyright (c) vis.gl contributors
- Copyright (c) 2015 Uber Technologies, Inc.
- Copyright 2011-2018 CesiumJS Contributors

#### @loaders.gl/obj 4.5.5

Licence: MIT. Text: T2. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/loaders.gl-LICENSE.txt.

- Copyright (c) vis.gl contributors
- Copyright (c) 2015 Uber Technologies, Inc.
- Copyright 2011-2018 CesiumJS Contributors

#### @loaders.gl/ply 4.5.5

Licence: MIT. Text: T2. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/loaders.gl-LICENSE.txt.

- Copyright (c) vis.gl contributors
- Copyright (c) 2015 Uber Technologies, Inc.
- Copyright 2011-2018 CesiumJS Contributors

#### @loaders.gl/schema 4.5.5

Licence: MIT. Text: T2.

- Copyright (c) vis.gl contributors
- Copyright (c) 2015 Uber Technologies, Inc.
- Copyright 2011-2018 CesiumJS Contributors

#### @loaders.gl/schema-utils 4.5.5

Licence: MIT. Text: T2. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/loaders.gl-LICENSE.txt.

- Copyright (c) vis.gl contributors
- Copyright (c) 2015 Uber Technologies, Inc.
- Copyright 2011-2018 CesiumJS Contributors

#### @loaders.gl/textures 4.5.5

Licence: MIT. Text: T2. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/loaders.gl-LICENSE.txt.

- Copyright (c) vis.gl contributors
- Copyright (c) 2015 Uber Technologies, Inc.
- Copyright 2011-2018 CesiumJS Contributors

#### @loaders.gl/worker-utils 4.5.5

Licence: MIT. Text: T2. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/loaders.gl-LICENSE.txt.

- Copyright (c) vis.gl contributors
- Copyright (c) 2015 Uber Technologies, Inc.
- Copyright 2011-2018 CesiumJS Contributors

#### @math.gl/core 4.1.1

Licence: MIT. Text: T3. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/math.gl-LICENSE.txt.

- Copyright (c) 2017 Uber Technologies, Inc.
- Copyright (c) 2015, Brandon Jones, Colin MacKenzie IV.
- Copyright © 2010-2017 three.js authors
- Copyright 2011-2018 CesiumJS Contributors

#### @math.gl/types 4.1.1

Licence: MIT. Text: T3. The published package ships no licence file; the text is the LICENSE of its upstream repository, kept in docs/project/upstream-licences/math.gl-LICENSE.txt.

- Copyright (c) 2017 Uber Technologies, Inc.
- Copyright (c) 2015, Brandon Jones, Colin MacKenzie IV.
- Copyright © 2010-2017 three.js authors
- Copyright 2011-2018 CesiumJS Contributors

#### @napi-rs/canvas 1.2.1

Licence: MIT. Text: T4.

- Copyright (c) 2020 lynweklm@gmail.com
- Copyright 2015 The Chromium Authors

#### @napi-rs/canvas-android-arm64 1.2.1

Licence: MIT. Text: T5. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states (from the upstream repository; the package names no holder)

#### @napi-rs/canvas-darwin-arm64 1.2.1

Licence: MIT. Text: T5. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states (from the upstream repository; the package names no holder)

#### @napi-rs/canvas-darwin-x64 1.2.1

Licence: MIT. Text: T5. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states (from the upstream repository; the package names no holder)

#### @napi-rs/canvas-linux-arm-gnueabihf 1.2.1

Licence: MIT. Text: T5. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states (from the upstream repository; the package names no holder)

#### @napi-rs/canvas-linux-arm64-gnu 1.2.1

Licence: MIT. Text: T5. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states (from the upstream repository; the package names no holder)

#### @napi-rs/canvas-linux-arm64-musl 1.2.1

Licence: MIT. Text: T5. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states (from the upstream repository; the package names no holder)

#### @napi-rs/canvas-linux-riscv64-gnu 1.2.1

Licence: MIT. Text: T5. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states (from the upstream repository; the package names no holder)

#### @napi-rs/canvas-linux-x64-gnu 1.2.1

Licence: MIT. Text: T5. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states (from the upstream repository; the package names no holder)

#### @napi-rs/canvas-linux-x64-musl 1.2.1

Licence: MIT. Text: T5. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states (from the upstream repository; the package names no holder)

#### @napi-rs/canvas-win32-arm64-msvc 1.2.1

Licence: MIT. Text: T5. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states (from the upstream repository; the package names no holder)

#### @napi-rs/canvas-win32-x64-msvc 1.2.1

Licence: MIT. Text: T5. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states (from the upstream repository; the package names no holder)

#### @pdf-lib/fontkit 1.1.1

Licence: MIT. Text: T6. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright Devon Govett (foliojs/fontkit) and Andrew Dillon (Hopding/fontkit fork), the authors named in the package.json files of both repositories (from the upstream repository; the package names no holder)

#### @pdf-lib/standard-fonts 1.0.0

Licence: MIT. Text: T7.

- Copyright (c) 2018 Andrew Dillon

#### @pdf-lib/upng 1.0.1

Licence: MIT. Text: T8.

- Copyright (c) 2017 Photopea

#### @probe.gl/env 4.1.1

Licence: MIT. Text: T9.

- Copyright Vis.gl contributors.

#### @probe.gl/log 4.1.1

Licence: MIT. Text: T9.

- Copyright Vis.gl contributors.

#### @probe.gl/stats 4.1.2

Licence: MIT. Text: T9.

- Copyright Vis.gl contributors.

#### @types/geojson 7946.0.16

Licence: MIT. Text: T10.

- Copyright (c) Microsoft Corporation.

#### @types/node 25.9.8

Licence: MIT. Text: T10.

- Copyright (c) Microsoft Corporation.

#### apache-arrow 21.2.0

Licence: Apache-2.0. Text: T11.

- Copyright 2017-2025 The Apache Software Foundation

#### draco3d 1.5.9

Licence: Apache-2.0. Text: T11. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright The Draco Authors, Google LLC (https://github.com/google/draco) (from the upstream repository; the package names no holder)

#### flatbuffers 25.9.23

Licence: Apache-2.0. Text: T11.

- Copyright Google Inc. and the FlatBuffers authors (https://github.com/google/flatbuffers) (from the upstream repository; the package names no holder)

#### json-with-bigint 3.5.12

Licence: MIT. Text: T12.

- Copyright (c) 2023 Ivan Korolenko

#### ktx-parse 0.7.1

Licence: MIT. Text: T13.

- Copyright (c) 2020 Don McCurdy

#### las-laz-js 0.26.1

Licence: MIT AND Apache-2.0. Text: T14, T15.

- Copyright (c) 2026 Brent Buffham
- Copyright (c) 2026 Brent Buffham (https://kirra-design.com). MIT licence (see LICENSE).
- (c) 2007-2015, martin isenburg, rapidlasso - fast tools to catch reality
- (c) 2014, Uday Verma, Hobu, Inc.
- (c) 2019-2023, Thomas Montaigu

#### laz-perf 0.0.7

Licence: Apache-2.0. Text: T11. The published package ships no licence file; the standard text of its declared licence applies.

- Copyright Hobu, Inc. and the laz-perf contributors (https://github.com/hobuinc/laz-perf) (from the upstream repository; the package names no holder)

#### meshoptimizer 1.3.0

Licence: MIT. Text: T16.

- Copyright (c) 2016-2026 Arseny Kapoulkine

#### mgrs 1.0.0

Licence: MIT. Text: T17.

- Copyright (c) 2012, Mike Adair, Richard Greenwood, Didier Richard, Stephen Irons, Olivier Terral, Calvin Metcalf

#### pako 1.0.11

Licence: (MIT AND Zlib). Text: T18, T19.

- Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn

#### pdf-lib 1.17.1

Licence: MIT. Text: T20.

- Copyright (c) 2019 Andrew Dillon

#### pdfjs-dist 6.5.438

Licence: Apache-2.0. Text: T21.

- No copyright line in the shipped files; the licence text applies as published.

#### proj4 2.23.0

Licence: MIT. Text: T22.

- Copyright (c) 2014, Mike Adair, Richard Greenwood, Didier Richard, Stephen Irons, Olivier Terral and Calvin Metcalf

#### three 0.187.0

Licence: MIT. Text: T23.

- Copyright © 2010-2026 three.js authors

#### tslib 2.8.1

Licence: 0BSD. Text: T24.

- Copyright (c) Microsoft Corporation.

#### undici-types 7.24.6

Licence: MIT. Text: T25.

- Copyright (c) Matteo Collina and Undici contributors

#### wkt-parser 1.9.0

Licence: MIT. Text: T22.

- Copyright (c) 2014, Mike Adair, Richard Greenwood, Didier Richard, Stephen Irons, Olivier Terral and Calvin Metcalf

#### Olv Font 2.000

Licence: OFL-1.1. Text: T26.

- Copyright 2020 The Poppins Project Authors (https://github.com/itfoundry/Poppins)
- Modified in 2026 for the Olv Font project: horizontal proportions, spacing, additional glyphs and OpenType features. A derivative of Poppins, renamed as the OFL requires.

#### Newsreader google/fonts@e7db6ca6

Licence: OFL-1.1. Text: T27.

- Copyright 2020 The Newsreader Project Authors (http://github.com/productiontype/Newsreader)

#### Figtree google/fonts@e7db6ca6

Licence: OFL-1.1. Text: T28.

- Copyright 2022 The Figtree Project Authors (https://github.com/erikdkennedy/figtree)

#### spe-check sha256-53229a0e

Licence: MIT. Text: T29.

- Copyright (c) 2026 A. Urias

### NOTICE files

Apache-2.0 section 4(d) requires these to travel with the distribution.

#### NOTICE file of apache-arrow 21.2.0 (NOTICE.txt)

```
Apache Arrow JavaScript
Copyright 2017-2025 The Apache Software Foundation

This product includes software developed at
The Apache Software Foundation (http://www.apache.org/).
```

#### NOTICE file of las-laz-js 0.26.1 (NOTICE)

```
las-laz-js
Copyright (c) 2026 Brent Buffham (https://kirra-design.com). MIT licence (see LICENSE).

The LAZ decoder and encoder in src/laz/ are a JavaScript translation of laz-rs
(https://github.com/laz-rs/laz-rs), which is itself a Rust port of LASzip
(https://laszip.org) by rapidlasso. Those files are licensed under the
Apache License, Version 2.0 (see LICENSE-APACHE), not the MIT licence:

  (c) 2007-2015, martin isenburg, rapidlasso - fast tools to catch reality
  (c) 2014, Uday Verma, Hobu, Inc.
  (c) 2019-2023, Thomas Montaigu

Changes: translated from Rust to JavaScript by Brent Buffham, 2026. Each
translated file names the laz-rs source it came from in its header.
```

### Licence texts

#### T1: OFL-1.1

Applies to: @fontsource/jetbrains-mono 5.3.1.

```
Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono) JetBrainsMono-Italic[wght].ttf: Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

#### T2: MIT

Applies to: @loaders.gl/core 4.5.5, @loaders.gl/draco 4.5.5, @loaders.gl/gltf 4.5.5, @loaders.gl/images 4.5.5, @loaders.gl/loader-utils 4.5.5, @loaders.gl/obj 4.5.5, @loaders.gl/ply 4.5.5, @loaders.gl/schema 4.5.5, @loaders.gl/schema-utils 4.5.5, @loaders.gl/textures 4.5.5, @loaders.gl/worker-utils 4.5.5.

```
loaders.gl is licensed under the MIT license

Copyright (c) vis.gl contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

---

Copyright (c) 2015 Uber Technologies, Inc.

loaders.gl includes certain files from Cesium (https://github.com/AnalyticalGraphicsInc/cesium)
under the  Apache 2 License (found in the submodule: modules/3d-tiles):)

Copyright 2011-2018 CesiumJS Contributors

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at
http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and limitations under the License.
```

#### T3: MIT

Applies to: @math.gl/core 4.1.1, @math.gl/types 4.1.1.

```
MIT License

Copyright (c) 2017 Uber Technologies, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

---

math.gl builds on docs and code from "gl-matrix", which is MIT licensed as follows:

Copyright (c) 2015, Brandon Jones, Colin MacKenzie IV.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

--

math.gl builds on docs and code from THREE.js, which is MIT licensed as follows:

The MIT License

Copyright © 2010-2017 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

---

math.gl includes certain files from Cesium (https://github.com/AnalyticalGraphicsInc/cesium) under the Apache 2 License:

Copyright 2011-2018 CesiumJS Contributors

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at
http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and limitations under the License.

Cesium-derived code can be found in the submodule: modules/3d-tiles
```

#### T4: MIT

Applies to: @napi-rs/canvas 1.2.1.

```
MIT License

Copyright (c) 2020 lynweklm@gmail.com

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

src/svg_doc/broken_image.png is Chromium's broken-image icon
(third_party/blink/public/default_100_percent/blink/broken_image.png),
used under the Chromium license:

Copyright 2015 The Chromium Authors

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * Neither the name of Google LLC nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

#### T5: MIT

Applies to: @napi-rs/canvas-android-arm64 1.2.1, @napi-rs/canvas-darwin-arm64 1.2.1, @napi-rs/canvas-darwin-x64 1.2.1, @napi-rs/canvas-linux-arm-gnueabihf 1.2.1, @napi-rs/canvas-linux-arm64-gnu 1.2.1, @napi-rs/canvas-linux-arm64-musl 1.2.1, @napi-rs/canvas-linux-riscv64-gnu 1.2.1, @napi-rs/canvas-linux-x64-gnu 1.2.1, @napi-rs/canvas-linux-x64-musl 1.2.1, @napi-rs/canvas-win32-arm64-msvc 1.2.1, @napi-rs/canvas-win32-x64-msvc 1.2.1.

```
MIT License

Copyright (c) 2020 the @napi-rs/canvas authors (https://github.com/Brooooooklyn/canvas), as the LICENSE of @napi-rs/canvas states

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

#### T6: MIT

Applies to: @pdf-lib/fontkit 1.1.1.

```
MIT License

Copyright Devon Govett (foliojs/fontkit) and Andrew Dillon (Hopding/fontkit fork), the authors named in the package.json files of both repositories

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

#### T7: MIT

Applies to: @pdf-lib/standard-fonts 1.0.0.

```
MIT License

Copyright (c) 2018 Andrew Dillon

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

#### T8: MIT

Applies to: @pdf-lib/upng 1.0.1.

```
MIT License

Copyright (c) 2017 Photopea

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

#### T9: MIT

Applies to: @probe.gl/env 4.1.1, @probe.gl/log 4.1.1, @probe.gl/stats 4.1.2.

```
Copyright Vis.gl contributors.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

#### T10: MIT

Applies to: @types/geojson 7946.0.16, @types/node 25.9.8.

```
MIT License

    Copyright (c) Microsoft Corporation.

    Permission is hereby granted, free of charge, to any person obtaining a copy
    of this software and associated documentation files (the "Software"), to deal
    in the Software without restriction, including without limitation the rights
    to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
    copies of the Software, and to permit persons to whom the Software is
    furnished to do so, subject to the following conditions:

    The above copyright notice and this permission notice shall be included in all
    copies or substantial portions of the Software.

    THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
    IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
    FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
    AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
    LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
    OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
    SOFTWARE
```

#### T11: Apache-2.0

Applies to: apache-arrow 21.2.0, draco3d 1.5.9, flatbuffers 25.9.23, laz-perf 0.0.7.

```
Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright [yyyy] [name of copyright owner]

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```

#### T12: MIT

Applies to: json-with-bigint 3.5.12.

```
MIT License

Copyright (c) 2023 Ivan Korolenko

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

#### T13: MIT

Applies to: ktx-parse 0.7.1.

```
The MIT License (MIT)

Copyright (c) 2020 Don McCurdy

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

#### T14: MIT AND Apache-2.0

Applies to: las-laz-js 0.26.1.

```
MIT License

Copyright (c) 2026 Brent Buffham

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

#### T15: MIT AND Apache-2.0

Applies to: las-laz-js 0.26.1.

```
Apache License
Version 2.0, January 2004
http://www.apache.org/licenses/

TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

1. Definitions.

"License" shall mean the terms and conditions for use, reproduction, and distribution as defined by Sections 1 through 9 of this document.

"Licensor" shall mean the copyright owner or entity authorized by the copyright owner that is granting the License.

"Legal Entity" shall mean the union of the acting entity and all other entities that control, are controlled by, or are under common control with that entity. For the purposes of this definition, "control" means (i) the power, direct or indirect, to cause the direction or management of such entity, whether by contract or otherwise, or (ii) ownership of fifty percent (50%) or more of the outstanding shares, or (iii) beneficial ownership of such entity.

"You" (or "Your") shall mean an individual or Legal Entity exercising permissions granted by this License.

"Source" form shall mean the preferred form for making modifications, including but not limited to software source code, documentation source, and configuration files.

"Object" form shall mean any form resulting from mechanical transformation or translation of a Source form, including but not limited to compiled object code, generated documentation, and conversions to other media types.

"Work" shall mean the work of authorship, whether in Source or Object form, made available under the License, as indicated by a copyright notice that is included in or attached to the work (an example is provided in the Appendix below).

"Derivative Works" shall mean any work, whether in Source or Object form, that is based on (or derived from) the Work and for which the editorial revisions, annotations, elaborations, or other modifications represent, as a whole, an original work of authorship. For the purposes of this License, Derivative Works shall not include works that remain separable from, or merely link (or bind by name) to the interfaces of, the Work and Derivative Works thereof.

"Contribution" shall mean any work of authorship, including the original version of the Work and any modifications or additions to that Work or Derivative Works thereof, that is intentionally submitted to Licensor for inclusion in the Work by the copyright owner or by an individual or Legal Entity authorized to submit on behalf of the copyright owner. For the purposes of this definition, "submitted" means any form of electronic, verbal, or written communication sent to the Licensor or its representatives, including but not limited to communication on electronic mailing lists, source code control systems, and issue tracking systems that are managed by, or on behalf of, the Licensor for the purpose of discussing and improving the Work, but excluding communication that is conspicuously marked or otherwise designated in writing by the copyright owner as "Not a Contribution."

"Contributor" shall mean Licensor and any individual or Legal Entity on behalf of whom a Contribution has been received by Licensor and subsequently incorporated within the Work.

2. Grant of Copyright License. Subject to the terms and conditions of this License, each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable copyright license to reproduce, prepare Derivative Works of, publicly display, publicly perform, sublicense, and distribute the Work and such Derivative Works in Source or Object form.

3. Grant of Patent License. Subject to the terms and conditions of this License, each Contributor hereby grants to You a perpetual, worldwide, non-exclusive, no-charge, royalty-free, irrevocable (except as stated in this section) patent license to make, have made, use, offer to sell, sell, import, and otherwise transfer the Work, where such license applies only to those patent claims licensable by such Contributor that are necessarily infringed by their Contribution(s) alone or by combination of their Contribution(s) with the Work to which such Contribution(s) was submitted. If You institute patent litigation against any entity (including a cross-claim or counterclaim in a lawsuit) alleging that the Work or a Contribution incorporated within the Work constitutes direct or contributory patent infringement, then any patent licenses granted to You under this License for that Work shall terminate as of the date such litigation is filed.

4. Redistribution. You may reproduce and distribute copies of the Work or Derivative Works thereof in any medium, with or without modifications, and in Source or Object form, provided that You meet the following conditions:

You must give any other recipients of the Work or Derivative Works a copy of this License; and
You must cause any modified files to carry prominent notices stating that You changed the files; and
You must retain, in the Source form of any Derivative Works that You distribute, all copyright, patent, trademark, and attribution notices from the Source form of the Work, excluding those notices that do not pertain to any part of the Derivative Works; and
If the Work includes a "NOTICE" text file as part of its distribution, then any Derivative Works that You distribute must include a readable copy of the attribution notices contained within such NOTICE file, excluding those notices that do not pertain to any part of the Derivative Works, in at least one of the following places: within a NOTICE text file distributed as part of the Derivative Works; within the Source form or documentation, if provided along with the Derivative Works; or, within a display generated by the Derivative Works, if and wherever such third-party notices normally appear. The contents of the NOTICE file are for informational purposes only and do not modify the License. You may add Your own attribution notices within Derivative Works that You distribute, alongside or as an addendum to the NOTICE text from the Work, provided that such additional attribution notices cannot be construed as modifying the License.

You may add Your own copyright statement to Your modifications and may provide additional or different license terms and conditions for use, reproduction, or distribution of Your modifications, or for any such Derivative Works as a whole, provided Your use, reproduction, and distribution of the Work otherwise complies with the conditions stated in this License.
5. Submission of Contributions. Unless You explicitly state otherwise, any Contribution intentionally submitted for inclusion in the Work by You to the Licensor shall be under the terms and conditions of this License, without any additional terms or conditions. Notwithstanding the above, nothing herein shall supersede or modify the terms of any separate license agreement you may have executed with Licensor regarding such Contributions.

6. Trademarks. This License does not grant permission to use the trade names, trademarks, service marks, or product names of the Licensor, except as required for reasonable and customary use in describing the origin of the Work and reproducing the content of the NOTICE file.

7. Disclaimer of Warranty. Unless required by applicable law or agreed to in writing, Licensor provides the Work (and each Contributor provides its Contributions) on an "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied, including, without limitation, any warranties or conditions of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A PARTICULAR PURPOSE. You are solely responsible for determining the appropriateness of using or redistributing the Work and assume any risks associated with Your exercise of permissions under this License.

8. Limitation of Liability. In no event and under no legal theory, whether in tort (including negligence), contract, or otherwise, unless required by applicable law (such as deliberate and grossly negligent acts) or agreed to in writing, shall any Contributor be liable to You for damages, including any direct, indirect, special, incidental, or consequential damages of any character arising as a result of this License or out of the use or inability to use the Work (including but not limited to damages for loss of goodwill, work stoppage, computer failure or malfunction, or any and all other commercial damages or losses), even if such Contributor has been advised of the possibility of such damages.

9. Accepting Warranty or Additional Liability. While redistributing the Work or Derivative Works thereof, You may choose to offer, and charge a fee for, acceptance of support, warranty, indemnity, or other liability obligations and/or rights consistent with this License. However, in accepting such obligations, You may act only on Your own behalf and on Your sole responsibility, not on behalf of any other Contributor, and only if You agree to indemnify, defend, and hold each Contributor harmless for any liability incurred by, or claims asserted against, such Contributor by reason of your accepting any such warranty or additional liability.

END OF TERMS AND CONDITIONS
```

#### T16: MIT

Applies to: meshoptimizer 1.3.0.

```
MIT License

Copyright (c) 2016-2026 Arseny Kapoulkine

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

#### T17: MIT

Applies to: mgrs 1.0.0.

```
Copyright (c) 2012, Mike Adair, Richard Greenwood, Didier Richard, Stephen Irons, Olivier Terral, Calvin Metcalf

 Permission is hereby granted, free of charge, to any person obtaining a
 copy of this software and associated documentation files (the "Software"),
 to deal in the Software without restriction, including without limitation
 the rights to use, copy, modify, merge, publish, distribute, sublicense,
 and/or sell copies of the Software, and to permit persons to whom the
 Software is furnished to do so, subject to the following conditions:

 The above copyright notice and this permission notice shall be included
 in all copies or substantial portions of the Software.

 _THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
 OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL
 THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 DEALINGS IN THE SOFTWARE._
```

#### T18: (MIT AND Zlib)

Applies to: pako 1.0.11.

```
(The MIT License)

Copyright (C) 2014-2017 by Vitaly Puzrin and Andrei Tuputcyn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

#### T19: Zlib

Applies to: pako 1.0.11.

```
This software is provided 'as-is', without any express or implied
warranty. In no event will the authors be held liable for any damages
arising from the use of this software.

Permission is granted to anyone to use this software for any purpose,
including commercial applications, and to alter it and redistribute it
freely, subject to the following restrictions:

1. The origin of this software must not be misrepresented; you must not
   claim that you wrote the original software. If you use this software
   in a product, an acknowledgment in the product documentation would be
   appreciated but is not required.
2. Altered source versions must be plainly marked as such, and must not be
   misrepresented as being the original software.
3. This notice may not be removed or altered from any source distribution.
```

#### T20: MIT

Applies to: pdf-lib 1.17.1.

```
MIT License

Copyright (c) 2019 Andrew Dillon

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

#### T21: Apache-2.0

Applies to: pdfjs-dist 6.5.438.

```
Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS
```

#### T22: MIT

Applies to: proj4 2.23.0, wkt-parser 1.9.0.

```
## Proj4js -- Javascript reprojection library.

Authors:
- Mike Adair madairATdmsolutions.ca
- Richard Greenwood richATgreenwoodmap.com
- Didier Richard didier.richardATign.fr
- Stephen Irons stephen.ironsATclear.net.nz
- Olivier Terral oterralATgmail.com
- Calvin Metcalf cmetcalfATappgeo.com

Copyright (c) 2014, Mike Adair, Richard Greenwood, Didier Richard, Stephen Irons, Olivier Terral and Calvin Metcalf

 Permission is hereby granted, free of charge, to any person obtaining a
 copy of this software and associated documentation files (the "Software"),
 to deal in the Software without restriction, including without limitation
 the rights to use, copy, modify, merge, publish, distribute, sublicense,
 and/or sell copies of the Software, and to permit persons to whom the
 Software is furnished to do so, subject to the following conditions:

 The above copyright notice and this permission notice shall be included
 in all copies or substantial portions of the Software.

 _THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
 OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL
 THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 DEALINGS IN THE SOFTWARE._
```

#### T23: MIT

Applies to: three 0.187.0.

```
The MIT License

Copyright © 2010-2026 three.js authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

#### T24: 0BSD

Applies to: tslib 2.8.1.

```
Copyright (c) Microsoft Corporation.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.
```

#### T25: MIT

Applies to: undici-types 7.24.6.

```
MIT License

Copyright (c) Matteo Collina and Undici contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

#### T26: OFL-1.1

Applies to: Olv Font 2.000.

```
Copyright 2020 The Poppins Project Authors (https://github.com/itfoundry/Poppins)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

#### T27: OFL-1.1

Applies to: Newsreader google/fonts@e7db6ca6.

```
Copyright 2020 The Newsreader Project Authors (http://github.com/productiontype/Newsreader)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

#### T28: OFL-1.1

Applies to: Figtree google/fonts@e7db6ca6.

```
Copyright 2022 The Figtree Project Authors (https://github.com/erikdkennedy/figtree)

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
http://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

#### T29: MIT

Applies to: spe-check sha256-53229a0e.

```
MIT License

Copyright (c) 2026 A. Urias

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

<!-- generated:licence-texts:end -->
