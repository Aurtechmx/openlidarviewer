/**
 * epsgProjectedWkt.ts: WKT1 for projected EPSG codes, rebuilt from the packed
 * table in epsgProjectedWktTable.ts.
 *
 * A projected CRS is a base geographic CRS, a projection with its parameters
 * and axes, and a name. Thousands of codes share those parts (one State Plane
 * zone appears once per NAD83 realisation), so the table stores each part once
 * and this module joins them. Parameter values are kept as the text PROJ wrote
 * and are never parsed or formatted, so the result is PROJ's string byte for
 * byte. The table generator (scripts/gen-epsg-crs-tables.mjs) runs this same
 * code and compares every code with projinfo.
 *
 * Imports nothing, so the generator can load it directly.
 */

/** The packed table: newline-separated records, fields separated by `|`. */
export interface ProjectedWktTable {
  /** `SPHEROID[...]` contents, plus any TOWGS84 clause. */
  readonly spheroids: string;
  /** Prime meridian and angular unit clauses of the base CRS. */
  readonly frames: string;
  /** `code|name|datum|datum code|spheroid|frame`; an empty datum is the name with `_` for spaces. */
  readonly bases: string;
  /** Projection, parameter names, unit and axes, with `#` for each parameter value. */
  readonly shapes: string;
  /**
   * `name|shape|values`. A name starting `*` starts with the base CRS name. An
   * empty shape repeats the previous record's. An empty value, or one missing
   * at the end, repeats the value of the last record with that shape.
   */
  readonly grids: string;
  /**
   * Runs of consecutive codes on consecutive grids, `;`-separated and in base
   * 36: `step from the last code, base, grid, count`. An empty base repeats, an
   * empty grid follows on from the last one, an empty count is 1.
   */
  readonly runs: string;
}

export interface ProjectedWkt {
  /** WKT1 for `code`, or null when the table does not hold it. */
  get(code: number): string | null;
  /** Every code held, ascending. */
  codes(): number[];
}

interface Grid {
  readonly name: string;
  readonly shape: number;
  readonly values: readonly string[];
}

function readGrids(text: string): Grid[] {
  const last = new Map<number, readonly string[]>();
  let shape = 0;
  return text.split('\n').map((line) => {
    const [name, s, packed = ''] = line.split('|');
    if (s !== '') shape = Number(s);
    const before = last.get(shape) ?? [];
    const given = packed.split(',');
    const values = Array.from({ length: Math.max(before.length, given.length) }, (_, i) => given[i] || before[i]);
    last.set(shape, values);
    return { name, shape, values };
  });
}

/** Unpack `table`. */
export function readProjectedWkt(table: ProjectedWktTable): ProjectedWkt {
  const spheroids = table.spheroids.split('\n');
  const frames = table.frames.split('\n');
  const shapes = table.shapes.split('\n');
  const bases = table.bases.split('\n').map((line) => {
    const [code, name, datum, datumCode, spheroid, frame] = line.split('|');
    return {
      name,
      wkt:
        `GEOGCS["${name}",DATUM["${datum || name.replaceAll(' ', '_')}",${spheroids[Number(spheroid)]},`
        + `AUTHORITY["EPSG","${datumCode}"]],${frames[Number(frame)]},AUTHORITY["EPSG","${code}"]]`,
    };
  });
  const grids = readGrids(table.grids);

  const index = new Map<number, readonly [base: number, grid: number]>();
  let code = 0;
  let base = 0;
  let grid = 0;
  for (const run of table.runs.split(';')) {
    const [step, b, g, n] = run.split(',');
    code += parseInt(step, 36);
    if (b) base = parseInt(b, 36);
    if (g) grid = parseInt(g, 36);
    const count = n ? parseInt(n, 36) : 1;
    for (let i = 0; i < count; i++) index.set(code + i, [base, grid + i]);
    code += count - 1;
    grid += count;
  }

  return {
    get(wanted) {
      const at = index.get(wanted);
      if (!at) return null;
      const b = bases[at[0]];
      const g = grids[at[1]];
      let i = 0;
      const body = shapes[g.shape].replace(/#/g, () => g.values[i++]);
      const name = g.name.startsWith('*') ? b.name + g.name.slice(1) : g.name;
      return `PROJCS["${name}",${b.wkt},${body},AUTHORITY["EPSG","${wanted}"]]`;
    },
    codes: () => [...index.keys()],
  };
}
