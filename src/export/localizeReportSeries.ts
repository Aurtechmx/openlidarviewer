/**
 * localizeReportSeries.ts: a report series' words in the export language,
 * through the localizer the sheets share.
 */
import { REPORT_SERIES_TEXT, type ReportSeriesKey } from '../i18n/deliverables/reportSeries';
import { sheetLocalizer } from './localizeSheet';

export const reportSeriesWords = sheetLocalizer<ReportSeriesKey>(REPORT_SERIES_TEXT, { unverified: 'vUnverified' });
