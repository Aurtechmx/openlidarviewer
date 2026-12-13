/** A strict reader for the DXF subset this app writes: throws on a malformed record. */
export interface DxfRecord { readonly type: string; readonly tags: ReadonlyArray<readonly [number, string]> }
export const tag = (r: DxfRecord, code: number): string | undefined => r.tags.find(([c]) => c === code)?.[1];
export const tags = (r: DxfRecord, code: number): string[] => r.tags.filter(([c]) => c === code).map(([, v]) => v);

export function readDxf(text: string): { header: Map<string, string>; sections: Map<string, DxfRecord[]>; comments: string[] } {
  const lines = text.replace(/\n$/, '').split('\n');
  if (lines.length % 2) throw new Error('odd line count');
  const pairs: Array<[number, string]> = [];
  const comments: string[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    if (!/^\d+$/.test(lines[i]!)) throw new Error(`bad group code "${lines[i]}"`);
    if (lines[i] === '999') comments.push(lines[i + 1]!);
    else pairs.push([Number(lines[i]), lines[i + 1]!]);
  }
  const sections = new Map<string, DxfRecord[]>();
  const header = new Map<string, string>();
  let section = '';
  let open: Array<[number, string]> | null = null;
  for (let i = 0; i < pairs.length; i++) {
    const [c, v] = pairs[i]!;
    if (c === 0 && v === 'SECTION') { section = pairs[++i]![1]; sections.set(section, []); open = null; }
    else if (c === 0 && v === 'ENDSEC') { section = ''; open = null; }
    else if (c === 0 && v === 'EOF') { if (i !== pairs.length - 1) throw new Error('data after EOF'); }
    else if (section === '') throw new Error(`tag ${c} outside a section`);
    else if (section === 'HEADER') { if (c === 9) header.set(v, pairs[i + 1]![1]); }
    else if (c === 0) { open = []; sections.get(section)!.push({ type: v, tags: open }); }
    else { if (!open) throw new Error('tag before a record'); open.push([c, v]); }
  }
  return { header, sections, comments };
}
