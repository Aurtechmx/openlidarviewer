/**
 * sourceCredit.test.ts: a public dataset's credit belongs to the layer it was
 * opened as and leaves the app with every file made from it. A scan with no
 * known source gets none, whatever it is called.
 */
import { describe, it, expect, vi } from 'vitest';
import { acquisitionPeriod, bindSource, compactCredit, canonicalSource, canonicalSourceIsPartial, creditLine, creditLines, creditText, creditsOfLayers, inheritSource, parseSourceCredit, shortCredit, sourceAddressOf, sourceCreditsOf, type SourceCredit } from '../src/model/sourceCredit';
import { CURATED_LOCATIONS, bindRemoteSource, creditForUrl, curatedCreditFor, curatedCreditText, noteAcquisition } from '../src/io/catalog/curatedLocations';
import { applyImportedCredits, forgetImportedCredits, parseSessionCredits, rememberSessionCredits, restoreSessionCredits, sessionCreditsOf } from '../src/io/sessionCredits';
import { parseSession, serializeSession } from '../src/io/session';
import { recordAnalysisCredits, recordAnalysisInputs } from '../src/io/streamedClouds';
import { resolveExportDigests } from '../src/export/exportDigests';
import { terrainExportDigests } from '../src/export/terrainExportDigests';
import { PointCloud } from '../src/model/PointCloud';
import { clipCloud } from '../src/render/clip/clipCloud';
import { voxelDownsample } from '../src/process/voxelDownsample';
import { toPly, toXyz } from '../src/io/exporters';
import { creditRasterPng, wrapCredit, RASTER_KIND_TEXT } from '../src/export/creditedRaster';
import { encodePngTextChunks, readPngTextChunks } from '../src/export/pngTextChunks';
import { buildFootprintKml } from '../src/export/kmlExport';
import { lightProvenance, lightProvenanceLine } from '../src/export/lightProvenance';
import { PDFPage } from 'pdf-lib';
import { buildProfilePdf } from '../src/render/measure/profilePdf';
import { buildContourSheetPdf } from '../src/render/measure/mapSheetStyled';
import { MAP_STATES, mapInput } from './helpers/mapSheetStates';
import { buildFigureProvenance } from '../src/export/figureProvenance';

const SWISS = CURATED_LOCATIONS.find((l) => l.id === 'flai-ch-swisssurface3d-2022')!;
const SLOVENIA = CURATED_LOCATIONS.find((l) => l.id === 'flai-si-clss-2023')!;
const US = 'https://usgslidareuwest.blob.core.windows.net/usgs-3dep-copc/CO_DenverDNC_2013_000857.copc.laz';
const AGENCY: SourceCredit = { requiredCredit: '© Agency', provider: 'Agency', survey: 'Survey, tile 7', tile: '7', period: '2022', source: 'https://x.test/7.laz', terms: 'y', termsUrl: null };

const scan = (name: string): PointCloud => new PointCloud({ positions: new Float32Array([0, 0, 0, 1, 1, 1]), origin: [0, 0, 0], sourceFormat: 'las', name } as never);

