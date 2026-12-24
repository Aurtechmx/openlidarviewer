"""Write the picture-tile GeoTIFFs in tests/fixtures/image-tiles with GDAL.

Two images of flat coloured cells, 64 pixels a side: JPEG (YCbCr) tiles of 1024
pixels, and WebP tiles of 256 pixels with an alpha band. cells.json holds the
colour GDAL reads back in the middle of each cell, row by row from the north.

    python3 scripts/make-image-tile-fixtures.py

Needs GDAL with its Python bindings and the JPEG and WebP codecs.
"""
import json
import pathlib

import numpy as np
from osgeo import gdal, osr

gdal.UseExceptions()
OUT = pathlib.Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "image-tiles"
WIDTH, HEIGHT, CELL = 1024, 512, 64
# Pixel corner to map: 2 cm pixels, north up, EPSG:32613.
TRANSFORM = [499980, 0.02, 0, 4000045, 0, -0.02]
FILES = {
    "jpeg-ycbcr-1024.tif": ["TILED=YES", "BLOCKXSIZE=1024", "BLOCKYSIZE=512", "COMPRESS=JPEG", "PHOTOMETRIC=YCBCR", "JPEG_QUALITY=90"],
    "webp-rgba-256.tif": ["TILED=YES", "BLOCKXSIZE=256", "BLOCKYSIZE=256", "COMPRESS=WEBP", "WEBP_LEVEL=90", "PHOTOMETRIC=RGB", "ALPHA=NON-PREMULTIPLIED"],
}


def picture(bands):
    rows, cols = HEIGHT // CELL, WIDTH // CELL
    colours = np.random.default_rng(7).integers(30, 226, (3, rows, cols))
    alpha = np.where((np.arange(rows)[:, None] + np.arange(cols)) % 5 == 0, 0, 255)[None]
    cells = np.concatenate([colours, alpha])[:bands]
    return cells.repeat(CELL, 1).repeat(CELL, 2).astype(np.uint8)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    srs = osr.SpatialReference()
    srs.ImportFromEPSG(32613)
    cells = {}
    for name, options in FILES.items():
        bands = 4 if "rgba" in name else 3
        ds = gdal.GetDriverByName("GTiff").Create(str(OUT / name), WIDTH, HEIGHT, bands, gdal.GDT_Byte, options)
        ds.SetProjection(srs.ExportToWkt())
        ds.SetGeoTransform(TRANSFORM)
        ds.WriteRaster(0, 0, WIDTH, HEIGHT, picture(bands).tobytes())
        ds = None
        read = gdal.Open(str(OUT / name)).ReadAsArray()
        middle = slice(CELL // 2, None, CELL)
        cells[name] = read[:, middle, middle].transpose(1, 2, 0).reshape(-1, bands).tolist()
    (OUT / "cells.json").write_text(json.dumps({"width": WIDTH, "height": HEIGHT, "cell": CELL, "transform": TRANSFORM, "files": cells}) + "\n")


if __name__ == "__main__":
    main()
