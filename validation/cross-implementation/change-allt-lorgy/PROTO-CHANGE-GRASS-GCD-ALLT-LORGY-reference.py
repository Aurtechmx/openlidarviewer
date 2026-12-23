"""Reference side of PROTO-CHANGE-GRASS-GCD-ALLT-LORGY.

  python3 -I PROTO-CHANGE-GRASS-GCD-ALLT-LORGY-reference.py GCD_project.zip OUTDIR

Reads the DEMs, the error raster and the GCD output rasters inside the zip,
which is not unpacked. GRASS computes the difference, the classes and the sums.
Python checks the layout, reads the threshold inputs from the project file and
writes the DEM pair as the viewer stores heights, in float32.

Any field, unit, size, frame or range that differs from the protocol stops the
run with "STOP". The study is then recorded as not run. A change detection whose
level of detection lies outside 0.17 to 0.19 m is not admitted: it is listed with
its level, and the run stops only when no change detection is admitted.

OUTDIR gets the reference JSON, a 64 x 64 crop as JSON, and one set of binary
grids per comparison. Only the two JSON files are small enough to commit.
--synthetic lifts the file size check for a made-up project and marks the output.
"""
import base64
import hashlib
import json
import math
import re
import shlex
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path
from statistics import NormalDist

import numpy as np
from osgeo import gdal, osr

gdal.UseExceptions()
osr.UseExceptions()
ID = "PROTO-CHANGE-GRASS-GCD-ALLT-LORGY"
BYTES = (214_000_000, 229_000_000)  # "216MB" on the record page, read as MB or MiB
CELL, CELL_TOL = 0.2, 1e-6
CONFIDENCE = 0.8
LOD_RANGE = (0.17, 0.19)
MAX_HEIGHT, MAX_CHANGE = 1024.0, 64.0
MIN_CELLS, MAX_CELLS = 50_000, 20_000_000
MARGIN = 1.5 * 2.0 ** -23  # viewer rounding allowance plus float32 storage of both heights
GCD_MARGIN = 5e-8
CROP = 64
NULL = -99999.0


def stop(message):
    raise SystemExit(f"STOP: {message}. The study is recorded as not run.")


def text(node, name):
    child = node.find(name)
    if child is None or not (child.text or "").strip():
        stop(f"<{node.tag}> has no <{name}>")
    return child.text.strip()


class Project:
    def __init__(self, path):
        self.zip_path = Path(path).resolve()
        with zipfile.ZipFile(self.zip_path) as z:
            self.members = {n.lower(): n for n in z.namelist()}
            found = [n for n in z.namelist() if n.lower().endswith(".gcd") and "__macosx" not in n.lower()]
            if len(found) != 1:
                stop(f"expected one .gcd project file, found {len(found)}")
            self.root = ET.fromstring(z.read(found[0]))
        self.folder = found[0].rpartition("/")[0]
        if self.root.tag != "Project":
            stop(f"the project file starts with <{self.root.tag}>, expected <Project>")
        for axis in ("Horizontal", "Vertical"):
            unit = text(self.root, f"Units/{axis}")
            if unit != "Meter":
                stop(f"{axis} unit is {unit}, expected Meter")
        self.version = text(self.root, "GCDVersion")
        self.dems = {text(d, "Name").lower(): text(d, "Path") for d in self.root.findall("DEMSurveys/DEM")}
        if len(self.dems) < 3:
            stop(f"the project lists {len(self.dems)} DEM surveys, expected three")

    def raster(self, relative):
        inside = "/".join(p for p in (self.folder, relative.replace("\\", "/")) if p)
        name = self.members.get(inside.lower())
        if name is None:
            stop(f"{relative} is named in the project file and is not in the zip")
        return f"/vsizip/{self.zip_path}/{name}"


