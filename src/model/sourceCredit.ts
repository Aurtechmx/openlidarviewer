/**
 * sourceCredit.ts: the credit a public dataset asks for, bound to the layer it
 * was opened as and to everything derived from that layer.
 *
 * The binding is to the object, never to a name: two scans of one name hold
 * their own records, and a closed scan takes its record with it. A layer with
 * no binding has no known publisher and gets no credit.
 */

/** Who published a source, which part of it this is, and what they ask for. */
export interface SourceCredit {
  /** Credit wording the provider asks for, verbatim. */
  readonly requiredCredit: string;
  readonly provider: string;
  readonly survey: string;
  readonly tile: string | null;
  /** Acquisition date, year or period; null when not stated. */
  readonly period: string | null;
  /** Address without credentials, see {@link canonicalSource}. */
  readonly source: string;
  readonly terms: string;
  readonly termsUrl: string | null;
}

/** What is known about where a layer came from. */
interface LayerSource {
  readonly address: string | null;
  readonly credits: readonly SourceCredit[];
}

const bound = new WeakMap<object, LayerSource>();
const NONE: readonly SourceCredit[] = [];

/**
 * Record the address a layer was opened from and the credit it carries. The
 * address keeps its query only with `keepQuery`, see {@link canonicalSource}.
 */
export function bindSource(layer: object, address: string | null, credits: readonly SourceCredit[], keepQuery = false): void {
  bound.set(layer, { address: address === null ? null : canonicalSource(address, keepQuery), credits });
}

/** Give a layer made from another its source. */
export function inheritSource<T extends object>(derived: T, from: object): T {
  const s = bound.get(from);
  if (s) bound.set(derived, s);
  return derived;
}

export function sourceCreditsOf(layer: object | null | undefined): readonly SourceCredit[] {
  return layer ? bound.get(layer)?.credits ?? NONE : NONE;
}

export function sourceAddressOf(layer: object): string | null {
  return bound.get(layer)?.address ?? null;
}

/** Parameters that grant access or sign a request. The rest identify what is addressed. */
const CREDENTIAL = /^(x-amz-.*|x-goog-.*|awsaccesskeyid|googleaccessid|signature|expires|policy|key-pair-id|token|access[-_]?token|id[-_]?token|refresh[-_]?token|sas|sig|skoid|sktid|api[-_]?key|subscription-key|key|auth|authorization|jwt|session|session[-_]?id|code|client[-_]?secret|secret|password|passwd|pwd)$/i;
/** Azure SAS fields that are part of a signature only beside `sig`. */
const SAS_FIELD = /^(se|sp|sv|sr|st|spr|sip|skt|ske|sks|skv|sdd|ss|srt)$/i;

/**
 * An address without credentials and fragment, for comparing and keeping.
 * The query is dropped whole: a user-entered address can carry a credential
 * under any name. With `keepQuery`, for an address a catalogue lists, the
 * query stays without the parameters that grant access or sign the request.
 */
export function canonicalSource(address: string, keepQuery = false): string {
  let u: URL;
  try { u = new URL(address); } catch { return address; }
  u.username = '';
  u.password = '';
  u.hash = '';
  if (!keepQuery) {
    u.search = '';
    return u.toString();
  }
  const azure = u.searchParams.has('sig');
  for (const k of [...u.searchParams.keys()]) {
    if (CREDENTIAL.test(k) || (azure && SAS_FIELD.test(k))) u.searchParams.delete(k);
  }
  return u.toString();
}

const JOIN = ' | ';

/**
 * The terms part of a credit: the address alone when the label only says the
 * provider has terms ("swisstopo terms"), else the label and the address.
 */
function termsText(c: SourceCredit): string {
  if (!c.termsUrl) return c.terms;
  return /\bterms$/i.test(c.terms.trim()) ? c.termsUrl : `${c.terms}, ${c.termsUrl}`;
}