describe('the credit of an address', () => {
  it('names the publisher, tile, year, address and terms', () => {
    const c = creditForUrl(SWISS.streamUrl)!;
    expect(c).toMatchObject({ tile: '2485_1109', period: '2022', source: SWISS.streamUrl, termsUrl: SWISS.licenseUrl });
    for (const want of ['© swisstopo', 'swissSURFACE3D', '2485_1109', '2022', SWISS.streamUrl, SWISS.licenseUrl]) expect(creditLine(c)).toContain(want);
    expect(shortCredit(creditLine(c))).toBe('© swisstopo. swissSURFACE3D, tile 2485_1109, 2022.');
    // "Source:" and "Terms:" once each; a terms label that only says "terms" gives way to its address.
    expect(creditLine(c)).toBe(`© swisstopo. swissSURFACE3D, tile 2485_1109, 2022. Source: ${SWISS.streamUrl}. Terms: ${SWISS.licenseUrl}.`);
    expect(creditLine({ ...c, terms: 'CC BY 4.0' })).toContain(`Terms: CC BY 4.0, ${SWISS.licenseUrl}.`);
    // A printed sheet: no tile address, the terms address as host and path.
    expect(compactCredit(creditLine(c))).toBe('© swisstopo. swissSURFACE3D, tile 2485_1109, 2022. Terms: swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices.');
  });
  it('gives the Slovenian authority, data type and date', () => {
    const c = creditLine(creditForUrl(SLOVENIA.streamUrl)!);
    for (const want of ['Surveying and Mapping Authority of the Republic of Slovenia', 'classified point cloud', '2023', '© GURS']) expect(c).toContain(want);
  });
  it('covers every curated dataset with the wording it asks for', () => {
    for (const l of CURATED_LOCATIONS) expect(creditLine(creditForUrl(l.streamUrl)!), l.id).toContain(l.attribution.replace(/\.$/, ''));
  });
  it('knows a curated address whatever query it carries, and keeps what identifies the data', () => {
    const c = creditForUrl(`${SWISS.streamUrl}?versionId=3&X-Amz-Signature=secret&X-Amz-Expires=60`)!;
    expect(c.requiredCredit).toBe(SWISS.attribution);
    expect(c.source).toBe(`${SWISS.streamUrl}?versionId=3`);
    expect(curatedCreditFor(`${SWISS.streamUrl}?a=1`)!.attribution).toBe(SWISS.attribution);
  });
  it('gives another tile of a curated survey the survey credit with its own tile name', () => {
    const folder = SLOVENIA.streamUrl.slice(0, SLOVENIA.streamUrl.lastIndexOf('/') + 1);
    const url = `${folder}GKOT_462_101.copc.laz`;
    const c = creditForUrl(`${url}?X-Amz-Signature=secret`)!;
    expect(c).toMatchObject({ requiredCredit: SLOVENIA.attribution, provider: SLOVENIA.publisher, period: SLOVENIA.period, tile: 'GKOT_462_101', source: url });
    expect(c.survey).toBe(SLOVENIA.survey.replace('GKOT_433_100', 'GKOT_462_101'));
    expect(c.terms).toBe(creditForUrl(SLOVENIA.streamUrl)!.terms);
    expect(curatedCreditFor(url)).toEqual(curatedCreditFor(SLOVENIA.streamUrl));
    // The catalogue tile itself keeps its own name.
    expect(creditForUrl(SLOVENIA.streamUrl)!.tile).toBe('GKOT_433_100');
  });
  it('shows the publisher, data and date on screen, not the bare copyright mark', () => {
    const folder = SLOVENIA.streamUrl.slice(0, SLOVENIA.streamUrl.lastIndexOf('/') + 1);
    expect(curatedCreditText(`${folder}GKOT_462_101.copc.laz?sig=1`)).toBe(
      '© GURS. Surveying and Mapping Authority of the Republic of Slovenia, classified point cloud (CLSS), tile GKOT_462_101, 2023',
    );
    expect(curatedCreditText(SWISS.streamUrl)).toBe('© swisstopo. swissSURFACE3D, tile 2485_1109, 2022');
    for (const l of CURATED_LOCATIONS) expect(curatedCreditText(l.streamUrl), l.id).toContain(l.period);
    expect(curatedCreditText('https://example.org/a.copc.laz')).toBeUndefined();
  });
  it('gives no survey credit outside the curated tile folder', () => {
    const u = new URL(SLOVENIA.streamUrl);
    const elsewhere = [
      `${u.origin}/data/SI/GURS/CLSS_2022/copc/GKOT_462_101.copc.laz`,
      `https://example.org${u.pathname.replace('GKOT_433_100', 'GKOT_462_101')}`,
      `${u.origin}${u.pathname.replace('GKOT_433_100.copc.laz', 'GKOT_462_101.las')}`,
      `${u.origin}${u.pathname.replace('/copc/', '/copc/sub/')}`,
    ];
    for (const url of elsewhere) {
      expect(creditForUrl(url), url).toBeNull();
      expect(curatedCreditFor(url), url).toBeUndefined();
    }
  });
  it.each([
    ['CA_LosAngeles_2_B23', '2023'],
    ['CA_SanFrancisco_1_B23', '2023'],
    ['CO_DRCOG_1_2020', '2020'],
    ['AZ_GrandCanyonNP_1_2019', '2019'],
  ])('credits the USGS EPT dataset %s opened from its address', (name, period) => {
    const url = `https://s3-us-west-2.amazonaws.com/usgs-lidar-public/${name}/ept.json`;
    const credit = {
      requiredCredit: 'Data available from U.S. Geological Survey, National Geospatial Program.',
      provider: 'United States Geological Survey (3DEP)',
      survey: `3DEP ${name}`,
      tile: null,
      period,
      source: url,
      terms: 'public domain',
      termsUrl: 'https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits',
    };
    expect(creditForUrl(`${url}?token=SECRET9`)).toEqual(credit);
    const layer = {};
    bindRemoteSource(layer, url);
    expect(sourceCreditsOf(layer)).toEqual([credit]);
    expect(curatedCreditFor(url)).toEqual({ attribution: credit.requiredCredit, licenseId: 'public-domain', licenseUrl: credit.termsUrl });
    expect(curatedCreditText(url)).toBe(`Data available from U.S. Geological Survey, National Geospatial Program. 3DEP ${name}, ${period}`);
  });
  it('credits another dataset of the USGS bucket with its name and no period', () => {
    for (const base of ['https://s3-us-west-2.amazonaws.com/usgs-lidar-public', 'https://s3.us-west-2.amazonaws.com/usgs-lidar-public', 'https://usgs-lidar-public.s3.us-west-2.amazonaws.com', 'https://usgs-lidar-public.s3.amazonaws.com']) {
      expect(creditForUrl(`${base}/IA_FullState/ept.json`), base).toMatchObject({ survey: '3DEP IA_FullState', tile: null, period: null, terms: 'public domain' });
    }
  });
  it('gives no USGS credit to another bucket, host or file', () => {
    for (const url of [
      'https://s3-us-west-2.amazonaws.com/other-bucket/CO_DRCOG_1_2020/ept.json',
      'https://s3-us-west-2.amazonaws.com/other/usgs-lidar-public/CO_DRCOG_1_2020/ept.json',
      'https://s3-us-west-2.amazonaws.com.example.org/usgs-lidar-public/CO_DRCOG_1_2020/ept.json',
      'https://example.org/usgs-lidar-public/CO_DRCOG_1_2020/ept.json',
      'https://example.org/?u=https://s3-us-west-2.amazonaws.com/usgs-lidar-public/CO_DRCOG_1_2020/ept.json',
      'https://s3-us-west-2.amazonaws.com/usgs-lidar-public/ept.json',
    ]) {
      expect(creditForUrl(url), url).toBeNull();
      expect(curatedCreditFor(url), url).toBeUndefined();
      expect(curatedCreditText(url), url).toBeUndefined();
    }
  });
  it('is none for an unknown address', () => {
    for (const u of ['https://example.org/2485_1109.copc.laz', 'not an address']) expect(creditForUrl(u)).toBeNull();
  });
  it('gives a U.S. tile its whole acquisition period', () => {
    noteAcquisition(US, { start: '2013-10-25T00:00:00Z', end: '2014-05-31T00:00:00Z' });
    expect(creditForUrl(`${US}?sv=1&sig=secret`)).toMatchObject({ period: '2013-10-25 to 2014-05-31', source: US, tile: 'CO_DenverDNC_2013_000857' });
    expect(acquisitionPeriod('2008-03-25T00:00:00Z', undefined)).toBe('2008-03-25');
    expect(acquisitionPeriod('2008-03-25', '2008-03-25')).toBe('2008-03-25');
    expect(acquisitionPeriod(undefined, undefined)).toBeNull();
  });
});

