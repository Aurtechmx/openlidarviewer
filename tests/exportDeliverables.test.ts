/**
 * exportDeliverables.test.ts
 *
 * `onExport`/`onExportReport` are fire-and-forget (`() => void`): the host's
 * real async work runs behind them with nothing this module can await. A
 * rapid double-click on a format button or the Report PDF button fired the
 * callback twice with the control never disabling. This locks
 * the duplicate-trigger guard: a second click while the first is still
 * guarded is dropped, and the control(s) re-enable once the guard elapses —
 * or immediately, when the callback does return a promise to await.
 */
import { describe, it, expect, vi } from 'vitest';
import { installFakeDom } from './support/measurePanelDom';
import { buildExportDeliverables } from '../src/ui/export/exportDeliverables';
import { DEFAULT_TEMPLATE_ID } from '../src/report/ReportTemplates';
import { scanReportOrientation, scanReportPaper, setScanReportOrientation, setScanReportPaper } from '../src/export/scanReportOrientation';

installFakeDom();

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const q = (root: any, sel: string): any => root.querySelector(sel);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const qAll = (root: any, sel: string): any[] => root.querySelectorAll(sel);

const noop = (): void => {};

describe('buildExportDeliverables: duplicate-click guard', () => {
  it('disables the clicked format button immediately, drops a duplicate click, then releases', () => {
    vi.useFakeTimers();
    let calls = 0;
    const { element } = buildExportDeliverables({
      onExport: () => { calls++; },
      onExportImage: noop,
      onExportReport: noop,
    });
    const plyBtn = q(element, '.olv-export-btn'); // first format button
    expect(plyBtn.disabled).toBe(false);

    plyBtn.click();
    expect(calls).toBe(1);
    expect(plyBtn.disabled).toBe(true); // guards the literal rapid double-click

    plyBtn.click(); // duplicate click while still guarded
    expect(calls, 'a duplicate click must not fire a second, concurrent export').toBe(1);

    vi.runAllTimers();
    expect(plyBtn.disabled).toBe(false);

    plyBtn.click(); // a later, separate click still works
    expect(calls).toBe(2);
    vi.useRealTimers();
  });

  it('releases the guard as soon as a Promise-returning callback settles, not on the fixed timer', async () => {
    let resolveExport: () => void = () => {};
    const pending = new Promise<void>((resolve) => { resolveExport = resolve; });
    const { element } = buildExportDeliverables({
      onExport: () => pending as unknown as void,
      onExportImage: noop,
      onExportReport: noop,
    });
    const plyBtn = q(element, '.olv-export-btn');
    plyBtn.click();
    expect(plyBtn.disabled).toBe(true);
    await Promise.resolve();
    // Still disabled — the real async work has not resolved yet.
    expect(plyBtn.disabled).toBe(true);
    resolveExport();
    await Promise.resolve();
    await Promise.resolve();
    expect(plyBtn.disabled).toBe(false);
  });

  it('disables the Scan report (PDF) button AND the template select while a report runs, and drops a duplicate click', () => {
    vi.useFakeTimers();
    let calls = 0;
    const { element, setImageExportEnabled } = buildExportDeliverables({
      onExport: noop,
      onExportImage: noop,
      onExportReport: () => { calls++; },
    });
    setImageExportEnabled(true); // the report button + select start disabled
    const select = q(element, '.olv-report-select');
    select.value = DEFAULT_TEMPLATE_ID;
    const reportBtn = qAll(element, '.olv-export-btn').find((b) => b.textContent === 'Scan report (PDF)');
    expect(reportBtn.disabled).toBe(false);

    reportBtn.click();
    expect(calls).toBe(1);
    expect(reportBtn.disabled).toBe(true);
    expect(select.disabled, 'the shared template picker must guard too').toBe(true);

    reportBtn.click(); // duplicate click while the first report is still running
    expect(calls, 'a duplicate click must not start a second, concurrent report').toBe(1);

    vi.runAllTimers();
    expect(reportBtn.disabled).toBe(false);
    expect(select.disabled).toBe(false);
    vi.useRealTimers();
  });

  it('holds the Scan report (PDF) guard until a slow report settles, past the fixed window', async () => {
    vi.useFakeTimers();
    let calls = 0;
    let finish: () => void = () => {};
    const { element, setImageExportEnabled } = buildExportDeliverables({
      onExport: noop,
      onExportImage: noop,
      onExportReport: () => {
        calls++;
        return new Promise<void>((resolve) => { finish = resolve; });
      },
    });
    setImageExportEnabled(true);
    const select = q(element, '.olv-report-select');
    select.value = DEFAULT_TEMPLATE_ID;
    const reportBtn = qAll(element, '.olv-export-btn').find((b) => b.textContent === 'Scan report (PDF)');

    reportBtn.click();
    vi.advanceTimersByTime(10_000); // far past the fixed window; the report is still running
    expect(reportBtn.disabled).toBe(true);
    expect(reportBtn.textContent, 'the button says it is working').toBe('Building report…');
    reportBtn.click();
    expect(calls, 'a click while the report runs must not start a second one').toBe(1);

    finish();
    await vi.runAllTimersAsync();
    expect(reportBtn.disabled).toBe(false);
    expect(reportBtn.textContent).toBe('Scan report (PDF)');
    expect(select.disabled).toBe(false);
    vi.useRealTimers();
  });

  it('re-enables the control when the export fails, so the user can retry', async () => {
    let calls = 0;
    const { element } = buildExportDeliverables({
      onExport: () => { calls++; return Promise.reject(new Error('disk full')); },
      onExportImage: noop,
      onExportReport: noop,
    });
    const plyBtn = q(element, '.olv-export-btn');
    plyBtn.click();
    expect(plyBtn.disabled).toBe(true);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(plyBtn.disabled).toBe(false);
    plyBtn.click();
    expect(calls).toBe(2);
  });

  it('drops a second click on an image export while the first is still running', async () => {
    let calls = 0;
    let finish: () => void = () => {};
    const { element, setImageExportEnabled } = buildExportDeliverables({
      onExport: noop,
      onExportImage: () => {
        calls++;
        return new Promise<void>((resolve) => { finish = resolve; });
      },
      onExportReport: noop,
    });
    setImageExportEnabled(true);
    const heightBtn = qAll(element, '.olv-export-btn').find((b) => b.textContent === 'Height map');
    heightBtn.click();
    heightBtn.click();
    expect(calls, 'a double click must start one image export').toBe(1);
    expect(heightBtn.disabled).toBe(true);
    finish();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(heightBtn.disabled).toBe(false);
  });
});

