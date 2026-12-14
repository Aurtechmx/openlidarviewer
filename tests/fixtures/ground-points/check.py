"""Independent check of an OLV ground points export.

Usage: python3 check.py SOURCE.las EXPORT_DIR
       python3 check.py --no-source EXPORT_DIR

EXPORT_DIR holds ground-points.csv and metadata.json from one export.
--no-source runs checks 1 and 2 only, for a source this script cannot parse
(LAZ, for example).

1. Reads ground-points.csv with the csv module and metadata.json with the
   json module: header, row count, CSV SHA-256, axis order, units, bounds,
   and the control coordinates (survey, and local plus its origin).
2. Reads the CSV with GDAL's CSV driver: feature count, extent and Z, and
   the horizontal CRS from metadata.json through OSR.
3. Parses SOURCE.las with the standard library and selects one ground
   return per cell by the rules in docs/methods/ground-points.md, then
   compares the selected rows with the CSV, value by value.

Prints "check.py: all checks passed" and exits 0, or names each failure and
exits 1.
"""
import csv
import hashlib
import json
import struct
import sys
from decimal import Decimal
from pathlib import Path

failures = []


def check(ok, message):
    if not ok:
        failures.append(message)


def read_las(path):
    data = Path(path).read_bytes()
    if data[:4] != b"LASF":
        raise SystemExit(f"{path} is not a LAS file")
    minor = data[25]
    offset_to_points = struct.unpack_from("<I", data, 96)[0]
    point_format = data[104] & 0x3F
    record_length = struct.unpack_from("<H", data, 105)[0]
    count = struct.unpack_from("<I", data, 107)[0]
    if minor >= 4 and count == 0:
        count = struct.unpack_from("<Q", data, 247)[0]
    scale = struct.unpack_from("<3d", data, 131)
    offset = struct.unpack_from("<3d", data, 155)
    records = []
    for k in range(count):
        base = offset_to_points + k * record_length
        x, y, z = struct.unpack_from("<3i", data, base)
        if point_format >= 6:
            flags = data[base + 15] & 0x0F
            cls = data[base + 16]
            synthetic = bool(flags & 0x01)
            withheld = bool(flags & 0x04)
        else:
            b = data[base + 15]
            cls = b & 0x1F
            synthetic = bool(b & 0x20)
            withheld = bool(b & 0x80)
        records.append((k, x, y, z, cls, synthetic, withheld))
    return scale, offset, records


def dec(v):
    """The decimal a double prints as (shortest round trip)."""
    return Decimal(repr(v))