describe('an address kept in a file', () => {
  it('loses its signature, credentials, query and fragment', () => {
    expect(canonicalSource(`${US}?sv=2024&st=a&se=b&sr=c&sp=r&sig=s`)).toBe(US);
    expect(canonicalSource('https://u:p@h.example/a.laz?tile=12&token=t#x')).toBe('https://h.example/a.laz');
    expect(canonicalSource('https://h.test/a?X-Goog-Signature=s&dataset=d')).toBe('https://h.test/a');
    expect(canonicalSource('https://h.test/a.laz?st=ohio')).toBe('https://h.test/a.laz');
  });
  it.each(['key', 'auth_token', 'api_token', 'x-api-key', 'oauth_signature', 'st', 'a=1;key'])('drops %s=', (k) => {
    expect(canonicalSource(`https://h.test/a.laz?tile=12&${k}=SECRET9`)).toBe('https://h.test/a.laz');
  });
  it('keeps an S3 versionId of plain characters and nothing else', () => {
    expect(canonicalSource('https://h.test/a.laz?key=SECRET9&versionId=v1.A_b-2')).toBe('https://h.test/a.laz?versionId=v1.A_b-2');
    expect(canonicalSource('https://h.test/a.laz?versionId=v1;key=SECRET9')).toBe('https://h.test/a.laz');
    expect(canonicalSource('https://h.test/a.laz?versionId=v1%26key%3DSECRET9')).toBe('https://h.test/a.laz');
  });
  it('cuts an address that does not parse at its query or fragment, and drops its user part', () => {
    expect(canonicalSource('https://[bad?key=SECRET9')).toBe('https://[bad');
    expect(canonicalSource('https://u:SECRET9@[bad/a#x')).toBe('https://[bad/a');
    expect(canonicalSource('not a url?token=SECRET9')).toBe('not a url');
  });
  it('keeps a user-entered 3D Tiles address without its key', () => {
    const google = 'https://tile.googleapis.com/v1/3dtiles/root.json?key=XYZ';
    const layer = {};
    bindRemoteSource(layer, google);
    expect(sourceAddressOf(layer)).toBe('https://tile.googleapis.com/v1/3dtiles/root.json');
    expect(sourceCreditsOf(layer)).toEqual([]);
    const other = {};
    bindRemoteSource(other, 'https://h.test/data/root.json?mode=open&k=XYZ#v');
    expect(sourceAddressOf(other)).toBe('https://h.test/data/root.json');
  });
  it('keeps a curated address as the catalogue lists it', () => {
    const layer = {};
    bindRemoteSource(layer, SWISS.streamUrl);
    expect(sourceAddressOf(layer)).toBe(SWISS.streamUrl);
    expect(creditForUrl(SWISS.streamUrl)!.source).toBe(SWISS.streamUrl);
    expect(creditForUrl(`${SWISS.streamUrl}?part=1&key=XYZ`)!.source).toBe(SWISS.streamUrl);
  });
  it('keeps another tile of a curated folder without its query, whatever the parameter names', () => {
    const curated = CURATED_LOCATIONS.filter((l) => l.format === 'copc');
    expect(curated.length).toBeGreaterThan(0);
    for (const loc of curated) {
      const tile = loc.streamUrl.replace(/[^/]+$/, 'OTHER_TILE.copc.laz');
      for (const q of ['auth_token=SECRET9', 'api_token=SECRET9', 'x-api-key=SECRET9', 'sid=SECRET9&versionId=v1;key=SECRET9']) {
        const layer = {};
        bindRemoteSource(layer, `${tile}?${q}`);
        expect(sourceAddressOf(layer)).toBe(tile);
        expect(sourceCreditsOf(layer)[0]?.source).toBe(tile);
        expect(sourceCreditsOf(layer)[0]?.tile).toBe('OTHER_TILE');
      }
      const [saved] = parseSessionCredits([{ layerName: 't', address: `${tile}?api_token=SECRET9`, credits: [{ ...creditForUrl(tile)!, source: `${tile}?api_token=SECRET9` }] }]);
      expect(JSON.stringify(saved)).not.toContain('SECRET9');
      expect(saved!.address).toBe(tile);
      expect(saved!.credits[0]!.source).toBe(tile);
    }
  });
  it('is the same before and after a signature is renewed', () => {
    const a = {}, b = {};
    bindRemoteSource(a, `${US}?se=1&sig=one`);
    bindRemoteSource(b, `${US}?se=2&sig=two`);
    expect(sourceAddressOf(a)).toBe(sourceAddressOf(b));
    expect(creditText(sourceCreditsOf(a))).toBe(creditText(sourceCreditsOf(b)));
  });
});

