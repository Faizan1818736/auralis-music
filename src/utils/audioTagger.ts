import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { Track } from '../types/music';

export interface AudioTagMetadata {
  title: string;
  artist: string;
  album: string;
  coverJpeg?: Uint8Array<ArrayBuffer>;
}

export interface EmbeddedMetadata {
  title?: string;
  artist?: string;
  album?: string;
  coverBytes?: Uint8Array<ArrayBuffer>;
  coverMimeType?: string;
}

export interface CoverArtResult {
  jpegBytes: Uint8Array<ArrayBuffer>;
  dataUrl: string;
}

const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder('utf-8');

function toArrayBufferBytes(src: Uint8Array): Uint8Array<ArrayBuffer> {
  if (src.buffer instanceof ArrayBuffer && src.byteOffset === 0 && src.byteLength === src.buffer.byteLength) {
    return src as Uint8Array<ArrayBuffer>;
  }
  const copy = new Uint8Array(new ArrayBuffer(src.byteLength));
  copy.set(src);
  return copy;
}

function concatBytes(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, p) => sum + p.byteLength, 0);
  const out = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.byteLength;
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.byteLength));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const withoutPrefix = base64.includes(',') ? base64.split(',')[1] : base64;
  const cleaned = withoutPrefix.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const out = new Uint8Array(new ArrayBuffer(binary.length));
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

function writeFourCC(target: Uint8Array, offset: number, type: string): void {
  for (let i = 0; i < 4; i += 1) {
    target[offset + i] = type.charCodeAt(i) & 0xff;
  }
}

function writeSynchsafe(value: number): Uint8Array {
  return new Uint8Array([
    (value >> 21) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 7) & 0x7f,
    value & 0x7f,
  ]);
}

function readSynchsafe(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] & 0x7f) << 21) |
    ((bytes[offset + 1] & 0x7f) << 14) |
    ((bytes[offset + 2] & 0x7f) << 7) |
    (bytes[offset + 3] & 0x7f)
  );
}

function encodeUtf16LeWithBom(text: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(2 + text.length * 2));
  out[0] = 0xff;
  out[1] = 0xfe;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out[2 + i * 2] = code & 0xff;
    out[2 + i * 2 + 1] = (code >> 8) & 0xff;
  }
  return out;
}

function decodeId3Text(raw: Uint8Array, encoding: number): string {
  if (raw.byteLength === 0) return '';
  let end = raw.byteLength;
  if (encoding === 1 || encoding === 2) {
    // Strip trailing UTF-16 null terminator
    while (end >= 2 && raw[end - 1] === 0 && raw[end - 2] === 0) {
      end -= 2;
    }
    const slice = raw.subarray(0, end);
    if (slice.byteLength >= 2 && slice[0] === 0xff && slice[1] === 0xfe) {
      return new TextDecoder('utf-16le').decode(slice.subarray(2)).trim();
    }
    if (slice.byteLength >= 2 && slice[0] === 0xfe && slice[1] === 0xff) {
      return new TextDecoder('utf-16be').decode(slice.subarray(2)).trim();
    }
    return new TextDecoder(encoding === 2 ? 'utf-16be' : 'utf-16le').decode(slice).trim();
  }
  while (end > 0 && raw[end - 1] === 0) end -= 1;
  const slice = raw.subarray(0, end);
  if (encoding === 3) {
    return TEXT_DECODER.decode(slice).trim();
  }
  let s = '';
  for (let i = 0; i < slice.byteLength; i += 1) {
    s += String.fromCharCode(slice[i]);
  }
  return s.trim();
}

// ============================================================================
// ID3v2.3 (.mp3) Builder & Reader
// ============================================================================

export function stripExistingId3v2(bytes: Uint8Array): Uint8Array {
  if (
    bytes.byteLength >= 10 &&
    bytes[0] === 0x49 && // I
    bytes[1] === 0x44 && // D
    bytes[2] === 0x33 && // 3
    bytes[3] <= 4 &&
    bytes[4] === 0
  ) {
    const flags = bytes[5];
    const bodySize = readSynchsafe(bytes, 6);
    const hasFooter = (flags & 0x10) !== 0;
    const tagSize = 10 + bodySize + (hasFooter ? 10 : 0);
    if (tagSize > 0 && tagSize <= bytes.byteLength) {
      return bytes.subarray(tagSize);
    }
  }
  return bytes;
}

