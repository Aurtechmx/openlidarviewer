#!/usr/bin/env bash
#
# package.sh — build and package OpenLiDARViewer for release.
#
# Produces two archives with WEB-SAFE file modes baked in (644 files,
# 755 directories) so that when the deploy bundle is extracted onto a web
# host, the server process (a different user — www-data / nginx / etc.) can
# read every asset and traverse every directory. Packaging ad-hoc with `zip`
# preserves the source tree's restrictive 600/700 modes, which serve as
# 403s once deployed; this script normalises them every time.
#
# Usage:
#   scripts/package.sh [OUT_DIR] [--source-only]
#
#   OUT_DIR  Where the .zip files are written. Defaults to ./release.
#
# Archives:
#   openlidarviewer-vX.Y.Z-deploy-<ts>-root.zip   dist/ contents at zip root
#   openlidarviewer-vX.Y.Z-source-<ts>.zip        source tree (no node_modules/dist/.git)
#
# Notes:
#   - The zip is assembled in a temp dir and copied into OUT_DIR, because
#     some mounted filesystems reject zip's in-place rewrite.
#   - Modes are normalised on a COPY of the tree; your working tree is
#     untouched.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# git answers for this project only, never for a repository above it
# (see scripts/lib/confineGit.mjs).
export GIT_CEILING_DIRECTORIES="$(cd "$ROOT/.." && pwd -P)${GIT_CEILING_DIRECTORIES:+:$GIT_CEILING_DIRECTORIES}"
cd "$ROOT"

# `--source-only` is stripped here, before the positional OUT_DIR is read —
# otherwise the flag was taken as the output directory and mkdir choked on it.
SOURCE_ONLY=0
ARGS=()
for arg in "$@"; do
  if [[ "$arg" = "--source-only" ]]; then SOURCE_ONLY=1; else ARGS+=("$arg"); fi
done
set -- "${ARGS[@]+"${ARGS[@]}"}"

OUT_DIR="${1:-$ROOT/release}"
mkdir -p "$OUT_DIR"

VERSION="$(node -p "require('./package.json').version")"

# ── Reproducible timestamps ──────────────────────────────────────────────────
# Two packaging runs of the SAME commit should produce the same bytes. Using
# "now" for the archive name and leaving mtimes to the filesystem guaranteed
# they never would, which makes a hash comparison between a maintainer's cut and
# a reviewer's rebuild meaningless.
#
# SOURCE_DATE_EPOCH (the reproducible-builds convention) is honoured when set;
# otherwise it defaults to the commit's own timestamp. Both `date` dialects are
# handled because this runs on macOS locally and GNU/Linux in CI.
#
# A tree with no git uses the time its verified archive identity records, so a
# rebuild from an unmodified source archive carries the original stamp.
if [[ -z "${SOURCE_DATE_EPOCH:-}" ]]; then
  SOURCE_DATE_EPOCH="$(git -C "$ROOT" show -s --format=%ct HEAD 2>/dev/null \
    || node "$ROOT/scripts/source-identity.mjs" field "$ROOT" sourceDateEpoch 2>/dev/null || date +%s)"
fi
export SOURCE_DATE_EPOCH
epoch_fmt() { # $1 = strftime format
  date -u -r "$SOURCE_DATE_EPOCH" "$1" 2>/dev/null || date -u -d "@$SOURCE_DATE_EPOCH" "$1"
}
TS="$(epoch_fmt +%Y%m%d-%H%M)"
TOUCH_STAMP="$(epoch_fmt +%Y%m%d%H%M.%S)"

# Set every directory to exactly 0755 and every file to exactly 0644 on a
# staging copy. The symbolic form clears the setuid, setgid and sticky bits;
# the numeric `chmod 755` left them in place, so a directory that inherited
# setgid from its parent carried that bit into the archive and out to whoever
# extracted it. Modes are what make the deploy archive servable, so they are
# stated rather than inherited.
normalise_modes() {
  find "$1" -type d -exec chmod a-s,u=rwx,go=rx {} +
  find "$1" -type f -exec chmod a-s,u=rw,go=r {} +
}

# The source archive keeps the executable bit git records: a script tracked as
# 100755 (scripts/install-reference-gdal.sh) must run straight from the
# extracted tree. Only regular files on the list are touched, each set to
# exactly 0755, so the result is the same on every host. The deploy archive
# does not call this.
# $1 = staged tree root, stdin = paths relative to it, one per line.
restore_exec_modes() {
  local rel
  while IFS= read -r rel; do
    if [[ -n "$rel" && -f "$1/$rel" && ! -L "$1/$rel" ]]; then chmod 0755 "$1/$rel"; fi
  done
  return 0
}

