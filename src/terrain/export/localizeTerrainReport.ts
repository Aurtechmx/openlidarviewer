/**
 * localizeTerrainReport.ts: the terrain report's content in the export
 * language.
 *
 * Works on the English content, row by row. Names, CRS and datum text, file
 * digests, method ids, versions and times are copied from the record they came
 * from, so a scan called "Good" keeps its name. When any sentence has no
 * translation the whole report stays in English and its provenance says so: a
 * report is never half translated.
 */
import { languageInfo } from '../../i18n/languages';
import { ENGLISH, type ExportLocale } from '../../i18n/exportLocale';
import { LOCAL_UNIT_NAMES } from '../../geo/CrsOverrideStore';
import { kv, type ExportProvenance } from './exportProvenance';
import { crsSourceFrom } from '../../i18n/deliverables/terrainReport';
import { crsNameAndCode, crsSourceSentence, isCrsSourceKind, splitCrsSource, verticalDatumNamed, type CrsOriginRecord } from '../../science/crsOrigin';
import { areaBasisIn } from './localizeAreaBasis';
import { englishFallbackWords, reportWords, type ReportWords } from './reportWords';
import type { TerrainReportContent, TerrainReportRow } from './terrainReportContent';

interface LocalizedTerrainReport {
  readonly content: TerrainReportContent;
  /** The words the report is drawn with: the language asked for, or English. */
  readonly words: ReportWords;
  /** The first English text with no translation, or null. */
  readonly missed: string | null;
}

class Untranslated extends Error {}
const need = (got: string | null, text: string): string => {
  if (got === null) throw new Untranslated(text);
  return got;
};

/** `First: rest`, the first part a word of one field. */
function pair(text: string, prefix: string, w: ReportWords): string {
  const i = text.indexOf(': ');
  const head = i < 0 ? text : text.slice(0, i);
  const said = need(w.word(prefix, head), text);
  if (i < 0) return said;
  const rest = text.slice(i + 2);
  return w.say('X_pair', { u_a: said, u_b: need(w.translate(rest), rest) });
}

/** The names the program itself gives a scan with no coordinate system. */
const OWN_CRS_NAMES: Readonly<Record<string, 'CRS_noneKnown' | 'CRS_local' | 'CRS_localMetre' | 'CRS_localUsFoot' | 'CRS_localFoot'>> = {
  'CRS unknown': 'CRS_noneKnown',
  'Local coordinates (no CRS)': 'CRS_local',
  [LOCAL_UNIT_NAMES.metre]: 'CRS_localMetre',
  [LOCAL_UNIT_NAMES['us-survey-foot']]: 'CRS_localUsFoot',
  [LOCAL_UNIT_NAMES.foot]: 'CRS_localFoot',
};

/**
 * The CRS origin row, rebuilt from the record's fields in the export language
 * with the same parts as crsSourceSentence: the CRS, where it came from, the
 * vertical datum, and the two units of a code the source contradicts. Names,
 * codes and catalogue labels are copied.
 */
export function localizedCrsOrigin(o: CrsOriginRecord, w: ReportWords): string {
  const lang = w.locale.lang;
  const from = (source: string): string => {
    const { kind, label } = splitCrsSource(source);
    if (!isCrsSourceKind(kind)) throw new Untranslated(source);
    const words = `${crsSourceFrom(lang, kind)}${label ? ` (${label})` : ''}`;
    return kind === 'catalog-tile' ? w.say('X_crsNotFile', { u_f: words }) : words;
  };
  // The program's own names are translated; a name read from a file is copied.
  const own = o.epsg === 'unknown' ? OWN_CRS_NAMES[o.name] : undefined;
  const crs = own ? w.say(own) : crsNameAndCode(o.name, o.epsg) ?? w.say('CRS_unknown');
  const horizontal = o.source !== 'unknown'
    ? w.say('X_crsFrom', { u_c: crs, u_f: from(o.source) })
    : o.name === 'unknown' && o.epsg === 'unknown' ? w.say('CRS_unknown') : w.say('X_crsNoSource', { u_c: crs });
  let vertical: string;
  if (o.verticalDatum === 'unknown') vertical = w.say('crsNoVertical');
  else {
    const source = o.verticalSource === o.source
      ? w.say(splitCrsSource(o.source).kind === 'catalog-tile' ? 'CRS_sameEntry' : 'CRS_sameSource')
      : o.verticalSource === 'unknown' ? w.say('CRS_notRecorded') : from(o.verticalSource);
    vertical = w.say('X_crsVerticalFrom', { u_d: verticalDatumNamed(o.verticalDatum), u_f: source });
  }
  const line = w.say('X_crsOrigin', { u_h: horizontal, u_v: vertical });
  if (!o.unitConflict) return line;
  const said = /^(\S+) is defined in (.+), but the source gives its coordinates in (.+)\.$/.exec(o.unitConflict);
  if (!said) throw new Untranslated(o.unitConflict);
  const unit = (text: string): string => {
    const metres = /^a unit of (\S+) m$/.exec(text)?.[1];
    return metres === undefined ? need(w.word('CU', text), text) : w.say('CU_factor', { n: metres });
  };
  return w.say('X_crsUnits', { u_o: line, c_code: said[1]!, u_a: unit(said[2]!), u_b: unit(said[3]!) });
}