describe('a layer', () => {
  it('holds its own credit beside another of the same name, and after that one closes', () => {
    const swiss = { name: '2485_1109.copc.laz' };
    bindRemoteSource(swiss, SWISS.streamUrl);
    const local = scan('2485_1109.las');
    expect(creditText(sourceCreditsOf(swiss))).toContain('swisstopo');
    expect(sourceCreditsOf(local)).toEqual([]);
    const reopened = scan('2485_1109');
    expect(sourceCreditsOf(reopened)).toEqual([]);
    expect(toXyz(reopened)).not.toContain('swisstopo');
  });
  it('gives what is cut or reduced from it its credit', () => {
    const c = scan('a.las');
    bindSource(c, AGENCY.source, [AGENCY]);
    const cut = clipCloud(c, { enabled: true, mode: 'keep-inside', box: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] } } as never);
    expect(cut.pointCount).toBe(1);
    expect(sourceCreditsOf(cut)).toEqual([AGENCY]);
    expect(sourceCreditsOf(voxelDownsample(c, 0.1))).toEqual([AGENCY]);
    expect(sourceCreditsOf(inheritSource({}, scan('b')))).toEqual([]);
    for (const text of [toXyz(c), toPly(c)]) expect(text).toContain('Agency. Survey, tile 7, 2022');
  });
  it('is credited in an export of several, each source once', () => {
    const a = scan('same'), b = scan('same'), none = scan('same');
    bindSource(a, AGENCY.source, [AGENCY]);
    bindRemoteSource(b, SWISS.streamUrl);
    const credits = creditsOfLayers([a, b, a, none, null]);
    expect(credits).toHaveLength(2);
    const p = lightProvenance({ generatedAt: 'now', source: 'same+same', crsName: 'c', credits });
    expect(p.sourceCredit).toContain('© Agency');
    expect(p.sourceCredit).toContain('© swisstopo');
    expect(shortCredit(p.sourceCredit!)).toBe('© Agency. Survey, tile 7, 2022. | © swisstopo. swissSURFACE3D, tile 2485_1109, 2022.');
  });
  it('passes its credit to the digests of a file and of an analysis', async () => {
    const c = scan('a');
    bindSource(c, AGENCY.source, [AGENCY]);
    expect((await resolveExportDigests({ key: c, streamed: true }, null)).credits).toEqual([AGENCY]);
    expect('credits' in (await resolveExportDigests({ key: scan('a'), streamed: true }, null))).toBe(false);
    const result = {};
    recordAnalysisInputs(result, { files: [], streamed: true });
    recordAnalysisCredits(result, [c]);
    // The scan on screen by then is another one.
    const other = scan('a');
    bindRemoteSource(other, SWISS.streamUrl);
    const d = await terrainExportDigests({ getActiveScanId: () => 'x', getFeatureCloud: () => other }, result);
    expect(d.credits).toEqual([AGENCY]);
  });
});

