/**
 * dxfDocument.ts
 *
 * The fixed parts of an R2010 (AC1024) ASCII DXF around a list of entities:
 * header variables, the nine symbol tables, the two layout blocks and the
 * object dictionaries. Every record carries its handle, owner and subclass
 * markers, which strict readers require. AC1024 text is UTF-8.
 */

type DxfPair = (code: number, value: string | number) => void;

export interface DxfLayer {
  readonly name: string;
  /** AutoCAD Color Index. */
  readonly color: number;
}

/** Application name the polylines' extended data is registered under. */
export const DXF_APPID = 'OPENLIDARVIEWER';

const MODEL = '1F';
const PAPER = '22';
const PLACEHOLDER = '30';
const ROOT = 'A';
/** First handle free for layers and entities. */
const FIRST_FREE = 0x100;

interface DxfDocumentParts {
  readonly comments: readonly string[];
  readonly insUnits: number;
  /**
   * `$MEASUREMENT`: true writes 1 (metric), false writes 0 (imperial). Null
   * leaves it out, for a drawing whose unit is not known.
   */
  readonly metric: boolean | null;
  readonly extMin: readonly [number, number, number];
  readonly extMax: readonly [number, number, number];
  readonly layers: readonly DxfLayer[];
  /** Writes the entities; `begin(type, layer)` emits the shared entity records. */
  readonly entities: (pair: DxfPair, begin: (type: string, layer: string) => void) => void;
}