describe('buildExportDeliverables: image button tooltips', () => {
  it('say in plain words what colours each image', () => {
    const { element } = buildExportDeliverables({ onExport: noop, onExportImage: noop, onExportReport: noop });
    // Before a scan loads each title ends with the reason the button is off.
    const title = (label: string): string => String(qAll(element, '.olv-export-btn').find((b) => b.textContent === label)?.title).replace(/ \(load a scan first\)$/, '');
    expect(title('Height map')).toBe('Colours the image by elevation, whatever colour mode the view uses.');
    expect(title('Intensity')).toBe('Colours the image by return intensity. Disabled on clouds without an intensity channel.');
    expect(title('Class map')).toBe('Colours the image by point class, such as ground, vegetation and buildings. Disabled on clouds without a classification channel.');
  });
});

describe('the scan report orientation', () => {
  it('offers Portrait and Landscape, opens on the one kept for this tab, and keeps a change', () => {
    setScanReportOrientation('portrait');
    const first = buildExportDeliverables({ onExport: noop, onExportImage: noop, onExportReport: noop });
    first.setImageExportEnabled(true);
    const sel = q(first.element, '.olv-report-orientation');
    expect(qAll(sel, 'option').map((o) => [o.value, o.textContent])).toEqual([['portrait', 'Portrait'], ['landscape', 'Landscape']]);
    expect(sel.value).toBe('portrait');
    expect(sel.disabled).toBe(false);
    sel.value = 'landscape';
    sel.dispatchEvent(new Event('change'));
    expect(scanReportOrientation()).toBe('landscape');
    const again = buildExportDeliverables({ onExport: noop, onExportImage: noop, onExportReport: noop });
    expect(q(again.element, '.olv-report-orientation').value).toBe('landscape');
    setScanReportOrientation('portrait');
  });

  it('is disabled with the report button until a scan is loaded', () => {
    const { element, setImageExportEnabled } = buildExportDeliverables({ onExport: noop, onExportImage: noop, onExportReport: noop });
    expect(q(element, '.olv-report-orientation').disabled).toBe(true);
    setImageExportEnabled(true);
    expect(q(element, '.olv-report-orientation').disabled).toBe(false);
  });
});

describe('the scan report paper', () => {
  it('offers Letter, A4 and A3, opens on the one kept for this tab, and keeps a change', () => {
    setScanReportPaper('letter');
    const first = buildExportDeliverables({ onExport: noop, onExportImage: noop, onExportReport: noop });
    first.setImageExportEnabled(true);
    const sel = q(first.element, '.olv-report-paper');
    expect(sel.getAttribute('aria-label')).toBe('PDF report paper size');
    expect(qAll(sel, 'option').map((o) => [o.value, o.textContent])).toEqual([['letter', 'Letter'], ['a4', 'A4'], ['a3', 'A3']]);
    expect(sel.value).toBe('letter');
    expect(sel.disabled).toBe(false);
    sel.value = 'a4';
    sel.dispatchEvent(new Event('change'));
    expect(scanReportPaper()).toBe('a4');
    const again = buildExportDeliverables({ onExport: noop, onExportImage: noop, onExportReport: noop });
    expect(q(again.element, '.olv-report-paper').value).toBe('a4');
    const sel2 = q(again.element, '.olv-report-paper');
    sel2.value = 'a3';
    sel2.dispatchEvent(new Event('change'));
    expect(scanReportPaper()).toBe('a3');
    setScanReportPaper('letter');
  });

  it('is disabled with the report button until a scan is loaded', () => {
    const { element, setImageExportEnabled } = buildExportDeliverables({ onExport: noop, onExportImage: noop, onExportReport: noop });
    expect(q(element, '.olv-report-paper').disabled).toBe(true);
    setImageExportEnabled(true);
    expect(q(element, '.olv-report-paper').disabled).toBe(false);
  });
});