class Grid:
    """One raster, checked against the layout the protocol expects."""

    def __init__(self, path):
        self.path = path
        ds = gdal.Open(path)
        if ds.RasterCount != 1:
            stop(f"{path} has {ds.RasterCount} bands, expected 1")
        band = ds.GetRasterBand(1)
        self.type = gdal.GetDataTypeName(band.DataType)
        if self.type not in ("Float32", "Float64"):
            stop(f"{path} holds {self.type}, expected Float32 or Float64")
        x0, dx, rx, y0, ry, dy = ds.GetGeoTransform()
        if rx or ry or dy >= 0 or abs(dx + dy) > CELL_TOL or abs(dx - CELL) > CELL_TOL:
            stop(f"{path} has geotransform {ds.GetGeoTransform()}, expected north-up square 0.2 m cells")
        self.x0, self.y0, self.cell = x0, y0, dx
        self.cols, self.rows = ds.RasterXSize, ds.RasterYSize
        self.nodata = band.GetNoDataValue()
        self.srs = ds.GetSpatialRef()
        if self.srs is not None and (not self.srs.IsProjected() or abs(self.srs.GetLinearUnits() - 1) > 1e-12):
            stop(f"{path} declares a frame that is not projected in metres")

    def crs(self):
        return self.srs.ExportToWkt() if self.srs is not None else "undeclared"

    def read(self, col, row, cols, rows):
        ds = gdal.Open(self.path)
        v = ds.ReadAsArray(col, row, cols, rows)
        if self.nodata is not None and not math.isnan(self.nodata):
            v = np.where(v == np.asarray(self.nodata, dtype=v.dtype), np.asarray(np.nan, dtype=v.dtype), v)
        return v


def offset(a, b):
    """Whole cells from the corner of a to the corner of b, x right and y down."""
    col, row = (b.x0 - a.x0) / a.cell, (a.y0 - b.y0) / a.cell
    if abs(col - round(col)) > 1e-3 or abs(row - round(row)) > 1e-3:
        stop(f"{a.path} and {b.path} do not share cell edges")
    return round(col), round(row)


def threshold(dod, project):
    """The level of detection, from the settings GCD used and not from <ThrErr>."""
    if dod.find("SpatialCoherence") is not None:
        return None, "uses a spatial coherence filter, so it has no single threshold"
    if dod.find("Threshold") is not None:
        return ("minimum-lod", float(text(dod, "Threshold"))), None
    if dod.find("ConfidenceLevel") is None:
        return None, "is thresholded at the propagated error, not at 80 %"
    level = float(text(dod, "ConfidenceLevel"))
    if abs(level - CONFIDENCE) > 1e-9:
        return None, f"uses confidence level {level}"
    error = Grid(project.raster(text(dod, "PropagatedError")))
    e = error.read(0, 0, error.cols, error.rows)
    e = e[np.isfinite(e)].astype(float)
    if e.size == 0 or e.max() - e.min() > 1e-6:
        stop("the propagated error raster is not constant")
    return ("probabilistic", NormalDist().inv_cdf((1 + level) / 2) * float(e.max())), None


def grass(lines):
    script = "set -eo pipefail\nexport GRASS_VERBOSE=0\n" + "\n".join(lines)
    run = subprocess.run(["grass", "--tmp-project", "XY", "--exec", "bash", "-c", script], capture_output=True, text=True)
    if run.returncode:
        raise SystemExit(f"GRASS failed:\n{run.stderr[-3000:]}")
    return run.stdout


def calc(expression):
    return f"r.mapcalc --overwrite expression={shlex.quote(expression)}"


def univar(name):
    return f"r.univar -g map={name} | sed 's/^/{name}:/'"


def sums(output, names):
    out = {n: {"n": 0, "sum": 0.0, "min": None, "max": None} for n in names}
    for name, key, value in re.findall(r"^(\w+):(\w+)=(\S+)$", output, re.M):
        if key == "n":
            out[name]["n"] = int(value)
        elif key in ("sum", "min", "max") and math.isfinite(float(value)):
            out[name][key] = float(value)
    return out


STATS = ("d", "ha", "hb", "gain", "loss", "gband", "lband")
GCD_STATS = ("rdiff", "extra", "missing", "wrong", "gcdgain", "gcdloss")