function buildId3v23Frame(frameId: string, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const frame = new Uint8Array(new ArrayBuffer(10 + payload.byteLength));
  writeFourCC(frame, 0, frameId);
  const view = new DataView(frame.buffer);
  view.setUint32(4, payload.byteLength, false); // ID3v2.3 uses big-endian uint32 (NOT synchsafe)
  view.setUint16(8, 0, false); // flags
  frame.set(payload, 10);
  return frame;
}

function buildId3TextFrame(frameId: string, value: string): Uint8Array<ArrayBuffer> | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Encoding 0x01 = UTF-16 with BOM (supports ASCII, Devanagari, Urdu, emojis on Android & car stereos)
  const payload = concatBytes([new Uint8Array([0x01]), encodeUtf16LeWithBom(trimmed)]);
  return buildId3v23Frame(frameId, payload);
}

function buildId3ApicFrame(jpegBytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const mime = TEXT_ENCODER.encode('image/jpeg');
  const payload = concatBytes([
    new Uint8Array([0x00]), // ISO-8859-1 encoding for mime & description
    mime,
    new Uint8Array([0x00]), // null terminator after mime
    new Uint8Array([0x03]), // picture type 3 = Cover (front)
    new Uint8Array([0x00]), // empty description + null terminator
    jpegBytes,
  ]);
  return buildId3v23Frame('APIC', payload);
}

export function tagMp3Bytes(
  originalBytes: Uint8Array,
  meta: AudioTagMetadata,
): Uint8Array<ArrayBuffer> {
  const audioBody = stripExistingId3v2(originalBytes);
  const frames: Uint8Array[] = [];

  const tit2 = buildId3TextFrame('TIT2', meta.title);
  if (tit2) frames.push(tit2);

  const tpe1 = buildId3TextFrame('TPE1', meta.artist);
  if (tpe1) frames.push(tpe1);

  const talb = buildId3TextFrame('TALB', meta.album);
  if (talb) frames.push(talb);

  if (meta.coverJpeg && meta.coverJpeg.byteLength > 0) {
    frames.push(buildId3ApicFrame(meta.coverJpeg));
  }

  if (frames.length === 0) {
    return toArrayBufferBytes(originalBytes);
  }

  const framesData = concatBytes(frames);
  const header = new Uint8Array(new ArrayBuffer(10));
  header[0] = 0x49; // I
  header[1] = 0x44; // D
  header[2] = 0x33; // 3
  header[3] = 0x03; // v2.3
  header[4] = 0x00; // rev 0
  header[5] = 0x00; // flags
  header.set(writeSynchsafe(framesData.byteLength), 6);

  return concatBytes([header, framesData, audioBody]);
}

