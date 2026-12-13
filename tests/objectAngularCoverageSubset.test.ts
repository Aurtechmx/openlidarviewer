/**
 * Angular coverage counts the direction bins the measured points hit. When the
 * object report measures a strided subset of the loaded points, sparse bins
 * drop out and the figure reads lower than on every loaded point. The report
 * cannot reach the loaded points where it measures, so the panel and the
 * report PDF say that angular coverage comes from the subset and can read
 * much lower.
 */

import { describe, it, expect, beforeAll } from 'vitest';
import { objectMetrics } from '../src/terrain/objectMetrics';
import { spaceMetrics } from '../src/terrain/spaceMetrics';
import { noteText } from '../src/terrain/space/spaceReportLayout';
import { SPACE_REPORT_TEXT } from '../src/i18n/deliverables/spaceReport';
import { FakeEl } from './support/objectPanelDom';

function flatten(root: FakeEl, acc: FakeEl[] = []): FakeEl[] {
  acc.push(root);
  for (const c of root.children) flatten(c, acc);
  return acc;
}

/**
 * A dense flat block plus a few isolated points spread over the sphere around
 * it. Every point is loaded; a stride-17 gather keeps the block and loses most
 * of the isolated points, so it hits fewer direction bins.
 */
function blockWithSparseShell(): Float32Array {
  const t: number[] = [];
  for (let x = 0; x < 60; x++) for (let y = 0; y < 60; y++) t.push(x * 0.1 - 3, y * 0.1 - 3, (x + y) % 3 * 0.01);
  for (let i = 0; i < 200; i++) {
    const lon = (i * 2.399963) % (2 * Math.PI);
    const z = 1 - (2 * (i + 0.5)) / 200;
    const r = Math.sqrt(1 - z * z);
    t.push(5 * r * Math.cos(lon), 5 * r * Math.sin(lon), 5 * z);
  }
  return Float32Array.from(t);
}

function stride(pos: Float32Array, k: number): Float32Array {
  const out: number[] = [];
  for (let i = 0; i < pos.length / 3; i += k) out.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
  return Float32Array.from(out);
}

beforeAll(() => {
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new FakeEl(tag),
  };
});

describe('angular coverage on a strided subset', () => {
  const all = blockWithSparseShell();
  const subset = stride(all, 17);
  const loaded = all.length / 3;

  it('reads lower on the subset than on every loaded point', () => {
    const full = objectMetrics(all).completenessPct;
    const part = objectMetrics(subset).completenessPct;
    expect(full - part).toBeGreaterThan(15);
  });

  it('the object caveats say angular coverage comes from the subset and can read much lower', () => {
    const s = spaceMetrics(subset, { upAxis: 'z', spaceKind: 'object', sourcePointCount: loaded });
    expect(s.reasons.join(' ')).toMatch(/Angular coverage is counted on the same subset and can read much lower/);
    expect(s.notes?.some((n) => n.code === 'angular-subset')).toBe(true);
  });

  it('an object measured on every loaded point carries no subset caveat for angular coverage', () => {
    const s = spaceMetrics(all, { upAxis: 'z', spaceKind: 'object', sourcePointCount: loaded });
    expect(s.reasons.join(' ')).not.toMatch(/Angular coverage/);
  });

  it('an interior report, which has no angular coverage, does not mention it', () => {
    const s = spaceMetrics(subset, { upAxis: 'z', spaceKind: 'interior', sourcePointCount: loaded });
    expect(s.reasons.join(' ')).not.toMatch(/Angular coverage/);
  });

  it('every export language states the caveat in the report', () => {
    const s = spaceMetrics(subset, { upAxis: 'z', spaceKind: 'object', sourcePointCount: loaded });
    const note = s.notes!.find((n) => n.code === 'angular-subset')!;
    for (const lang of ['en', 'es', 'pt', 'fr', 'de'] as const) {
      const cat = SPACE_REPORT_TEXT[lang];
      const text = noteText(note, { t: (k: string) => (cat as Record<string, string>)[k], i0: (v: number) => String(v) } as never);
      expect(text, lang).toBe((cat as Record<string, string>).noteAngularSubset);
      expect(text.length, lang).toBeGreaterThan(20);
    }
  });

  it('the panel point-count hint names angular coverage as measured on the subset', async () => {
    const { ObjectPanel } = await import('../src/ui/ObjectPanel');
    const s = spaceMetrics(subset, { upAxis: 'z', spaceKind: 'object', sourcePointCount: loaded });
    const panel = new ObjectPanel();
    panel.showObject(objectMetrics(subset, { sourcePointCount: loaded }), s, null);
    const titles = flatten(panel.element as unknown as FakeEl).map((e) => e.title).filter(Boolean).join(' ');
    expect(titles).toMatch(/angular coverage are counted on|angular coverage is counted on/i);
  });
});
