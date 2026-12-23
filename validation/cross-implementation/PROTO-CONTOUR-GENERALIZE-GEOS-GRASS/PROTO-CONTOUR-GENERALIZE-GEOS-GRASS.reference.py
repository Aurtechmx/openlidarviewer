#!/usr/bin/env python3
"""Reference side of PROTO-CONTOUR-GENERALIZE-GEOS-GRASS.

    python3 PROTO-CONTOUR-GENERALIZE-GEOS-GRASS.reference.py [input-lines.json [output-directory]]

Reads the raw input lines, never an OpenLiDARViewer output, and writes one JSON
file per scene and tolerance next to itself, or in the output directory. Needs
the GDAL Python bindings built with GEOS, and `grass` on PATH (or GRASSBIN).

On the study input beside this file the script refuses to start unless the
protocol, the input, both scripts and the comparison test are committed.

Per line and tolerance:

  geosDouglas           OGR Geometry.Simplify, which calls GEOSSimplify
  grassDouglas          v.generalize method=douglas
  grassChaiken          v.generalize method=chaiken on the geosDouglas line
  grassChaikenReversed  the same on the line in reverse vertex order
  cornerCut             two passes of the published corner rule on the geosDouglas
                        line, each cut point placed by OGR Geometry.Value
  displacement          largest GEOS distance between cornerCut and the input
                        line, both ways, at 16 equal parts of every segment;
                        `bound` is the limit the protocol derives

Coordinates are offsets from the scene origin with 9 decimals.
"""
import hashlib
import json
import math
import os
import subprocess
import sys

from osgeo import gdal, ogr

ogr.UseExceptions()
PROTOCOL = 'PROTO-CONTOUR-GENERALIZE-GEOS-GRASS'
HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..', '..', '..'))
INPUT = os.path.join(HERE, f'{PROTOCOL}.input-lines.json')
FROZEN = [f'validation/protocols/{PROTOCOL}.protocol.json', f'tests/{PROTOCOL}.test.ts'] + [
    f'validation/cross-implementation/{PROTOCOL}/{PROTOCOL}.{x}' for x in ('input-lines.json', 'make-lines.py', 'reference.py')
]
GRASS = os.environ.get('GRASSBIN', 'grass')
PARTS = 16
PASSES = 2


def frozen_at():
    """The commit that holds the frozen files; stops when any is new or edited."""
    def git(*args):
        return subprocess.run(['git', *args], check=True, capture_output=True, text=True, cwd=ROOT).stdout.strip()

    for path in FROZEN:
        if not git('ls-tree', 'HEAD', '--', path):
            sys.exit(f'{path} is not committed; commit the study files before running the reference.')
    if git('status', '--porcelain', '--', *FROZEN):
        sys.exit('a study file differs from HEAD; commit it before running the reference.')
    return git('log', '-1', '--format=%H', '--', *FROZEN)


def line_string(pts):
    g = ogr.Geometry(ogr.wkbLineString)
    for x, y in pts:
        g.AddPoint_2D(x, y)
    return g


def geos_douglas(pts, tol):
    return [p[:2] for p in line_string(pts).Simplify(tol).GetPoints()]


def grass_generalize(lines, method, threshold):
    """One v.generalize run over a set of lines; the category is the list index + 1."""
    text = ''
    for i, pts in enumerate(lines):
        text += f'L {len(pts)} 1\n' + ''.join(f' {x!r} {y!r}\n' for x, y in pts) + f' 1 {i + 1}\n'
    script = (
        'v.in.ascii -n input=- output=a format=standard --quiet && '
        f'v.generalize input=a output=b type=line method={method} threshold={threshold!r} --quiet && '
        'v.out.ascii input=b output=- format=standard precision=12 --quiet'
    )
    run = subprocess.run([GRASS, '--tmp-project', 'XY', '--exec', 'sh', '-c', script],
                         input=text, capture_output=True, text=True, check=True)
    rows = iter(run.stdout.splitlines())
    out = {}
    for row in rows:
        f = row.split()
        if len(f) == 3 and f[0] == 'L':
            pts = [tuple(map(float, next(rows).split()[:2])) for _ in range(int(f[1]))]
            out[int(next(rows).split()[1]) - 1] = pts
    if sorted(out) != list(range(len(lines))):
        sys.exit(f'GRASS returned {len(out)} of {len(lines)} lines\n{run.stderr}')
    return [out[i] for i in range(len(lines))]