function scopedEvidence(p: ExportProvenance, text: string, w: ReportWords): string {
  const s = p.scopedEvidence;
  const m = /^.+?; baseline .+? → effective (.+); study .+?$/s.exec(text);
  if (!s || !m) throw new Untranslated(text);
  return w.say('X_scopedLine', {
    u_s: need(w.word('RS', s.resolutionState), text),
    u_b: s.baselineEvidence ?? w.say('EV_unregistered'),
    u_e: s.effectiveEvidence ?? (m[1] === 'unregistered' ? w.say('EV_unregistered') : need(w.translate(m[1]!), m[1]!)),
    u_y: s.matchedScopedStudy ?? w.say('EV_none'),
  });
}

/**
 * A CRS value as the English stamp wrote it: `placed` as it is, or, in a
 * local-frame report, "source CRS <placed>, not placed (local frame)". `said`
 * is `placed` in the export language.
 */
function crsValue(english: string, placed: string, said: string, w: ReportWords): string {
  if (english === placed) return said;
  if (english === reportWords().say('X_crsNotPlaced', { u_c: placed })) return w.say('X_crsNotPlaced', { u_c: said });
  throw new Untranslated(english);
}

/** A vertical datum as the English stamp wrote it: plain, or recentred in a local-frame report. */
function datumValue(english: string, p: ExportProvenance, w: ReportWords): string {
  if (english === p.verticalDatum) return english;
  if (english === reportWords().say('X_datumNotPlaced', { u_d: p.verticalDatum })) return w.say('X_datumNotPlaced', { u_d: p.verticalDatum });
  throw new Untranslated(english);
}

/** The application and its version, which can be unknown. */
const software = (text: string, w: ReportWords): string => text.replace(/ unknown$/, () => ` ${w.say('unknown')}`);

/** The analysed basis: a run read inside an area from its own record, any other from its rows. */
function basisValue(value: string, p: ExportProvenance, w: ReportWords): string {
  return p.analysedBasis?.area ? areaBasisIn(p.analysedBasis.area, w) : need(w.translate(value), value);
}

/** A provenance value by its English key. */
function provenanceValue(key: string, value: string, p: ExportProvenance, w: ReportWords): string {
  const tr = (): string => need(w.translate(value), value);
  switch (key) {
    case 'Software': return software(value, w);
    case 'Metric version': return value === 'unknown' ? tr() : value;
    case 'Methods': return w.translate(value) ?? value;
    case 'Generated': case 'Source realization': case 'Target realization':
      return value;
    case 'Source': return p.source === null ? tr() : value;
    // The publisher's own wording, copied as it is.
    case 'Source credit': return value;
    case 'Horizontal CRS': return p.crsKnown ? crsValue(value, p.horizontalCrs, p.horizontalCrs, w) : tr();
    case 'Vertical datum': return p.datumKnown ? datumValue(value, p, w) : tr();
    case 'Coverage': case 'Data basis': return need(w.word('COV', value), value);
    case 'Analysed basis': return basisValue(value, p, w);
    case 'Interpretation': return need(w.word('IL', value), value);
    case 'Source SHA-256': return p.sourceSha256 !== null ? value : tr();
    case 'Input SHA-256': return p.analysisInputSha256 !== null ? value : tr();
    case 'CRS origin': return crsValue(value, crsSourceSentence(p.crsOrigin), localizedCrsOrigin(p.crsOrigin, w), w);
    case 'Contour interval': {
      const m = /^(\S+) (m|US ft|ft|units)$/.exec(value);
      return m ? `${w.num(m[1]!)} ${w.word('UNIT', m[2]!)}` : tr();
    }
    case 'Contour style': return need(w.word('ST', value), value);
    case 'Lines simplified less': return w.num(value);
    case 'Surface quality': return need(w.word('SQ', value), value);
    case 'Export readiness': return pair(value, 'ER', w);
    case 'Transform operation': return value.startsWith('no transform') ? tr() : value;
    case 'Coordinate epoch': return w.num(value);
    case 'Scoped evidence': return scopedEvidence(p, value, w);
    case 'Export permit': return value.split(': ').map((s) => need(w.word('PERMIT', s), s)).join(': ');
    default: return tr();
  }
}

