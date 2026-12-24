/**
 * strictXml.test.ts: what the bounded XML reader accepts, and the refusal of
 * everything else, hostile documents included.
 */
import { describe, it, expect } from 'vitest';
import { decodeXmlBytes, readXmlEvents, XmlRefusal, type XmlEvent, type XmlLimits } from '../src/io/strictXml';

const LIMITS: XmlLimits = { depth: 4, attributes: 3, attributeChars: 20 };
const events = (xml: string, limits = LIMITS): XmlEvent[] => [...readXmlEvents(xml, limits)];
const named = (ns: string, local: string): string => (ns ? `{${ns}}${local}` : local);
function short(e: XmlEvent): string {
  switch (e.type) {
    case 'open': {
      const attributes = e.attributes.map((a) => `${named(a.ns, a.local)}=${a.value}`);
      return `<${[named(e.ns, e.local), ...attributes].join(' ')}>`;
    }
    case 'close': return '>';
    case 'text': return e.text;
    case 'comment': return '#';
    default: return 'pause';
  }
}
/** The events in short: `<name k=v>`, `>`, text, `#`. Namespaces stand in braces. */
const brief = (xml: string, limits = LIMITS): string[] => events(xml, limits).map(short);
function refusal(xml: string, limits = LIMITS): string {
  try {
    events(xml, limits);
  } catch (e) {
    expect(e).toBeInstanceOf(XmlRefusal);
    return `${(e as XmlRefusal).code} ${(e as XmlRefusal).message}`;
  }
  return 'read';
}

describe('strict XML: what is read', () => {
  it('gives tags, attributes, text, CDATA and comments in order', () => {
    expect(brief('<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n<!-- a --><a x="1" y=\'2\' ><b/>one<![CDATA[<two>&]]><!--c--></a >\n'))
      .toEqual(['#', '<a x=1 y=2>', '<b>', '>', 'one', '<two>&', '#', '>']);
  });

  it('resolves the five entities and character references, and nothing twice', () => {
    expect(brief('<a x="&lt;&amp;lt;&quot;&#65;&#x1F600;">&gt;&apos;&#0000000000065;&#10;</a>', { ...LIMITS, attributeChars: 40 })).toEqual(['<a x=<&lt;"A\u{1F600}>', ">'A\n", '>']);
  });

  it('turns line breaks into spaces in a value and into one kind in text', () => {
    expect(brief('<a x="1\r\n2\t3&#10;">p\r\nq\rr</a>')).toEqual(['<a x=1 2 3\n>', 'p\nq\nr', '>']);
  });

  it('gives a long text in pieces that join to the whole, with no reference and no line break cut', () => {
    // Every start puts another character of the pattern at the end of a piece.
    for (let start = 0; start < 9; start++) {
      const raw = `${'x'.repeat(start)}${'&amp;\r\n&#13;'.repeat(30_000)}`;
      for (const [xml, whole] of [
        [`<a>${raw}</a>`, `${'x'.repeat(start)}${'&\n\r'.repeat(30_000)}`],
        [`<a><![CDATA[${raw}]]></a>`, raw.replaceAll('\r\n', '\n')],
      ] as const) {
        const all = events(xml);
        const texts = all.flatMap((e) => (e.type === 'text' ? [e.text] : []));
        expect(texts.length).toBeGreaterThan(3);
        expect(texts.join('') === whole).toBe(true);
        expect(all.filter((e) => e.type === 'pause').length).toBeGreaterThan(xml.length / 131_072 - 1);
      }
    }
  });

  it('resolves namespaces by scope, and leaves an attribute with no prefix in none', () => {
    expect(brief('<a xmlns="u" xmlns:p="v"><p:b p:k="1" k="2"/><b xmlns=""/><b xml:id="3"/></a>'))
      .toEqual(['<{u}a>', '<{v}b {v}k=1 k=2>', '>', '<b>', '>', '<{u}b {http://www.w3.org/XML/1998/namespace}id=3>', '>', '>']);
  });

  it('reads names and text beyond ASCII', () => {
    expect(brief('<peñón señal="ä">点</peñón>')).toEqual(['<peñón señal=ä>', '点', '>']);
  });
});