export function extractMp3Metadata(bytes: Uint8Array): EmbeddedMetadata | null {
  if (
    bytes.byteLength < 10 ||
    bytes[0] !== 0x49 ||
    bytes[1] !== 0x44 ||
    bytes[2] !== 0x33
  ) {
    return null;
  }

  const version = bytes[3];
  if (version !== 3 && version !== 4) return null;

  const tagSize = readSynchsafe(bytes, 6);
  const tagEnd = Math.min(bytes.byteLength, 10 + tagSize);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const out: EmbeddedMetadata = {};

  let offset = 10;
  // Skip extended header if present
  if ((bytes[5] & 0x40) !== 0 && offset + 4 <= tagEnd) {
    const extSize =
      version === 4 ? readSynchsafe(bytes, offset) : view.getUint32(offset, false) + 4;
    offset += Math.max(4, extSize);
  }

  while (offset + 10 <= tagEnd) {
    if (bytes[offset] === 0) break; // padding
    const frameId = readFourCC(bytes, offset);
    if (!/^[A-Z0-9]{4}$/.test(frameId)) break;
    const frameSize =
      version === 4 ? readSynchsafe(bytes, offset + 4) : view.getUint32(offset + 4, false);
    if (frameSize <= 0 || offset + 10 + frameSize > tagEnd) break;

    const payload = bytes.subarray(offset + 10, offset + 10 + frameSize);
    if (frameId === 'TIT2' && payload.byteLength > 1) {
      out.title = decodeId3Text(payload.subarray(1), payload[0]);
    } else if (frameId === 'TPE1' && payload.byteLength > 1) {
      out.artist = decodeId3Text(payload.subarray(1), payload[0]);
    } else if (frameId === 'TALB' && payload.byteLength > 1) {
      out.album = decodeId3Text(payload.subarray(1), payload[0]);
    } else if (frameId === 'APIC' && payload.byteLength > 4) {
      const encoding = payload[0];
      let p = 1;
      const mimeEnd = payload.indexOf(0, p);
      if (mimeEnd !== -1 && mimeEnd + 2 < payload.byteLength) {
        const mime =
          TEXT_DECODER.decode(payload.subarray(p, mimeEnd)).trim().toLowerCase() || 'image/jpeg';
        p = mimeEnd + 2; // skip null terminator + picture type byte
        // Skip description terminated by 0 (or 0,0 for UTF-16)
        if (encoding === 1 || encoding === 2) {
          while (p + 1 < payload.byteLength && !(payload[p] === 0 && payload[p + 1] === 0)) {
            p += 2;
          }
          p += 2;
        } else {
          const descEnd = payload.indexOf(0, p);
          p = descEnd !== -1 ? descEnd + 1 : p;
        }
        if (p < payload.byteLength) {
          out.coverBytes = toArrayBufferBytes(payload.subarray(p));
          out.coverMimeType = mime === 'image/jpg' ? 'image/jpeg' : mime;
        }
      }
    }

    offset += 10 + frameSize;
  }

  return out.title || out.artist || out.album || out.coverBytes ? out : null;
}

// ============================================================================
// MP4 / M4A (moov -> udta -> meta -> ilst) Injector & Reader
// ============================================================================

interface Mp4Box {
  type: string;
  offset: number;
  size: number;
  headerSize: number;
  payloadStart: number;
  end: number;
}

const MP4_CONTAINER_TYPES = new Set([
  'moov',
  'trak',
  'edts',
  'mdia',
  'minf',
  'dinf',
  'stbl',
  'mvex',
  'udta',
  'meta',
]);

function parseMp4Boxes(bytes: Uint8Array, start: number, end: number): Mp4Box[] {
  const boxes: Mp4Box[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = start;

  while (pos + 8 <= end) {
    const rawSize = view.getUint32(pos, false);
    const type = readFourCC(bytes, pos + 4);
    let headerSize = 8;
    let boxSize = rawSize;

    if (rawSize === 1) {
      if (pos + 16 > end) break;
      const big = view.getBigUint64(pos + 8, false);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) break;
      boxSize = Number(big);
      headerSize = 16;
    } else if (rawSize === 0) {
      boxSize = end - pos;
    }

    if (boxSize < headerSize || pos + boxSize > end) break;

    boxes.push({
      type,
      offset: pos,
      size: boxSize,
      headerSize,
      payloadStart: pos + headerSize,
      end: pos + boxSize,
    });
    pos += boxSize;
  }

  return boxes;
}

function makeMp4Box(type: string, payload: Uint8Array): Uint8Array<ArrayBuffer> {
  const total = 8 + payload.byteLength;
  const out = new Uint8Array(new ArrayBuffer(total));
  const view = new DataView(out.buffer);
  view.setUint32(0, total, false);
  writeFourCC(out, 4, type);
  out.set(payload, 8);
  return out;
}

function makeMp4FullBox(
  type: string,
  versionAndFlags: number,
  payload: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const total = 12 + payload.byteLength;
  const out = new Uint8Array(new ArrayBuffer(total));
  const view = new DataView(out.buffer);
  view.setUint32(0, total, false);
  writeFourCC(out, 4, type);
  view.setUint32(8, versionAndFlags, false);
  out.set(payload, 12);
  return out;
}

function makeAppleMdirHdlrBox(): Uint8Array<ArrayBuffer> {
  // Standard Apple iTunes metadata handler: 33 bytes total
  const payload = new Uint8Array(new ArrayBuffer(21));
  // pre_defined: 4 zero bytes (0..3)
  writeFourCC(payload, 4, 'mdir'); // handler_type
  writeFourCC(payload, 8, 'appl'); // reserved[0]
  // reserved[1..2] zeros (12..19), name null byte (20)
  return makeMp4FullBox('hdlr', 0, payload);
}

