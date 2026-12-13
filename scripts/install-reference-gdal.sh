#!/usr/bin/env bash
# install-reference-gdal.sh: install GDAL for the reference check on a Linux
# runner and put it on PATH for later steps.
#
# The apt gdal-bin on Ubuntu 24.04 is GDAL 3.8, which has no `gdal` command,
# so the slope reference cannot run there. This installs the hash-locked conda
# set the oracle image uses (validation/oracles/conda-linux-64.lock, GDAL
# 3.13.1) with micromamba from the same digest-pinned base image. The prefix
# is mounted at the same path inside and outside the container because conda
# packages record their install prefix.
#
# Usage: scripts/install-reference-gdal.sh <prefix>
set -euo pipefail

prefix="${1:?usage: install-reference-gdal.sh <prefix>}"
root="$(cd "$(dirname "$0")/.." && pwd)"
image="mambaorg/micromamba@sha256:1c1922d3417931f17fb45ec7306e83fcaf58c7af2324ffe242448557b78bdd9f"

grep -q "$image" "$root/validation/oracles/Dockerfile" \
  || { echo "install-reference-gdal: image digest differs from validation/oracles/Dockerfile" >&2; exit 1; }

mkdir -p "$prefix" "$prefix.mamba"
docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" \
  -e MAMBA_ROOT_PREFIX="$prefix.mamba" \
  -v "$prefix:$prefix" -v "$prefix.mamba:$prefix.mamba" \
  -v "$root/validation/oracles/conda-linux-64.lock:/tmp/conda-linux-64.lock:ro" \
  "$image" \
  micromamba --no-rc --no-env create --yes --prefix "$prefix/env" --file /tmp/conda-linux-64.lock
rm -rf "$prefix.mamba"

"$prefix/env/bin/gdal" --version
if [ -n "${GITHUB_PATH:-}" ]; then
  echo "$prefix/env/bin" >> "$GITHUB_PATH"
  { echo "GDAL_DATA=$prefix/env/share/gdal"; echo "PROJ_DATA=$prefix/env/share/proj"; } >> "$GITHUB_ENV"
fi
