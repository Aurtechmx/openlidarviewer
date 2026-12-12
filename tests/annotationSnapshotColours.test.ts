/**
 * tests/annotationSnapshotColours.test.ts
 *
 * A screenshot's annotation markers are drawn from the same colours, number
 * colour and weight as the markers on screen, in whichever theme is showing.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { annotationSnapshotCss } from '../src/render/annotate/AnnotationOverlay';

const css = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', '70-measurement-panels.css'), 'utf8');
const tokens = readFileSync(join(import.meta.dirname, '..', 'src', 'styles', '01-tokens.css'), 'utf8');
const tokenValue = (name: string): string => new RegExp(`${name}:\\s*([^;]+);`).exec(tokens)![1]!.trim();

describe('the screenshot marker style', () => {
  it('takes the warning and issue colours from the theme on screen', () => {
    const out = annotationSnapshotCss((name) => ({ '--rating-good': '#f2cf86', '--rating-weak': '#ffabab' })[name] ?? '');
    expect(out).toContain('.olv-anno-warning .olv-anno-disc{fill:#f2cf86}');
    expect(out).toContain('.olv-anno-issue .olv-anno-disc{fill:#ffabab}');
  });

  it('falls back to the base tokens when no theme can be read', () => {
    const out = annotationSnapshotCss(() => '');
    expect(out).toContain(`.olv-anno-warning .olv-anno-disc{fill:${tokenValue('--rating-good')}}`);
    expect(out).toContain(`.olv-anno-issue .olv-anno-disc{fill:${tokenValue('--rating-weak')}}`);
  });

  it('matches the on-screen number colour, weight and the fixed type colours', () => {
    const out = annotationSnapshotCss(() => '');
    expect(css).toMatch(/\.olv-anno-num \{\s*font-size: var\(--text-sm\); font-weight: 600;/);
    expect(out).toContain(`font-size:${tokenValue('--text-sm')};font-weight:600}`);
    expect(out).not.toContain('{fill:#fff}');
    expect(out).toContain('.olv-anno-issue .olv-anno-num{fill:#06121a}');
    for (const type of ['note', 'info']) {
      const onScreen = new RegExp(`\\.olv-anno-${type} \\.olv-anno-disc \\{ fill: (#[0-9a-f]+); \\}`).exec(css)![1];
      expect(out).toContain(`.olv-anno-${type} .olv-anno-disc{fill:${onScreen}}`);
    }
  });
});