function makeIlstDataBox(typeIndicator: number, valueBytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const payload = new Uint8Array(new ArrayBuffer(8 + valueBytes.byteLength));
  const view = new DataView(payload.buffer);
  view.setUint32(0, typeIndicator, false); // 1 = UTF-8 text, 13 = JPEG
  view.setUint32(4, 0, false); // locale
  payload.set(valueBytes, 8);
  return makeMp4Box('data', payload);
}

function makeIlstTextAtom(atomType: string, text: string): Uint8Array<ArrayBuffer> {
  return makeMp4Box(atomType, makeIlstDataBox(1, TEXT_ENCODER.encode(text)));
}

function makeIlstCoverAtom(jpegBytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return makeMp4Box('covr', makeIlstDataBox(13, jpegBytes));
}

function shiftChunkOffsetsInMoov(
  moovBytes: Uint8Array,
  start: number,
  end: number,
  byteDelta: number,
  oldMoovEnd: number,
): void {
  if (byteDelta === 0) return;
  const view = new DataView(moovBytes.buffer, moovBytes.byteOffset, moovBytes.byteLength);
  const children = parseMp4Boxes(moovBytes, start, end);

  for (const box of children) {
    if (box.type === 'stco') {
      const base = box.payloadStart;
      if (base + 8 > box.end) continue;
      const entryCount = view.getUint32(base + 4, false);
      const tableStart = base + 8;
      if (tableStart + entryCount * 4 > box.end) {
        throw new Error('Corrupt MP4 stco atom encountered');
      }
      for (let i = 0; i < entryCount; i += 1) {
        const pos = tableStart + i * 4;
        const cur = view.getUint32(pos, false);
        if (cur >= oldMoovEnd) {
          const next = cur + byteDelta;
          if (next < 0 || next > 0xffffffff) {
            throw new Error('MP4 stco offset overflow after tagging');
          }
          view.setUint32(pos, next, false);
        }
      }
    } else if (box.type === 'co64') {
      const base = box.payloadStart;
      if (base + 8 > box.end) continue;
      const entryCount = view.getUint32(base + 4, false);
      const tableStart = base + 8;
      if (tableStart + entryCount * 8 > box.end) {
        throw new Error('Corrupt MP4 co64 atom encountered');
      }
      const deltaBig = BigInt(byteDelta);
      const minBig = BigInt(oldMoovEnd);
      for (let i = 0; i < entryCount; i += 1) {
        const pos = tableStart + i * 8;
        const cur = view.getBigUint64(pos, false);
        if (cur >= minBig) {
          const next = cur + deltaBig;
          if (next < 0n) throw new Error('MP4 co64 offset underflow after tagging');
          view.setBigUint64(pos, next, false);
        }
      }
    } else if (MP4_CONTAINER_TYPES.has(box.type)) {
      // `meta` is a FullBox (4-byte version/flags precedes its children)
      const childStart = box.type === 'meta' ? box.payloadStart + 4 : box.payloadStart;
      if (childStart < box.end) {
        shiftChunkOffsetsInMoov(moovBytes, childStart, box.end, byteDelta, oldMoovEnd);
      }
    }
  }
}