# Zip a directory deterministically: every entry stamped at SOURCE_DATE_EPOCH,
# entries added in a stable byte-order (LC_ALL=C), and -X to drop the extra
# platform metadata that otherwise varies per machine.
# Directories are listed alongside files. Enumerating `-type f` alone stored no
# directory entries at all, so the 755 modes set above were never recorded: a
# host extracting under a restrictive umask created assets/ as 700 and served
# 403s for every hashed bundle inside it, which is the exact failure this script
# says it prevents. Sorted together so the archive stays byte-reproducible.
zip_deterministic() {
  local src out
  src="$1"; out="$2"
  find "$src" -exec touch -h -t "$TOUCH_STAMP" {} + 2>/dev/null || true
  ( cd "$src" && find . \( -type f -o -type d \) ! -name . -print0 | LC_ALL=C sort -z | xargs -0 zip -qX "$out" )
}
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# Fail loudly on a truncated / corrupt archive rather than shipping it. A zip
# that lacks its end-of-central-directory record (e.g. the writing process was
# interrupted) passes `cp` but is unusable to the recipient — this gate makes
# packaging exit non-zero, and removes the bad file so it can't be mistaken for
# a good artifact.
verify_zip() {
  local f="$1"
  if ! unzip -tqq "$f" >/dev/null 2>&1; then
    echo "✗ Archive failed integrity check (truncated/corrupt): $f" >&2
    rm -f "$f"
    exit 1
  fi
  echo "  ✓ verified $(basename "$f")"
}

# ── Scholarly source archive first, and independent of the site build ─────
#
# The source archive comes from `git archive HEAD` and needs no build output at
# all, but it used to be sequenced BEHIND the obfuscated bundle — so a build
# that wedged in the obfuscator (observed: one attempt still "transforming"
# after ten minutes, the next finishing in fifteen seconds) blocked an archive
# that never depended on it. A citable source deposit should not be hostage to
# how the hosted site is minified.
#
# `--source-only` produces just that archive, for a Zenodo/archival cut.
if [[ "$SOURCE_ONLY" = "1" ]]; then
  echo "→ Source-only packaging: skipping the live/obfuscated build."
else
  echo "→ Building production (live) bundle…"
  npm run build:live
fi

if [[ "$SOURCE_ONLY" != "1" ]]; then
  # Guard against silent bundle growth before we ship the artifact.
  echo "→ Checking bundle budget…"
  node "$ROOT/scripts/check-bundle-budget.mjs"

  # ── Deploy archive: dist contents at the zip root, web-safe modes ────────
  echo "→ Normalising deploy modes (644 files / 755 dirs)…"
  cp -R dist "$TMP/deploy"
  # The licence and the third-party notices must ship at the deploy root.
  for legal in LICENSE THIRD_PARTY_NOTICES.md; do
    if [[ ! -f "$TMP/deploy/$legal" ]]; then
      echo "✗ dist/$legal is missing; the deploy archive would ship without it." >&2
      exit 1
    fi
  done
  normalise_modes "$TMP/deploy"

  # The checks run on the staged copy that is about to be zipped, not on dist/:
  # a seam or dev flag compiled in by an exported OLV_TEST_SEAM, or a page the
  # shipped policy would break, must stop here and not reach the archive.
  echo "→ Checking the staged deploy output (test seam, dev flags, CSP)…"
  node "$ROOT/scripts/check-deploy-output.mjs" "$TMP/deploy"

  # What the built bundle says it was built from, recorded beside the archive
  # and held to HEAD by the release gate below.
  if [[ ! -f "$TMP/deploy/build-identity.json" ]]; then
    echo "✗ dist/build-identity.json is missing; the deploy archive could not be matched to its source." >&2
    exit 1
  fi
  DEPLOY_BUILD="$(node -e "const b=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));console.log(JSON.stringify({commit:b.commitFull,dirty:b.dirty,sourceKind:b.sourceKind}))" "$TMP/deploy/build-identity.json")"

  DEPLOY="openlidarviewer-v${VERSION}-deploy-${TS}-root.zip"
  zip_deterministic "$TMP/deploy" "$TMP/$DEPLOY"
  cp "$TMP/$DEPLOY" "$OUT_DIR/$DEPLOY"
  verify_zip "$OUT_DIR/$DEPLOY"
fi