/** One credit as a line: who, what, when, where from and under which terms. */
export function creditLine(c: SourceCredit): string {
  return `${c.requiredCredit.replace(/\.$/, '')}. ${c.survey}${c.period ? `, ${c.period}` : ''}. Source: ${c.source}. Terms: ${termsText(c)}.`;
}

/** The lines of several credits, each once. */
export function creditLines(credits: readonly SourceCredit[] | null | undefined): string[] {
  return [...new Set((credits ?? []).map(creditLine))];
}

/** Several credits as one value, or null when there are none. */
export function creditText(credits: readonly SourceCredit[] | null | undefined): string | null {
  const lines = creditLines(credits);
  return lines.length ? lines.join(JOIN) : null;
}

/** The credit without the address and terms, for a figure with little room. */
export const shortCredit = (credit: string): string => credit.split(JOIN).map((c) => c.split(/ Source:? /)[0]!).join(JOIN);

/** An address as host and path, without the scheme, "www.", query or trailing slash. */
export function shortAddress(address: string): string {
  try {
    const u = new URL(address);
    return `${u.host.replace(/^www\./i, '')}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return address;
  }
}

/**
 * The credit for a printed sheet: the wording the provider asks for, the
 * survey, tile and date, and the terms, without the tile's address (the
 * provenance keeps it). A terms address prints as host and path; a terms name
 * that only says "<provider> terms" is left out beside its address.
 * "© swisstopo. swissSURFACE3D, tile 2485_1109, 2022. Terms:
 * swisstopo.admin.ch/en/terms-of-use-free-geodata-and-geoservices."
 */
export function compactCredit(credit: string): string {
  return credit.split(JOIN).map((line) => {
    const src = / Source:? /.exec(line);
    if (!src) return line;
    const at = src.index;
    const head = line.slice(0, at);
    const t = line.indexOf('. Terms: ', at);
    if (t < 0) return head;
    const terms = line.slice(t + '. Terms: '.length).replace(/\.$/, '');
    const bare = /^https?:\/\/\S+$/.test(terms);
    const m = bare ? null : /^(.*?), (https?:\/\/\S+)$/.exec(terms);
    const label = m ? m[1]! : terms;
    const shown = bare ? shortAddress(terms) : m ? (/\bterms$/i.test(label) ? shortAddress(m[2]!) : `${label}, ${shortAddress(m[2]!)}`) : label;
    return `${head} Terms: ${shown}.`;
  }).join(JOIN);
}

/** The credits of several layers, each once. */
export function creditsOfLayers(layers: ReadonlyArray<object | null | undefined>): SourceCredit[] {
  const out = new Map<string, SourceCredit>();
  for (const l of layers) for (const c of sourceCreditsOf(l)) out.set(creditLine(c), c);
  return [...out.values()];
}

/** `<start> to <end>`, one date when they are the same, or null. */
export function acquisitionPeriod(start: string | null | undefined, end: string | null | undefined): string | null {
  const a = start?.slice(0, 10) || null, b = end?.slice(0, 10) || null;
  if (a && b && a !== b) return `${a} to ${b}`;
  return a ?? b;
}

const MAX_TEXT = 1024;

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() !== '' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_TEXT) : null;
}

function webUrl(v: unknown): string | null {
  const t = text(v);
  try { return t && /^https?:$/.test(new URL(t).protocol) ? t : null; } catch { return null; }
}

/** A credit read back from a file, or null when it is not one. `keepQuery` says which source addresses keep their query. */
export function parseSourceCredit(raw: unknown, keepQuery: (address: string) => boolean = () => false): SourceCredit | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const requiredCredit = text(r.requiredCredit), survey = text(r.survey), source = webUrl(r.source), terms = text(r.terms);
  if (!requiredCredit || !survey || !source || !terms) return null;
  return {
    requiredCredit, survey, terms, source: canonicalSource(source, keepQuery(source)),
    provider: text(r.provider) ?? requiredCredit, tile: text(r.tile), period: text(r.period), termsUrl: webUrl(r.termsUrl),
  };
}