export function tagMp4Bytes(
  originalBytes: Uint8Array,
  meta: AudioTagMetadata,
): Uint8Array<ArrayBuffer> {
  const topBoxes = parseMp4Boxes(originalBytes, 0, originalBytes.byteLength);
  const moov = topBoxes.find((b) => b.type === 'moov');
  if (!moov) {
    throw new Error('MP4 moov atom not found');
  }

  // Check if any mdat sits after moov (faststart MP4 files require stco/co64 offset shifting)
  const firstMdatAfterMoov = topBoxes.find((b) => b.type === 'mdat' && b.offset > moov.offset);
  const moovPrecedesMdat = Boolean(firstMdatAfterMoov);

  const moovChildren = parseMp4Boxes(originalBytes, moov.payloadStart, moov.end);
  const existingUdta = moovChildren.find((b) => b.type === 'udta');

  const udtaSiblings: Uint8Array[] = [];
  let existingMeta: Mp4Box | undefined;
  if (existingUdta) {
    const udtaChildren = parseMp4Boxes(originalBytes, existingUdta.payloadStart, existingUdta.end);
    for (const c of udtaChildren) {
      if (c.type === 'meta') {
        existingMeta = c;
      } else {
        udtaSiblings.push(originalBytes.subarray(c.offset, c.end));
      }
    }
  }

  let existingHdlr: Uint8Array | undefined;
  const metaOtherChildren: Uint8Array[] = [];
  let existingIlst: Mp4Box | undefined;

  if (existingMeta && existingMeta.payloadStart + 4 <= existingMeta.end) {
    const metaChildren = parseMp4Boxes(
      originalBytes,
      existingMeta.payloadStart + 4, // skip FullBox version/flags
      existingMeta.end,
    );
    for (const c of metaChildren) {
      if (c.type === 'hdlr') {
        existingHdlr = originalBytes.subarray(c.offset, c.end);
      } else if (c.type === 'ilst') {
        existingIlst = c;
      } else {
        metaOtherChildren.push(originalBytes.subarray(c.offset, c.end));
      }
    }
  }

  const overrideAtoms = new Set<string>();
  const newIlstChildren: Uint8Array[] = [];

  if (meta.title.trim()) overrideAtoms.add('\u00a9nam');
  if (meta.artist.trim()) overrideAtoms.add('\u00a9ART');
  if (meta.album.trim()) overrideAtoms.add('\u00a9alb');
  if (meta.coverJpeg && meta.coverJpeg.byteLength > 0) overrideAtoms.add('covr');

  if (existingIlst) {
    const ilstChildren = parseMp4Boxes(originalBytes, existingIlst.payloadStart, existingIlst.end);
    for (const atom of ilstChildren) {
      if (!overrideAtoms.has(atom.type)) {
        newIlstChildren.push(originalBytes.subarray(atom.offset, atom.end));
      }
    }
  }

  if (meta.title.trim()) newIlstChildren.push(makeIlstTextAtom('\u00a9nam', meta.title.trim()));
  if (meta.artist.trim()) newIlstChildren.push(makeIlstTextAtom('\u00a9ART', meta.artist.trim()));
  if (meta.album.trim()) newIlstChildren.push(makeIlstTextAtom('\u00a9alb', meta.album.trim()));
  if (meta.coverJpeg && meta.coverJpeg.byteLength > 0) {
    newIlstChildren.push(makeIlstCoverAtom(meta.coverJpeg));
  }

  if (newIlstChildren.length === 0) {
    return toArrayBufferBytes(originalBytes);
  }

  const newIlstBox = makeMp4Box('ilst', concatBytes(newIlstChildren));
  const newMetaBox = makeMp4FullBox(
    'meta',
    0,
    concatBytes([existingHdlr || makeAppleMdirHdlrBox(), ...metaOtherChildren, newIlstBox]),
  );
  const newUdtaBox = makeMp4Box('udta', concatBytes([...udtaSiblings, newMetaBox]));

  const newMoovParts: Uint8Array[] = [];
  for (const c of moovChildren) {
    if (c.type !== 'udta') {
      newMoovParts.push(originalBytes.subarray(c.offset, c.end));
    }
  }
  newMoovParts.push(newUdtaBox);

  const newMoovBox = makeMp4Box('moov', concatBytes(newMoovParts));
  const byteDelta = newMoovBox.byteLength - moov.size;

  if (moovPrecedesMdat && byteDelta !== 0) {
    shiftChunkOffsetsInMoov(newMoovBox, 8, newMoovBox.byteLength, byteDelta, moov.end);
  }

  return concatBytes([
    originalBytes.subarray(0, moov.offset),
    newMoovBox,
    originalBytes.subarray(moov.end),
  ]);
}

