/**
 * reviewFindingOwner.test.ts: a packaged finding names the scan its annotation
 * is owned by, and a saved view names every scan of the findings that open it.
 */
import { describe, it, expect } from 'vitest';
import { assembleReviewPackage } from '../src/review/assemblePackage';
import { buildReviewPackage } from '../src/review/buildPackage';
import { openReviewPackage } from '../src/review/openPackage';
import { planPackageViews, type FindingViewChoice } from '../src/review/packageViews';
import { findingSourceId } from '../src/review/findingSource';
import { parseSession, serializeSession, type InspectionSession } from '../src/io/session';

const camera = { position: [1, 0, 10], target: [1, 0, 0] };
const SNAPSHOT: FindingViewChoice = { kind: 'snapshot' };
const OVERVIEW: FindingViewChoice = { kind: 'existing', viewName: 'Overview' };

interface Note {
  readonly id: string;
  /** The scan's display name on the annotation. */
  readonly label?: string;
  /** The stable id of the scan that owns the annotation. */
  readonly owner?: string;
}

function sessionJson(notes: readonly Note[]): string {
  const annotations = notes.map((n) => ({
    id: n.id, title: n.id, type: 'issue', createdAt: 1, updatedAt: 1,
    localPosition: { x: 1, y: 2, z: 3 }, cameraState: camera,
    ...(n.label ? { layerId: n.label } : {}),
    ...(n.owner ? { owner: { layerId: n.owner, frame: 'source-local' } } : {}),
  }));
  return serializeSession({ upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [{ name: 'Overview', camera }], measurements: [], annotations } as unknown as Omit<InspectionSession, 'app' | 'kind' | 'version'>);
}

async function packaged(notes: readonly Note[], sources: ReadonlyArray<{ id: string; name: string }>, choice: FindingViewChoice = SNAPSHOT) {
  const assembled = await assembleReviewPackage({
    sessionJson: sessionJson(notes), title: 'Field report', project: {}, createdAt: '2026-12-25T00:00:00Z',
    generator: { app: 'OpenLiDARViewer', version: '0.7.3', commit: 'abc1234' },
    sources: sources.map((s) => ({ ...s, sha256: null, sha256Note: 'not computed', file: null })),
    includeScans: false, overview: null, report: null, attachmentBlob: () => undefined,
    findings: notes.map((n) => ({ id: n.id, choice })),
  });
  const { manifest } = await openReviewPackage((await buildReviewPackage(assembled.input)).blob);
  return { manifest, notes: assembled.notes.filter((n) => n.includes('names no scan')) };
}

const NORTH = { id: 'L-north', name: 'north.laz' };
const SOUTH = { id: 'L-south', name: 'south.laz' };

