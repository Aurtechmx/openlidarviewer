/**
 * Dataset-level GDAL_METADATA items: written without a `sample` attribute,
 * before the band items. Item text is escaped twice, as GDAL writes it, since
 * GDAL unescapes it twice on read (checked with gdalinfo, GDAL 3.13.3).
 */
import { describe, it, expect } from 'vitest';
import { gdalMetadataXml } from '../src/terrain/export/demGeoTiff';

describe('gdalMetadataXml dataset items', () => {
  it('writes dataset items without a sample attribute, escaped as GDAL escapes them, before the band items', () => {
    const xml = gdalMetadataXml(
      [{ values: [1], description: 'height', unit: 'metre' }],
      [{ name: 'CRS_ORIGIN', value: 'A & B <x> "q"' }],
    )!;
    expect(xml).toBe(
      '<GDALMetadata>\n'
      + '  <Item name="CRS_ORIGIN">A &amp;amp; B &amp;lt;x&amp;gt; &amp;quot;q&amp;quot;</Item>\n'
      + '  <Item name="DESCRIPTION" sample="0" role="description">height</Item>\n'
      + '  <Item name="UNITTYPE" sample="0" role="unittype">metre</Item>\n'
      + '</GDALMetadata>\n',
    );
  });

  it('writes the dataset items alone when no band names one', () => {
    expect(gdalMetadataXml([{ values: [1] }], [{ name: 'SOURCE_SHA256', value: 'not available for streamed sources' }]))
      .toBe('<GDALMetadata>\n  <Item name="SOURCE_SHA256">not available for streamed sources</Item>\n</GDALMetadata>\n');
  });

  it('writes nothing with no band text and no dataset items', () => {
    expect(gdalMetadataXml([{ values: [1] }])).toBeNull();
    expect(gdalMetadataXml([{ values: [1] }], [])).toBeNull();
  });
});
