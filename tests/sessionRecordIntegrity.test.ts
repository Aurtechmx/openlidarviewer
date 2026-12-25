import { describe, it, expect } from 'vitest';
import { parseSession } from '../src/io/session';
import { computeCivilProfileStats, profileSampleCovered } from '../src/render/measure/civilProfileStats';

function sessionText(body: { measurements?: unknown[]; annotations?: unknown[] }): string {
  return JSON.stringify({
    app: 'OpenLiDARViewer', kind: 'measurement-session', version: 8,
    upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [],
    measurements: body.measurements ?? [], annotations: body.annotations ?? [],
  });
}

const pin = (id: string, extra: Record<string, unknown> = {}) => ({
  id, title: 'Pin', note: '', type: 'note', createdAt: 1, updatedAt: 1, localPosition: { x: 0, y: 0, z: 0 }, ...extra,
});

describe('a measurement with a malformed vertex', () => {
  it('is not restored and the load notes name it', () => {
    const s = parseSession(sessionText({ measurements: [
      { id: 'a1', kind: 'area', name: 'Yard', closed: true, points: [[0, 0, 0], [10, 0, 0], [null, 10, 0], [0, 10, 0]] },
      { id: 'p1', kind: 'polyline', name: 'Fence', points: [[0, 0, 0], [5, 5, 0], [10, 0, 0, 'x'], [20, 0, 0]] },
      { id: 'd1', kind: 'distance', name: 'Ok', points: [[0, 0, 0], [1, 0, 0]] },
    ] }));
    expect(s.measurements.map((m) => m.id)).toEqual(['d1']);
    expect(s.loadNotes).toEqual([
      'Measurement “Yard” was not restored: one of its points is not three numbers.',
      'Measurement “Fence” was not restored: one of its points is not three numbers.',
    ]);
  });

  it('leaves a record below the minimum point count dropped without a note, as before', () => {
    const s = parseSession(sessionText({ measurements: [{ id: 'd1', kind: 'distance', name: 'Short', points: [[0, 0, 0]] }] }));
    expect(s.measurements).toEqual([]);
    expect(s.loadNotes).toBeUndefined();
  });
});

describe('a measurement of a kind this version does not read', () => {
  const odd = (id: string, name?: string) => ({ id, kind: 'futurekind', ...(name ? { name } : {}), points: [[0, 0, 0], [1, 0, 0]] });
  const ok = { id: 'd1', kind: 'distance', name: 'Ok', points: [[0, 0, 0], [1, 0, 0]] };

  it('is left out and named in the load notes', () => {
    const s = parseSession(sessionText({ measurements: [odd('x', 'Spiral'), ok] }));
    expect(s.measurements.map((m) => m.id)).toEqual(['d1']);
    expect(s.loadNotes).toEqual(['Measurement “Spiral” was not restored: this version does not read its kind.']);
  });

  it('is counted when it has no name', () => {
    expect(parseSession(sessionText({ measurements: [odd('x')] })).loadNotes).toEqual(['1 measurement was not restored: this version does not read its kind.']);
  });

  it('is counted in one note when there are several', () => {
    const s = parseSession(sessionText({ measurements: [odd('x', 'Spiral'), ok, odd('y')] }));
    expect(s.loadNotes).toEqual(['2 measurements were not restored: this version does not read their kinds.']);
  });
});

describe('duplicate ids in one session file', () => {
  it('keeps the first annotation id and gives a later duplicate a fresh one', () => {
    const s = parseSession(sessionText({ annotations: [pin('DUP'), pin('DUP'), pin('other')] }));
    expect(s.annotations).toHaveLength(3);
    expect(s.annotations[0].id).toBe('DUP');
    expect(s.annotations[1].id).not.toBe('DUP');
    expect(new Set(s.annotations.map((a) => a.id)).size).toBe(3);
  });

  it('keeps the first measurement id; an annotation link keeps pointing at it', () => {
    const s = parseSession(sessionText({
      measurements: [
        { id: 'M', kind: 'distance', name: 'First', points: [[0, 0, 0], [1, 0, 0]] },
        { id: 'M', kind: 'distance', name: 'Second', points: [[0, 0, 0], [2, 0, 0]] },
      ],
      annotations: [pin('a', { linkedMeasurementId: 'M' })],
    }));
    expect(s.measurements[0]).toMatchObject({ id: 'M', name: 'First' });
    expect(s.measurements[1].name).toBe('Second');
    expect(s.measurements[1].id).not.toBe('M');
    expect(s.annotations[0].linkedMeasurementId).toBe('M');
  });
});

describe('profile station counts', () => {
  const profile = (counts: unknown[]) => parseSession(sessionText({ measurements: [{
    id: 'pr', kind: 'profile', name: 'Section', points: [[0, 0, 0], [20, 0, 0]],
    profileChart: [0, 10, 20].map((distance, i) => {
      const s: Record<string, unknown> = { distance, height: [0, 500, 0][i] };
      if (counts[i] !== undefined) s.count = counts[i];
      return s;
    }),
  }] })).measurements[0].profileChart!;

  it('reads a negative or fractional count as a gap', () => {
    expect(profile([2, -1, 2]).map((s) => s.count)).toEqual([2, 0, 2]);
    expect(profile([2, 1.5, 2]).map((s) => s.count)).toEqual([2, 0, 2]);
  });

  it('keeps an absent count absent', () => {
    expect(profile([undefined, undefined, undefined]).every((s) => !('count' in s))).toBe(true);
  });

  it('gives 2 of 3 measured, no relief, no max grade and one interior gap', () => {
    const stats = computeCivilProfileStats(profile([2, -1, 2]));
    expect(stats.coverage).toBeCloseTo(2 / 3);
    expect(stats.reliefSpan).toBe(0);
    expect(stats.maxGrade).toBeNull();
    expect(stats.meanGradeGaps).toBe(1);
  });

  it('treats a negative count as a gap in the shared predicate', () => {
    expect(profileSampleCovered({ distance: 0, height: 5, count: -1 })).toBe(false);
    expect(profileSampleCovered({ distance: 0, height: 5 })).toBe(true);
    expect(profileSampleCovered({ distance: 0, height: 5, count: 3 })).toBe(true);
  });
});
