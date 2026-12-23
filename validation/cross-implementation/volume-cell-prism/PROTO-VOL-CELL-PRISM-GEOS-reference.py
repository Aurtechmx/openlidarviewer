"""Reference side of PROTO-VOL-CELL-PRISM-GEOS: fill, cut and net volumes.

  python3 -I PROTO-VOL-CELL-PRISM-GEOS-reference.py [fixtureDir]

Reads the raw coordinates of the fixture. GEOS, through OGR, decides which
points stand in the footprint and measures the area of each cell inside it.
numpy gives the cell medians and the base percentile. The grid follows the
published rule: cell edge 2.5 sqrt(A / N), origin at the footprint's lowest
corner. No curvature term and no gap fill exist here; a cell that the footprint
touches and that holds no point stops the run.

On the study fixture beside this file the script refuses to start unless the
protocol, the fixture, this script and the comparison test are committed.
"""
import hashlib
import json
import math
import subprocess
import sys
from pathlib import Path

import numpy as np
from osgeo import gdal, ogr

ogr.UseExceptions()
ID = "PROTO-VOL-CELL-PRISM-GEOS"
OWN = Path(__file__).resolve().parent
ROOT = OWN.parents[2]
HERE = Path(sys.argv[1]) if len(sys.argv) > 1 else OWN
CASES = HERE / f"{ID}-cases.json"
POINTS = HERE / f"{ID}-points.csv"
FROZEN = [f"validation/protocols/{ID}.protocol.json", f"tests/{ID}.test.ts"] + [
    f"validation/cross-implementation/volume-cell-prism/{ID}-{x}"
    for x in ("cases.json", "points.csv", "make-fixture.mjs", "reference.py")
]


def frozen_at():
    """The commit that holds the frozen files; stops when any is new or edited."""
    def git(*args):
        return subprocess.run(["git", *args], check=True, capture_output=True, text=True, cwd=ROOT).stdout.strip()

    for path in FROZEN:
        if not git("ls-tree", "HEAD", "--", path):
            sys.exit(f"{path} is not committed; commit the study files before running the reference.")
    if git("status", "--porcelain", "--", *FROZEN):
        sys.exit("a study file differs from HEAD; commit it before running the reference.")
    return git("log", "-1", "--format=%H", "--", *FROZEN)


def ring_polygon(corners):
    ring = ogr.Geometry(ogr.wkbLinearRing)
    for x, y in [*corners, corners[0]]:
        ring.AddPoint_2D(float(x), float(y))
    poly = ogr.Geometry(ogr.wkbPolygon)
    poly.AddGeometry(ring)
    return poly


def inside(poly, x, y):
    prepared = poly.CreatePreparedGeometry()
    out = np.zeros(len(x), dtype=bool)
    for i in range(len(x)):
        p = ogr.Geometry(ogr.wkbPoint)
        p.AddPoint_2D(float(x[i]), float(y[i]))
        out[i] = prepared.Contains(p)
    return out


def plan(case, xyz):
    """Easting, northing, height; a Y-up scan stores northing as -z."""
    xyz = np.asarray(xyz, dtype=float)
    if case["upAxis"] == "y":
        return xyz[:, 0], -xyz[:, 2], xyz[:, 1]
    return xyz[:, 0], xyz[:, 1], xyz[:, 2]


def cells_of(case, x, y, z, poly):
    x0, x1, y0, y1 = poly.GetEnvelope()
    cell = 2.5 * math.sqrt(poly.GetArea() / len(z))
    col = np.floor((x - x0) / cell).astype(int)
    row = np.floor((y - y0) / cell).astype(int)
    areas, medians = [], []
    for j in range(math.ceil((y1 - y0) / cell)):
        for i in range(math.ceil((x1 - x0) / cell)):
            a, b = x0 + i * cell, y0 + j * cell
            square = ring_polygon([(a, b), (a + cell, b), (a + cell, b + cell), (a, b + cell)])
            area = poly.Intersection(square).GetArea()
            if area == 0:
                continue
            here = z[(col == i) & (row == j)]
            if len(here) == 0:
                raise SystemExit(f"{case['id']}: a cell of the footprint holds no point")
            areas.append(area)
            medians.append(np.median(here))
    return cell, np.array(areas), np.array(medians)


def volumes(areas, medians, base, factor):
    h = medians - base
    fill = float(np.sum(areas * np.maximum(h, 0)) * factor)
    cut = float(np.sum(areas * np.maximum(-h, 0)) * factor)
    return {"baseNative": float(base), "fillM3": fill, "cutM3": cut, "netM3": fill - cut}


def main():
    commit = frozen_at() if HERE.resolve() == OWN else None
    spec = json.loads(CASES.read_text())
    rows = {}
    for line in POINTS.read_text().split("\n")[1:]:
        if line:
            name, *v = line.split(",")
            rows.setdefault(name, []).append([float(c) for c in v])
    out = []
    for case in spec["cases"]:
        px, py, _ = plan(case, case["polygon"])
        poly = ring_polygon(list(zip(px, py)))
        x, y, z = plan(case, rows[case["id"]])
        take = inside(poly, x, y)
        x, y, z = x[take], y[take], z[take]
        cell, areas, medians = cells_of(case, x, y, z, poly)
        factor = case["horizontalUnitToMetres"] ** 2 * case["verticalUnitToMetres"]
        low = np.percentile(z, 100 * spec["basePercentile"], method="linear")
        out.append({
            "case": case["id"], "points": int(len(z)), "cells": int(len(areas)),
            "cellNative": cell, "footprintAreaNative": poly.GetArea(),
            "chosenBase": volumes(areas, medians, case["base"], factor),
            "percentileBase": volumes(areas, medians, low, factor),
        })
    digest = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in (CASES, POINTS)}
    (HERE / f"{ID}-reference.json").write_text(json.dumps({
        "protocolId": ID, "frozenCommit": commit, "gdalVersion": gdal.__version__,
        "geosVersion": f"{ogr.GetGEOSVersionMajor()}.{ogr.GetGEOSVersionMinor()}.{ogr.GetGEOSVersionMicro()}",
        "numpyVersion": np.__version__, "inputs": digest, "cases": out,
    }, indent=1) + "\n")


main()