/** One `Key  Value` line of the stamp. */
function provenanceLine(line: string, p: ExportProvenance, w: ReportWords): string {
  const m = /^(.+?) {2,}(.+)$/s.exec(line);
  if (!m) throw new Untranslated(line);
  const key = m[1]!;
  return kv(need(w.translate(key), key), provenanceValue(key, m[2]!, p, w));
}

function rowValue(row: TerrainReportRow, p: ExportProvenance, w: ReportWords): string {
  const v = row.value;
  const tr = (): string => need(w.translate(v), v);
  switch (row.label) {
    case 'Scan': return p.source === null ? tr() : v;
    case 'Horizontal CRS': return p.crsKnown ? crsValue(v, p.horizontalCrs, p.horizontalCrs, w) : tr();
    case 'Vertical datum': return p.datumKnown ? datumValue(v, p, w) : tr();
    case 'Generated': return v;
    case 'Software': return software(v, w);
    case 'Verdict': return pair(v, 'SQ', w);
    case 'Surface quality': return need(w.word('SQ', v), v);
    case 'Export readiness': return pair(v, 'ER', w);
    case 'Grid extent walked': case 'Data basis': return need(w.word('COV', v), v);
    case 'Analysed basis': return basisValue(v, p, w);
    case 'Interpretation level': return need(w.word('IL', v), v);
    case 'Terrain complexity': return need(w.word('CX', v), v);
    case 'Volumetric point density (all returns, bounding box)':
    case 'Areal point density (all returns, header footprint)': return need(w.word('DE', v), v);
    case 'Ground visibility': return need(w.word('GV', v), v);
    default: return tr();
  }
}

function productValue(value: string, w: ReportWords): string {
  const m = /^(Available|Preview|Blocked)(?:: (.+))? · Evidence level: (.+)$/s.exec(value);
  if (!m) throw new Untranslated(value);
  const status = need(w.word('AV', m[1]!), value);
  return w.say('X_product', {
    u_status: m[2] ? w.say('X_pair', { u_a: status, u_b: need(w.translate(m[2]), m[2]) }) : status,
    t_evidence: need(w.translate(m[3]!), m[3]!),
  });
}

function translated(c: TerrainReportContent, w: ReportWords): TerrainReportContent {
  const p = c.provenance;
  const tr = (s: string): string => need(w.translate(s), s);
  return {
    ...c,
    title: p.source === null ? tr(c.title) : c.title,
    subtitle: tr(c.subtitle),
    sections: c.sections.map((sec) => ({
      title: tr(sec.title),
      rows: sec.rows.map((row): TerrainReportRow => {
        const mark = /^([✓⚠✕]) (.+)$/.exec(row.label);
        return {
          // The English label still decides whether a long value may be capped.
          capLabel: row.label,
          label: mark ? `${mark[1]} ${tr(mark[2]!)}` : tr(row.label),
          value: sec.title === 'Terrain Products Available' ? productValue(row.value, w) : rowValue(row, p, w),
        };
      }),
    })),
    warnings: c.warnings.map(tr),
    howToImprove: c.howToImprove.map(tr),
    provenanceLines: [
      ...c.provenanceLines.map((l) => provenanceLine(l, p, w)),
      ...(w.language ? [kv(w.say('kLanguage'), w.language)] : []),
    ],
    notSurveyGrade: tr(c.notSurveyGrade),
    definitions: c.definitions.map(tr),
  };
}

/** The report's content in `locale`, or in English when a sentence has no translation. */
export function localizeTerrainReport(content: TerrainReportContent, locale: ExportLocale = ENGLISH): LocalizedTerrainReport {
  const words = reportWords(locale);
  if (words.plain) return { content, words, missed: null };
  try {
    return { content: translated(content, words), words, missed: null };
  } catch (err) {
    if (!(err instanceof Untranslated)) throw err;
    const plain = reportWords();
    const language = kv('Language', plain.say('X_languageFallback', { u_name: languageInfo(locale.lang).name }));
    // English in the chosen number style, so only the language changes.
    const english = englishFallbackWords(locale.numberStyle);
    if (!english.plain) {
      try {
        const c = translated(content, english);
        return { content: { ...c, provenanceLines: [...c.provenanceLines, language] }, words: english, missed: err.message };
      } catch (again) {
        if (!(again instanceof Untranslated)) throw again;
      }
    }
    return {
      content: { ...content, provenanceLines: [...content.provenanceLines, language] },
      words: plain,
      missed: err.message,
    };
  }
}
