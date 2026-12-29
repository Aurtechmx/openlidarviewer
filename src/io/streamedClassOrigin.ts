/**
 * streamedClassOrigin.ts: how the class codes of a streamed LAS, LAZ or COPC
 * file arose, and whether its intensity is a display mapping, from the
 * declaration OpenLiDARViewer writes into its own LAS files
 * (`olvDeclaration.ts`).
 *
 * The declaration sits in the VLR block between the public header and the
 * point records. A streaming source reads only the head of the file, so the
 * block is read from the bytes the source already holds and, for a file whose
 * System Identifier names OpenLiDARViewer and whose block runs past them, by
 * one bounded range read of the block. The class origin follows the rules of
 * a whole-file load:
 *
 *   - the declared origin, when the file states one;
 *   - null when the file holds no declared origin (another writer's file, or
 *     an OpenLiDARViewer file of source codes): the codes read as the
 *     producer's, as they do on a whole-file load;
 *   - undefined when the block could not be read: nothing is stated.
 *
 * The step of the source's coordinates an OpenLiDARViewer file states is read
 * from the same block (`statedSourceStep.ts`).
 *
 * Pure: no DOM; bytes arrive through the injected reader.
 */
import { OLV_SYSTEM_IDENTIFIER, readOlvDeclaration, readOlvProvenanceText, type OlvClassOrigin } from './olvDeclaration';
import { readExtraBytesRecord } from './lasExtraBytes';
import { extraBytesFieldNames } from './sourceSpectral';
import { statedSteps, type StatedStep } from './statedSourceStep';

/** Reads `length` bytes at `offset` of the file. */
export type ByteRangeReader = (offset: number, length: number) => Promise<ArrayBuffer>;

/** The largest VLR block read to find the declaration. */
export const MAX_DECLARATION_BLOCK_BYTES = 1024 * 1024;

/** The LAS public header fields read here: System Identifier, header size, offset to point data, VLR count. */
const OFFSET_SYSTEM_IDENTIFIER = 26;
const OFFSET_HEADER_SIZE = 94;
const OFFSET_TO_POINT_DATA = 96;
const OFFSET_NUM_VLR = 100;
const MIN_HEAD_BYTES = OFFSET_NUM_VLR + 4;
/** The LAS 1.4 public header, read when the caller holds no head. */
const HEADER_BYTES = 375;

/** The System Identifier as a whole-file load reads it: up to the first NUL, trimmed. */
function systemIdentifier(view: DataView): string {
  let s = '';
  for (let i = 0; i < 32; i++) {
    const c = view.getUint8(OFFSET_SYSTEM_IDENTIFIER + i);
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s.trim();
}

/** The head of an OpenLiDARViewer LAS up to its point data; null for another writer's file, undefined when unread. */
interface OlvHead { readonly block: ArrayBuffer; readonly headerSize: number; readonly vlrCount: number }

async function readOlvHead(read: ByteRangeReader, fileBytes: number, head?: ArrayBuffer): Promise<OlvHead | null | undefined> {
  let block: ArrayBuffer;
  try {
    block = head ?? await read(0, Math.min(fileBytes, HEADER_BYTES));
  } catch {
    return undefined;
  }
  if (block.byteLength < MIN_HEAD_BYTES) return undefined;
  const view = new DataView(block);
  const headerSize = view.getUint16(OFFSET_HEADER_SIZE, true);
  const vlrCount = view.getUint32(OFFSET_NUM_VLR, true);
  if (systemIdentifier(view) !== OLV_SYSTEM_IDENTIFIER || headerSize === 0 || vlrCount === 0) return null;
  const blockEnd = Math.min(view.getUint32(OFFSET_TO_POINT_DATA, true), fileBytes);
  if (block.byteLength < blockEnd) {
    if (blockEnd > MAX_DECLARATION_BLOCK_BYTES) return undefined;
    try {
      block = await read(0, blockEnd);
    } catch {
      return undefined;
    }
    if (block.byteLength < blockEnd) return undefined;
  }
  return { block, headerSize, vlrCount };
}

/** What a streamed file declares about its classes and its intensity. */
export interface StreamedDeclaration {
  /** See the module note for null and undefined. */
  readonly classOrigin: OlvClassOrigin | null | undefined;
  /** The intensity is a display mapping, not measured; false when nothing says so or the block was not read. */
  readonly intensityNormalised: boolean;
  /** A normalised intensity whose measured values are in the Extra Bytes field source_intensity. */
  readonly intensityInSourceField?: boolean;
}

/**
 * The declaration of a streamed file. `head` is the start of the file the
 * caller already read, when it holds one; otherwise the public header is read
 * first.
 */
export async function readStreamedDeclaration(read: ByteRangeReader, fileBytes: number, head?: ArrayBuffer): Promise<StreamedDeclaration> {
  const olv = await readOlvHead(read, fileBytes, head);
  const declared = olv ? readOlvDeclaration(olv.block, olv.headerSize, olv.vlrCount, OLV_SYSTEM_IDENTIFIER) : null;
  const intensityNormalised = declared?.intensityNormalised === true;
  return {
    classOrigin: olv ? declared?.classOrigin ?? null : olv,
    intensityNormalised,
    ...(olv && intensityNormalised && extraBytesFieldNames(readExtraBytesRecord(olv.block, olv.headerSize, olv.vlrCount)).includes('source_intensity')
      ? { intensityInSourceField: true }
      : {}),
  };
}

/** What a streamed file states about the step of its source's coordinates; empty when it states nothing or was not read. */
export async function readStreamedStatedSteps(read: ByteRangeReader, fileBytes: number): Promise<readonly StatedStep[]> {
  const olv = await readOlvHead(read, fileBytes);
  const text = olv ? readOlvProvenanceText(olv.block, olv.headerSize, olv.vlrCount, OLV_SYSTEM_IDENTIFIER) : null;
  return text ? statedSteps(text.split('\n')) : [];
}
