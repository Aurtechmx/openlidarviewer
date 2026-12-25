/**
 * strictXml.ts: a bounded reader for a small, strict part of XML 1.0 with
 * namespaces, giving one event per tag and one or more per text run.
 *
 * It opens nothing and defines nothing: a document type declaration, an entity
 * other than the five of XML itself, and a processing instruction are refused
 * where they stand. So is any text that is not well formed. Nesting, the
 * number of attributes on an element and the length of a name, a reference and
 * a value have limits. A long text comes in pieces, and a `pause` event follows
 * every stretch of the document, so a caller can stop inside either.
 * The reader is plain code, so a file gives the same result in every browser
 * and in a worker.
 *
 * Pure: no DOM, no I/O.
 */

export type XmlRefusalCode = 'xml.malformed' | 'xml.dtd' | 'xml.entity' | 'xml.instruction' | 'xml.encoding' | 'xml.limit';

/** Why a document is not read. The message is a sentence for the reader of the page. */
export class XmlRefusal extends Error {
  readonly code: XmlRefusalCode;
  constructor(code: XmlRefusalCode, message: string) {
    super(message);
    this.name = 'XmlRefusal';
    this.code = code;
  }
}

export interface XmlLimits {
  /** Deepest nesting, the root counting as 1. */
  readonly depth: number;
  /** Most attributes on one element, namespace declarations included. */
  readonly attributes: number;
  /** Longest attribute value as written, in characters. */
  readonly attributeChars: number;
}

export interface XmlAttribute {
  /** Namespace name, empty for an attribute with no prefix. */
  readonly ns: string;
  readonly local: string;
  readonly value: string;
}

export type XmlEvent =
  | { readonly type: 'open'; readonly ns: string; readonly local: string; readonly attributes: readonly XmlAttribute[] }
  | { readonly type: 'close' }
  /** A piece of a text run. The pieces join to the whole. */
  | { readonly type: 'text'; readonly text: string }
  /** A comment, which divides the text around it. */
  | { readonly type: 'comment' }
  /** Nothing in the document: one to two times {@link XML_STRETCH} characters were read since the last one. */
  | { readonly type: 'pause' };

/** Characters read before a pause is due. Also the longest piece of text, name and reference. */
export const XML_STRETCH = 65_536;

export const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';

const NAME_START = ':A-Z_a-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD\\u{10000}-\\u{EFFFF}';
const NAME = new RegExp(`[${NAME_START}][${NAME_START}\\-.0-9\\u00B7\\u0300-\\u036F\\u203F\\u2040]*`, 'uy');
const STARTS_NAME = new RegExp(`^[${NAME_START}]`, 'u');
const SPACE = /[ \t\r\n]+/y;
/** Characters XML 1.0 does not allow anywhere. */
const FORBIDDEN = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
const WHITE = '[ \\t\\r\\n]';
const QUOTED = `(?:"([^"<]*)"|'([^'<]*)')`;
const YES_NO = `(?:"(?:yes|no)"|'(?:yes|no)')`;
const pseudoAttribute = (name: string, value: string): string => `${WHITE}+${name}${WHITE}*=${WHITE}*${value}`;
/** The XML declaration. Groups 1 and 2 hold the version, 3 and 4 the encoding. */
const DECLARATION = new RegExp(`<\\?xml${pseudoAttribute('version', QUOTED)}(?:${pseudoAttribute('encoding', QUOTED)})?(?:${pseudoAttribute('standalone', YES_NO)})?${WHITE}*\\?>`, 'y');
const ENTITIES: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** The text of UTF-8 bytes. Refuses another encoding and bytes that are not UTF-8. */
export function decodeXmlBytes(bytes: Uint8Array): string {
  const [a, b] = bytes;
  if ((a === 0xff && b === 0xfe) || (a === 0xfe && b === 0xff) || a === 0 || b === 0) {
    throw new XmlRefusal('xml.encoding', 'The file is not in UTF-8. Save it as UTF-8 and choose it again.');
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new XmlRefusal('xml.encoding', 'The file holds bytes that are not UTF-8. Save it as UTF-8 and choose it again.');
  }
}

