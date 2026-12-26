/**
 * sessionFlightPath.test.ts
 *
 * The shown flight path's geometry in the saved session: it round-trips, an
 * older file without it still opens with none, a malformed run is dropped,
 * and an over-cap path refuses the whole file rather than being trimmed.
 */
import { describe, it, expect } from 'vitest';
import { serializeSession, parseSession, MAX_SESSION_FLIGHT_PATH_POINTS } from '../src/io/session';
import type { InspectionSession, SessionFlightPath } from '../src/io/session';

function base(): Omit<InspectionSession, 'app' | 'kind' | 'version'> {
  return { upAxis: 'z', origin: [0, 0, 0], unitSystem: 'metric', views: [], measurements: [], annotations: [] };
}

const path: SessionFlightPath = {
  name: 'survey.csv',
  runs: [[0, 0, 0, 1, 1, 1, 2, 2, 2]],
  skipped: 1,
  skippedLines: [4],
};

describe('session flight path', () => {
  it('round-trips through serialize and parse', () => {
    const text = serializeSession({ ...base(), flightPath: path });
    expect(parseSession(text).flightPath).toEqual(path);
  });

  it('keeps the line to check, and drops one that is not two numbers', () => {
    const check = { lines: 2, line: 3, first: '1', next: '629.90' };
    const text = serializeSession({ ...base(), flightPath: { ...path, check } });
    expect(parseSession(text).flightPath?.check).toEqual(check);
    const unit = { lines: 1, line: 3, first: '100', next: '75 m' };
    expect(parseSession(serializeSession({ ...base(), flightPath: { ...path, check: unit } })).flightPath?.check).toEqual(unit);
    const long = { ...check, next: `75 ${'m'.repeat(200)}` };
    expect(parseSession(serializeSession({ ...base(), flightPath: { ...path, check: long } })).flightPath?.check?.next).toHaveLength(40);
    const bad = [{ first: 'Call this number' }, { next: '' }, { next: 'Call this number' }, { line: 0 }, { line: 1.5 }, { lines: '2' }, { first: '1'.repeat(40) }];
    for (const change of bad) {
      const doc = JSON.parse(text);
      Object.assign(doc.flightPath.check, change);
      const read = parseSession(JSON.stringify(doc)).flightPath;
      expect(read?.runs).toEqual(path.runs);
      expect(read?.check).toBeUndefined();
    }
  });

  it('an older session without the field loads with none, and writes none', () => {
    const text = serializeSession(base());
    expect(JSON.parse(text).flightPath).toBeUndefined();
    expect(parseSession(text).flightPath).toBeUndefined();
  });

  it('drops a run that is not a whole number of XYZ triples or holds a non-finite value', () => {
    const doc = JSON.parse(serializeSession({ ...base(), flightPath: path }));
    doc.flightPath.runs = [[0, 0, 0, 1, 1], [0, 0, 0, 1, 1, 'x'], [0, 0, 0, 1, 1, 1]];
    expect(parseSession(JSON.stringify(doc)).flightPath?.runs).toEqual([[0, 0, 0, 1, 1, 1]]);
  });

  it('drops the whole block when no run survives, or the name is blank', () => {
    const doc = JSON.parse(serializeSession({ ...base(), flightPath: path }));
    doc.flightPath.runs = [[0, 0]];
    expect(parseSession(JSON.stringify(doc)).flightPath).toBeUndefined();
    doc.flightPath.runs = path.runs;
    doc.flightPath.name = '  ';
    expect(parseSession(JSON.stringify(doc)).flightPath).toBeUndefined();
  });

  it('refuses the whole file when the path holds more positions than this viewer will load', () => {
    const doc = JSON.parse(serializeSession({ ...base(), flightPath: path }));
    const over = MAX_SESSION_FLIGHT_PATH_POINTS + 1;
    const run = new Array(over * 3).fill(0);
    doc.flightPath.runs = [run];
    expect(() => parseSession(JSON.stringify(doc))).toThrow(/positions/);
  });
});