def compute(before, after, raw, thr, lod, window, out, tag):
    """GRASS on one window: region, difference, classes, bands and sums."""
    north, west, rows, cols = window
    cell = before.cell
    t = f"{lod:.20f}"  # r.mapcalc reads no exponents
    region = f"g.region n={north!r} s={north - rows * cell!r} w={west!r} e={west + cols * cell!r} rows={rows} cols={cols}"
    lines = [f"r.in.gdal -o --overwrite input={shlex.quote(g.path)} output={n}"
             for n, g in (("ea", before), ("eb", after), ("graw", raw), ("gthr", thr))]
    lines += [
        region,
        calc("d = double(eb) - double(ea)"),
        calc("ha = abs(double(ea))"), calc("hb = abs(double(eb))"),
        calc(f"gain = if(d > {t}, d, null())"),
        calc(f"loss = if(d < -{t}, -d, null())"),
        calc(f"edge = {t} + {MARGIN:.24f} * (ha + hb + abs(d))"),
        calc("gband = if(gain <= edge, gain, null())"),
        calc("lband = if(loss <= edge, loss, null())"),
        # 1 gain, -1 loss, 0 unchanged; doubled within the rounding band.
        calc(f"cls = if(d > {t}, if(d <= edge, 2, 1), if(d < -{t}, if(-d <= edge, -2, -1), 0))"),
        calc("rdiff = abs(double(graw) - d)"),
        calc("extra = if(!isnull(graw) && isnull(d), 1, null())"),
        calc("missing = if(isnull(graw) && !isnull(d), 1, null())"),
        calc("gcls = if(isnull(gthr), 0, if(gthr > 0, 1, -1))"),
        calc(f"want = if(d > {t}, 1, if(d < -{t}, -1, 0))"),
        calc(f"wrong = if(!isnull(graw) && gcls != want && abs(abs(d) - {t}) > {GCD_MARGIN:.12f}, 1, null())"),
        calc("gcdgain = if(gthr > 0, double(gthr), null())"),
        calc("gcdloss = if(gthr < 0, -double(gthr), null())"),
        *[univar(n) for n in STATS + GCD_STATS],
        f"r.out.bin -f --overwrite input=d output={shlex.quote(str(out / f'{tag}.d.f64'))} null={NULL} bytes=8",
        f"r.out.bin -i --overwrite input=cls output={shlex.quote(str(out / f'{tag}.class.i16'))} null=-99 bytes=2",
    ]
    s = sums(grass(lines), STATS + GCD_STATS)
    area = cell * cell
    return {
        "rows": rows, "cols": cols, "cellSizeM": cell, "cellAreaM2": area, "levelOfDetectionM": lod,
        "sourceType": before.type, "comparable": s["d"]["n"], "minChangeM": s["d"]["min"], "maxChangeM": s["d"]["max"],
        "maxHeightM": max(s["ha"]["max"] or 0, s["hb"]["max"] or 0),
        "gained": s["gain"]["n"], "lost": s["loss"]["n"], "rawNetVolumeM3": s["d"]["sum"] * area,
        "gainVolumeM3": s["gain"]["sum"] * area, "lossVolumeM3": s["loss"]["sum"] * area,
        "band": {"gained": s["gband"]["n"], "lost": s["lband"]["n"],
                 "gainVolumeM3": s["gband"]["sum"] * area, "lossVolumeM3": s["lband"]["sum"] * area},
        "gcd": {"compared": s["rdiff"]["n"], "maxDifferenceM": s["rdiff"]["max"],
                "cellsOnlyInGcd": s["extra"]["n"], "cellsNotInGcd": s["missing"]["n"], "classMismatches": s["wrong"]["n"],
                "gained": s["gcdgain"]["n"], "lost": s["gcdloss"]["n"],
                "gainVolumeM3": s["gcdgain"]["sum"] * area, "lossVolumeM3": s["gcdloss"]["sum"] * area},
    }


def compare(dod, project, out, tag):
    old, new = (dod.find(n) for n in ("OldSurface", "NewSurface"))
    if old is None or new is None or old.get("type") != "dem" or new.get("type") != "dem":
        return None, "does not difference two DEM surveys"
    setting, why = threshold(dod, project)
    if setting is None:
        return None, why
    method, lod = setting
    if not LOD_RANGE[0] <= lod <= LOD_RANGE[1]:
        return None, f"has level of detection {lod:.6f} m, outside {LOD_RANGE[0]} to {LOD_RANGE[1]} m"
    before, after = (Grid(project.raster(project.dems.get(n.text.strip().lower()) or stop(f"no DEM named {n.text}")))
                     for n in (old, new))
    raw, thr = (Grid(project.raster(text(dod, n))) for n in ("RawDoD", "ThrDoD"))
    if before.type != after.type:
        stop(f"the two DEMs differ in type, {before.type} and {after.type}")
    if (before.srs is None) != (after.srs is None) or (before.srs is not None and not before.srs.IsSame(after.srs)):
        stop("the two DEMs declare different frames")
    for g in (raw, thr):
        offset(before, g)
    dc, dr = offset(before, after)
    c0, r0 = max(0, dc), max(0, dr)
    cols, rows = min(before.cols, dc + after.cols) - c0, min(before.rows, dr + after.rows) - r0
    if cols <= 0 or rows <= 0 or cols * rows > MAX_CELLS:
        stop(f"the overlap of the two DEMs is {cols} x {rows} cells")
    corner = lambda r, c, h, w: (before.y0 - (r0 + r) * before.cell, before.x0 + (c0 + c) * before.cell, h, w)
    ref = compute(before, after, raw, thr, lod, corner(0, 0, rows, cols), out, tag)
    if ref["comparable"] < MIN_CELLS:
        stop(f"{ref['comparable']} cells have both heights, expected at least {MIN_CELLS}")
    if ref["maxHeightM"] >= MAX_HEIGHT or max(abs(ref["minChangeM"]), abs(ref["maxChangeM"])) >= MAX_CHANGE:
        stop("a height reaches 1024 m or a change reaches 64 m, so the tolerance does not apply")
    ref.update(tag=tag, name=text(dod, "Name"), before=old.text.strip(), after=new.text.strip(), method=method,
               areaOfInterest=dod.find("AOI") is not None, crs=before.crs())
    for g, col, row, key in ((before, c0, r0, "a"), (after, c0 - dc, r0 - dr, "b")):
        g.read(col, row, cols, rows).astype("<f4").tofile(out / f"{tag}.{key}.f32")
    ref["corner"] = corner
    ref["grids"] = (before, after, raw, thr, c0, r0, dc, dr)
    return ref, None


