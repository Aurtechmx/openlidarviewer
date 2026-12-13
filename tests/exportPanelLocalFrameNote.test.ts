import { describe, it, expect } from 'vitest';
import { crsLocalNoteText } from '../src/ui/ExportPanel';

describe('Export panel note for a scan without a usable CRS', () => {
  it('names a declared local frame instead of saying no CRS is recorded', () => {
    const t = crsLocalNoteText(false, 'Site grid 7');
    expect(t).toContain('local frame Site grid 7');
    expect(t).not.toContain('No CRS recorded');
    expect(crsLocalNoteText(true, 'Site grid 7')).toContain('rotated to Z-up');
  });
  it('keeps the no-CRS wording for a file with no CRS record', () => {
    expect(crsLocalNoteText(false)).toBe('No CRS recorded in the file. Coordinates are written unchanged from the source.');
  });
});
