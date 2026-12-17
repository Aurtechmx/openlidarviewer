/**
 * scanReportPaper.test.ts: the scan report's paper. Until one is picked in
 * this tab it is the paper of the browser's region, on the map sheet's rule:
 * Letter where Letter is the office paper, A4 elsewhere.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const region = (...languages: string[]) => vi.stubGlobal('navigator', { language: languages[0], languages });

/** The module as a new page load finds it. */
async function load() {
  vi.resetModules();
  return import('../src/export/scanReportOrientation');
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('scanReportPaper', () => {
  it('is Letter in Letter regions and A4 elsewhere until one is picked', async () => {
    region('en-US');
    expect((await load()).scanReportPaper()).toBe('letter');
    region('es-MX');
    expect((await load()).scanReportPaper()).toBe('letter');
    region('de-DE');
    expect((await load()).scanReportPaper()).toBe('a4');
    region('en-GB');
    expect((await load()).scanReportPaper()).toBe('a4');
  });

  it('keeps the paper picked in this tab over the region', async () => {
    region('de-DE');
    const m = await load();
    m.setScanReportPaper('letter');
    expect(m.scanReportPaper()).toBe('letter');
    m.setScanReportPaper('a4');
    expect(m.scanReportPaper()).toBe('a4');
    m.setScanReportPaper('a3');
    expect(m.scanReportPaper()).toBe('a3');
  });
});