# ── Source archive: working tree minus build/vcs/deps, web-safe modes ──────
# The source archive extracts into ONE clean top-level folder
# (openlidarviewer-vX.Y.Z/) rather than spraying files into the CWD.
echo "→ Assembling source archive…"
SRC_PREFIX="openlidarviewer-v${VERSION}"
mkdir -p "$TMP/source/$SRC_PREFIX"
# Use git to enumerate tracked files when available; fall back to rsync.
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  git archive --format=tar --prefix="$SRC_PREFIX/" HEAD | tar -x -C "$TMP/source"
  # A build of this archive has no git. It reads its commit from here, and calls
  # the tree clean only while every file still has the digest listed.
  node "$ROOT/scripts/source-identity.mjs" write "$TMP/source/$SRC_PREFIX" \
    --version "$VERSION" --commit "$(git rev-parse HEAD)" --short "$(git rev-parse --short HEAD)" \
    --epoch "$(git show -s --format=%ct HEAD)"
elif node "$ROOT/scripts/source-identity.mjs" check "$ROOT" >/dev/null 2>&1; then
  # No git, and the tree is still the archive it was extracted from: copy
  # exactly the files its verified inventory lists, plus the two identity
  # files. Reports, witnesses and other output that a local test run left
  # beside them do not reach the repacked archive.
  { cut -c67- "$ROOT/SOURCE_FILES.sha256"; printf '%s\n' SOURCE_FILES.sha256 source-identity.json; } \
    | rsync -a --files-from=- ./ "$TMP/source/$SRC_PREFIX/"
else
  # No git: enumerate with rsync. Exclude build/vcs/deps AND any generated
  # test/coverage output that a prior local run may have produced — otherwise a
  # source archive built after an E2E run would ship Playwright traces / coverage.
  #
  # `/release/` is anchored to the transfer root: unanchored, rsync matches the
  # pattern against every path segment, and the tracked docs/release/ documents
  # and the snapshot evidence stored under .../release/ were dropped with the
  # generated zips. Local reports, benchmark output and reachability witnesses
  # are anchored the same way. The remaining patterns stay unanchored on
  # purpose: nested dist/ and coverage/ (docs-site/.vitepress/dist) are
  # generated too.
  rsync -a \
        --exclude node_modules --exclude dist --exclude .git \
        --exclude '/release/' --exclude '*.log' \
        --exclude 'test-results' --exclude 'playwright-report' \
        --exclude 'coverage' --exclude '.tmp' --exclude '.cache' \
        --exclude '.stryker-tmp' --exclude 'stryker.log' \
        --exclude '.nyc_output' --exclude '.vitest' \
        --exclude '/reports/' --exclude '/validation-results/' \
        --exclude '/benchmark-results/' --exclude '/benchmarks/out/' \
        --exclude '/validation/reachability/ledger/' \
        --exclude '/validation/reachability/summary.json' \
        --exclude '.DS_Store' \
        ./ "$TMP/source/$SRC_PREFIX/"
  # A changed tree does not pass on the identity of the archive it came from.
  if ! node "$ROOT/scripts/source-identity.mjs" check "$TMP/source/$SRC_PREFIX" >/dev/null 2>&1; then
    rm -f "$TMP/source/$SRC_PREFIX/source-identity.json" "$TMP/source/$SRC_PREFIX/SOURCE_FILES.sha256"
  fi
fi
# Executable files, listed before modes are normalised. With git the list is
# what git records (mode 100755); without git it is what the copied tree
# carries, which for a verified source archive is what that archive recorded.
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  EXEC_LIST="$(git -C "$ROOT" ls-files -s | awk '$1 == "100755" { sub(/^[^\t]*\t/, ""); print }')"
else
  EXEC_LIST="$(cd "$TMP/source/$SRC_PREFIX" && find . -type f -perm -u+x | sed 's|^\./||' | LC_ALL=C sort)"
fi
normalise_modes "$TMP/source"
printf '%s\n' "$EXEC_LIST" | restore_exec_modes "$TMP/source/$SRC_PREFIX"

# ── Internal-material guard ────────────────────────────────────────────────
# The archive must carry what the release IS, not the reasoning about whether
# to ship it. `.gitattributes` export-ignore is what actually excludes these,
# but export-ignore fails silently: add a file that matches no rule, or mistype
# a pattern, and it ships with nothing to say so. Three readiness reports for
# three different versions reached a published archive that way.
#
# So this asserts the OUTCOME over the assembled tree rather than trusting the
# rules. A new internal document is caught the first time it is packaged.
INTERNAL_PATTERNS='READINESS_REPORT|/_audit/|-plan\.md$|HANDOFF|ROADMAP-INTERNAL|_PRIVATE|GITHUB-PUBLISH-CHECKLIST|/superpowers/|/V070_IMPLEMENTATION_LEDGER\.md$|/V070_CURRENT_STATUS\.md$'
LEAKED="$(cd "$TMP/source" && find . -type f | sed 's|^\./||' | grep -E "$INTERNAL_PATTERNS" || true)"
if [[ -n "$LEAKED" ]]; then
  echo "✗ internal material in the source archive:" >&2
  echo "$LEAKED" | sed 's/^/    /' >&2
  echo "  Add an export-ignore rule in .gitattributes, or move the file under docs/_audit/." >&2
  exit 1
