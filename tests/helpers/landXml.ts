/** LandXML texts for the survey point tests. */
export const LANDXML_12 = 'http://www.landxml.org/schema/LandXML-1.2'; // NOSONAR S5332: the name of a namespace, never opened

/** The two points of the method document. */
export const TWO_POINTS = '<CgPoint name="P17">3210000.25 512345.75 82.125</CgPoint>\n  <CgPoint name="CTRL1">3210001.50 512350.00 82.500</CgPoint>';

export const METRE_UNITS = '<Units><Metric areaUnit="squareMeter" linearUnit="meter" elevationUnit="meter"/></Units>';

/** A LandXML 1.2 file with `points` in one group and `head` before it. */
export function landXml(points: string, head = METRE_UNITS, tail = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<LandXML xmlns="${LANDXML_12}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="${LANDXML_12} ${LANDXML_12}/LandXML-1.2.xsd" version="1.2" date="2026-01-05" time="10:00:00">
${head}
<CgPoints>
  ${points}
</CgPoints>
${tail}
</LandXML>
`;
}

export const xmlBytes = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);