describe('a project', () => {
  const base = { upAxis: 'z' as const, origin: [0, 0, 0] as [number, number, number], unitSystem: 'metric' as const, views: [], measurements: [], annotations: [] };
  const reopen = (layers: Parameters<typeof sessionCreditsOf>[0]) => parseSession(serializeSession({ ...base, sourceCredits: sessionCreditsOf(layers) }));

  it('keeps the whole record, without the signature', () => {
    noteAcquisition(US, { start: '2013-10-25', end: '2014-05-31' });
    const tile = { name: 'tile' };
    bindRemoteSource(tile, `${US}?sig=secret`);
    const s = reopen([tile]);
    expect(JSON.stringify(s)).not.toContain('secret');
    expect(s.sourceCredits).toEqual([{ layerName: 'tile', address: US, credits: [creditForUrl(US)] }]);
  });
  it('gives the credit back to the same address, filling in what the catalog no longer knows', () => {
    const saved = { name: 'tile' };
    bindSource(saved, US, [{ ...creditForUrl(US)!, period: '2013-10-25 to 2014-05-31' }]);
    const fresh = { name: 'other name' };
    bindSource(fresh, `${US}?sig=new`, [{ ...creditForUrl(US)!, period: null }]);
    restoreSessionCredits(reopen([saved]).sourceCredits, [fresh]);
    expect(sourceCreditsOf(fresh)[0]!.period).toBe('2013-10-25 to 2014-05-31');
  });
  it('gives it to no file whose content differs, though the two share an address once the query is dropped', () => {
    const at = (file: string, sourceDigest?: string) => {
      const layer = { name: file, ...(sourceDigest ? { sourceDigest } : {}) };
      bindSource(layer, `https://mirror.test/dl?file=${file}`, []);
      return layer;
    };
    const saved = at('A', 'copc:A');
    bindSource(saved, 'https://mirror.test/dl?file=A', [AGENCY]);
    const other = at('B', 'copc:B'), same = at('A', 'copc:A'), unread = at('A');
    restoreSessionCredits(reopen([saved]).sourceCredits, [other, same, unread]);
    expect(sourceCreditsOf(other)).toEqual([]);
    expect(sourceCreditsOf(same)).toHaveLength(1);
    expect(sourceCreditsOf(unread)).toHaveLength(1);
  });
  it('gives it back to a file with the same content, and to no other file of that name', () => {
    const saved = { name: '2485_1109', sourceDigest: 'abc' };
    bindRemoteSource(saved, SWISS.streamUrl);
    const copy = { name: 'renamed', sourceDigest: 'abc' }, unrelated = { name: '2485_1109', sourceDigest: 'def' }, unread = { name: '2485_1109' };
    restoreSessionCredits(reopen([saved]).sourceCredits, [copy, unrelated, unread, null]);
    expect(creditText(sourceCreditsOf(copy))).toContain('swisstopo');
    expect(sourceCreditsOf(unrelated)).toEqual([]);
    expect(sourceCreditsOf(unread)).toEqual([]);
  });
  it('imported before its scan opens, credits that scan when it opens, by content or address only', () => {
    forgetImportedCredits();
    const saved = { name: '2485_1109', sourceDigest: 'abc' };
    bindRemoteSource(saved, SWISS.streamUrl);
    rememberSessionCredits(reopen([saved]).sourceCredits);
    // Opened later, one at a time: an unrelated file of the same name, then the same content renamed.
    const unrelated = { name: '2485_1109', sourceDigest: 'def' };
    applyImportedCredits([unrelated]);
    expect(sourceCreditsOf(unrelated)).toEqual([]);
    const copy = { name: 'renamed', sourceDigest: 'abc' };
    applyImportedCredits([copy]);
    expect(creditText(sourceCreditsOf(copy))).toContain('swisstopo');
    const streamed = { name: 'any' };
    bindSource(streamed, `${SWISS.streamUrl}?sig=renewed`, []);
    applyImportedCredits([streamed]);
    expect(creditText(sourceCreditsOf(streamed))).toContain('swisstopo');
    forgetImportedCredits();
  });
  it('keeps no key of a user-entered address, read back from an older file', () => {
    const raw = JSON.parse(serializeSession(base));
    raw.sourceCredits = [{ layerName: 'a', address: 'https://h.test/a.laz?key=XYZ', credits: [{ ...AGENCY, source: 'https://x.test/7.laz?jwt=XYZ' }] }];
    const s = parseSession(JSON.stringify(raw));
    expect(JSON.stringify(s)).not.toContain('XYZ');
    expect(s.sourceCredits).toEqual([{ layerName: 'a', address: 'https://h.test/a.laz', credits: [AGENCY] }]);
  });
  it('saved before the record existed opens as it did', () => {
    const s = parseSession(serializeSession(base));
    expect('sourceCredits' in s).toBe(false);
    const layer = { name: 'x' };
    bindRemoteSource(layer, SWISS.streamUrl);
    restoreSessionCredits(s.sourceCredits, [layer]);
    expect(creditText(sourceCreditsOf(layer))).toContain('swisstopo');
  });
  it('drops entries that are not credits', () => {
    const raw = JSON.parse(serializeSession(base));
    raw.sourceCredits = [1, { credits: 'x' }, { layerName: 'a', credits: [{ requiredCredit: '', survey: 's' }, { ...AGENCY, source: 'javascript:alert(1)' }] }];
    expect('sourceCredits' in parseSession(JSON.stringify(raw))).toBe(false);
    expect(parseSourceCredit({ ...AGENCY, survey: 'a\u0000\nb', termsUrl: 'file:///x' })).toMatchObject({ survey: 'a b', termsUrl: null });
  });
});