/** The namespaces an element declares, and those around it. */
interface Scope {
  readonly own: ReadonlyMap<string, string>;
  readonly outer: Scope | null;
}
function lookUp(scope: Scope, prefix: string): string | undefined {
  for (let s: Scope | null = scope; s; s = s.outer) {
    const ns = s.own.get(prefix);
    if (ns !== undefined) return ns;
  }
  return undefined;
}

/** Text with each line break as one line feed. */
const lineFeeds = (s: string): string => (s.includes('\r') ? s.replace(/\r\n?/g, '\n') : s);

const short = (s: string): string => (s.length > 60 ? `${s.slice(0, 60)}…` : s);

/** The prefix a namespace declaration binds, '' for the default namespace, or null for any other attribute. */
function declaredPrefix(prefix: string, local: string): string | null {
  if (prefix === 'xmlns') return local;
  return prefix === '' && local === 'xmlns' ? '' : null;
}

function characterOf(code: number): string | null {
  if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
  const c = String.fromCodePoint(code);
  return FORBIDDEN.test(c) ? null : c;
}

/** The events of a document, in order. Throws an {@link XmlRefusal} at the first thing it does not read. */
export function* readXmlEvents(text: string, limits: XmlLimits): Generator<XmlEvent, void, undefined> {
  let at = 0;
  let pauseAt = XML_STRETCH;
  /** Whether a stretch has been read since the last pause. */
  const due = (): boolean => {
    if (at < pauseAt) return false;
    pauseAt = at + XML_STRETCH;
    return true;
  };

  const lineOf = (place: number): number => {
    let line = 1;
    for (let i = 0; i < place; i++) {
      const c = text.charCodeAt(i);
      if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) line++;
    }
    return line;
  };
  const refuse = (code: XmlRefusalCode, what: string, place = at): never => {
    throw new XmlRefusal(code, `Line ${lineOf(place)}: ${what}`);
  };
  const malformed = (what: string, place = at): never => refuse('xml.malformed', `the XML is not well formed: ${what}.`, place);

  const bad = FORBIDDEN.exec(text);
  if (bad) malformed('it holds a character that XML does not allow', bad.index);

  /** Match a sticky pattern at the cursor and step over it. */
  const take = (pattern: RegExp): string => {
    pattern.lastIndex = at;
    const m = pattern.exec(text);
    if (!m) return '';
    at += m[0].length;
    return m[0];
  };
  const name = (): readonly [prefix: string, local: string] => {
    const from = at;
    const full = take(NAME);
    if (full === '') malformed('a name is missing');
    if (full.length > XML_STRETCH) refuse('xml.limit', `a name is longer than ${XML_STRETCH.toLocaleString('en-US')} characters.`, from);
    const parts = full.split(':');
    if (parts.length > 2 || parts.some((p) => !STARTS_NAME.test(p))) malformed(`"${short(full)}" is not a name with one namespace prefix at most`, from);
    return parts.length === 2 ? [parts[0]!, parts[1]!] : ['', full];
  };
  const decode = (raw: string, place: number): string => {
    if (!raw.includes('&')) return raw;
    return raw.replace(/&([^;&]*)(;?)/g, (_whole: string, ref: string, end: string) => {
      const number = /^#(?:([0-9]+)|x([0-9a-fA-F]+))$/.exec(ref);
      if (end === '' || !(number || /^[^\s#]+$/.test(ref))) return malformed('"&" does not start a reference', place);
      if (number) return characterOf(number[1] ? Number(number[1]) : parseInt(number[2]!, 16)) ?? malformed(`"&${short(ref)};" is not a character XML allows`, place);
      const own = Object.hasOwn(ENTITIES, ref) ? ENTITIES[ref] : undefined;
      return own ?? refuse('xml.entity', `the entity "&${short(ref)};" is not read. Only &amp;, &lt;, &gt;, &quot; and &apos; are.`, place);
    });
  };
  /** The text events from the cursor to `to`, with references resolved when `refs` is set. */
  const pieces = function* (to: number, refs: boolean): Generator<XmlEvent, void, undefined> {
    while (at < to) {
      let end = Math.min(to, at + XML_STRETCH);
      if (end < to) {
        const amp = refs ? text.slice(at, end).lastIndexOf('&') : -1;
        if (amp >= 0 && !text.slice(at + amp, end).includes(';')) {
          if (amp === 0) refuse('xml.limit', `a reference is longer than ${XML_STRETCH.toLocaleString('en-US')} characters.`);
          end = at + amp;
        } else if (text.charAt(end - 1) === '\r' && text.charAt(end) === '\n') {
          end--;
        }
      }
      const piece = lineFeeds(text.slice(at, end));
      yield { type: 'text', text: refs ? decode(piece, at) : piece };
      at = end;
      if (due()) yield { type: 'pause' };
    }
  };
  const upTo = (end: string, from: number, what: string): number => {
    const i = text.indexOf(end, from);
    return i < 0 ? malformed(`${what} does not end`) : i;
  };

  if (text.startsWith('<?xml') && /[ \t\r\n]/.test(text.charAt(5))) {
    DECLARATION.lastIndex = 0;
    const m = DECLARATION.exec(text);
    if (!m) return malformed('its first line is not an XML declaration');
    const version = m[1] ?? m[2];
    if (version !== '1.0') refuse('xml.malformed', `the file is XML ${short(version!)}. XML 1.0 is read.`);
    const encoding = m[3] ?? m[4];
    if (encoding !== undefined && encoding.toLowerCase() !== 'utf-8') {
      refuse('xml.encoding', `the file states the encoding "${short(encoding)}". Save it as UTF-8 and choose it again.`);
    }
    at = m[0].length;
  }

  let scope: Scope = { own: new Map([['', ''], ['xml', XML_NS]]), outer: null };
  const open: Array<{ readonly tag: string; readonly outer: Scope }> = [];
  let rootSeen = false;

  const startTag = function* (): Generator<XmlEvent, void, undefined> {
    const from = at;
    at++;
    const [prefix, local] = name();
    const raw: Array<readonly [prefix: string, local: string, value: string]> = [];
    let closed = false;
    for (;;) {
      const gap = take(SPACE);
      const c = text.charAt(at);
      if (c === '>') { at++; break; }
      if (c === '/') {
        if (text.charAt(at + 1) !== '>') malformed('"/" stands inside a tag');
        at += 2;
        closed = true;
        break;
      }
      if (c === '') malformed('a tag does not end', from);
      if (gap === '') malformed('two attributes have no space between them');
      if (raw.length >= limits.attributes) refuse('xml.limit', `an element has more than ${limits.attributes} attributes.`, from);
      const [p, l] = name();
      take(SPACE);
      if (text.charAt(at) !== '=') malformed(`the attribute "${short(l)}" has no value`);
      at++;
      take(SPACE);
      const quote = text.charAt(at);
      if (quote !== '"' && quote !== "'") malformed(`the value of the attribute "${short(l)}" is not in quotes`);
      const start = at + 1;
      const end = upTo(quote, start, 'an attribute value');
      if (end - start > limits.attributeChars) refuse('xml.limit', `the attribute "${short(l)}" is longer than ${limits.attributeChars.toLocaleString('en-US')} characters.`, start);
      const value = text.slice(start, end);
      if (value.includes('<')) malformed('an attribute value holds "<"', start);
      raw.push([p, l, decode(value.replace(/\r\n|[\t\r\n]/g, ' '), start)]);
      at = end + 1;
      if (due()) yield { type: 'pause' };
    }

    const outer = scope;
    const declared = new Map<string, string>();
    for (const [p, l, value] of raw) {
      const declares = declaredPrefix(p, l);
      if (declares === null) continue;
      if (declared.has(declares)) malformed('a namespace prefix is declared twice on one element', from);
      if (declares === 'xmlns' || value === XMLNS_NS || (declares === 'xml') !== (value === XML_NS) || (declares !== '' && value === '')) {
        malformed('a namespace declaration is not allowed by XML', from);
      }
      declared.set(declares, value);
    }
    if (declared.size > 0) scope = { own: declared, outer };
    const namespaceOf = (p: string): string => lookUp(scope, p) ?? malformed(`the namespace prefix "${short(p)}" is not declared`, from);
    const seen = new Set<string>();
    const attributes: XmlAttribute[] = [];
    for (const [p, l, value] of raw) {
      if (p === 'xmlns' || (p === '' && l === 'xmlns')) continue;
      const ns = p === '' ? '' : namespaceOf(p);
      const key = `${ns} ${l}`;
      if (seen.has(key)) malformed(`the attribute "${short(l)}" is given twice`, from);
      seen.add(key);
      attributes.push({ ns, local: l, value });
    }
    if (prefix === 'xmlns') malformed('an element has the prefix "xmlns"', from);
    if (open.length >= limits.depth) refuse('xml.limit', `elements are nested deeper than ${limits.depth} levels.`, from);
    yield { type: 'open', ns: namespaceOf(prefix), local, attributes };
    if (closed) {
      scope = outer;
      yield { type: 'close' };
    } else {
      open.push({ tag: prefix === '' ? local : `${prefix}:${local}`, outer });
    }
  };

  while (at < text.length) {
    if (due()) yield { type: 'pause' };
    if (text.charAt(at) !== '<') {
      const next = text.indexOf('<', at);
      const end = next < 0 ? text.length : next;
      const run = text.slice(at, end);
      if (open.length === 0) {
        if (/[^ \t\r\n]/.test(run)) malformed('there is text outside the root element');
      } else {
        const stray = run.indexOf(']]>');
        if (stray >= 0) malformed('"]]>" stands in text', at + stray);
        yield* pieces(end, true);
      }
      at = end;
    } else if (text.startsWith('<!--', at)) {
      const end = upTo('--', at + 4, 'a comment');
      if (text.charAt(end + 2) !== '>') malformed('a comment holds "--"', end);
      at = end + 3;
      yield { type: 'comment' };
    } else if (text.startsWith('<![CDATA[', at)) {
      if (open.length === 0) malformed('there is text outside the root element');
      const end = upTo(']]>', at + 9, 'a CDATA section');
      at += 9;
      yield* pieces(end, false);
      at = end + 3;
    } else if (text.startsWith('<!', at)) {
      if (/^<!(?:DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)/i.test(text.slice(at, at + 12))) {
        refuse('xml.dtd', 'the file has a document type or entity declaration. Files with one are not read.');
      }
      malformed('"<!" does not start a comment or a CDATA section');
    } else if (text.startsWith('<?', at)) {
      refuse('xml.instruction', 'the file has a processing instruction. Files with one are not read.');
    } else if (text.startsWith('</', at)) {
      const from = at;
      at += 2;
      const top = open.pop();
      const [prefix, local] = name();
      take(SPACE);
      if (text.charAt(at) !== '>') malformed('an end tag does not end', from);
      const tag = prefix === '' ? local : `${prefix}:${local}`;
      if (top?.tag !== tag) return malformed(top ? `"${short(top.tag)}" is closed by "${short(tag)}"` : `"${short(tag)}" is closed and was not open`, from);
      at++;
      scope = top.outer;
      yield { type: 'close' };
    } else {
      if (open.length === 0 && rootSeen) malformed('it has more than one root element');
      rootSeen = true;
      yield* startTag();
    }
  }
  if (open.length > 0) malformed(`"${short(open.at(-1)!.tag)}" is not closed`);
  if (!rootSeen) malformed('it has no element');
}
