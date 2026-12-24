/**
 * landXmlRecord.ts: `survey-points.json`, the file beside the checkpoint
 * results that holds what a LandXML file declared, what the operator
 * confirmed, the unit factors applied, and each point as it was written. A
 * location the file names and a text with a local path or a private web address
 * are left out.
 *
 * Pure: no DOM.
 */
import type { ZipEntry } from '../convert/zipStore';
import { PRIVATE_TEXT } from '../review/analysisRecords';
import type { CheckpointUsage, ReferenceUncertaintyMeaning } from './checkpointAccuracy';
import type { LandXmlSurvey } from './landXmlCheckpoints';
import { convertSurvey, SURVEY_UNIT_METRES, type DeclaredFrame, type SurveyScanFrame, type SurveyUnit } from './landXmlFrame';

export const SURVEY_POINTS_JSON = 'survey-points.json';

/** What stands in the record for a text it leaves out. */
const LEFT_OUT = 'not recorded: a location or a private address';
/** A drive path written with "/", which {@link PRIVATE_TEXT} does not cover. */
const DRIVE = /(?:^|[\s"'(])[A-Za-z]:\//;

const isPrivate = (text: string): boolean => PRIVATE_TEXT.some((p) => p.test(text)) || DRIVE.test(text);

/** Whether a declared item is left out of the record: the location of a file, or a text that holds one. */
export const factLeftOut = (name: string, value: string): boolean => name === 'fileLocation' || isPrivate(value);

/** The survey file a comparison was made from, and what was confirmed about it. */
export interface SurveySource {
  readonly fileName: string;
  readonly fileSha256: string;
  readonly survey: LandXmlSurvey;
  readonly declared: DeclaredFrame;
  readonly xyUnit: SurveyUnit;
  readonly zUnit: SurveyUnit;
  readonly roles: ReadonlyArray<CheckpointUsage | null>;
  readonly meaning: ReferenceUncertaintyMeaning;
}

/** The units and the confirmation in one sentence, for a record that holds no points. */
export function surveySourceNote(s: SurveySource, scan: SurveyScanFrame): string {
  const units = s.xyUnit === s.zUnit ? `X, Y and heights in ${s.xyUnit}` : `X and Y in ${s.xyUnit} and heights in ${s.zUnit}`;
  const same = s.xyUnit === scan.unit && s.zUnit === scan.unit;
  const converted = same ? '' : `, converted to ${scan.unit}`;
  return `The checkpoints come from a LandXML file with ${units}${converted}. The operator confirmed its horizontal system and vertical reference as the scan's.`;
}

export function surveyPointsEntry(s: SurveySource, scan: SurveyScanFrame): ZipEntry {
  const usesUncertainty = s.meaning !== 'unknown' && s.survey.points.some((p) => p.elevationStdError !== null);
  const record = {
    schemaVersion: 1,
    format: 'LandXML 1.2',
    fileName: s.fileName,
    fileSha256: s.fileSha256,
    declaredByFile: Object.fromEntries(s.declared.facts.map(([name, value]) => [name, factLeftOut(name, value) ? LEFT_OUT : value])),
    confirmedByOperator: {
      horizontalSystem: { sameAsScan: true, name: scan.crsNamed ? scan.crs : null },
      verticalReference: { sameAsScan: true, name: scan.verticalReference },
      coordinateOrder: ['northing', 'easting', 'elevation'],
      xyUnit: s.xyUnit,
      zUnit: s.zUnit,
      uncertaintyMeaning: usesUncertainty ? s.meaning : null,
    },
    conversion: {
      unit: scan.unit,
      xyFactor: convertSurvey(1, s.xyUnit, scan.unit),
      zFactor: convertSurvey(1, s.zUnit, scan.unit),
      metresPerUnit: { xy: SURVEY_UNIT_METRES[s.xyUnit], z: SURVEY_UNIT_METRES[s.zUnit], result: SURVEY_UNIT_METRES[scan.unit] },
    },
    notRead: s.survey.excluded.map(([name, count]) => ({ name, count })),
    points: s.survey.points.map((p, i) => ({
      point: p.ordinal, name: p.name, description: p.description !== null && isPrivate(p.description) ? LEFT_OUT : p.description, coordinates: p.written, elevationStdError: p.elevationStdError, role: s.roles[i] ?? null, problem: p.problem,
    })),
  };
  return { name: SURVEY_POINTS_JSON, bytes: new TextEncoder().encode(`${JSON.stringify(record, null, 1)}\n`) };
}
