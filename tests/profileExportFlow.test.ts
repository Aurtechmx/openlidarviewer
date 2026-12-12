/**
 * profileExportFlow.test.ts: each preview is of the profile as it is when it
 * is made, Export saves the page on screen only while it is still the profile's
 * sheet, a refusal reaches the user, and a closed dialog saves nothing.
 */
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ProfileExportActions } from '../src/ui/profileExportDialog';

const h = vi.hoisted(() => ({ opened: null as null | { input: Record<string, unknown>; actions: ProfileExportActions }, built: [] as Array<Record<string, unknown>> }));
vi.mock('../src/ui/profileExportDialog', () => ({
  openProfileExportDialog: async (input: Record<string, unknown>, actions: ProfileExportActions) => { h.opened = { input, actions }; return true; },
}));
vi.mock('../src/lazyChunks', () => ({
  // The bytes say what they were made from, as a real sheet's would.
  loadProfilePdf: async () => ({ buildProfilePdf: async (i: Record<string, unknown>) => { h.built.push(i); return new TextEncoder().encode(`${String(i.name)}|${String(i.unitSystem)}|${String(i.crs)}|${i.extras ? 'extras' : '-'}`); } }),
}));
import { exportProfileSheet, ProfileExportRefusal, type ProfileExportRequest, type ProfileExportSource } from '../src/ui/profileExportFlow';
import { sameBytes } from '../src/ui/sheetPreview';

const source = (over: Partial<ProfileExportSource> = {}): ProfileExportSource => ({
  summary: { id: 'p', name: 'Profile 1', profileChart: [{ distance: 0, height: 1 }, { distance: 50, height: 2 }] } as never,
  context: { crs: 'EPSG:1', verticalDatum: null, scanName: 'scan' } as never, unitSystem: 'metric', ...over,
});
const choice = { deliverable: {}, fields: { title: 'T' }, fileName: 'x', paper: 'a3', unitSystem: 'imperial' } as never;
const saved: object[] = [], files: string[] = [];
const request = (capture: () => ProfileExportSource): ProfileExportRequest => ({
  capture, extras: async () => null, fields: undefined, saveFields: (f) => saved.push(f), download: (_b, n) => files.push(n),
});
const open = () => h.opened!.actions;
beforeEach(() => { h.opened = null; h.built.length = 0; saved.length = 0; files.length = 0; });

