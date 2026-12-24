#!/usr/bin/env python3
"""Write cases.json: polygon pairs with their relation, worked out in exact fractions.

The method is not the one of src/geo/polygonRelation.ts. The plane is cut into
vertical strips at every vertex and every crossing of two edges. Inside a strip
no edges cross, so on the strip's middle line each polygon is a set of
intervals. The polygons overlap when, in some strip, two intervals share a
length. When none do, they touch if any two edges share a point.

Coordinates are doubles, taken as the fractions they hold. A second check uses
GEOS through the GDAL bindings, on the pairs with whole-number coordinates,
where GEOS makes no rounding error that could change its answer; it must agree.

Run: python3 -I make_cases.py > cases.json
"""
import json
import random
import sys
from fractions import Fraction as F


def edges(poly):
    return [(tuple(map(F, r[i])), tuple(map(F, r[(i + 1) % len(r)]))) for r in poly for i in range(len(r))]


def cross(o, a, b):
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def meets(e, f):
    """Whether two closed segments share a point."""
    (a, b), (c, d) = e, f
    for k in (0, 1):
        if max(a[k], b[k]) < min(c[k], d[k]) or max(c[k], d[k]) < min(a[k], b[k]):
            return False
    return cross(a, b, c) * cross(a, b, d) <= 0 and cross(c, d, a) * cross(c, d, b) <= 0


def crossing_x(e, f):
    (a, b), (c, d) = e, f
    den = (b[0] - a[0]) * (d[1] - c[1]) - (b[1] - a[1]) * (d[0] - c[0])
    if den == 0:
        return None
    t = ((c[0] - a[0]) * (d[1] - c[1]) - (c[1] - a[1]) * (d[0] - c[0])) / den
    return a[0] + t * (b[0] - a[0])


def intervals(es, x):
    ys = []
    for a, b in es:
        if (a[0] < x) != (b[0] < x):
            ys.append(a[1] + (x - a[0]) * (b[1] - a[1]) / (b[0] - a[0]))
    ys.sort()
    return list(zip(ys[::2], ys[1::2]))


def relation(a, b):
    ea, eb = edges(a), edges(b)
    pairs = [(e, f) for e in ea for f in eb if meets(e, f)]
    xs = {p[0] for e in ea + eb for p in e}
    xs |= {x for e, f in pairs if (x := crossing_x(e, f)) is not None}
    xs = sorted(xs)
    for lo, hi in zip(xs, xs[1:]):
        mid = (lo + hi) / 2
        for p0, p1 in intervals(ea, mid):
            for q0, q1 in intervals(eb, mid):
                if min(p1, q1) > max(p0, q0):
                    return 'overlap'
    return 'touch' if pairs else 'apart'


def simple(ring):
    n = len(ring)
    es = edges([ring])
    if len(set(map(tuple, ring))) < n:
        return False
    for i in range(n):
        if cross(es[i][0], es[i][1], es[(i + 1) % n][1]) == 0:
            return False
        for j in range(i + 2, n):
            if (j + 1) % n != i and meets(es[i], es[j]):
                return False
    return True


def grid_ring(rng, size, n):
    while True:
        ring = [[rng.randint(0, size), rng.randint(0, size)] for _ in range(n)]
        if simple(ring):
            return ring