export function extractMp4Metadata(bytes: Uint8Array): EmbeddedMetadata | null {
  try {
    const topBoxes = parseMp4Boxes(bytes, 0, bytes.byteLength);
    const moov = topBoxes.find((b) => b.type === 'moov');
    if (!moov) return null;
    const udta = parseMp4Boxes(bytes, moov.payloadStart, moov.end).find((b) => b.type === 'udta');
    if (!udta) return null;
    const meta = parseMp4Boxes(bytes, udta.payloadStart, udta.end).find((b) => b.type === 'meta');
    if (!meta || meta.payloadStart + 4 > meta.end) return null;
    const ilst = parseMp4Boxes(bytes, meta.payloadStart + 4, meta.end).find((b) => b.type === 'ilst');
    if (!ilst) return null;

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const atoms = parseMp4Boxes(bytes, ilst.payloadStart, ilst.end);
    const out: EmbeddedMetadata = {};

    for (const atom of atoms) {
      const dataBox = parseMp4Boxes(bytes, atom.payloadStart, atom.end).find((b) => b.type === 'data');
      if (!dataBox || dataBox.payloadStart + 8 > dataBox.end) continue;
      const typeIndicator = view.getUint32(dataBox.payloadStart, false);
      const val = bytes.subarray(dataBox.payloadStart + 8, dataBox.end);

      if (atom.type === '\u00a9nam' && val.byteLength > 0) {
        out.title = TEXT_DECODER.decode(val).trim();
      } else if (atom.type === '\u00a9ART' && val.byteLength > 0) {
        out.artist = TEXT_DECODER.decode(val).trim();
      } else if (atom.type === '\u00a9alb' && val.byteLength > 0) {
        out.album = TEXT_DECODER.decode(val).trim();
      } else if (atom.type === 'covr' && val.byteLength > 0) {
        out.coverBytes = toArrayBufferBytes(val);
        out.coverMimeType = typeIndicator === 14 ? 'image/png' : 'image/jpeg';
      }
    }

    return out.title || out.artist || out.album || out.coverBytes ? out : null;
  } catch {
    return null;
  }
}

export function extractEmbeddedAudioMetadata(
  bytes: Uint8Array,
  mimeType?: string,
): EmbeddedMetadata | null {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('mp4') || lower.includes('m4a')) {
    return extractMp4Metadata(bytes) || extractMp3Metadata(bytes);
  }
  return extractMp3Metadata(bytes) || extractMp4Metadata(bytes);
}

// ============================================================================
// Unified Safe Tagger Wrapper
// ============================================================================

export function embedAudioMetadata(
  originalBytes: Uint8Array,
  mimeType: string,
  meta: AudioTagMetadata,
): { bytes: Uint8Array<ArrayBuffer>; tagged: boolean } {
  const cleanMime = (mimeType || '').split(';')[0].trim().toLowerCase();
  // Gracefully skip unsupported containers like audio/webm
  if (cleanMime !== 'audio/mp4' && cleanMime !== 'audio/m4a' && cleanMime !== 'audio/mpeg' && cleanMime !== 'audio/mp3') {
    return { bytes: toArrayBufferBytes(originalBytes), tagged: false };
  }

  try {
    const taggedBytes =
      cleanMime === 'audio/mpeg' || cleanMime === 'audio/mp3'
        ? tagMp3Bytes(originalBytes, meta)
        : tagMp4Bytes(originalBytes, meta);

    // Safety check: ensure tagged output is valid and larger than original audio
    if (taggedBytes.byteLength > originalBytes.byteLength) {
      return { bytes: taggedBytes, tagged: true };
    }
    // If replacing an existing ID3/MP4 tag of identical or larger size, verify header looks valid
    if (
      taggedBytes.byteLength > 64 &&
      (cleanMime === 'audio/mpeg' || cleanMime === 'audio/mp3'
        ? taggedBytes[0] === 0x49 && taggedBytes[1] === 0x44 && taggedBytes[2] === 0x33
        : parseMp4Boxes(taggedBytes, 0, taggedBytes.byteLength).some((b) => b.type === 'moov'))
    ) {
      return { bytes: taggedBytes, tagged: true };
    }
    return { bytes: toArrayBufferBytes(originalBytes), tagged: false };
  } catch {
    return { bytes: toArrayBufferBytes(originalBytes), tagged: false };
  }
}

// ============================================================================
// Cover Artwork Fetcher + 600x600 Square JPEG Converter
// ============================================================================

