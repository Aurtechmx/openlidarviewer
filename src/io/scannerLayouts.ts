/**
 * scannerLayouts.ts: column order of text files whose extension names it, used
 * when the file has no header, and the signatures of robot recordings.
 */
export const SCANNER_TEXT_LAYOUTS = {
  xyzi: ['x', 'y', 'z', 'intensity'],
  xyzrgb: ['x', 'y', 'z', 'r', 'g', 'b'],
  xyzirgb: ['x', 'y', 'z', 'intensity', 'r', 'g', 'b'],
  xyzrgbi: ['x', 'y', 'z', 'r', 'g', 'b', 'intensity'],
} as const;

export function scannerTextLayout(name: string): readonly string[] | null {
  const ext = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  if (!name.includes('.') || !Object.prototype.hasOwnProperty.call(SCANNER_TEXT_LAYOUTS, ext)) return null;
  return SCANNER_TEXT_LAYOUTS[ext as keyof typeof SCANNER_TEXT_LAYOUTS];
}

// A recording can contain point messages in many moving frames, plus images,
// pose and timing records, so it does not open as a single cloud.
const MCAP = [0x89, 0x4d, 0x43, 0x41, 0x50, 0x30, 0x0d, 0x0a];
const BAG = '#ROSBAG V2.0\n';

export function recordingHeader(bytes: Uint8Array): 'MCAP' | 'BAG' | null {
  if (bytes[0] === MCAP[0] && MCAP.every((v, i) => bytes[i] === v)) return 'MCAP';
  if (bytes[0] === 35 && bytes.length >= BAG.length) {
    for (let i = 0; i < BAG.length; i++) if (bytes[i] !== BAG.charCodeAt(i)) return null;
    return 'BAG';
  }
  return null;
}