def main():
    rng = random.Random(20261224)
    sq = lambda x0, y0, x1, y1: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]
    u = [[0, 0], [10, 0], [10, 10], [7, 10], [7, 3], [3, 3], [3, 10], [0, 10]]
    named = [
        ('crossing with no vertex inside the other', [sq(0, 4, 10, 6)], [sq(4, 0, 6, 10)]),
        ('one inside the other', [sq(0, 0, 10, 10)], [sq(4, 4, 6, 6)]),
        ('one round the other', [sq(4, 4, 6, 6)], [sq(0, 0, 10, 10)]),
        ('the same outline', [sq(0, 0, 10, 10)], [sq(0, 0, 10, 10)]),
        ('the same outline the other way round', [sq(0, 0, 10, 10)], [sq(0, 0, 10, 10)[::-1]]),
        ('a whole shared edge', [sq(0, 0, 10, 10)], [sq(10, 0, 20, 10)]),
        ('part of a shared edge', [sq(0, 0, 10, 10)], [sq(10, 4, 20, 6)]),
        ('a shared edge from inside', [sq(0, 0, 10, 10)], [sq(5, 4, 10, 6)]),
        ('one shared corner', [sq(0, 0, 10, 10)], [sq(10, 10, 20, 20)]),
        ('a corner on an edge', [sq(0, 0, 10, 10)], [[[10, 5], [15, 0], [15, 10]]]),
        ('apart with meeting boxes', [u], [sq(4, 4, 6, 12)]),
        ('in the notch, touching its floor', [u], [sq(4, 3, 6, 12)]),
        ('filling the notch', [u], [sq(3, 3, 7, 10)]),
        ('notch and a little more', [u], [sq(3, 2, 7, 10)]),
        ('inside a hole', [sq(4, 4, 6, 6)], [sq(0, 0, 10, 10), sq(3, 3, 7, 7)]),
        ('filling a hole', [sq(3, 3, 7, 7)], [sq(0, 0, 10, 10), sq(3, 3, 7, 7)]),
        ('touching a hole from inside it', [sq(3, 4, 6, 6)], [sq(0, 0, 10, 10), sq(3, 3, 7, 7)]),
        ('over the edge of a hole', [sq(2, 4, 6, 6)], [sq(0, 0, 10, 10), sq(3, 3, 7, 7)]),
        ('round a hole', [sq(2, 2, 8, 8)], [sq(0, 0, 10, 10), sq(3, 3, 7, 7)]),
        ('corner to corner through both', [[[0, 0], [10, 10], [0, 10]]], [[[0, 0], [10, 0], [10, 10]]]),
        ('through a corner of the other', [[[0, 0], [10, 0], [5, 5]]], [[[5, -5], [8, 2], [5, 5], [2, 2]]]),
        ('degrees that share a corner', [sq(-105.1, 39.7, -104.9, 39.8)], [sq(-104.9, 39.8, -104.8, 39.9)]),
        ('degrees one last digit apart', [sq(-105.1, 39.7, -104.9, 39.8)], [sq(-104.89999999999999, 39.7, -104.8, 39.8)]),
        ('degrees one last digit over', [sq(-105.1, 39.7, -104.9, 39.8)], [sq(-104.90000000000001, 39.7, -104.8, 39.8)]),
    ]
    cases = [{'name': n, 'a': a, 'b': b} for n, a, b in named]
    for i in range(240):
        a, b = [grid_ring(rng, 6, rng.randint(3, 7))], [grid_ring(rng, 6, rng.randint(3, 7))]
        cases.append({'name': f'whole numbers {i}', 'a': a, 'b': b})
    # Placed so that few would meet by chance: the second is moved beside the first.
    for i in range(160):
        a, b = grid_ring(rng, 4, rng.randint(3, 6)), grid_ring(rng, 4, rng.randint(3, 6))
        dx = max(x for x, _ in a) - min(x for x, _ in b)
        cases.append({'name': f'side by side {i}', 'a': [a], 'b': [[[x + dx, y] for x, y in b]]})
    # Degrees with rounding: the third point of a line is the nearest double, on it or just off it.
    for i in range(120):
        p, q = ([rng.uniform(-105.2, -104.8), rng.uniform(39.6, 39.9)] for _ in range(2))
        t = rng.random()
        m = [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]
        n = [q[1] - p[1], p[0] - q[0]]
        a = [[p, q, [p[0] + n[0], p[1] + n[1]]]]
        b = [[m, [q[0] - n[0], q[1] - n[1]], [p[0] - n[0], p[1] - n[1]]]]
        cases.append({'name': f'nearly on a line {i}', 'a': a, 'b': b})
    for c in cases:
        c['relation'] = relation(c['a'], c['b'])

    checked = 0
    try:
        from osgeo import ogr
        ogr.UseExceptions()
        wkt = lambda poly: 'POLYGON (' + ','.join('(' + ','.join(f'{x} {y}' for x, y in r + r[:1]) + ')' for r in poly) + ')'
        for c in cases:
            if not all(isinstance(v, int) for p in (c['a'], c['b']) for r in p for xy in r for v in xy):
                continue
            g, h = ogr.CreateGeometryFromWkt(wkt(c['a'])), ogr.CreateGeometryFromWkt(wkt(c['b']))
            geos = 'apart' if g.Disjoint(h) else 'touch' if g.Touches(h) else 'overlap'
            assert geos == c['relation'], (c, geos)
            checked += 1
    except ImportError:
        pass
    kinds = {k: sum(c['relation'] == k for c in cases) for k in ('overlap', 'touch', 'apart')}
    print(f'{len(cases)} pairs, {kinds}, {checked} checked with GEOS', file=sys.stderr)
    print('[')
    print(',\n'.join(json.dumps(c, separators=(',', ':')) for c in cases))
    print(']')


main()