function buildArtworkCandidates(track: Track): string[] {
  const urls: string[] = [];
  const push = (raw?: string) => {
    if (!raw) return;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('data:image/svg')) return;
    const https = trimmed.replace(/^http:\/\//i, 'https://');
    if (!urls.includes(https)) urls.push(https);
  };

  if (track.source === 'youtube') {
    const videoId = track.videoId || track.id.replace(/^yt_/, '');
    if (videoId && /^[a-zA-Z0-9_-]{8,16}$/.test(videoId)) {
      push(`https://i.ytimg.com/vi/${videoId}/maxresdefault.jpg`);
      push(`https://i.ytimg.com/vi/${videoId}/sddefault.jpg`);
      push(`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`);
    }
  } else {
    // Prefer JioSaavn 500x500 highest-res
    const art = track.artworkUrl || track.originalArtworkUrl || '';
    if (art.includes('saavncdn.com')) {
      push(art.replace(/\b(50x50|150x150)\b/g, '500x500'));
    }
  }

  push(track.artworkUrl);
  push(track.originalArtworkUrl);
  return urls;
}

async function fetchImageBytes(url: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; mime: string } | null> {
  if (url.startsWith('data:image/jpeg') || url.startsWith('data:image/png') || url.startsWith('data:image/webp')) {
    const mimeMatch = url.match(/^data:(image\/[a-z0-9+.-]+);base64,/i);
    return {
      bytes: base64ToBytes(url),
      mime: mimeMatch?.[1]?.toLowerCase() || 'image/jpeg',
    };
  }

  if (Capacitor.isNativePlatform()) {
    try {
      const res = await CapacitorHttp.get({
        url,
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.6778.135 Mobile Safari/537.36',
        },
        responseType: 'blob',
        connectTimeout: 8_000,
        readTimeout: 10_000,
      });
      if (res.status < 200 || res.status >= 300 || !res.data) return null;
      let bytes: Uint8Array<ArrayBuffer>;
      if (typeof res.data === 'string') {
        bytes = base64ToBytes(res.data);
      } else if (res.data instanceof Blob) {
        bytes = new Uint8Array(await res.data.arrayBuffer());
      } else if (res.data instanceof ArrayBuffer) {
        bytes = new Uint8Array(res.data);
      } else {
        return null;
      }
      // Reject tiny YouTube 120x90 grey placeholders
      if (bytes.byteLength < 2500) return null;
      const mime =
        Object.entries(res.headers || {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1]?.split(';')[0].trim() ||
        'image/jpeg';
      return { bytes, mime };
    } catch {
      return null;
    }
  }

  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) return null;
      const blob = await res.blob();
      if (blob.size < 2500) return null;
      return {
        bytes: new Uint8Array(await blob.arrayBuffer()),
        mime: blob.type || 'image/jpeg',
      };
    } finally {
      window.clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

function detectBlackBarCrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
): { sx: number; sy: number; sw: number; sh: number } {
  const { data } = ctx.getImageData(0, 0, w, h);

  const rowIsBlack = (y: number): boolean => {
    let sum = 0;
    let maxVal = 0;
    const step = Math.max(1, Math.floor(w / 48));
    let count = 0;
    for (let x = 0; x < w; x += step) {
      const idx = (y * w + x) * 4;
      const lum = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;
      sum += lum;
      if (lum > maxVal) maxVal = lum;
      count += 1;
    }
    return count > 0 && sum / count < 18 && maxVal < 40;
  };

  const colIsBlack = (x: number): boolean => {
    let sum = 0;
    let maxVal = 0;
    const step = Math.max(1, Math.floor(h / 48));
    let count = 0;
    for (let y = 0; y < h; y += step) {
      const idx = (y * w + x) * 4;
      const lum = (data[idx] + data[idx + 1] + data[idx + 2]) / 3;
      sum += lum;
      if (lum > maxVal) maxVal = lum;
      count += 1;
    }
    return count > 0 && sum / count < 18 && maxVal < 40;
  };

  const maxTrimY = Math.floor(h * 0.22);
  const maxTrimX = Math.floor(w * 0.22);

  let top = 0;
  while (top < maxTrimY && rowIsBlack(top)) top += 1;
  let bottom = h - 1;
  while (bottom > h - 1 - maxTrimY && rowIsBlack(bottom)) bottom -= 1;

  let left = 0;
  while (left < maxTrimX && colIsBlack(left)) left += 1;
  let right = w - 1;
  while (right > w - 1 - maxTrimX && colIsBlack(right)) right -= 1;

  const cw = Math.max(1, right - left + 1);
  const ch = Math.max(1, bottom - top + 1);
  return { sx: left, sy: top, sw: cw, sh: ch };
}

