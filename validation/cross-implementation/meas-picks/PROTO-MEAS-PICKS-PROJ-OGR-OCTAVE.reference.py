#!/usr/bin/env python3
"""Reference figures of PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE.

    python3 PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE.reference.py [inDir outDir]

Run it with the Python of the GDAL environment; pdal and octave-cli are read from
PATH. It reads the study fixture beside this file unless another directory is
given. On the study fixture it refuses to start unless the protocol, the
fixture, this script and the comparison test are committed.

Chain, from the source coordinates in the fixture:
  1. PROJ (axisswap, unitconvert) puts each vertex in metres, Z up.
  2. SpatiaLite ST_3dDistance gives the distance, ST_Z the two heights.
  3. OGR GetEnvelope3D gives the box sides; OGR GetArea of the envelope's
     footprint times the vertical side gives the volume.
  4. Octave subspace gives the angle between the two arms, folded past 90
     degrees when the arms point apart.
"""
import csv
import hashlib
import json
import os
import subprocess
import sys
import tempfile

from osgeo import gdal, ogr, osr

gdal.UseExceptions()

ID = "PROTO-MEAS-PICKS-PROJ-OGR-OCTAVE"
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, "..", "..", ".."))
VERSIONS = {"GDAL": "3.13.3", "PROJ": "9.9.0", "SpatiaLite": "5.1.0", "Octave": "11.3.0", "PDAL": "2.10.2"}
PROJ_UNIT = {"metre": "m", "us-survey-foot": "us-ft", "foot": "ft"}
METRES = {"metre": 1.0, "us-survey-foot": 1200 / 3937, "foot": 0.3048}
SAMPLE_SHA256 = "f3be904b142674061cfcb196ba209da545014cf39b4fe2f64ef8c0f0b118a1a8"

ANGLE = """
f = fopen(argv(){end-1}); c = textscan(f, repmat('%s', 1, 10), 'Delimiter', ','); fclose(f);
o = fopen(argv(){end}, 'w');
for i = 1:numel(c{1})
  p = zeros(3, 3);
  for k = 1:9, p(k) = str2double(c{k + 1}{i}); end
  u = p(:, 1) - p(:, 2); v = p(:, 3) - p(:, 2);
  if columns(orth(u)) == 0 || columns(orth(v)) == 0
    fprintf(o, '%s,undefined\\n', c{1}{i});
  else
    a = subspace(u, v);
    if dot(u, v) < 0, a = pi - a; end
    fprintf(o, '%s,%.17g\\n', c{1}{i}, a * 180 / pi);
  end
end
fclose(o);
"""


def run(*args):
    return subprocess.run(args, check=True, capture_output=True, text=True, cwd=ROOT).stdout


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def frozen_at():
    """The commit that holds the frozen files; stops when any is new or edited."""
    frozen = [f"validation/protocols/{ID}.protocol.json", f"tests/{ID}.test.ts"] + [
        f"validation/cross-implementation/meas-picks/{ID}.{x}" for x in ("cases.csv", "frames.json", "fixture.mjs", "reference.py")
    ]
    for path in frozen:
        if not run("git", "ls-tree", "HEAD", "--", path).strip():
            sys.exit(f"{path} is not committed; commit the study files before running the reference.")
    if run("git", "status", "--porcelain", "--", *frozen).strip():
        sys.exit("the protocol, fixture, reference script or comparison test differs from HEAD; commit it before running the reference.")
    return run("git", "log", "-1", "--format=%H", "--", *frozen).strip()


def sql(statement):
    ds = ogr.GetDriverByName("MEM").CreateDataSource("m")
    ds.CreateLayer("t")
    layer = ds.ExecuteSQL(statement, dialect="SQLITE")
    feature = layer.GetNextFeature()
    out = [feature.GetField(i) for i in range(feature.GetFieldCount())]
    ds.ReleaseResultSet(layer)
    if any(v is None for v in out):
        raise SystemExit(f"no value from: {statement}")
    return out


def tool_versions():
    """Child processes first: on macOS a fork after SpatiaLite is loaded crashes."""
    outside = {
        "Octave": run("octave-cli", "--version").split("version ")[1].split()[0],
        "PDAL": run("pdal", "--version").split("pdal ")[1].split()[0],
    }
    return lambda: {
        "GDAL": gdal.VersionInfo("RELEASE_NAME"),
        "PROJ": f"{osr.GetPROJVersionMajor()}.{osr.GetPROJVersionMinor()}.{osr.GetPROJVersionMicro()}",
        "SpatiaLite": sql("SELECT spatialite_version()")[0],
        **outside,
    }


def pipeline(frame):
    """PROJ operation from the frame's stored axes and units to metres, Z up."""
    axes = "1,-3,2" if frame["up"] == "y" else "1,2,3"
    h, v = PROJ_UNIT[frame["horizontalUnit"]], PROJ_UNIT[frame["verticalUnit"]]
    return (f"+proj=pipeline +step +proj=axisswap +order={axes} "
            f"+step +proj=unitconvert +xy_in={h} +xy_out=m +z_in={v} +z_out=m")


def check_units(frame):
    """The units named for a frame are the ones its WKT declares, as GDAL reads it."""
    if not frame.get("wkt"):
        return
    srs = osr.SpatialReference()
    srs.ImportFromWkt(frame["wkt"])
    read = (srs.GetLinearUnits(), srs.GetTargetLinearUnits("VERT_CS"))
    for got, unit in zip(read, (frame["horizontalUnit"], frame["verticalUnit"])):
        if abs(got - METRES[unit]) > 1e-12:
            raise SystemExit(f"{frame['id']}: the WKT states {got} m, not a {unit}.")