def reference_select(scale, offset, records, spacing, footprint):
    sx = Decimal(str(spacing)) / dec(scale[0])
    sy = Decimal(str(spacing)) / dec(scale[1])
    if sx != sx.to_integral_value() or sy != sy.to_integral_value():
        raise SystemExit("spacing is not a whole number of record units")
    sx, sy = int(sx), int(sy)

    def rec_ceil(v, k):
        q = (dec(v) - dec(offset[k])) / dec(scale[k])
        return int(q.to_integral_value(rounding="ROUND_CEILING"))

    box = None
    if footprint:
        box = (rec_ceil(footprint["minX"], 0), rec_ceil(footprint["maxX"], 0), rec_ceil(footprint["minY"], 1), rec_ceil(footprint["maxY"], 1))
    eligible = []
    for k, x, y, z, cls, synthetic, withheld in records:
        if cls != 2 or synthetic or withheld:
            continue
        if box and not (box[0] <= x < box[1] and box[2] <= y < box[3]):
            continue
        eligible.append((k, x, y, z))
    ox = (min(e[1] for e in eligible) // sx) * sx
    oy = (min(e[2] for e in eligible) // sy) * sy
    cells = {}
    for k, x, y, z in eligible:
        i = (x - ox) // sx
        j = (y - oy) // sy
        dx = 2 * (x - ox) - (2 * i + 1) * sx
        dy = 2 * (y - oy) - (2 * j + 1) * sy
        d = dx * dx + dy * dy
        cur = cells.get((j, i))
        if cur is None or d < cur[0] or (d == cur[0] and k < cur[1]):
            cells[(j, i)] = (d, k, x, y, z)
    rows = [cells[key] for key in sorted(cells)]
    return (ox, oy), len(eligible), [(r[1], r[2], r[3], r[4]) for r in rows]


def main():
    las_path = None if sys.argv[1] == "--no-source" else Path(sys.argv[1])
    export_dir = Path(sys.argv[2])
    csv_path = export_dir / "ground-points.csv"
    meta = json.loads((export_dir / "metadata.json").read_text(encoding="utf-8"))
    raw = csv_path.read_bytes()

    # 1. csv and json.
    check(hashlib.sha256(raw).hexdigest() == meta["csv"]["sha256"], "CSV SHA-256 differs from metadata.json")
    with csv_path.open(newline="", encoding="utf-8") as fh:
        rows = list(csv.reader(fh))
    header, body = rows[0], rows[1:]
    check(header == ["x", "y", "z"], f"header is {header}")
    check(meta["coordinates"]["columns"] == ["x", "y", "z"], "metadata columns are not x, y, z")
    check(len(body) == meta["csv"]["rows"] == meta["counts"]["selected"], "row count differs from metadata.json")
    values = [[Decimal(v) for v in r] for r in body]
    decimals = meta["coordinates"]["decimals"]
    for r in body:
        for v, d in zip(r, decimals):
            check(len(v.split(".")[1]) == d if d > 0 else "." not in v, f"{v} does not have {d} decimals")
    check(meta["coordinateReference"]["horizontalUnit"] == "metre", "horizontal unit is not metre")
    frame = meta["coordinates"]["frame"]
    origin = [Decimal(v) for v in meta["coordinates"]["localOrigin"]] if frame == "local" else [Decimal(0)] * 3
    survey_rows = [[v + o for v, o in zip(r, origin)] for r in values]
    for c in meta["coordinates"]["checks"]:
        want = [Decimal(v) for v in c["survey"]]
        if frame == "local":
            got = [Decimal(v) + o for v, o in zip(c["local"], origin)]
            check(got == want, f"control {c['sourceRecord']}: local plus origin {got} is not {want}")
        check(want in survey_rows, f"control {c['sourceRecord']} is not a CSV row")
    controls = [[Decimal(v) for v in c["survey"]] for c in meta["coordinates"]["checks"]]
    if len(controls) == 3:
        (x1, y1, z1), (x2, y2, z2), (x3, y3, z3) = controls
        check((x2 - x1) * (y3 - y1) - (y2 - y1) * (x3 - x1) != 0, "the three controls are collinear")
        check(len({z1, z2, z3}) == 3, "the three controls share an elevation")
    mins = [min(r[k] for r in values) for k in range(3)]
    maxs = [max(r[k] for r in values) for k in range(3)]

    # 2. GDAL.
    from osgeo import gdal, ogr, osr

    gdal.UseExceptions()
    ds = gdal.OpenEx(str(csv_path), gdal.OF_VECTOR, open_options=["X_POSSIBLE_NAMES=x", "Y_POSSIBLE_NAMES=y", "Z_POSSIBLE_NAMES=z", "AUTODETECT_TYPE=YES"])
    layer = ds.GetLayer(0)
    check(layer.GetFeatureCount() == len(body), "GDAL feature count differs")
    minx, maxx, miny, maxy = layer.GetExtent()
    check(abs(minx - float(mins[0])) < 1e-6 and abs(maxx - float(maxs[0])) < 1e-6, "GDAL x extent differs")
    check(abs(miny - float(mins[1])) < 1e-6 and abs(maxy - float(maxs[1])) < 1e-6, "GDAL y extent differs")
    zs = [f.GetGeometryRef().GetZ() for f in layer]
    check(abs(min(zs) - float(mins[2])) < 1e-6 and abs(max(zs) - float(maxs[2])) < 1e-6, "GDAL z range differs")
    srs = osr.SpatialReference()
    code = meta["coordinateReference"]["horizontal"]
    wkt = meta["coordinateReference"].get("horizontalWkt")
    if wkt:
        check(srs.ImportFromWkt(wkt) == 0, "OSR cannot read the horizontal WKT")
    else:
        check(code.startswith("EPSG:") and srs.ImportFromEPSG(int(code[5:])) == 0, f"OSR cannot read {code}")
    check(srs.GetLinearUnitsName() in ("metre", "meter"), f"{code} unit is {srs.GetLinearUnitsName()}")

    # 3. Selection again from the source file.
    if las_path is None:
        finish(len(body))
        return
    scale, offset, records = read_las(las_path)
    sel = meta["selection"]
    (ox, oy), eligible, picked = reference_select(scale, offset, records, sel["spacing"]["value"], sel["footprint"])
    check(eligible == meta["counts"]["eligible"], f"eligible count {eligible} differs from {meta['counts']['eligible']}")
    check([ox, oy] == sel["gridOrigin"]["recordUnits"], "grid origin differs")
    check(len(picked) == len(body), f"reference selects {len(picked)} rows, CSV has {len(body)}")
    for (k, x, y, z), row in zip(picked, survey_rows):
        want = [Decimal(x) * dec(scale[0]) + dec(offset[0]), Decimal(y) * dec(scale[1]) + dec(offset[1]), Decimal(z) * dec(scale[2]) + dec(offset[2])]
        check(want == row, f"record {k}: reference {want} differs from CSV {row}")

    finish(len(body))


def finish(rows):
    if failures:
        for f in failures:
            print("FAIL:", f, file=sys.stderr)
        sys.exit(1)
    print(f"check.py: all checks passed ({rows} rows)")


main()