def crop(ref, out):
    """The first tile in reading order with the most changed cells."""
    before, after, raw, thr, c0, r0, dc, dr = ref["grids"]
    cls = np.fromfile(out / f"{ref['tag']}.class.i16", dtype="<i2").reshape(ref["rows"], ref["cols"])
    changed = (cls != 0) & (cls != -99)
    tiles = [(-int(changed[r:r + CROP, c:c + CROP].sum()), r, c)
             for r in range(0, ref["rows"] - CROP + 1, CROP) for c in range(0, ref["cols"] - CROP + 1, CROP)]
    if not tiles:
        stop(f"the overlap is narrower than {CROP} cells")
    _, r, c = min(tiles)
    part = compute(before, after, raw, thr, ref["levelOfDetectionM"], ref["corner"](r, c, CROP, CROP), out, "crop")
    pack = lambda v: base64.b64encode(v.tobytes()).decode()
    part.update(tag="crop", of=ref["tag"], row=r, col=c,
                a=pack(before.read(c0 + c, r0 + r, CROP, CROP).astype("<f4")),
                b=pack(after.read(c0 - dc + c, r0 - dr + r, CROP, CROP).astype("<f4")),
                d=base64.b64encode((out / "crop.d.f64").read_bytes()).decode(),
                classes=base64.b64encode((out / "crop.class.i16").read_bytes()).decode())
    return part


def main():
    args = [a for a in sys.argv[1:] if a != "--synthetic"]
    synthetic = "--synthetic" in sys.argv
    if len(args) != 2:
        raise SystemExit(__doc__)
    source, out = Path(args[0]), Path(args[1])
    size = source.stat().st_size
    if not synthetic and not BYTES[0] <= size <= BYTES[1]:
        stop(f"{source.name} has {size} bytes, expected about 216.6 MB")
    out.mkdir(parents=True, exist_ok=True)
    digest = hashlib.sha256()
    with open(source, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            digest.update(block)
    project = Project(source)
    done, left = [], []
    for i, dod in enumerate(project.root.findall("DoDs/DoD"), 1):
        ref, why = compare(dod, project, out, f"dod{i}")
        if ref is None:
            left.append({"name": text(dod, "Name"), "reason": why})
        else:
            done.append(ref)
    if not done:
        stop("no change detection in the project is admitted: " + json.dumps(left))
    head = {
        "protocolId": ID, "synthetic": synthetic, "gcdVersion": project.version,
        "grassVersion": subprocess.run(["grass", "--version"], capture_output=True, text=True).stdout.split("\n")[0].strip(),
        "gdalVersion": gdal.__version__, "source": {"file": source.name, "bytes": size, "sha256": digest.hexdigest()},
        "attribution": "Contains data from Williams, R., Bangen, S., Gillies, E., Kramer, N., Moir, H. and Wheaton, J. (2020), "
                       "Allt Lorgy River Restoration Scheme: Geomorphic Change Detection and Geomorphic Unit Mapping, "
                       "University of Glasgow, doi:10.5525/gla.researchdata.947, CC BY 4.0. Cropped, differenced and re-encoded.",
    }
    first = done[int(np.argmax([r["gained"] + r["lost"] for r in done]))]
    part = crop(first, out)
    keep = [{k: v for k, v in r.items() if k not in ("corner", "grids")} for r in done]
    (out / f"{ID}-reference.json").write_text(json.dumps({**head, "notCompared": left, "comparisons": keep}, indent=1) + "\n")
    (out / f"{ID}-crop.json").write_text(json.dumps({**head, "comparisons": [part]}, indent=1) + "\n")
    for r in keep:
        print(f"{r['tag']}: {r['comparable']} cells, threshold {r['levelOfDetectionM']:.6f} m")


main()
