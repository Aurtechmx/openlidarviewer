"""Check measurement exports written by tests/measurementExportGdal.test.ts.

Reads the CSV, GeoJSON and site KML with GDAL (LIBKML) and pyproj and exits 1
if a height carries a mislabelled unit, a degree run is written as metres, or
a polygon loses its altitude mode.
"""
import csv
import json
import math
import re
import sys
import tempfile
from pathlib import Path
from xml.etree import ElementTree as ET

from osgeo import gdal
from pyproj import Geod

gdal.UseExceptions()
folder = Path(sys.argv[1]).resolve()
failures = []

def check(label, ok):
    print(('PASS' if ok else 'FAIL'), label)
    if not ok:
        failures.append(label)

def kml_features(path):
    ds = gdal.OpenEx(str(path), allowed_drivers=['LIBKML'])
    return {f.GetField('Name'): (f.GetField('altitudeMode'), f.GetField('description'))
            for f in ds.GetLayer(0)}

distance = Geod(ellps='WGS84').inv(-110,32,-109.999,32)[2]
print(gdal.VersionInfo('--version'), 'WGS84 geodesic metres:', distance)
for name,z_unit,scale in [('feet','US survey foot',1200/3937),('metres','metre',1)]:
    data = json.loads((folder/(name+'-measurements.geojson')).read_text())
    props = data['features'][0]['properties']
    with (folder/(name+'-measurements.csv')).open() as stream:
        row = next(csv.DictReader(stream))
    check(name+' source vertex elevations', props.get('elevations_source')==[100,200])
    check(name+' declared source height unit',data['vertical_reference']['elevations_source_unit']==z_unit)
    for kind,fields in [('GeoJSON',props),('CSV',row)]:
        # Both output contracts are acceptable. Every published number must match its label.
        values = [(key,fields.get(key),expected) for key,expected in
                  [('vertical_source',100),('vertical_m',100*scale)] if fields.get(key) not in (None,'')]
        print(name,kind,'vertical fields',values)
        check(name+' '+kind+' height units',bool(values) and all(abs(float(v)-expected)<0.0006 for _,v,expected in values))
    mode,desc = kml_features(folder/(name+'.kml'))['Height']
    match = re.search(r'\bhorizontal_m=([0-9.eE+-]+)',desc)
    check(name+' KML horizontal distance withheld or geodesic',match is None or math.isclose(float(match[1]),distance,abs_tol=0.001))

for name,expected in [('egm96','absolute'),('navd88','clampToGround')]:
    path = folder/(name+'.kml')
    data = kml_features(path)
    for key in ['Line','Area','Volume']:
        print(name,key,'reader altitudeMode:',data[key][0])
        # Explicitly recording a clamped mode or relying on the KML default are equivalent.
        check(name+' '+key+' effective altitude mode',(data[key][0] or 'clampToGround')==expected)
    if name=='egm96':
        ns = '{http://www.opengis.net/kml/2.2}'
        tree = ET.parse(path)
        ET.register_namespace('',ns[1:-1])
        for poly in tree.findall('.//'+ns+'Polygon'):
            ring = poly.find('./'+ns+'outerBoundaryIs/'+ns+'LinearRing')
            mode = ring.find(ns+'altitudeMode')
            if mode is not None:
                ring.remove(mode)
                poly.insert(0,mode)
        with tempfile.TemporaryDirectory() as tmp:
            fixed = Path(tmp)/'parent-mode.kml'
            tree.write(fixed,encoding='utf-8',xml_declaration=True)
            moved = kml_features(fixed)
            check('same coordinates, mode on polygon: reader sees absolute',all(moved[k][0]=='absolute' for k in ['Area','Volume']))
print('Failed assertions:',len(failures))
sys.exit(1 if failures else 0)