async function decodeImageSource(
  blob: Blob,
): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, ...args: number[]) => void; cleanup: () => void }> {
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob);
    return {
      width: bmp.width,
      height: bmp.height,
      draw: (ctx, sx, sy, sw, sh, dx, dy, dw, dh) => ctx.drawImage(bmp, sx, sy, sw, sh, dx, dy, dw, dh),
      cleanup: () => bmp.close(),
    };
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = url;
    });
    return {
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      draw: (ctx, sx, sy, sw, sh, dx, dy, dw, dh) => ctx.drawImage(img, sx, sy, sw, sh, dx, dy, dw, dh),
      cleanup: () => URL.revokeObjectURL(url),
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

export async function convertImageToSquareJpeg(
  imageBytes: Uint8Array,
  mimeType = 'image/jpeg',
  size = 600,
  quality = 0.9,
): Promise<CoverArtResult | null> {
  if (typeof document === 'undefined') return null;
  try {
    const blob = new Blob([toArrayBufferBytes(imageBytes)], { type: mimeType || 'image/jpeg' });
    const decoded = await decodeImageSource(blob);
    try {
      const w = decoded.width;
      const h = decoded.height;
      if (!w || !h) return null;

      // Strip 16:9 YouTube letterbox / pillarbox black bars before center-cropping
      let crop = { sx: 0, sy: 0, sw: w, sh: h };
      if (Math.abs(w - h) > Math.min(w, h) * 0.08) {
        const probeW = Math.min(160, w);
        const probeH = Math.max(1, Math.round((h / w) * probeW));
        const probeCanvas = document.createElement('canvas');
        probeCanvas.width = probeW;
        probeCanvas.height = probeH;
        const probeCtx = probeCanvas.getContext('2d', { willReadFrequently: true });
        if (probeCtx) {
          decoded.draw(probeCtx, 0, 0, w, h, 0, 0, probeW, probeH);
          const detected = detectBlackBarCrop(probeCtx, probeW, probeH);
          const scaleX = w / probeW;
          const scaleY = h / probeH;
          crop = {
            sx: Math.round(detected.sx * scaleX),
            sy: Math.round(detected.sy * scaleY),
            sw: Math.max(1, Math.round(detected.sw * scaleX)),
            sh: Math.max(1, Math.round(detected.sh * scaleY)),
          };
        }
      }

      // Center-crop cleanly to a square
      const sqSide = Math.min(crop.sw, crop.sh);
      const sx = crop.sx + Math.floor((crop.sw - sqSide) / 2);
      const sy = crop.sy + Math.floor((crop.sh - sqSide) / 2);

      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, size, size);
      decoded.draw(ctx, sx, sy, sqSide, sqSide, 0, 0, size, size);

      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      if (!dataUrl.startsWith('data:image/jpeg;base64,')) return null;
      return {
        jpegBytes: base64ToBytes(dataUrl),
        dataUrl,
      };
    } finally {
      decoded.cleanup();
    }
  } catch {
    return null;
  }
}

export async function fetchSquareCoverJpeg(track: Track): Promise<CoverArtResult | null> {
  // Reuse already-cached offline JPEG data URL if present
  if (track.localArtwork && track.localArtwork.startsWith('data:image/jpeg;base64,')) {
    return {
      jpegBytes: base64ToBytes(track.localArtwork),
      dataUrl: track.localArtwork,
    };
  }

  const candidates = buildArtworkCandidates(track);
  for (const url of candidates) {
    const fetched = await fetchImageBytes(url);
    if (!fetched) continue;
    const converted = await convertImageToSquareJpeg(fetched.bytes, fetched.mime, 600, 0.9);
    if (converted && converted.jpegBytes.byteLength > 0) {
      return converted;
    }
  }
  return null;
}

export function coverBytesToDataUrl(bytes: Uint8Array, mimeType = 'image/jpeg'): string {
  const cleanMime = (mimeType || 'image/jpeg').split(';')[0].trim().toLowerCase() || 'image/jpeg';
  return `data:${cleanMime};base64,${bytesToBase64(bytes)}`;
}