fi

# Superseded per-release reports: the archive should not accumulate evidence
# documents for versions this is not. Checked by comparing against the version
# being packaged rather than by listing old ones, so it stays true next release.
# The reports live in docs/releases inside the archive's top-level folder; a
# tree without that folder carries no reports to check.
RELEASES_DIR="$TMP/source/$SRC_PREFIX/docs/releases"
STALE=""
if [[ -d "$RELEASES_DIR" ]]; then
  STALE="$(cd "$RELEASES_DIR" && ls \
    | grep -E '^(VALIDATION_REPORT|REPRODUCIBILITY)_v' \
    | grep -v -- "_v${VERSION}\.md$" \
    | grep -v '^VALIDATION_REPORT_v0\.5\.9\.md$' || true)"
fi
if [[ -n "$STALE" ]]; then
  echo "✗ superseded release reports in the source archive:" >&2
  echo "$STALE" | sed 's/^/    /' >&2
  echo "  Add an export-ignore rule, or if a report is inherited evidence the" >&2
  echo "  current release depends on, allow it explicitly in this check." >&2
  exit 1
fi
echo "  ✓ archive carries no internal or superseded release material"

SOURCE="openlidarviewer-v${VERSION}-source-${TS}.zip"
zip_deterministic "$TMP/source" "$TMP/$SOURCE"
cp "$TMP/$SOURCE" "$OUT_DIR/$SOURCE"
verify_zip "$OUT_DIR/$SOURCE"

# ── Release provenance: checksums + a frozen manifest tying tag↔zip↔hash ────
# So a reviewer can verify integrity, and the release record pins exactly which
# commit + environment produced these artifacts.
echo "→ Writing checksums + release manifest…"
# Tri-state git provenance: "no git" is NOT the same as "dirty". A source-archive
# build (no .git) reports gitAvailable:false with null commit/dirty, rather than
# falsely claiming a dirty working tree.
if git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  GIT_AVAILABLE=true
  COMMIT="\"$(git rev-parse HEAD)\""
  # --untracked-files=all, because `git diff` sees only TRACKED changes. The
  # deploy bundle is built from the working tree while the source archive comes
  # from `git archive HEAD`, so an untracked file could ship in the deployment,
  # be absent from the scholarly source, and still report dirtyWorkingTree:false.
  if [[ -z "$(git status --porcelain --untracked-files=all 2>/dev/null)" ]]; then DIRTY=false; else DIRTY=true; fi
  SOURCE_KIND="git-checkout"
else
  GIT_AVAILABLE=false
  COMMIT=null
  DIRTY=null
  SOURCE_KIND="source-archive"
  if ARCHIVE_COMMIT="$(node "$ROOT/scripts/source-identity.mjs" field "$ROOT" commit 2>/dev/null)"; then
    COMMIT="\"$ARCHIVE_COMMIT\""
    DIRTY=false
  fi