describe('a map image', () => {
  const png = (): Uint8Array => {
    const sig = [137, 80, 78, 71, 13, 10, 26, 10], iend = [0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130];
    return new Uint8Array([...sig, 0, 0, 0, 2, 73, 68, 65, 84, 1, 2, 9, 9, 9, 9, ...iend]);
  };
  it('a class mask keeps every encoded pixel byte and says what it is', async () => {
    const src = png();
    const out = new Uint8Array(await (await creditRasterPng(new Blob([src as BlobPart]), 'class-mask', creditLines([AGENCY]))).arrayBuffer());
    expect(out.slice(0, 22)).toEqual(src.slice(0, 22));
    expect(readPngTextChunks(out)).toEqual([
      { keyword: 'olv:source-credit', text: creditLine(AGENCY) },
      { keyword: 'olv:image-kind', text: RASTER_KIND_TEXT['class-mask'] },
    ]);
  });
  it('is left alone with nothing to credit', async () => {
    const blob = new Blob([png() as BlobPart]);
    expect(await creditRasterPng(blob, 'shared-image', [])).toBe(blob);
  });
  it('an image to share draws the credit below the map and nothing over it', async () => {
    const calls: [string, ...unknown[]][] = [];
    const ctx = { measureText: (t: string) => ({ width: t.length * 10 }), drawImage: (...a: unknown[]) => calls.push(['image', ...a]), fillRect: (...a: unknown[]) => calls.push(['rect', ...a]), fillText: (...a: unknown[]) => calls.push(['text', ...a]) };
    const canvas = { width: 0, height: 0, getContext: () => ctx, toBlob: (cb: (b: Blob) => void) => cb(new Blob([encodePngTextChunks(png(), []) as BlobPart])) };
    vi.stubGlobal('createImageBitmap', async () => ({ width: 200, height: 100, close: () => {} }));
    vi.stubGlobal('document', { createElement: () => canvas });
    try {
      const out = await creditRasterPng(new Blob([png() as BlobPart]), 'shared-image', creditLines([AGENCY]));
      for (const c of calls) if (c[0] !== 'image') expect(c[0] === 'rect' ? c[2] : c[3]).toBeGreaterThanOrEqual(100);
      expect(calls.filter((c) => c[0] === 'text').map((c) => c[1]).join(' ')).toContain('© Agency. Survey, tile 7, 2022.');
      const chunks = readPngTextChunks(new Uint8Array(await out.arrayBuffer()));
      expect(chunks[0]!.text).toBe(creditLine(AGENCY));
      expect(chunks[1]!.text).toBe(RASTER_KIND_TEXT['shared-image']);
    } finally { vi.unstubAllGlobals(); }
  });
  it('sets a long credit on several lines, whole', () => {
    const lines = wrapCredit('one two three four', 90, (t) => t.length * 10);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(' ')).toBe('one two three four');
  });
});

