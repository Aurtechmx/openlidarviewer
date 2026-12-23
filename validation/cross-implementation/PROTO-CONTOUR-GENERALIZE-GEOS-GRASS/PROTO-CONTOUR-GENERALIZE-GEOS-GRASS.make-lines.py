#!/usr/bin/env python3
"""Writes the input lines of PROTO-CONTOUR-GENERALIZE-GEOS-GRASS.

    python3 PROTO-CONTOUR-GENERALIZE-GEOS-GRASS.make-lines.py > PROTO-CONTOUR-GENERALIZE-GEOS-GRASS.input-lines.json

Needs the GDAL Python bindings. Run it from the repository root or anywhere else;
the terrain grid is found relative to this file.

Three scenes, each with one cell size, one frame origin and all three non-zero
tolerances the application offers (0.25, 0.5 and 1 cell):

  smooth-local    closed and open curves with a known formula, 1 m cell
  smooth-fine     the same kinds of curve, 0.25 m cell, UTM-sized coordinates
  stream-terrain  gdal_contour lines at 0.5 m on the committed 40 x 40 m StREAM
                  Lab DTM grid (EPSG:6346), 1 m cell

Coordinates carry 6 decimals. A closed line repeats its first vertex at the end.

Two properties are checked here, on the input alone, and the script stops when
one fails. No simplification decision may lie within MARGIN of the tolerance or
of a tie, so rounding cannot change which vertices are kept. Every kept corner
must be long enough for the GRASS sampling step the reference uses.
"""
import json
import math
import os
import sys

from osgeo import gdal, ogr

gdal.UseExceptions()
HERE = os.path.dirname(os.path.abspath(__file__))
DTM = os.path.join(HERE, '../../terrain-field/references/sl-field__published-dtm.asc')
TOLERANCES_CELLS = [0.25, 0.5, 1.0]
GRASS_STEP_CELLS = 0.06
MARGIN = 1e-5
MIN_LENGTH_CELLS = 12


def curve(f, count, closed):
    """Samples f(u), u in [0, 1], at an uneven spacing so no two chords repeat."""
    last = count if closed else count - 1
    pts = [f(i / last + 0.15 * math.sin(2 * math.pi * i / last) / (2 * math.pi)) for i in range(count)]
    pts = [(round(x, 6), round(y, 6)) for x, y in pts]
    return pts + [pts[0]] if closed else pts


def ring(cx, cy, r, a, b, phase):
    def f(u):
        t = 2 * math.pi * u + phase
        k = r + a * math.cos(2 * t + 0.3) + b * math.sin(3 * t + 1.1)
        return cx + k * math.cos(t), cy + k * math.sin(t)
    return f


def wave(x0, y0, length, amp, cycles):
    def f(u):
        s = 2 * math.pi * cycles * u
        return x0 + length * u, y0 + amp * (1 + 0.6 * u) * math.sin(s + 0.4) + 0.3 * amp * math.sin(2.3 * s)
    return f


def spiral(cx, cy, r0, r1, turns):
    def f(u):
        t = 2 * math.pi * turns * u + 0.7
        k = r0 + (r1 - r0) * u
        return cx + k * math.cos(t), cy + 0.8 * k * math.sin(t)
    return f


def length(pts):
    return sum(math.dist(p, q) for p, q in zip(pts, pts[1:]))


def terrain_lines():
    src = gdal.Open(DTM)
    mem = ogr.GetDriverByName('MEM').CreateDataSource('c')
    layer = mem.CreateLayer('c', None, ogr.wkbLineString)
    layer.CreateField(ogr.FieldDefn('elev', ogr.OFTReal))
    gdal.ContourGenerate(src.GetRasterBand(1), 0.5, 0, [], 1, -9999, layer, -1, 0)
    out = []
    for feat in layer:
        pts = []
        for p in feat.GetGeometryRef().GetPoints():
            q = (round(p[0], 6), round(p[1], 6))
            if not pts or q != pts[-1]:
                pts.append(q)
        if length(pts) >= MIN_LENGTH_CELLS:
            out.append((feat.GetField('elev'), pts))
    out.sort(key=lambda e: (e[0], e[1][0]))
    return [{'id': f'terrain-{i:02d}', 'elevation': z, 'points': p} for i, (z, p) in enumerate(out)]


