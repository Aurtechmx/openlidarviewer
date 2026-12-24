/**
 * closedSchema.ts: checks a plain JSON value against a closed schema.
 *
 * A record holds exactly the fields its schema names. Numbers are finite, text
 * is well-formed Unicode, and only plain objects, arrays, text, numbers, flags
 * and null are accepted. {@link readClosedJson} also refuses a repeated object
 * key, which `JSON.parse` resolves by keeping the last one.
 *
 * Pure: no DOM, no I/O.
 */

export type ClosedSchema =
  | { readonly type: 'number'; readonly integer?: boolean; readonly min?: number; readonly above?: number; readonly max?: number }
  | { readonly type: 'text'; readonly oneOf?: readonly string[]; readonly pattern?: RegExp; readonly max?: number }
  | { readonly type: 'flag' }
  | { readonly type: 'list'; readonly of: ClosedSchema; readonly length?: number; readonly max?: number }
  | { readonly type: 'record'; readonly fields: Readonly<Record<string, ClosedSchema>>; readonly optional?: readonly string[] }
  | { readonly type: 'nullable'; readonly of: ClosedSchema }
  /** A record whose field `tag` names which of the listed record schemas it must fit. */
  | { readonly type: 'variant'; readonly tag: string; readonly of: Readonly<Record<string, ClosedSchema>> };

export const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Deepest nesting read from JSON text. */
const MAX_DEPTH = 32;

/** Text with no unpaired surrogate. */
export function isWellFormedText(s: string): boolean {
  // In a `u` pattern a paired surrogate is one code point, so only an unpaired one matches.
  return !/\p{Surrogate}/u.test(s);
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto: unknown = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function numberProblem(schema: Extract<ClosedSchema, { type: 'number' }>, v: unknown, at: string): string | null {
  if (typeof v !== 'number') return `${at} is not a number`;
  if (!Number.isFinite(v)) return `${at} is not a finite number`;
  if (schema.integer && !Number.isSafeInteger(v)) return `${at} is not a whole number`;
  if (schema.min !== undefined && v < schema.min) return `${at} is under ${schema.min}`;
  if (schema.above !== undefined && v <= schema.above) return `${at} is not above ${schema.above}`;
  if (schema.max !== undefined && v > schema.max) return `${at} is over ${schema.max}`;
  return null;
}

function textProblem(schema: Extract<ClosedSchema, { type: 'text' }>, v: unknown, at: string): string | null {
  if (typeof v !== 'string') return `${at} is not text`;
  if (!isWellFormedText(v)) return `${at} holds invalid Unicode`;
  if (schema.max !== undefined && v.length > schema.max) return `${at} is longer than ${schema.max} characters`;
  if (schema.oneOf && !schema.oneOf.includes(v)) return `${at} is not one of ${schema.oneOf.join(', ')}`;
  if (schema.pattern && !schema.pattern.test(v)) return `${at} is not in the expected form`;
  return null;
}

/** The first way `value` breaks `schema`, or null when it fits. */
export function schemaProblem(schema: ClosedSchema, value: unknown, at = 'value'): string | null {
  switch (schema.type) {
    case 'number':
      return numberProblem(schema, value, at);
    case 'text':
      return textProblem(schema, value, at);
    case 'flag':
      return typeof value === 'boolean' ? null : `${at} is not true or false`;
    case 'nullable':
      return value === null ? null : schemaProblem(schema.of, value, at);
    case 'list': {
      if (!Array.isArray(value)) return `${at} is not a list`;
      if (schema.length !== undefined && value.length !== schema.length) return `${at} does not hold ${schema.length} entries`;
      if (schema.max !== undefined && value.length > schema.max) return `${at} holds more than ${schema.max} entries`;
      for (let i = 0; i < value.length; i++) {
        const p = schemaProblem(schema.of, value[i], `${at}[${i}]`);
        if (p) return p;
      }
      return null;
    }
    case 'variant': {
      if (!isPlainRecord(value)) return `${at} is not a record`;
      const tag = Object.hasOwn(value, schema.tag) ? value[schema.tag] : undefined;
      if (typeof tag !== 'string' || !Object.hasOwn(schema.of, tag)) return `${at}.${schema.tag} is not one of ${Object.keys(schema.of).join(', ')}`;
      return schemaProblem(schema.of[tag]!, value, at);
    }
    case 'record': {
      if (!isPlainRecord(value)) return `${at} is not a record`;
      for (const key of Reflect.ownKeys(value)) {
        if (typeof key !== 'string' || !Object.hasOwn(schema.fields, key)) return `${at} has an unknown field "${String(key).slice(0, 60)}"`;
      }
      for (const [key, field] of Object.entries(schema.fields)) {
        if (!Object.hasOwn(value, key)) {
          if (schema.optional?.includes(key)) continue;
          return `${at}.${key} is missing`;
        }
        const p = schemaProblem(field, value[key], `${at}.${key}`);
        if (p) return p;
      }
      return null;
    }
  }
}

/**
 * The first repeated key in a JSON text that `JSON.parse` accepts, or
 * nesting past the depth limit; null when there is neither.
 */
function structureProblem(text: string): string | null {
  const open: Array<Set<string> | null> = [];
  let i = 0;
  let keyNext = false;
  while (i < text.length) {
    const c = text[i]!;
    if (c === '"') {
      const start = i++;
      while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      i++;
      const keys = open.at(-1);
      if (keyNext && keys) {
        const key = JSON.parse(text.slice(start, i)) as string;
        if (keys.has(key)) return `the field "${key.slice(0, 60)}" is written twice`;
        keys.add(key);
        keyNext = false;
      }
      continue;
    }
    if (c === '{' || c === '[') {
      open.push(c === '{' ? new Set() : null);
      if (open.length > MAX_DEPTH) return `it is nested more than ${MAX_DEPTH} levels deep`;
      keyNext = c === '{';
    } else if (c === '}' || c === ']') {
      open.pop();
      keyNext = false;
    } else if (c === ',') {
      keyNext = open.at(-1) instanceof Set;
    }
    i++;
  }
  return null;
}

export type ClosedJson = { readonly ok: true; readonly value: unknown } | { readonly ok: false; readonly problem: string };

/** Parse UTF-8 JSON bytes and check them against `schema`. */
export function readClosedJson(bytes: Uint8Array, schema: ClosedSchema): ClosedJson {
  let text: string;
  let value: unknown;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { ok: false, problem: 'it is not UTF-8 text' };
  }
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, problem: 'it is not JSON' };
  }
  const problem = structureProblem(text) ?? schemaProblem(schema, value, 'record');
  return problem ? { ok: false, problem } : { ok: true, value };
}
