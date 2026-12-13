/**
 * coordinatePair.ts: read a pasted "latitude, longitude" pair.
 *
 * Map sites copy a point as one line ("39.74, -104.99", "39.74 -104.99",
 * "39.74° N, 104.99° W"). Pasted whole into one number field, that line is
 * refused by the field and the search then asks for numbers. The location
 * search reads the line here and fills both fields from it.
 *
 * Latitude first, as those sites write it. A hemisphere letter, when given,
 * must be N or S on the first value and E or W on the second, and replaces a
 * sign rather than adding to one. Anything else is not a pair.
 *
 * A decimal comma is not a separator. German, French, Spanish and Portuguese
 * write 52.52 as "52,52", so a comma with a digit directly on each side, when
 * neither number has a decimal point, makes the line one number: "52,52",
 * "1,5", "-23,55" and "13,40 E" are not pairs. A sign on the first number does
 * not count against that, since a southern latitude is written "-23,55". The
 * comma is a separator again when a space or a sign follows it ("52, 13",
 * "39.74,-104.99"), when either number has a decimal point ("52.5,13"), or
 * when a degree sign or hemisphere letter comes before it ("52°,13°",
 * "52N,13E"). Two values that each have a decimal comma ("52,5, 13,4") are not
 * a pair either. When the line is not a pair the field gets the paste as it
 * would any other text.
 *
 * Text longer than 64 characters is not a pair, and each run of whitespace is
 * read as one space, so every space in the pattern has one place to go and a
 * long paste is refused at once.
 */

const MAX_PAIR_LENGTH = 64;
const NUMBER = String.raw`([+-]?(?:\d+(?:\.\d*)?|\.\d+))`;
/** A number, then a degree sign and a hemisphere letter, each optional and after at most one space. */
const VALUE = String.raw`${NUMBER}( ?°)?(?: ?([NSEW]))?`;
/**
 * Read on text whose whitespace is single spaces. Groups: 1 number, 2 degree,
 * 3 hemisphere; 4 the separator (a comma or semicolon with at most one space
 * on each side, or one space); 5 to 7 the second value as 1 to 3.
 */
const PAIR = new RegExp(String.raw`^${VALUE}( ?[,;] ?| )${VALUE}$`, 'i');

function signed(raw: string, hemi: string | undefined, positive: string, negative: string): number | null {
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  if (!hemi) return n;
  const h = hemi.toUpperCase();
  if (/^[+-]/.test(raw) || (h !== positive && h !== negative)) return null;
  return h === negative ? -n : n;
}

/** True when the separator is a bare comma between two whole numbers: a decimal comma, not a pair. */
function isDecimalComma(m: RegExpExecArray): boolean {
  return m[4] === ',' && !m[2] && !m[3] && /^[+-]?\d+$/.test(m[1]!) && /^\d+$/.test(m[5]!);
}

/** The latitude and longitude in `text`, or null when it is not one valid pair. */
export function parseLatLonPair(text: string): { lat: number; lon: number } | null {
  const trimmed = text.trim();
  if (trimmed.length > MAX_PAIR_LENGTH) return null;
  const m = PAIR.exec(trimmed.replace(/\s+/g, ' '));
  if (!m || isDecimalComma(m)) return null;
  const lat = signed(m[1]!, m[3], 'N', 'S');
  const lon = signed(m[5]!, m[7], 'E', 'W');
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}