def seg_dist(p, a, b):
    dx, dy = b[0] - a[0], b[1] - a[1]
    l2 = dx * dx + dy * dy
    t = 0 if l2 == 0 else max(0, min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
    return math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)


def check(scene, line, eps):
    """Smallest decision margin, and smallest corner size, at one tolerance."""
    o = scene['origin']
    pts = [(x - o[0], y - o[1]) for x, y in line['points']]
    kept, margin, stack = {0, len(pts) - 1}, math.inf, [(0, len(pts) - 1)]
    while stack:
        lo, hi = stack.pop()
        d = sorted(((seg_dist(pts[i], pts[lo], pts[hi]), i) for i in range(lo + 1, hi)), reverse=True)
        if not d:
            continue
        margin = min(margin, abs(d[0][0] - eps))
        if d[0][0] > eps:
            if len(d) > 1:
                margin = min(margin, d[0][0] - d[1][0])
            kept.add(d[0][1])
            stack += [(lo, d[0][1]), (d[0][1], hi)]
    v = [pts[i] for i in sorted(kept)]
    closed = v[0] == v[-1]
    n = len(v) - 1 if closed else len(v)
    corner = math.inf
    for i in range(n) if closed else range(1, n - 1):
        p, c, q = v[(i - 1) % n], v[i], v[(i + 1) % n]
        a = [(p[k] + c[k]) / 2 for k in (0, 1)]
        b = [(q[k] + c[k]) / 2 for k in (0, 1)]
        half = [a[k] / 4 + c[k] / 2 + b[k] / 4 for k in (0, 1)]
        corner = min(corner, math.dist(a, half), math.dist(b, half), math.dist(a, b))
    return margin, corner, n


def main():
    scenes = [
        {'id': 'smooth-local', 'cellSize': 1.0, 'origin': [0.0, 0.0], 'lines': [
            {'id': 'ring', 'elevation': 10.0, 'points': curve(ring(60, 60, 28, 4, 2.5, 0.35), 260, True)},
            {'id': 'wave', 'elevation': 11.0, 'points': curve(wave(110, 40, 120, 9, 2.6), 230, False)},
            {'id': 'spiral', 'elevation': 12.0, 'points': curve(spiral(170, 120, 10, 34, 1.4), 280, False)},
        ]},
        {'id': 'smooth-fine', 'cellSize': 0.25, 'origin': [431250.5, 5412875.25], 'lines': [
            {'id': 'ring', 'elevation': 20.0,
             'points': curve(ring(431270.25, 5412895.5, 7, 1.1, 0.6, 1.2), 250, True)},
            {'id': 'wave', 'elevation': 21.0,
             'points': curve(wave(431285.0, 5412890.0, 25, 2.2, 2.2), 190, False)},
        ]},
        {'id': 'stream-terrain', 'cellSize': 1.0, 'origin': [549260.0, 4118410.0], 'lines': terrain_lines()},
    ]
    margin = corner = math.inf
    for s in scenes:
        for line in s['lines']:
            for tol in TOLERANCES_CELLS:
                m, c, n = check(s, line, tol * s['cellSize'])
                margin = min(margin, m)
                corner = min(corner, c / s['cellSize'])
                print(s['id'], line['id'], len(line['points']), tol, 'kept', n, f'margin {m:.2e} corner {c:.3f}', file=sys.stderr)
                if n < 3:
                    sys.exit(f"{s['id']} {line['id']} keeps {n} vertices at {tol} cell: no corner to compare")
    if margin <= MARGIN:
        sys.exit(f'a simplification decision lies within {margin} m of a tie')
    if corner <= 2 * GRASS_STEP_CELLS:
        sys.exit(f'a corner of {corner} cell is too small for the GRASS step')
    head = {'schemaVersion': 1, 'unit': 'metre', 'tolerancesCells': TOLERANCES_CELLS,
            'grassStepCells': GRASS_STEP_CELLS}
    body = ',\n'.join(
        '{' + f'"id":{json.dumps(s["id"])},"cellSize":{s["cellSize"]},"origin":{json.dumps(s["origin"])},"lines":[\n'
        + ',\n'.join(json.dumps(line, separators=(',', ':')) for line in s['lines']) + ']}' for s in scenes)
    print(json.dumps(head)[:-1] + ',"scenes":[\n' + body + '\n]}')


main()
