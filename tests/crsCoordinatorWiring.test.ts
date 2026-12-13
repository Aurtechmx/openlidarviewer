/**
 * The CRS coordinator's wiring in main.ts, read as code (comments do not
 * count): the Inspector's suggestion and checksum notices, the toast and the
 * frame-change summaries are all handed over. A trailing line comment placed
 * mid-line once commented them out, and the "Retry checksum" / "Confirm
 * header CRS" notice never appeared.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** The createCrsCoordinator call in main.ts with every trailing line comment removed. */
function coordinatorCall(): string {
  const src = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
    .split('\n').map((l) => l.replace(/(^|\s)\/\/ .*$/, '')).join('\n');
  const at = src.indexOf('createCrsCoordinator({');
  return src.slice(at, src.indexOf('\n});', at));
}

describe('main.ts hands the CRS coordinator its surfaces', () => {
  it('wires the checksum notice, the suggestion notice, the toast and the frame-change summaries', () => {
    const call = coordinatorCall();
    expect(call).toContain('showIdentityCheck: (c, a) => inspector.setCrsIdentityCheck(c, a)');
    expect(call).toContain('showSuggestion: (s, a) => inspector.setCrsSuggestion(s, a)');
    expect(call).toContain('notify: (m, a) => appToast().show(m, a)');
    expect(call).toContain('onFrameChange: [');
    expect(call).toMatch(/onOverrideApplied: \(\) => \{[^}]*refreshRunRefusal\(\); refreshCompareRefusal\(\); \}/);
  });
});