describe('strict XML: declarations and references that are refused', () => {
  it.each([
    ['an entity expansion', '<!DOCTYPE a [<!ENTITY x "ha"><!ENTITY y "&x;&x;">]><a>&y;</a>', /^xml\.dtd Line 1: the file has a document type/],
    ['an external DTD', '<!DOCTYPE a SYSTEM "http://127.0.0.1/a.dtd"><a/>', /^xml\.dtd/],
    ['an external entity', '<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>', /^xml\.dtd/],
    ['a document type in lower case', '<!doctype a><a/>', /^xml\.dtd/],
    ['a document type inside the root', '<a>\n<!ENTITY x "1"></a>', /^xml\.dtd Line 2/],
    ['an entity with no definition', '<a>&nbsp;</a>', /^xml\.entity Line 1: the entity "&nbsp;" is not read/],
    ['an entity named as an object property', '<a>&constructor;</a>', /^xml\.entity/],
    ['an entity in a value', '<a x="&y;"/>', /^xml\.entity/],
    ['a stylesheet', '<?xml-stylesheet href="http://127.0.0.1/a.xsl"?><a/>', /^xml\.instruction/],
    ['a second declaration', '<a/><?xml version="1.0"?>', /^xml\.instruction/],
    ['a declaration after a space', ' <?xml version="1.0"?><a/>', /^xml\.instruction/],
    ['another encoding stated', '<?xml version="1.0" encoding="ISO-8859-1"?><a/>', /^xml\.encoding .*"ISO-8859-1"/],
    ['UTF-16 stated in UTF-8 text', '<?xml version="1.0" encoding="UTF-16"?><a/>', /^xml\.encoding/],
    ['XML 1.1', '<?xml version="1.1"?><a/>', /^xml\.malformed Line 1: the file is XML 1\.1/],
  ])('refuses %s', (_what, xml, why) => {
    expect(refusal(xml)).toMatch(why);
  });
});

describe('strict XML: limits', () => {
  const nested = (k: number): string => '<a>'.repeat(k) + '</a>'.repeat(k);
  it('reads to its depth and not one deeper', () => {
    expect(refusal(nested(4))).toBe('read');
    expect(refusal(nested(5))).toMatch(/^xml\.limit Line 1: elements are nested deeper than 4 levels/);
    expect(refusal(`${'<a>'.repeat(4)}<b/>${'</a>'.repeat(4)}`)).toMatch(/^xml\.limit/);
  });

  it('refuses a million open tags without exhausting the stack', () => {
    expect(refusal('<a>'.repeat(1_000_000))).toMatch(/^xml\.limit/);
  });

  it('counts attributes, namespace declarations included', () => {
    expect(refusal('<a b="" c="" d=""/>')).toBe('read');
    expect(refusal('<a b="" c="" d="" e=""/>')).toMatch(/^xml\.limit .*more than 3 attributes/);
    expect(refusal('<a xmlns:p="1" xmlns:q="2" xmlns:r="3" xmlns:s="4"/>')).toMatch(/^xml\.limit/);
  });

  it('refuses a name and a reference with no end in sight', () => {
    expect(refusal(`<${'n'.repeat(65_537)}/>`)).toMatch(/^xml\.limit .*a name is longer than 65,536 characters/);
    expect(refusal(`<a>&${'n'.repeat(70_000)};</a>`)).toMatch(/^xml\.limit .*a reference is longer than 65,536 characters/);
    expect(refusal(`<a>&#${'0'.repeat(1000)}65;</a>`)).toBe('read');
  });

  it('refuses a value past its length', () => {
    expect(refusal(`<a b="${'x'.repeat(20)}"/>`)).toBe('read');
    expect(refusal(`<a b="${'x'.repeat(21)}"/>`)).toMatch(/^xml\.limit .*longer than 20 characters/);
    expect(refusal(`<a b="${'x'.repeat(5_000_000)}"/>`)).toMatch(/^xml\.limit/);
  });
});

