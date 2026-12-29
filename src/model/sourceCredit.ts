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
  /** Address without credentials and query, see {@link canonicalSource}. */
  readonly source: string;
  readonly terms: string;
  readonly termsUrl: string | null;
}

/** What is known about where a layer came from. */
interface LayerSource {
  readonly address: string | null;
  /** True when `address` leaves out a query string, user name or password. */
  readonly partial: boolean;
  readonly credits: readonly SourceCredit[];
}

const bound = new WeakMap<object, LayerSource>();
const NONE: readonly SourceCredit[] = [];

/** Record the address a layer was opened from, as {@link canonicalSource} keeps it, and the credit it carries. */
export function bindSource(layer: object, address: string | null, credits: readonly SourceCredit[]): void {
  bound.set(layer, {
    address: address === null ? null : canonicalSource(address),
    partial: address !== null && canonicalSourceIsPartial(address),
    credits,
  });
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

/** Whether the kept address of a layer leaves out part of the one it was opened from. */
export function sourceAddressIsPartial(layer: object): boolean {
  return bound.get(layer)?.partial ?? false;
}

/** An S3 object version: names the data and grants no access. Other values are dropped. */
const VERSION_ID = /^[A-Za-z0-9._-]{1,1024}$/;

/**
 * An address without user name, password, query and fragment, for comparing
 * and keeping. The query is dropped whole, catalogue addresses included,
 * since an address can carry a credential under any parameter name; only an
 * S3 `versionId` of plain characters stays. An address that does not parse is
 * cut at its first `?` or `#`, and loses everything between its scheme and its
 * last `@`.
 */
export function canonicalSource(address: string): string {
  let u: URL;
  try { u = new URL(address); } catch {
    return address.replace(/[?#][\s\S]*$/, '').replace(/^([a-z][a-z0-9+.-]*:[\\/]*)(?![\\/])[\s\S]*@/i, '$1');
  }
  const version = u.searchParams.get('versionId');
  u.username = '';
  u.password = '';
  u.hash = '';
  u.search = '';
  if (version !== null && VERSION_ID.test(version)) u.searchParams.set('versionId', version);
  return u.toString();
}

/**
 * Whether {@link canonicalSource} leaves out a query string, user name or
 * password of `address`, so the kept address may not open the same file. A
 * fragment never reaches the server, so dropping one does not count.
 */
export function canonicalSourceIsPartial(address: string): boolean {
  let u: URL;
  try { u = new URL(address); } catch { return canonicalSource(address) !== address.replace(/#[\s\S]*$/, ''); }
  if (u.username !== '' || u.password !== '') return true;
  return u.search !== '' && new URL(canonicalSource(address)).search !== u.search;
}

/** Whether an address is an http or https URL. */
export function isWebAddress(address: string): boolean {
  try { return /^https?:$/.test(new URL(address).protocol); } catch { return false; }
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
    let end = u.pathname.length;
    while (u.pathname[end - 1] === '/') end--;
    return `${u.host.replace(/^www\./i, '')}${u.pathname.slice(0, end)}`;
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
  return t && isWebAddress(t) ? t : null;
}

/** A credit read back from a file, or null when it is not one. */
export function parseSourceCredit(raw: unknown): SourceCredit | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const requiredCredit = text(r.requiredCredit), survey = text(r.survey), source = webUrl(r.source), terms = text(r.terms);
  if (!requiredCredit || !survey || !source || !terms) return null;
  return {
    requiredCredit, survey, terms, source: canonicalSource(source),
    provider: text(r.provider) ?? requiredCredit, tile: text(r.tile), period: text(r.period), termsUrl: webUrl(r.termsUrl),
  };
}
