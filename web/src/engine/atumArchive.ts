/**
 * ProjectAtum / Phi Đội CGameData binary archive parser & packer.
 *
 * File header (20 bytes):
 *   uint32 encodeNum (1000)
 *   uint32 dummy (1000)
 *   uint32 totalDataSize (sum of entry payloads)
 *   uint32 entryCount
 *   uint32 parity (0)
 *
 * Per-entry (24-byte header + dataSize payload):
 *   uint32 entryType
 *   uint32 dataSize
 *   uint32 parity (0)
 *   char[12] name (null-terminated ASCII/Latin1)
 */

export interface GameDataEntry {
  type: number;
  name: string;
  data: Uint8Array;
}

export function parseGameData(buffer: ArrayBuffer | Uint8Array): GameDataEntry[] {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  if (bytes.byteLength < 20) {
    throw new Error('File too small to be a CGameData archive');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const encodeNum = view.getUint32(0, true);
  if (encodeNum !== 1000) {
    throw new Error(`Unexpected CGameData encodeNum: ${encodeNum}`);
  }
  const count = view.getUint32(12, true);
  const entries: GameDataEntry[] = [];
  let pos = 20;

  for (let i = 0; i < count; i++) {
    if (pos + 24 > bytes.byteLength) break;
    const entryType = view.getUint32(pos, true);
    const dataSize = view.getUint32(pos + 4, true);
    // pos + 8 is parity
    let nameEnd = 0;
    while (nameEnd < 12 && bytes[pos + 12 + nameEnd] !== 0) {
      nameEnd++;
    }
    let name = '';
    for (let k = 0; k < nameEnd; k++) {
      name += String.fromCharCode(bytes[pos + 12 + k]);
    }
    pos += 24;
    if (pos + dataSize > bytes.byteLength) {
      entries.push({
        type: entryType,
        name,
        data: bytes.slice(pos),
      });
      break;
    }
    entries.push({
      type: entryType,
      name,
      data: bytes.slice(pos, pos + dataSize),
    });
    pos += dataSize;
  }
  return entries;
}

export function packGameData(entries: GameDataEntry[]): Uint8Array {
  let totalDataSize = 0;
  for (const e of entries) {
    totalDataSize += e.data.byteLength;
  }
  const totalBytes = 20 + entries.length * 24 + totalDataSize;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);

  view.setUint32(0, 1000, true);
  view.setUint32(4, 1000, true);
  view.setUint32(8, totalDataSize, true);
  view.setUint32(12, entries.length, true);
  view.setUint32(16, 0, true);

  let pos = 20;
  for (const e of entries) {
    view.setUint32(pos, e.type >>> 0, true);
    view.setUint32(pos + 4, e.data.byteLength >>> 0, true);
    view.setUint32(pos + 8, 0, true);
    for (let k = 0; k < 12; k++) {
      out[pos + 12 + k] = k < e.name.length ? e.name.charCodeAt(k) & 0xff : 0;
    }
    pos += 24;
    out.set(e.data, pos);
    pos += e.data.byteLength;
  }
  return out;
}

export function isXFilePayload(data: Uint8Array): boolean {
  return (
    data.byteLength >= 4 &&
    data[0] === 0x78 && // 'x'
    data[1] === 0x6f && // 'o'
    data[2] === 0x66 && // 'f'
    data[3] === 0x20    // ' '
  );
}