def check_records(frame, rows, tmp):
    """The fixture's coordinates are the file's records, as PDAL decodes them."""
    source = os.path.join(ROOT, frame["sourceFile"])
    if sha256(source) != SAMPLE_SHA256:
        raise SystemExit(f"{frame['sourceFile']} is not the file the protocol names.")
    text = os.path.join(tmp, "records.csv")
    run("pdal", "translate", "-i", source, "-o", text, "-w", "writers.text", "--writers.text.format=csv",
        "--writers.text.order=X:4,Y:4,Z:4", "--writers.text.keep_unspecified=false", "--writers.text.write_header=false")
    with open(text) as f:
        records = [line.strip().split(",") for line in f if line.strip()]
    for r in rows:
        for n, a in (("recordA", "a"), ("recordB", "b"), ("recordC", "c")):
            if r[n] and records[int(r[n])] != [r[a + k] for k in "xyz"]:
                raise SystemExit(f"{r['caseId']}: record {r[n]} is {records[int(r[n])]} in the file.")


def figures_of(row, pts):
    """Distance, height and box figures of one case, from its vertices in metres."""
    text = [",".join("%.17g" % v for v in p) for p in pts]
    if row["kind"] == "distance":
        return [("length_m", sql(f"SELECT ST_3dDistance(MakePointZ({text[0]}), MakePointZ({text[1]}))")[0])]
    if row["kind"] == "height":
        a, b = sql(f"SELECT ST_Z(MakePointZ({text[0]})), ST_Z(MakePointZ({text[1]}))")
        return [("vertical_m", b - a)]
    if row["kind"] != "box":
        raise SystemExit(f"unknown kind {row['kind']}")
    g = ogr.Geometry(ogr.wkbMultiPoint25D)
    for p in pts:
        q = ogr.Geometry(ogr.wkbPoint25D)
        q.AddPoint(*p)
        g.AddGeometry(q)
    x0, x1, y0, y1, z0, z1 = g.GetEnvelope3D()
    ring = ogr.Geometry(ogr.wkbLinearRing)
    for x, y in ((x0, y0), (x1, y0), (x1, y1), (x0, y1), (x0, y0)):
        ring.AddPoint_2D(x, y)
    base = ogr.Geometry(ogr.wkbPolygon)
    base.AddGeometry(ring)
    return [("width_m", x1 - x0), ("depth_m", y1 - y0), ("height_m", z1 - z0), ("volume_m3", base.GetArea() * (z1 - z0))]


def angles_of(arms, tmp):
    """Angle in degrees, or the word undefined, for each {caseId: three vertices}."""
    given, out, script = (os.path.join(tmp, n) for n in ("arms.csv", "angles.csv", "angles.m"))
    with open(given, "w") as f:
        for case, pts in arms.items():
            f.write(",".join([case, *("%.17g" % v for p in pts for v in p)]) + "\n")
    with open(script, "w") as f:
        f.write(ANGLE)
    run("octave-cli", "--quiet", "--norc", script, given, out)
    with open(out) as f:
        return dict(line.strip().split(",") for line in f)


def main():
    src, out = sys.argv[1:3] if len(sys.argv) > 1 else (HERE, HERE)
    study = os.path.realpath(src) == os.path.realpath(HERE)
    commit = frozen_at() if study else None
    read_versions = tool_versions()
    cases, frames = os.path.join(src, f"{ID}.cases.csv"), os.path.join(src, f"{ID}.frames.json")
    with open(cases, newline="") as f:
        rows = list(csv.DictReader(f))
    with open(frames) as f:
        by_id = {x["id"]: x for x in json.load(f)["frames"]}

    metres = {}
    with tempfile.TemporaryDirectory() as tmp:
        for name, frame in by_id.items():
            mine = [r for r in rows if r["frame"] == name]
            check_units(frame)
            if frame.get("sourceFile"):
                check_records(frame, mine, tmp)
            options = osr.CoordinateTransformationOptions()
            options.SetOperation(pipeline(frame))
            t = osr.CreateCoordinateTransformation(None, None, options)
            for r in mine:
                metres[r["caseId"]] = [t.TransformPoint(*(float(r[a + k]) for k in "xyz"))[:3] for a in "abc" if r[a + "x"]]
        angles = angles_of({r["caseId"]: metres[r["caseId"]] for r in rows if r["kind"] == "angle"}, tmp)

    versions = read_versions()
    if versions != VERSIONS:
        sys.exit(f"the protocol names {VERSIONS}; this machine has {versions}.")
    lines = []
    for r in rows:
        case = r["caseId"]
        got = [("angle_deg", angles[case])] if r["kind"] == "angle" else figures_of(r, metres[case])
        lines += [f"{case},{figure},{value if isinstance(value, str) else '%.17g' % value}" for figure, value in got]

    with open(os.path.join(out, f"{ID}.reference.csv"), "w") as f:
        f.write("\n".join(["caseId,figure,value", *lines]) + "\n")
    record = {
        "protocolId": ID,
        "frozenCommit": commit,
        "versions": versions,
        "pipelines": {k: pipeline(v) for k, v in by_id.items()},
        "inputs": {os.path.basename(p): sha256(p) for p in (cases, frames, os.path.abspath(__file__))},
    }
    with open(os.path.join(out, f"{ID}.environment.json"), "w") as f:
        json.dump(record, f, indent=2)
        f.write("\n")
    print(f"{len(lines)} figures written for {len(rows)} cases.")


main()