describe('strict XML: text that is not well formed', () => {
  it.each([
    ['nothing', ''], ['only space', ' \n'], ['only text', 'P17,1,2,3'], ['text before the root', 'x<a/>'], ['text after the root', '<a/>x'], ['two roots', '<a/><b/>'],
    ['an open root', '<a>'], ['a crossed pair', '<a><b></a></b>'], ['a stray end tag', '</a>'], ['an end tag past the root', '<a/></a>'], ['an end tag with a prefix', '<a></p:a>'],
    ['a cut tag', '<a'], ['a cut attribute', '<a b='], ['a cut value', '<a b="1'], ['a cut end tag', '<a></a'], ['a cut comment', '<a><!-- '], ['a cut CDATA section', '<a><![CDATA[x</a>'],
    ['a value with no quotes', '<a b=1/>'], ['an attribute with no value', '<a b/>'], ['attributes with no space', '<a b="1"c="2"/>'], ['an attribute given twice', '<a b="1" b="2"/>'],
    ['"<" in a value', '<a b="<"/>'], ['a bare "&"', '<a>a & b</a>'], ['an unfinished reference', '<a>&#65</a>'], ['a reference to no character', '<a>&#0;</a>'], ['a reference to a surrogate', '<a>&#xD800;</a>'],
    ['a reference past Unicode', '<a>&#99999999999;</a>'], ['a hexadecimal reference in upper case', '<a>&#X41;</a>'], ['a control character', '<a>\u0001</a>'], ['a zero byte', '<a>\u0000</a>'], ['a non-character', '<a>\uFFFE</a>'], ['an unpaired surrogate', '<a>\uD800</a>'],
    ['"]]>" in text', '<a>]]></a>'], ['"--" in a comment', '<a><!-- a -- b --></a>'], ['a comment that ends in "--->"', '<a><!-- a ---></a>'], ['CDATA outside the root', '<a/><![CDATA[x]]>'],
    ['a space before a name', '< a/>'], ['a name that starts with a digit', '<1a/>'], ['a "/" inside a tag', '<a / b="1"/>'], ['a declaration with no version', '<?xml encoding="UTF-8"?><a/>'],
    ['a prefix with no declaration', '<p:a/>'], ['an attribute prefix with no declaration', '<a p:b="1"/>'], ['two prefixes', '<a xmlns:p="u"><p:p:b/></a>'], ['an empty prefix', '<:a/>'], ['a local name that starts with a digit', '<p:1a xmlns:p="u"/>'],
    ['one attribute through two prefixes', '<a xmlns:p="u" xmlns:q="u"><b p:k="1" q:k="2"/></a>'], ['a prefix declared twice', '<a xmlns:p="u" xmlns:p="v"/>'], ['a prefix declared empty', '<a xmlns:p=""/>'],
    ['the xml prefix bound elsewhere', '<a xmlns:xml="u"/>'], ['the xmlns prefix bound', '<a xmlns:xmlns="u"/>'], ['an element with the xmlns prefix', '<xmlns:a/>'],
  ])('refuses %s', (_what, xml) => {
    expect(refusal(xml)).toMatch(/^xml\.malformed Line \d+: the XML is not well formed: /);
  });

  it('names the line', () => {
    expect(refusal('<a>\r\n\r\n<b></c></a>')).toMatch(/^xml\.malformed Line 3: /);
    expect(refusal('<a>\r\r\n\n<b></c></a>')).toMatch(/^xml\.malformed Line 4: /);
  });
});

describe('strict XML: bytes', () => {
  const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);
  const code = (b: Uint8Array): string => {
    try { return decodeXmlBytes(b); } catch (e) { return (e as XmlRefusal).code; }
  };
  it('reads UTF-8 with or without a byte-order mark', () => {
    expect(code(utf8('<a>é</a>'))).toBe('<a>é</a>');
    expect(code(utf8('\uFEFF<a/>'))).toBe('<a/>');
  });

  it('refuses UTF-16, and Latin-1 bytes in a file that says UTF-8', () => {
    const wide = (s: string, little: boolean): Uint8Array => Uint8Array.from([...s].flatMap((c) => (little ? [c.charCodeAt(0), 0] : [0, c.charCodeAt(0)])));
    expect(code(Uint8Array.from([0xff, 0xfe, ...wide('<a/>', true)]))).toBe('xml.encoding');
    expect(code(Uint8Array.from([0xfe, 0xff, ...wide('<a/>', false)]))).toBe('xml.encoding');
    expect(code(wide('<a/>', true))).toBe('xml.encoding');
    expect(code(wide('<a/>', false))).toBe('xml.encoding');
    expect(code(Uint8Array.from([...utf8('<?xml version="1.0" encoding="UTF-8"?><a>'), 0xe9, ...utf8('</a>')]))).toBe('xml.encoding');
    // A byte pair that writes "<" in more bytes than it needs.
    expect(code(Uint8Array.from([...utf8('<a>'), 0xc0, 0xbc, ...utf8('</a>')]))).toBe('xml.encoding');
  });
});
