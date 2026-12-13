/**
 * mapSheetKept.test.ts: what the map sheet dialog keeps on this device. The
 * paper a sheet was last exported on comes back after a page load; with none
 * kept, the size is the paper of the browser's region; Prepared by is kept
 * only while its Remember box is ticked.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const disk = new Map<string, string>();
const storage = {
  getItem: (k: string) => disk.get(k) ?? null,
  setItem: (k: string, v: string) => { disk.set(k, String(v)); },
  removeItem: (k: string) => { disk.delete(k); },
};
const region = (...languages: string[]) => vi.stubGlobal('navigator', { language: languages[0], languages });

/** The module as a new page load finds it: nothing held in memory. */
async function load() {
  vi.resetModules();
  return { ...(await import('../src/ui/mapSheetKept')), ...(await import('../src/ui/companyStore')) };
}

beforeEach(() => { disk.clear(); vi.stubGlobal('localStorage', storage); region('en-US'); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('regionSheet', () => {
  it('is Letter in the United States and Canada and A4 elsewhere', async () => {
    const { regionSheet } = await load();
    expect(regionSheet(['en-US'])).toBe('letter');
    expect(regionSheet(['fr-CA', 'fr'])).toBe('letter');
    expect(regionSheet(['en-GB'])).toBe('a4');
    expect(regionSheet(['pt-BR'])).toBe('a4');
    expect(regionSheet(['en-AU'])).toBe('a4');
    expect(regionSheet(['es-MX'])).toBe('letter');
    expect(regionSheet(['es-CO'])).toBe('letter');
    expect(regionSheet(['en-PH'])).toBe('letter');
    expect(regionSheet(['es-ES'])).toBe('a4');
    expect(regionSheet(['es-AR'])).toBe('a4');
  });

  it('reads the first region a locale names, else the region its language implies', async () => {
    const { regionSheet } = await load();
    expect(regionSheet(['en', 'en-GB'])).toBe('a4');
    expect(regionSheet(['de'])).toBe('a4');
    expect(regionSheet(['en'])).toBe('letter');
    // Nothing to go on: Letter, as before.
    expect(regionSheet([])).toBe('letter');
    expect(regionSheet(['not a locale'])).toBe('letter');
  });
});

describe('mapSheetPaper', () => {
  it('with nothing kept, opens on the paper of the browser\'s region, Auto orientation and the tinted background', async () => {
    region('en-GB', 'en');
    expect((await load()).mapSheetPaper()).toEqual({ sheet: 'a4', orientation: 'auto', background: 'tinted' });
    region('en-CA');
    expect((await load()).mapSheetPaper()).toEqual({ sheet: 'letter', orientation: 'auto', background: 'tinted' });
  });

  it('comes back on the paper last exported after a page load', async () => {
    region('en-GB');
    (await load()).keepMapSheetPaper({ sheet: 'a3', orientation: 'landscape', background: 'tinted' });
    expect((await load()).mapSheetPaper()).toEqual({ sheet: 'a3', orientation: 'landscape', background: 'tinted' });
    (await load()).keepMapSheetPaper({ sheet: 'letter', orientation: 'portrait', background: 'white-lines' });
    expect((await load()).mapSheetPaper()).toEqual({ sheet: 'letter', orientation: 'portrait', background: 'white-lines' });
    (await load()).keepMapSheetPaper({ sheet: 'letter', orientation: 'auto', background: 'white' });
    expect((await load()).mapSheetPaper()).toEqual({ sheet: 'letter', orientation: 'auto', background: 'white' });
  });

  it('keeps the paper for this tab when the browser keeps nothing', async () => {
    vi.stubGlobal('localStorage', undefined);
    const m = await load();
    m.keepMapSheetPaper({ sheet: 'a3', orientation: 'landscape', background: 'tinted' });
    expect(m.mapSheetPaper()).toEqual({ sheet: 'a3', orientation: 'landscape', background: 'tinted' });
  });

  it('keeps the newest paper for this tab when the browser refuses to write it over an older one', async () => {
    const m = await load();
    m.keepMapSheetPaper({ sheet: 'a4', orientation: 'portrait', background: 'tinted' });
    vi.stubGlobal('localStorage', { ...storage, setItem: () => { throw new Error('QuotaExceededError'); } });
    m.keepMapSheetPaper({ sheet: 'a3', orientation: 'landscape', background: 'tinted' });
    expect(m.mapSheetPaper()).toEqual({ sheet: 'a3', orientation: 'landscape', background: 'tinted' });
    // Once the browser keeps a choice again, that one is read.
    vi.stubGlobal('localStorage', storage);
    m.keepMapSheetPaper({ sheet: 'letter', orientation: 'landscape', background: 'tinted' });
    expect((await load()).mapSheetPaper()).toEqual({ sheet: 'letter', orientation: 'landscape', background: 'tinted' });
  });

  it('a kept value it does not know falls back to the default for that choice', async () => {
    region('en-GB');
    disk.set('olv.mapSheet.paper:v1', '{"sheet":"b5","orientation":"landscape"}');
    expect((await load()).mapSheetPaper()).toEqual({ sheet: 'a4', orientation: 'landscape', background: 'tinted' });
    disk.set('olv.mapSheet.paper:v1', 'not json');
    expect((await load()).mapSheetPaper()).toEqual({ sheet: 'a4', orientation: 'auto', background: 'tinted' });
    // A paper kept before the background and Auto existed keeps its explicit orientation.
    disk.set('olv.mapSheet.paper:v1', '{"sheet":"a3","orientation":"portrait","background":"paisley"}');
    expect((await load()).mapSheetPaper()).toEqual({ sheet: 'a3', orientation: 'portrait', background: 'tinted' });
  });
});

describe('preparedByMemory', () => {
  it('is ticked only for the name this device keeps', async () => {
    const m = await load();
    expect(m.preparedByMemory('R. Person').remembered).toBe(false);
    m.rememberCompany({ company: 'Kept Co', preparedBy: 'R. Person' });
    expect(m.preparedByMemory('R. Person').remembered).toBe(true);
    expect(m.preparedByMemory('Kept Co').remembered).toBe(false);
  });

  it('ticked keeps the name typed, beside the company and logo kept with it', async () => {
    const m = await load();
    m.rememberCompany({ company: 'Kept Co', logoDataUrl: undefined, preparedBy: 'R. Person' });
    m.preparedByMemory('R. Person').keep('  Field crew 7 ', true);
    expect((await load()).rememberedCompany()).toEqual({ company: 'Kept Co', preparedBy: 'Field crew 7' });
    // A box ticked for a name nothing kept keeps it too.
    disk.clear();
    m.preparedByMemory('Field crew 7').keep('Field crew 7', true);
    expect(m.rememberedCompany()).toEqual({ preparedBy: 'Field crew 7' });
  });

  it('a box the user unticked forgets the name and nothing else', async () => {
    const m = await load();
    m.rememberCompany({ company: 'Kept Co', preparedBy: 'R. Person' });
    m.preparedByMemory('R. Person').keep('R. Person', false);
    expect(m.rememberedCompany()).toEqual({ company: 'Kept Co' });
    m.rememberCompany({ preparedBy: 'R. Person' });
    m.preparedByMemory('R. Person').keep('R. Person', false);
    expect(m.rememberedCompany()).toBeNull();
  });

  it('a box left unticked changes nothing the device keeps, and an unchanged name is not written again', async () => {
    const m = await load();
    m.rememberCompany({ company: 'Kept Co', preparedBy: 'R. Person' });
    const writes = vi.spyOn(storage, 'setItem');
    m.preparedByMemory('Given Co').keep('Field crew 7', false);
    m.preparedByMemory('R. Person').keep('R. Person', true);
    expect(writes).not.toHaveBeenCalled();
    expect(m.rememberedCompany()).toEqual({ company: 'Kept Co', preparedBy: 'R. Person' });
  });
});