describe('the scan of a packaged finding', () => {
  it('is the owner of the annotation when the display name is a file name', async () => {
    const { manifest } = await packaged([{ id: 'n', label: 'north.laz', owner: 'L-north' }, { id: 's', label: 'south.laz', owner: 'L-south' }], [NORTH, SOUTH]);
    expect(manifest.findings.map((f) => f.sourceId)).toEqual(['L-north', 'L-south']);
    expect(manifest.views.map((v) => v.sourceIds)).toEqual([['L-north'], ['L-south']]);
  });

  it('is the owner when two scans share one display name', async () => {
    const { manifest } = await packaged([{ id: 'n', label: 'scan.laz', owner: 'L-north' }, { id: 's', label: 'scan.laz', owner: 'L-south' }], [{ ...NORTH, name: 'scan.laz' }, { ...SOUTH, name: 'scan.laz' }]);
    expect(manifest.findings.map((f) => f.sourceId)).toEqual(['L-north', 'L-south']);
  });

  it('is the owner when the display name equals the id of another scan', async () => {
    const { manifest } = await packaged([{ id: 'n', label: 'L-south', owner: 'L-north' }, { id: 's', label: 'south.laz', owner: 'L-south' }], [NORTH, SOUTH]);
    expect(manifest.findings.map((f) => f.sourceId)).toEqual(['L-north', 'L-south']);
  });

  it('does not depend on the order of the sources', async () => {
    const { manifest } = await packaged([{ id: 'n', label: 'north.laz', owner: 'L-north' }, { id: 's', label: 'south.laz', owner: 'L-south' }], [SOUTH, NORTH]);
    expect(manifest.findings.map((f) => f.sourceId)).toEqual(['L-north', 'L-south']);
  });

  it('is the only source for an annotation that names no owner', async () => {
    const { manifest, notes } = await packaged([{ id: 'old', label: 'north.laz' }], [NORTH]);
    expect(manifest.findings[0]!.sourceId).toBe('L-north');
    expect(notes).toEqual([]);
  });

  it('is not stated for an annotation that names no owner when two scans are packaged', async () => {
    const { manifest, notes } = await packaged([{ id: 'old', label: 'L-south' }], [NORTH, SOUTH]);
    expect(manifest.findings[0]!.sourceId).toBeUndefined();
    expect(manifest.views[0]!.sourceIds).toEqual(['L-north', 'L-south']);
    expect(notes).toEqual(['“old” names no scan: the package holds 2 scans and the annotation does not record which one it is on.']);
  });

  it('is not stated when the owner is not a packaged source, even with one source', async () => {
    const { manifest, notes } = await packaged([{ id: 'n', label: 'south.laz', owner: 'L-closed' }], [SOUTH]);
    expect(manifest.findings[0]!.sourceId).toBeUndefined();
    expect(notes).toEqual(['“n” names no scan: the scan it was made on is not among the packaged scans.']);
  });

  it('reads the owner, never the display name', () => {
    expect(findingSourceId({ owner: { layerId: 'L-north', frame: 'project' } }, ['L-south', 'L-north'])).toBe('L-north');
    expect(findingSourceId({ owner: { layerId: 'L-gone', frame: 'project' } }, ['L-north'])).toBeNull();
    expect(findingSourceId({}, ['L-north'])).toBe('L-north');
    expect(findingSourceId({}, ['L-north', 'L-south'])).toBeNull();
    expect(findingSourceId({}, [])).toBeNull();
  });
});

describe('the scans of a saved view that several findings open', () => {
  const two = [{ id: 'n', label: 'north.laz', owner: 'L-north' }, { id: 's', label: 'south.laz', owner: 'L-south' }];

  it('are the scans of all of its findings', async () => {
    const { manifest } = await packaged(two, [NORTH, SOUTH], OVERVIEW);
    expect(manifest.findings.map((f) => [f.sourceId, f.viewId])).toEqual([['L-north', 'view-1'], ['L-south', 'view-1']]);
    expect(manifest.views).toEqual([{ id: 'view-1', title: 'Overview', sourceIds: ['L-north', 'L-south'], sessionView: 0 }]);
  });

  it('are in source order whichever finding comes first', async () => {
    const { manifest } = await packaged([...two].reverse(), [NORTH, SOUTH], OVERVIEW);
    expect(manifest.views[0]!.sourceIds).toEqual(['L-north', 'L-south']);
  });

  it('are one scan when every finding of the view is on that scan', async () => {
    const { manifest } = await packaged([{ id: 'n1', owner: 'L-north' }, { id: 'n2', owner: 'L-north' }], [NORTH, SOUTH], OVERVIEW);
    expect(manifest.views[0]!.sourceIds).toEqual(['L-north']);
  });

  it('are one scan after the finding on the other scan is unticked', async () => {
    const { manifest } = await packaged([two[1]!], [NORTH, SOUTH], OVERVIEW);
    expect(manifest.views[0]!.sourceIds).toEqual(['L-south']);
  });

  it('are every packaged scan when one finding of the view names none', () => {
    const session = parseSession(sessionJson([{ id: 'n', owner: 'L-north' }, { id: 'old' }]));
    const p = planPackageViews(session, [{ id: 'n', sourceId: 'L-north', choice: OVERVIEW }, { id: 'old', choice: OVERVIEW }], ['L-north', 'L-south']);
    expect(p.views[0]!.sourceIds).toEqual(['L-north', 'L-south']);
  });

  it('are every packaged scan for a view kept on request, with or without a finding', () => {
    const session = parseSession(sessionJson([{ id: 'n', owner: 'L-north' }]));
    const p = planPackageViews(session, [{ id: 'n', sourceId: 'L-north', choice: OVERVIEW }], ['L-north', 'L-south'], ['Overview']);
    expect(p.views[0]!.sourceIds).toEqual(['L-north', 'L-south']);
  });
});
