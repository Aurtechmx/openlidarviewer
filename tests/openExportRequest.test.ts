/**
 * openExportRequest.test.ts: a surface without a route to the Export tab asks
 * for one product there, and the results shelf, which owns that route, opens
 * it. A listener that has gone is not called.
 */
import { describe, it, expect, vi } from 'vitest';
import { hasOpenExportListener, onOpenExportRequest, requestOpenExport } from '../src/app/results/openExportRequest';

describe('open export request', () => {
  it('reaches the listener with the product, and not after it has gone', () => {
    const open = vi.fn();
    const off = onOpenExportRequest(open);
    requestOpenExport('terrain-dem');
    expect(open).toHaveBeenCalledWith('terrain-dem');
    off();
    requestOpenExport('terrain-dem');
    expect(open).toHaveBeenCalledTimes(1);
  });

  it('says whether anything opened it', () => {
    expect(requestOpenExport('terrain-dem')).toBe(false);
    const off = onOpenExportRequest(() => {});
    expect(requestOpenExport('terrain-dem')).toBe(true);
    off();
  });

  it('says whether anything listens before a request is made', () => {
    expect(hasOpenExportListener()).toBe(false);
    const off = onOpenExportRequest(() => {});
    expect(hasOpenExportListener()).toBe(true);
    off();
    expect(hasOpenExportListener()).toBe(false);
  });
});
