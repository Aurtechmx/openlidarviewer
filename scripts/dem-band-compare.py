"""Compare DEM package rasters with expected bands, cell by cell, through GDAL.

Usage: python3 -I scripts/dem-band-compare.py CASES.json

CASES.json is a list of cases:
  {"path": raster path GDAL can open (for example /vsizip/...),
   "expected": north-first rows of numbers or null (null = NoData),
   "tolerance": absolute tolerance,
   "geotransform": [x0, dx, 0, y0, 0, -dy],
   "nodata": NoData value}

Prints one JSON object with every mismatch and exits 1 if there is any.
"""
import json
import sys

import numpy as np
from osgeo import gdal

gdal.UseExceptions()

cases = json.loads(open(sys.argv[1], encoding="utf-8").read())
problems = []
checked = 0
for case in cases:
    path = case["path"]
    ds = gdal.Open(path)
    band = ds.GetRasterBand(1)
    got = band.ReadAsArray().astype(np.float64)
    nodata = band.GetNoDataValue()
    if nodata != case["nodata"]:
        problems.append(f"{path}: NoData {nodata}, expected {case['nodata']}")
    gt = list(ds.GetGeoTransform())
    if not np.allclose(gt, case["geotransform"], rtol=0, atol=1e-9):
        problems.append(f"{path}: geotransform {gt}, expected {case['geotransform']}")
    expected = case["expected"]
    if got.shape != (len(expected), len(expected[0])):
        problems.append(f"{path}: shape {got.shape}")
        continue
    for r, row in enumerate(expected):
        for c, want in enumerate(row):
            checked += 1
            value = got[r, c]
            if want is None:
                if value != nodata:
                    problems.append(f"{path} [{r},{c}]: {value}, expected NoData")
            elif value == nodata or abs(value - want) > case["tolerance"]:
                problems.append(f"{path} [{r},{c}]: {value}, expected {want}")

print(json.dumps({"gdal": gdal.__version__, "numpy": np.__version__, "cells": checked, "problems": problems}))
sys.exit(1 if problems else 0)
