/**
 * scanReportOrientation.ts: the page orientation of the scan report (PDF),
 * chosen beside its template in the Export panel. Module state for this tab,
 * as the sheet style is: never written to storage. Portrait until changed.
 */
export type ScanReportOrientation = 'portrait' | 'landscape';

let current: ScanReportOrientation = 'portrait';

/** The orientation the next scan report is printed in. */
export function scanReportOrientation(): ScanReportOrientation {
  return current;
}

export function setScanReportOrientation(o: ScanReportOrientation): void {
  current = o === 'landscape' ? 'landscape' : 'portrait';
}