describe('an address kept without part of the URL', () => {
  it.each(['https://u:SEC/SECRET9@[bad/a', 'https:\\\\u:SECRET9@[bad\\a', 'https:u:SECRET9@[bad/a', 'https:///u:SECRET9@[bad'])(
    'drops the user part of an address that does not parse: %s', (address) => {
      expect(() => new URL(address)).toThrow();
      expect(canonicalSource(address)).not.toContain('SECRET9');
      expect(canonicalSource(address)).toMatch(/^https:/);
    });

  it.each([
    ['https://h.test/download?file=siteA.copc.laz', true],
    ['https://h.test/a.copc.laz?versionId=3&key=S', true],
    ['https://u:p@localhost/a.copc.laz', true],
    ['https://[bad?key=S', true],
    ['https://h.test/a.copc.laz', false],
    ['https://h.test/a.copc.laz?', false],
    ['https://h.test/a.copc.laz#view', false],
    ['https://h.test/a.copc.laz?versionId=3', false],
    ['not a url', false],
  ])('%s is partial: %s', (address, partial) => {
    expect(canonicalSourceIsPartial(address)).toBe(partial);
  });
});

describe('the files', () => {
  it('a scan-area KML', () => {
    const input = { name: 'tile', ring: [[7, 46], [7.1, 46], [7.1, 46.1], [7, 46]] as never, crsName: 'a projected CRS', extentBasis: 'the header' as never, notSurveyGradeNote: 'n' };
    expect(buildFootprintKml({ ...input, sourceCredit: creditText([AGENCY]) })).toContain('Source credit: © Agency');
    expect(buildFootprintKml(input)).not.toContain('Source credit');
  });
  it('site KML, measurement files and the returns receipt, through their provenance', () => {
    const p = lightProvenance({ generatedAt: 'now', source: 'tile', crsName: 'c', credits: [AGENCY] });
    expect(p.sourceCredit).toContain('© Agency');
    expect(lightProvenanceLine(p)).toContain('Source credit: © Agency');
    expect('sourceCredit' in lightProvenance({ generatedAt: 'now', source: 'tile', crsName: 'c' })).toBe(false);
  });
  it('an image', () => {
    const e = buildFigureProvenance({ build: 'b', timestamp: 't', sourceCredits: creditLines([AGENCY]) });
    expect(e.find((x) => x.keyword === 'olv:source-credit')!.text).toContain('© Agency');
  });
  it.each(['light', 'classic'] as const)('a %s map sheet and profile set', async (style) => {
    const texts: string[] = [];
    const orig = PDFPage.prototype.drawText;
    vi.spyOn(PDFPage.prototype, 'drawText').mockImplementation(function (this: PDFPage, t: string, o?: object) { texts.push(t); return orig.call(this, t, o as never); });
    const font = async (n: string): Promise<Uint8Array> => new Uint8Array(await (await import('node:fs/promises')).readFile(`src/export/sheetKit/fonts/${n}`));
    const input = mapInput({ ...MAP_STATES.ready, style } as never);
    await buildContourSheetPdf({ ...input, provenance: { ...input.provenance!, sourceCredit: creditText([AGENCY])! } }, { loadFont: font });
    expect(texts.join(' ').replace(/\s+/g, ' ')).toContain('© Agency');
    texts.length = 0;
    await buildProfilePdf({ name: 'P', project: 'tile', sourceCredits: [AGENCY], samples: [0, 5, 10, 15].map((d) => ({ distance: d, height: d, count: 4 })), style, loadFont: font, generatedAt: new Date(0) } as never);
    expect(texts.join(' ')).toContain('© Agency');
    vi.restoreAllMocks();
  }, 120_000);
});