export function dxfDocument(parts: DxfDocumentParts): string {
  const out: string[] = [];
  const pair: DxfPair = (code, value) => { out.push(String(code), String(value)); };
  const pairs = (...p: ReadonlyArray<string | number>): void => {
    for (let i = 0; i < p.length; i += 2) pair(p[i] as number, p[i + 1]!);
  };
  const section = (name: string, body: () => void): void => {
    pairs(0, 'SECTION', 2, name);
    body();
    pair(0, 'ENDSEC');
  };
  const table = (name: string, handle: string, count: number, body: () => void, extra: readonly (string | number)[] = []): void => {
    pairs(0, 'TABLE', 2, name, 5, handle, 330, 0, 100, 'AcDbSymbolTable', 70, count, ...extra);
    body();
    pair(0, 'ENDTAB');
  };
  const record = (type: string, handle: string, owner: string, cls: string, name: string, ...rest: ReadonlyArray<string | number>): void => {
    pairs(0, type, type === 'DIMSTYLE' ? 105 : 5, handle, 330, owner, 100, 'AcDbSymbolTableRecord', 100, cls, 2, name, 70, 0, ...rest);
  };

  let next = FIRST_FREE;
  const handle = (): string => (next++).toString(16).toUpperCase();

  for (const line of parts.comments) pair(999, line);

  // The header states the next free handle, known once the entities are written.
  let seedAt = -1;
  section('HEADER', () => {
    pairs(9, '$ACADVER', 1, 'AC1024', 9, '$DWGCODEPAGE', 3, 'ANSI_1252');
    pairs(9, '$INSUNITS', 70, parts.insUnits);
    if (parts.metric !== null) pairs(9, '$MEASUREMENT', 70, parts.metric ? 1 : 0);
    pairs(9, '$EXTMIN', 10, parts.extMin[0], 20, parts.extMin[1], 30, parts.extMin[2]);
    pairs(9, '$EXTMAX', 10, parts.extMax[0], 20, parts.extMax[1], 30, parts.extMax[2]);
    pairs(9, '$HANDSEED', 5, '0');
    seedAt = out.length - 1;
  });

  section('CLASSES', () => {
    for (const [name, cls] of [['ACDBDICTIONARYWDFLT', 'AcDbDictionaryWithDefault'], ['ACDBPLACEHOLDER', 'AcDbPlaceHolder'], ['LAYOUT', 'AcDbLayout']]) {
      pairs(0, 'CLASS', 1, name!, 2, cls!, 3, 'ObjectDBX Classes', 90, 0, 91, 1, 280, 0, 281, 0);
    }
  });

  section('TABLES', () => {
    table('VPORT', '8', 1, () => record('VPORT', '10', '8', 'AcDbViewportTableRecord', '*Active',
      10, 0, 20, 0, 11, 1, 21, 1,
      12, (parts.extMin[0] + parts.extMax[0]) / 2, 22, (parts.extMin[1] + parts.extMax[1]) / 2,
      13, 0, 23, 0, 14, 0.5, 24, 0.5, 15, 0.5, 25, 0.5, 16, 0, 26, 0, 36, 1, 17, 0, 27, 0, 37, 0,
      40, Math.max(1, parts.extMax[1] - parts.extMin[1], (parts.extMax[0] - parts.extMin[0]) / 1.34), 41, 1.34,
      42, 50, 43, 0, 44, 0, 50, 0, 51, 0, 71, 0, 72, 1000, 73, 1, 74, 3, 75, 0, 76, 0, 77, 0, 78, 0, 281, 0, 65, 0, 146, 0));
    table('LTYPE', '2', 3, () => {
      for (const [h, name] of [['11', 'ByBlock'], ['12', 'ByLayer'], ['13', 'Continuous']]) {
        record('LTYPE', h!, '2', 'AcDbLinetypeTableRecord', name!, 3, '', 72, 65, 73, 0, 40, 0);
      }
    });
    const layers: readonly DxfLayer[] = [{ name: '0', color: 7 }, ...parts.layers];
    table('LAYER', '1', layers.length, () => layers.forEach((l, i) => record('LAYER', i === 0 ? '14' : handle(), '1',
      'AcDbLayerTableRecord', l.name, 62, l.color, 6, 'Continuous', 370, -3, 390, PLACEHOLDER)));
    table('STYLE', '5', 1, () => record('STYLE', '15', '5', 'AcDbTextStyleTableRecord', 'Standard',
      40, 0, 41, 1, 50, 0, 71, 0, 42, 2.5, 3, 'txt', 4, ''));
    table('VIEW', '7', 0, () => {});
    table('UCS', '6', 0, () => {});
    table('APPID', '3', 2, () => {
      record('APPID', '16', '3', 'AcDbRegAppTableRecord', 'ACAD');
      record('APPID', '17', '3', 'AcDbRegAppTableRecord', DXF_APPID);
    });
    table('DIMSTYLE', '4', 1, () => record('DIMSTYLE', '18', '4', 'AcDbDimStyleTableRecord', 'Standard'),
      [100, 'AcDbDimStyleTable']);
    table('BLOCK_RECORD', '9', 2, () => {
      pairs(0, 'BLOCK_RECORD', 5, MODEL, 330, '9', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Model_Space', 340, '2E', 70, 0, 280, 1, 281, 0);
      pairs(0, 'BLOCK_RECORD', 5, PAPER, 330, '9', 100, 'AcDbSymbolTableRecord', 100, 'AcDbBlockTableRecord', 2, '*Paper_Space', 340, '2F', 70, 0, 280, 1, 281, 0);
    });
  });

  section('BLOCKS', () => {
    for (const [owner, begin, end, name] of [[MODEL, '20', '21', '*Model_Space'], [PAPER, '23', '24', '*Paper_Space']]) {
      pairs(0, 'BLOCK', 5, begin!, 330, owner!, 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockBegin', 2, name!, 70, 0, 10, 0, 20, 0, 30, 0, 3, name!, 1, '');
      pairs(0, 'ENDBLK', 5, end!, 330, owner!, 100, 'AcDbEntity', 8, '0', 100, 'AcDbBlockEnd');
    }
  });

  section('ENTITIES', () => parts.entities(pair, (type, layer) =>
    pairs(0, type, 5, handle(), 330, MODEL, 100, 'AcDbEntity', 8, layer)));

  section('OBJECTS', () => {
    const dict = (h: string, owner: string | number, ...entries: readonly string[]): void => {
      pairs(0, 'DICTIONARY', 5, h, 330, owner, 100, 'AcDbDictionary', 281, 1);
      for (let i = 0; i < entries.length; i += 2) pairs(3, entries[i]!, 350, entries[i + 1]!);
    };
    const children = { ACAD_COLOR: '25', ACAD_GROUP: '26', ACAD_LAYOUT: '27', ACAD_MATERIAL: '28', ACAD_MLEADERSTYLE: '29', ACAD_MLINESTYLE: '2A', ACAD_PLOTSETTINGS: '2B', ACAD_PLOTSTYLENAME: '2C', ACAD_SCALELIST: '2D', ACAD_TABLESTYLE: '31', ACAD_VISUALSTYLE: '32' } as const;
    dict(ROOT, 0, ...Object.entries(children).flat());
    for (const [name, h] of Object.entries(children)) {
      if (name === 'ACAD_LAYOUT') dict(h, ROOT, 'Model', '2E', 'Layout1', '2F');
      else if (name === 'ACAD_PLOTSTYLENAME') {
        pairs(0, 'ACDBDICTIONARYWDFLT', 5, h, 330, ROOT, 100, 'AcDbDictionary', 281, 1, 3, 'Normal', 350, PLACEHOLDER,
          100, 'AcDbDictionaryWithDefault', 340, PLACEHOLDER);
      } else dict(h, ROOT);
    }
    pairs(0, 'ACDBPLACEHOLDER', 5, PLACEHOLDER, 330, children.ACAD_PLOTSTYLENAME);
    const layout = (h: string, name: string, order: number, flags: number, block: string): void => pairs(
      0, 'LAYOUT', 5, h, 330, children.ACAD_LAYOUT, 100, 'AcDbPlotSettings', 1, '', 4, 'A3', 6, '',
      40, 7.5, 41, 20, 42, 7.5, 43, 20, 44, 420, 45, 297, 46, 0, 47, 0, 48, 0, 49, 0, 140, 0, 141, 0, 142, 1, 143, 1,
      70, flags, 72, 1, 73, 0, 74, 5, 7, '', 75, 16, 76, 0, 77, 2, 78, 300, 147, 1, 148, 0, 149, 0,
      100, 'AcDbLayout', 1, name, 70, 1, 71, order, 10, 0, 20, 0, 11, 420, 21, 297, 12, 0, 22, 0, 32, 0,
      14, '1e+20', 24, '1e+20', 34, '1e+20', 15, '-1e+20', 25, '-1e+20', 35, '-1e+20',
      146, 0, 13, 0, 23, 0, 33, 0, 16, 1, 26, 0, 36, 0, 17, 0, 27, 1, 37, 0, 76, 1, 330, block);
    layout('2E', 'Model', 0, 1024, MODEL);
    layout('2F', 'Layout1', 1, 0, PAPER);
  });
  pair(0, 'EOF');
  out[seedAt] = next.toString(16).toUpperCase();
  return out.join('\n') + '\n';
}