describe('exportProfileSheet', () => {
  it('builds each page from the profile and its frame as they are then', async () => {
    let now = source();
    await exportProfileSheet(request(() => now));
    now = source({ summary: { ...source().summary, name: 'Renamed', trust: { grade: 'red', caption: 'Unverified', reasons: [], presentable: false } } as never, context: { crs: 'EPSG:2', verticalDatum: null, scanName: 'scan' } as never });
    const page = await open().build(choice);
    expect(h.built[0]).toMatchObject({ name: 'Renamed', support: { grade: 'red', caption: 'Unverified' }, crs: 'EPSG:2', unitSystem: 'imperial' });
    expect(h.built[0]!.fitNotes).toEqual([]);
    expect(page.notes).toBe(h.built[0]!.fitNotes);
  });
  it('saves the page on screen, byte for byte, while it is still the profile\'s sheet', async () => {
    await exportProfileSheet(request(() => source()));
    const page = await open().build(choice);
    await open().save(page, choice, () => false);
    expect(files).toEqual(['x.pdf']);
    expect(saved).toEqual([{ title: 'T' }]);
  });
  it('does not save a page of a profile that changed since it was made', async () => {
    let now = source();
    await exportProfileSheet(request(() => now));
    const page = await open().build(choice);
    now = source({ summary: { ...source().summary, name: 'Moved' } as never });
    await expect(open().save(page, choice, () => false)).rejects.toThrow('The profile changed since this page was made. Check the new page, then export.');
    expect([files, saved]).toEqual([[], []]);
  });
  it('a page made without the returns because they failed to read saves as shown, and the failure is logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let fails = true;
    const req = { ...request(() => source()), extras: async () => { if (fails) throw new Error('walk failed'); return {} as never; } };
    await exportProfileSheet(req);
    const page = await open().build(choice);
    expect(h.built[0]!.extras).toBeNull();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('profile sheet'), expect.any(Error));
    fails = false;
    await open().save(page, choice, () => false);
    expect(files).toEqual(['x.pdf']);
    warn.mockRestore();
  });
  it('says the returns could not be read when they fail only as Export is pressed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let fails = false;
    const req = { ...request(() => source()), extras: async () => { if (fails) throw new Error('walk failed'); return {} as never; } };
    await exportProfileSheet(req);
    const page = await open().build(choice);
    expect(h.built[0]!.extras).toEqual({});
    fails = true;
    await expect(open().save(page, choice, () => false)).rejects.toThrow('The returns, plan strip and crossings could not be read this time. Check the new page, then export.');
    expect(files).toEqual([]);
    warn.mockRestore();
  });
  it('stamps every page of one dialog with the time it opened, so the same settings make the same file', async () => {
    await exportProfileSheet(request(() => source()));
    const a = await open().build(choice), b = await open().build(choice);
    expect(h.built[0]!.generatedAt).toBe(h.built[1]!.generatedAt);
    expect(sameBytes(a.bytes, b.bytes)).toBe(true);
  });
  it('a unit that became unverified is not printed as feet', async () => {
    let now = source();
    await exportProfileSheet(request(() => now));
    now = source({ unitSystem: 'unverified' });
    await open().build(choice);
    expect(h.built[0]).toMatchObject({ unitSystem: 'unverified' });
  });
  it('a profile that is gone or refused makes no file', async () => {
    let gone = false;
    await exportProfileSheet(request(() => { if (gone) throw new ProfileExportRefusal('This profile is no longer open.'); return source(); }));
    const page = await open().build(choice);
    gone = true;
    await expect(open().save(page, choice, () => false)).rejects.toThrow('This profile is no longer open.');
    expect(files).toEqual([]);
  });
  it('hands the dialog the measurement its unexported details are held against', async () => {
    const draftOwner = {};
    await exportProfileSheet({ ...request(() => source()), draftOwner });
    expect(h.opened!.input.draftOwner).toBe(draftOwner);
    // The panel passes the measurement itself, which a closed scan or an imported session replaces.
    expect(readFileSync('src/ui/MeasurePanel.ts', 'utf8')).toMatch(/owner = this\._cb\.getProfileOwner\?\.\(s\.id\)[\s\S]*fields: owner\?\.sheet, draftOwner: owner,/);
    expect(readFileSync('src/app/measurePanelMount.ts', 'utf8')).toContain('getProfileOwner: (id) => viewer.measure.getMeasurements().find((m) => m.id === id),');
  });
  it('closing while the sheet is checked saves nothing', async () => {
    await exportProfileSheet(request(() => source()));
    const page = await open().build(choice);
    await open().save(page, choice, () => true);
    expect([files, saved]).toEqual([[], []]);
  });
  it('prints the workbench ground comparison it is handed, and none when there is none', async () => {
    const drawn = { scanName: 'scan' } as never;
    await exportProfileSheet({ ...request(() => source()), groundComparison: (s) => (s.id === 'p' ? drawn : null) });
    await open().build(choice);
    expect(h.built[0]!.groundComparison).toBe(drawn);
    await exportProfileSheet(request(() => source()));
    await open().build(choice);
    expect(h.built[1]!.groundComparison).toBeNull();
  });
  it('a comparison taken down while the sheet is made makes no page', async () => {
    let current: object | null = { scanName: 'scan' };
    await exportProfileSheet({ ...request(() => source()), groundComparison: () => { const c = current; current = null; return c as never; } });
    await expect(open().build(choice)).rejects.toThrow(/ground comparison changed while this page was made/);
    expect(files).toEqual([]);
  });
});