def toward(p, q):
    """The point a quarter of the way from p to q."""
    s = line_string([p, q])
    return s.Value(0.25 * s.Length()).GetPoint_2D()


def corner_cut(pts):
    closed = pts[0] == pts[-1]
    for _ in range(PASSES):
        v = pts[:-1] if closed else pts
        n = len(v)
        out = [] if closed else [v[0]]
        for i in range(n) if closed else range(1, n - 1):
            out += [toward(v[i], v[i - 1]), toward(v[i], v[(i + 1) % n])]
        pts = out + [out[0] if closed else v[-1]]
    return pts


def largest_distance(a, b):
    target, worst = line_string(b), 0
    for p, q in zip(a, a[1:]):
        for k in range(PARTS + 1):
            g = ogr.Geometry(ogr.wkbPoint)
            g.AddPoint_2D(p[0] + (q[0] - p[0]) * k / PARTS, p[1] + (q[1] - p[1]) * k / PARTS)
            worst = max(worst, g.Distance(target))
    return worst


def bound(pts, tol):
    closed = pts[0] == pts[-1]
    v = pts[:-1] if closed else pts
    n, cut = len(v), 0
    for i in range(n) if closed else range(1, n - 1):
        p, c, q = v[i - 1], v[i], v[(i + 1) % n]
        d = math.hypot(p[0] - 2 * c[0] + q[0], p[1] - 2 * c[1] + q[1])
        cut = max(cut, d / 8)
        if not closed and i == 1:
            cut = max(cut, (d + math.dist(p, c)) / 32)
        if not closed and i == n - 2:
            cut = max(cut, (d + math.dist(q, c)) / 32)
    return tol + cut


def main():
    source = sys.argv[1] if len(sys.argv) > 1 else INPUT
    target = sys.argv[2] if len(sys.argv) > 2 else HERE
    commit = frozen_at() if os.path.realpath(source) == os.path.realpath(INPUT) else None
    raw = open(source, 'rb').read()
    data = json.loads(raw)
    version = subprocess.run([GRASS, '--config', 'version'], capture_output=True, text=True, check=True).stdout.strip()
    geos = f'{ogr.GetGEOSVersionMajor()}.{ogr.GetGEOSVersionMinor()}.{ogr.GetGEOSVersionMicro()}'
    for scene in data['scenes']:
        ox, oy = scene['origin']

        def local(pts):
            return [[round(x - ox, 9), round(y - oy, 9)] for x, y in pts]

        lines = [[tuple(p) for p in line['points']] for line in scene['lines']]
        step = data['grassStepCells'] * scene['cellSize']
        for cells in data['tolerancesCells']:
            cases = []
            tol = cells * scene['cellSize']
            kept = [geos_douglas(p, tol) for p in lines]
            grass_kept = grass_generalize(lines, 'douglas', tol)
            smooth = grass_generalize(kept, 'chaiken', step)
            smooth_reversed = grass_generalize([p[::-1] for p in kept], 'chaiken', step)
            for i, line in enumerate(scene['lines']):
                cut = corner_cut(kept[i])
                cases.append({
                    'line': line['id'],
                    'geosDouglas': local(kept[i]), 'grassDouglas': local(grass_kept[i]),
                    'grassChaiken': local(smooth[i]), 'grassChaikenReversed': local(smooth_reversed[i]),
                    'cornerCut': local(cut),
                    'displacement': {
                        'finalToSource': largest_distance(cut, lines[i]),
                        'sourceToFinal': largest_distance(lines[i], cut),
                        'bound': bound(kept[i], tol),
                    },
                })
            head = {'protocolId': PROTOCOL, 'frozenCommit': commit, 'scene': scene['id'], 'toleranceCells': cells,
                    'inputSha256': hashlib.sha256(raw).hexdigest(),
                    'gdal': gdal.__version__, 'geos': geos, 'grass': version, 'grassStep': step}
            body = ',\n'.join(json.dumps(c, separators=(',', ':')) for c in cases)
            name = f'{PROTOCOL}.reference-{scene["id"]}-{str(float(cells)).replace(".", "p")}.json'
            with open(os.path.join(target, name), 'w') as f:
                f.write(json.dumps(head)[:-1] + ',"cases":[\n' + body + '\n]}\n')


main()
