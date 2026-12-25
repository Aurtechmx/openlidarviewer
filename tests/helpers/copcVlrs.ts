/** copcVlrs.ts: a COPC file with header records added to it, every stored offset moved to match. */

export interface AddedVlr { readonly id: number; readonly data: Uint8Array; readonly user?: string }

const INFO = 375 + 54;
/** The end of the COPC info record, always the first VLR. */
const AFTER_INFO = INFO + 160;

/** `file` with `vlrs` after its COPC info record and `evlrs` after its last byte. */
export function withVlrs(file: ArrayBuffer, vlrs: readonly AddedVlr[], evlrs: readonly AddedVlr[] = []): ArrayBuffer {
  const old = new Uint8Array(file);
  const grown = vlrs.reduce((n, v) => n + 54 + v.data.length, 0);
  const out = new Uint8Array(old.length + grown + evlrs.reduce((n, v) => n + 60 + v.data.length, 0));
  out.set(old.subarray(0, AFTER_INFO));
  out.set(old.subarray(AFTER_INFO), AFTER_INFO + grown);
  const view = new DataView(out.buffer);
  const write = (p: number, v: AddedVlr, head: 54 | 60): number => {
    out.set(new TextEncoder().encode(v.user ?? 'LASF_Spec'), p + 2);
    view.setUint16(p + 18, v.id, true);
    if (head === 54) view.setUint16(p + 20, v.data.length, true);
    else view.setBigUint64(p + 20, BigInt(v.data.length), true);
    out.set(v.data, p + head);
    return p + head + v.data.length;
  };
  vlrs.reduce((p, v) => write(p, v, 54), AFTER_INFO);
  evlrs.reduce((p, v) => write(p, v, 60), old.length + grown);
  const move = (p: number): number => {
    const to = Number(view.getBigUint64(p, true)) + grown;
    view.setBigUint64(p, BigInt(to), true);
    return to;
  };
  view.setUint32(96, view.getUint32(96, true) + grown, true);
  view.setUint32(100, view.getUint32(100, true) + vlrs.length, true);
  view.setUint32(243, view.getUint32(243, true) + evlrs.length, true);
  move(235);
  const pages: Array<[number, number]> = [[move(INFO + 40), Number(view.getBigUint64(INFO + 48, true))]];
  for (let page = pages.pop(); page; page = pages.pop()) {
    for (let p = page[0]; p < page[0] + page[1]; p += 32) {
      const at = move(p + 16);
      if (view.getInt32(p + 28, true) === -1) pages.push([at, view.getInt32(p + 24, true)]);
    }
  }
  return out.buffer;
}
