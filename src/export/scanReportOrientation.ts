/**
 * scanReportOrientation.ts: the page orientation and paper of the scan report
 * (PDF), chosen beside its template in the Export panel. Module state for this
 * tab, as the sheet style is: never written to storage. Portrait until changed.
 * The paper, until changed, is the paper of the browser's region on the map
 * sheet's rule (regionSheet): Letter where Letter is the office paper, A4
 * elsewhere.
 */
import { regionSheet } from '../ui/mapSheetKept';

export type ScanReportOrientation = 'portrait' | 'landscape';
export type ScanReportPaper = 'letter' | 'a4' | 'a3';

let current: ScanReportOrientation = 'portrait';
let paper: ScanReportPaper | null = null;

/** The orientation the next scan report is printed in. */
export function scanReportOrientation(): ScanReportOrientation {
  return current;
}

export function setScanReportOrientation(o: ScanReportOrientation): void {
  current = o === 'landscape' ? 'landscape' : 'portrait';
}

/** The paper the next scan report is printed on. */
export function scanReportPaper(): ScanReportPaper {
  return paper ?? (regionSheet() === 'a4' ? 'a4' : 'letter');
}

export function setScanReportPaper(p: ScanReportPaper): void {
  paper = p === 'a4' || p === 'a3' ? p : 'letter';
}