fi
# ── Release-integrity gate ────────────────────────────────────────────────
#
# A published archive makes three claims a reader cannot check for themselves:
# that it was built from a clean tree, that the tests described in its evidence
# describe THIS code, and that the commit named is the one tagged.
#
# Enforced only when OLV_RELEASE_GATE=1 — a development cut should not need a
# tag — so the strict path is the one deliberately taken for a real release.
#
# The evidence consumed here is the AUTHORITATIVE record a release-mode gate
# writes to release/test-evidence-v<version>.json without committing anything,
# so its commit can EQUAL HEAD. An earlier revision read the committed
# development evidence and allowed its commit to be an ancestor when only
# evidence documents changed in between; that tolerance existed because a
# committed record can never name the commit it ships in, and it is exactly
# the ambiguity the release-mode gate removes. There is nothing left for an
# ancestor exception to excuse, so there is none.
if [[ "${OLV_RELEASE_GATE:-0}" = "1" ]]; then
  fail=0
  if [[ "$DIRTY" != "false" ]]; then
    echo "✗ release gate: working tree is not clean (tracked or untracked changes)." >&2
    fail=1
  fi
  if ! git describe --exact-match --tags HEAD >/dev/null 2>&1; then
    echo "✗ release gate: HEAD is not tagged. Tag the release commit before packaging." >&2
    fail=1
  fi
  EV="$ROOT/release/test-evidence-v${VERSION}.json"
  if [[ ! -f "$EV" ]]; then
    echo "✗ release gate: $EV is missing. Run OLV_GATE_MODE=release npm run gate at the tagged commit first." >&2
    fail=1
  else
    if ! node -e "
      const e = require('$EV');
      const { execSync } = require('node:child_process');
      const head = execSync('git rev-parse HEAD', { cwd: '$ROOT' }).toString().trim();
      const version = '$VERSION';
      const probs = [];
      if (e.releaseAuthoritative !== true) probs.push('evidence is not release-authoritative; it was not produced by a release-mode gate');
      if (e.commit !== head) probs.push('evidence commit ' + e.commit + ' is not HEAD ' + head);
      if (e.tag !== 'v' + version) probs.push('evidence tag ' + e.tag + ' is not v' + version);
      if (e.version !== version) probs.push('evidence version ' + e.version + ' is not ' + version);
      if (e.gateExit !== 0) probs.push('evidence records gate exit ' + e.gateExit);
      if (probs.length) { console.error(probs.map((p) => '✗ release gate: ' + p).join('\n')); process.exit(1); }
    "; then fail=1; fi
  fi
  if [[ "$SOURCE_ONLY" != "1" ]] && ! node -e "
    const b = JSON.parse(process.argv[1]);
    if (b.commit !== process.argv[2] || b.dirty !== false) { console.error('✗ release gate: the built bundle identifies itself as ' + b.commit + ', dirty ' + b.dirty + '; HEAD is ' + process.argv[2]); process.exit(1); }
  " "$DEPLOY_BUILD" "$(git rev-parse HEAD)"; then fail=1; fi
  [[ "$fail" = "0" ]] || { echo "Release gate failed. Unset OLV_RELEASE_GATE for a development cut." >&2; exit 1; }
  echo "→ Release gate: clean tree, HEAD is tagged, authoritative evidence names this exact commit."
fi

NODE_V="$(node -v 2>/dev/null || echo unknown)"
(
  cd "$OUT_DIR"
  SOURCE_SHA="$(shasum -a 256 "$SOURCE" | cut -d' ' -f1)"
  if [[ "$SOURCE_ONLY" = "1" ]]; then
    # A source-only cut states plainly that no deploy artifact exists, rather
    # than leaving an empty field a reader could mistake for one.
    shasum -a 256 "$SOURCE" > SHA256SUMS
    DEPLOY_ENTRY='null'
  else
    shasum -a 256 "$DEPLOY" "$SOURCE" > SHA256SUMS
    DEPLOY_SHA="$(shasum -a 256 "$DEPLOY" | cut -d' ' -f1)"
    DEPLOY_ENTRY="{ \"file\": \"${DEPLOY}\", \"sha256\": \"${DEPLOY_SHA}\", \"build\": ${DEPLOY_BUILD} }"
  fi
  # Build metadata, not the release manifest. The published manifest is the
  # one create-release-manifest.mjs binds over the staged asset set; keeping a
  # second file under the same name invited the two to drift apart.
  ID_FILE="$TMP/source/$SRC_PREFIX/source-identity.json"
  if [[ -f "$ID_FILE" ]]; then
    SOURCE_LIST="\"$(node -p "JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).fileListSha256" "$ID_FILE")\""
  else
    SOURCE_LIST=null
  fi
  cat > "package-build-metadata-v${VERSION}.json" <<JSON
{
  "project": "openlidarviewer",
  "version": "${VERSION}",
  "sourceKind": "${SOURCE_KIND}",
  "gitAvailable": ${GIT_AVAILABLE},
  "gitCommit": ${COMMIT},
  "dirtyWorkingTree": ${DIRTY},
  "nodeVersion": "${NODE_V}",
  "builtAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "packagedArtifacts": $([[ "$SOURCE_ONLY" = "1" ]] && echo '"source-only"' || echo '"deploy+source"'),
  "artifacts": {
    "deploy": ${DEPLOY_ENTRY},
    "source": { "file": "${SOURCE}", "sha256": "${SOURCE_SHA}", "fileListSha256": ${SOURCE_LIST} }
  }
}
JSON
)

echo
echo "✓ Packaged v${VERSION}:"
[[ "$SOURCE_ONLY" = "1" ]] || echo "    $OUT_DIR/$DEPLOY"
echo "    $OUT_DIR/$SOURCE"
echo "    $OUT_DIR/SHA256SUMS"
echo "    $OUT_DIR/package-build-metadata-v${VERSION}.json"
