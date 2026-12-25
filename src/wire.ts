export type CapnpErrorCode =
  | "message-too-big"
  | "malformed-frame"
  | "out-of-bounds"
  | "traversal-limit-exceeded"
  | "nesting-limit-exceeded"
  | "invalid-pointer"
  | "invalid-utf8"
  | "invalid-argument"
  | "canonicalization-error";

export class CapnpError extends Error {
  readonly code: CapnpErrorCode;

  constructor(code: CapnpErrorCode, message: string) {
    super(message);
    this.name = "CapnpError";
    this.code = code;
  }
}

export class CapnpWireError extends CapnpError {
  constructor(code: CapnpErrorCode, message: string) {
    super(code, message);
    this.name = "CapnpWireError";
  }
}

export interface WireLimits {
  readonly maxMessageBytes?: number | undefined;
  readonly maxSegments?: number | undefined;
  readonly traversalLimitWords?: number | undefined;
  readonly nestingLimit?: number | undefined;
}

export interface ResolvedWireLimits {
  readonly maxMessageBytes: number;
  readonly maxSegments: number;
  readonly traversalLimitWords: number;
  readonly nestingLimit: number;
}

export const DEFAULT_WIRE_LIMITS: ResolvedWireLimits = {
  maxMessageBytes: 64 * 1024 * 1024,
  maxSegments: 512,
  traversalLimitWords: 8_388_608,
  nestingLimit: 64,
};

export interface MessageOptions extends WireLimits {
  readonly packed?: boolean | undefined;
  readonly maxSegmentBytes?: number | undefined;
}

export function resolveWireLimits(
  limits?: WireLimits,
  defaults: ResolvedWireLimits = DEFAULT_WIRE_LIMITS,
): ResolvedWireLimits {
  const maxMessageBytes = limits?.maxMessageBytes ?? defaults.maxMessageBytes;
  const maxSegments = limits?.maxSegments ?? defaults.maxSegments;
  const traversalLimitWords = limits?.traversalLimitWords ?? defaults.traversalLimitWords;
  const nestingLimit = limits?.nestingLimit ?? defaults.nestingLimit;
  if (!Number.isInteger(maxMessageBytes) || maxMessageBytes < 8) {
    throw new CapnpWireError("invalid-argument", "maxMessageBytes must be an integer >= 8.");
  }
  if (!Number.isInteger(maxSegments) || maxSegments < 1) {
    throw new CapnpWireError("invalid-argument", "maxSegments must be an integer >= 1.");
  }
  if (!Number.isInteger(traversalLimitWords) || traversalLimitWords < 1) {
    throw new CapnpWireError("invalid-argument", "traversalLimitWords must be an integer >= 1.");
  }
  if (!Number.isInteger(nestingLimit) || nestingLimit < 1) {
    throw new CapnpWireError("invalid-argument", "nestingLimit must be an integer >= 1.");
  }
  return { maxMessageBytes, maxSegments, traversalLimitWords, nestingLimit };
}

export const ElementSize = {
  VOID: 0,
  BIT: 1,
  BYTE: 2,
  TWO_BYTES: 3,
  FOUR_BYTES: 4,
  EIGHT_BYTES: 5,
  POINTER: 6,
  COMPOSITE: 7,
} as const;

export type ElementSize = (typeof ElementSize)[keyof typeof ElementSize];

export const PointerType = {
  STRUCT: 0,
  LIST: 1,
  FAR: 2,
  OTHER: 3,
  CAPABILITY: 3,
} as const;

export type PointerType = (typeof PointerType)[keyof typeof PointerType];

export class ObjectSize {
  readonly dataByteLength: number;
  readonly pointerLength: number;
  readonly dataWords: number;
  readonly pointerCount: number;

  constructor(dataByteLength: number, pointerLength: number) {
    if (!Number.isInteger(dataByteLength) || dataByteLength < 0) {
      throw new CapnpWireError("invalid-argument", "dataByteLength must be a non-negative integer.");
    }
    if (!Number.isInteger(pointerLength) || pointerLength < 0 || pointerLength > 0xffff) {
      throw new CapnpWireError("invalid-argument", "pointerLength must be an integer in [0, 65535].");
    }
    const dataWords = Math.ceil(dataByteLength / 8);
    if (dataWords > 0xffff) {
      throw new CapnpWireError("invalid-argument", "dataWords exceeds 16-bit struct limit.");
    }
    this.dataByteLength = dataByteLength;
    this.pointerLength = pointerLength;
    this.dataWords = dataWords;
    this.pointerCount = pointerLength;
  }

  static fromWords(dataWords: number, pointerCount: number): ObjectSize {
    if (!Number.isInteger(dataWords) || dataWords < 0 || dataWords > 0xffff) {
      throw new CapnpWireError("invalid-argument", "dataWords must be an integer in [0, 65535].");
    }
    return new ObjectSize(dataWords * 8, pointerCount);
  }
}

export type DecodedPointer =
  | { readonly kind: "null" }
  | { readonly kind: "struct"; readonly offsetWords: number; readonly dataWords: number; readonly pointerCount: number }
  | { readonly kind: "list"; readonly offsetWords: number; readonly elementSize: ElementSize; readonly count: number }
  | { readonly kind: "far"; readonly doubleFar: boolean; readonly offsetWords: number; readonly targetSegment: number }
  | { readonly kind: "capability"; readonly index: number };

const MAX_SIGNED_30 = 0x1fffffff;
const MIN_SIGNED_30 = -0x20000000;
const MAX_UNSIGNED_29 = 0x1fffffff;

const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

const FLOAT_SCRATCH = new ArrayBuffer(8);
const FLOAT_SCRATCH_VIEW = new DataView(FLOAT_SCRATCH);

export function float32ToBits(value: number): number {
  FLOAT_SCRATCH_VIEW.setFloat32(0, value, true);
  return FLOAT_SCRATCH_VIEW.getUint32(0, true);
}

export function bitsToFloat32(bits: number): number {
  FLOAT_SCRATCH_VIEW.setUint32(0, bits >>> 0, true);
  return FLOAT_SCRATCH_VIEW.getFloat32(0, true);
}

export function float64ToBits(value: number): bigint {
  FLOAT_SCRATCH_VIEW.setFloat64(0, value, true);
  return FLOAT_SCRATCH_VIEW.getBigUint64(0, true);
}

export function bitsToFloat64(bits: bigint): number {
  FLOAT_SCRATCH_VIEW.setBigUint64(0, BigInt.asUintN(64, bits), true);
  return FLOAT_SCRATCH_VIEW.getFloat64(0, true);
}

function toElementSize(raw: number): ElementSize {
  switch (raw) {
    case 0:
      return ElementSize.VOID;
    case 1:
      return ElementSize.BIT;
    case 2:
      return ElementSize.BYTE;
    case 3:
      return ElementSize.TWO_BYTES;
    case 4:
      return ElementSize.FOUR_BYTES;
    case 5:
      return ElementSize.EIGHT_BYTES;
    case 6:
      return ElementSize.POINTER;
    case 7:
      return ElementSize.COMPOSITE;
    default:
      throw new CapnpWireError("invalid-pointer", `Invalid list element size ${raw}.`);
  }
}

export function decodeSigned30(word: bigint): number {
  const raw = (word >> 2n) & 0x3fffffffn;
  return Number(raw >= 0x20000000n ? raw - 0x40000000n : raw);
}

function encodeSigned30(offsetWords: number): bigint {
  if (!Number.isInteger(offsetWords) || offsetWords < MIN_SIGNED_30 || offsetWords > MAX_SIGNED_30) {
    throw new CapnpWireError("invalid-pointer", `Pointer offset ${offsetWords} out of 30-bit signed range.`);
  }
  const u = offsetWords < 0 ? BigInt(offsetWords + 0x40000000) : BigInt(offsetWords);
  return (u & 0x3fffffffn) << 2n;
}

export function decodePointerWord(word: bigint): DecodedPointer {
  const w = BigInt.asUintN(64, word);
  if (w === 0n) return { kind: "null" };
  const tag = Number(w & 3n);
  if (tag === 0) {
    return {
      kind: "struct",
      offsetWords: decodeSigned30(w),
      dataWords: Number((w >> 32n) & 0xffffn),
      pointerCount: Number((w >> 48n) & 0xffffn),
    };
  }
  if (tag === 1) {
    return {
      kind: "list",
      offsetWords: decodeSigned30(w),
      elementSize: toElementSize(Number((w >> 32n) & 7n)),
      count: Number((w >> 35n) & 0x1fffffffn),
    };
  }
  if (tag === 2) {
    return {
      kind: "far",
      doubleFar: ((w >> 2n) & 1n) !== 0n,
      offsetWords: Number((w >> 3n) & 0x1fffffffn),
      targetSegment: Number((w >> 32n) & 0xffffffffn),
    };
  }
  const otherKind = (w >> 2n) & 0x3fffffffn;
  if (otherKind !== 0n) {
    throw new CapnpWireError("invalid-pointer", `Unsupported other pointer kind ${otherKind.toString()}.`);
  }
  return {
    kind: "capability",
    index: Number((w >> 32n) & 0xffffffffn),
  };
}

export function encodeStructPointer(offsetWords: number, dataWords: number, pointerCount: number): bigint {
  if (!Number.isInteger(dataWords) || dataWords < 0 || dataWords > 0xffff) {
    throw new CapnpWireError("invalid-pointer", "Struct dataWords out of 16-bit range.");
  }
  if (!Number.isInteger(pointerCount) || pointerCount < 0 || pointerCount > 0xffff) {
    throw new CapnpWireError("invalid-pointer", "Struct pointerCount out of 16-bit range.");
  }
  return encodeSigned30(offsetWords) | (BigInt(dataWords) << 32n) | (BigInt(pointerCount) << 48n);
}

export function encodeListPointer(offsetWords: number, elementSize: ElementSize, count: number): bigint {
  if (!Number.isInteger(count) || count < 0 || count > MAX_UNSIGNED_29) {
    throw new CapnpWireError("invalid-pointer", "List count out of 29-bit range.");
  }
  return 1n | encodeSigned30(offsetWords) | (BigInt(elementSize) << 32n) | (BigInt(count) << 35n);
}

export function encodeFarPointer(doubleFar: boolean, offsetWords: number, targetSegment: number): bigint {
  if (!Number.isInteger(offsetWords) || offsetWords < 0 || offsetWords > MAX_UNSIGNED_29) {
    throw new CapnpWireError("invalid-pointer", "Far pointer offset out of 29-bit range.");
  }
  if (!Number.isInteger(targetSegment) || targetSegment < 0 || targetSegment > 0xffffffff) {
    throw new CapnpWireError("invalid-pointer", "Far pointer segment ID out of 32-bit range.");
  }
  return 2n | (doubleFar ? 4n : 0n) | (BigInt(offsetWords) << 3n) | (BigInt(targetSegment) << 32n);
}

export function encodeCapPointer(index: number): bigint {
  if (!Number.isInteger(index) || index < 0 || index > 0xffffffff) {
    throw new CapnpWireError("invalid-pointer", "Capability index out of 32-bit range.");
  }
  return 3n | (BigInt(index) << 32n);
}

export function encodeCompositeTag(elementCount: number, dataWords: number, pointerCount: number): bigint {
  if (!Number.isInteger(elementCount) || elementCount < 0 || elementCount > MAX_UNSIGNED_29) {
    throw new CapnpWireError("invalid-pointer", "Composite list element count out of 29-bit range.");
  }
  if (!Number.isInteger(dataWords) || dataWords < 0 || dataWords > 0xffff) {
    throw new CapnpWireError("invalid-pointer", "Composite dataWords out of 16-bit range.");
  }
  if (!Number.isInteger(pointerCount) || pointerCount < 0 || pointerCount > 0xffff) {
    throw new CapnpWireError("invalid-pointer", "Composite pointerCount out of 16-bit range.");
  }
  return (BigInt(elementCount) << 2n) | (BigInt(dataWords) << 32n) | (BigInt(pointerCount) << 48n);
}

function listDataBytes(elementSize: ElementSize, count: number): number {
  switch (elementSize) {
    case ElementSize.VOID:
      return 0;
    case ElementSize.BIT:
      return Math.ceil(count / 8);
    case ElementSize.BYTE:
      return count;
    case ElementSize.TWO_BYTES:
      return count * 2;
    case ElementSize.FOUR_BYTES:
      return count * 4;
    case ElementSize.EIGHT_BYTES:
    case ElementSize.POINTER:
    case ElementSize.COMPOSITE:
      return count * 8;
  }
}

function bytesToWordsCeil(byteLength: number): number {
  return Math.ceil(byteLength / 8);
}

export function inspectFrameLength(bytes: Uint8Array, limits?: WireLimits): number | undefined {
  const resolved = resolveWireLimits(limits);
  if (bytes.byteLength < 4) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const segCountMinusOne = view.getUint32(0, true);
  if (segCountMinusOne >= resolved.maxSegments) {
    throw new CapnpWireError("malformed-frame", `Cap'n Proto segment count exceeds ${resolved.maxSegments}.`);
  }
  const segCount = segCountMinusOne + 1;
  const headerWords = Math.floor((segCount + 2) / 2);
  const headerBytes = headerWords * 8;
  if (headerBytes > resolved.maxMessageBytes) {
    throw new CapnpWireError("message-too-big", `Cap'n Proto header exceeds ${resolved.maxMessageBytes} bytes.`);
  }
  if (bytes.byteLength < headerBytes) return undefined;
  let totalWords = headerWords;
  for (let i = 0; i < segCount; i++) {
    const segWords = view.getUint32(4 + i * 4, true);
    totalWords += segWords;
    if (totalWords * 8 > resolved.maxMessageBytes) {
      throw new CapnpWireError("message-too-big", `Cap'n Proto message exceeds ${resolved.maxMessageBytes} bytes.`);
    }
  }
  return totalWords * 8;
}

const POPCOUNT_NIBBLE = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4] as const;

function popcount8(byte: number): number {
  return (POPCOUNT_NIBBLE[byte & 0x0f] ?? 0) + (POPCOUNT_NIBBLE[(byte >>> 4) & 0x0f] ?? 0);
}

function isZeroWord(bytes: Uint8Array, offset: number): boolean {
  for (let b = 0; b < 8; b++) {
    if ((bytes[offset + b] ?? 0) !== 0) return false;
  }
  return true;
}

function nonZeroCount(bytes: Uint8Array, offset: number): number {
  let count = 0;
  for (let b = 0; b < 8; b++) {
    if ((bytes[offset + b] ?? 0) !== 0) count += 1;
  }
  return count;
}

export function packFrame(unpacked: Uint8Array): Uint8Array {
  if (unpacked.byteLength % 8 !== 0) {
    throw new CapnpWireError("malformed-frame", "Cap'n Proto frame length must be a multiple of 8 bytes.");
  }
  const out: number[] = [];
  let i = 0;
  const len = unpacked.byteLength;
  while (i < len) {
    let tag = 0;
    const nonZero: number[] = [];
    for (let b = 0; b < 8; b++) {
      const value = unpacked[i + b] ?? 0;
      if (value !== 0) {
        tag |= 1 << b;
        nonZero.push(value);
      }
    }
    out.push(tag);
    for (const v of nonZero) out.push(v);
    i += 8;

    if (tag === 0x00) {
      let zeroWords = 0;
      while (i < len && zeroWords < 255 && isZeroWord(unpacked, i)) {
        zeroWords += 1;
        i += 8;
      }
      out.push(zeroWords);
    } else if (tag === 0xff) {
      let literalWords = 0;
      while (i < len && literalWords < 255 && nonZeroCount(unpacked, i) >= 7) {
        literalWords += 1;
        i += 8;
      }
      out.push(literalWords);
      const start = i - literalWords * 8;
      for (let j = start; j < i; j++) out.push(unpacked[j] ?? 0);
    }
  }
  return new Uint8Array(out);
}

export function unpackFrame(packed: Uint8Array, limits?: WireLimits): Uint8Array {
  const resolved = resolveWireLimits(limits);
  const maxWords = Math.floor(resolved.maxMessageBytes / 8);
  let pos = 0;
  let headerWords: number | undefined;
  let expectedWords: number | undefined;
  let headerBytes = new Uint8Array(0);
  let frameBytes: Uint8Array | undefined;
  let unpackedWords = 0;

  const appendLiteralWord = (source: Uint8Array, offset: number): void => {
    const limit = expectedWords ?? maxWords;
    if (unpackedWords + 1 > limit) {
      if (expectedWords !== undefined) {
        throw new CapnpWireError("malformed-frame", "Packed literal run extends past Cap'n Proto message boundary.");
      }
      throw new CapnpWireError("message-too-big", `Cap'n Proto message exceeds ${resolved.maxMessageBytes} bytes.`);
    }
    if (frameBytes !== undefined) {
      frameBytes.set(source.subarray(offset, offset + 8), unpackedWords * 8);
      unpackedWords += 1;
      return;
    }
    if (headerWords === undefined) {
      const view = new DataView(source.buffer, source.byteOffset + offset, 8);
      const segCountMinusOne = view.getUint32(0, true);
      if (segCountMinusOne >= resolved.maxSegments) {
        throw new CapnpWireError("malformed-frame", `Cap'n Proto segment count exceeds ${resolved.maxSegments}.`);
      }
      const segCount = segCountMinusOne + 1;
      const hw = Math.floor((segCount + 2) / 2);
      if (hw * 8 > resolved.maxMessageBytes) {
        throw new CapnpWireError("message-too-big", `Cap'n Proto header exceeds ${resolved.maxMessageBytes} bytes.`);
      }
      headerWords = hw;
      headerBytes = new Uint8Array(hw * 8);
    }
    headerBytes.set(source.subarray(offset, offset + 8), unpackedWords * 8);
    unpackedWords += 1;
    if (unpackedWords === headerWords) {
      const expectedBytes = inspectFrameLength(headerBytes, resolved);
      if (expectedBytes === undefined) {
        throw new CapnpWireError("malformed-frame", "Incomplete Cap'n Proto header.");
      }
      expectedWords = expectedBytes / 8;
      frameBytes = new Uint8Array(expectedBytes);
      frameBytes.set(headerBytes, 0);
    }
  };

  const appendZeroWords = (count: number): void => {
    const limit = expectedWords ?? maxWords;
    if (unpackedWords + count > limit) {
      if (expectedWords !== undefined && unpackedWords + count <= maxWords) {
        throw new CapnpWireError("malformed-frame", "Packed zero run extends past Cap'n Proto message boundary.");
      }
      throw new CapnpWireError("message-too-big", `Cap'n Proto message exceeds ${resolved.maxMessageBytes} bytes.`);
    }
    if (frameBytes !== undefined) {
      unpackedWords += count;
      return;
    }
    const zeroWord = new Uint8Array(8);
    for (let i = 0; i < count; i++) {
      appendLiteralWord(zeroWord, 0);
    }
  };

  const scratchWord = new Uint8Array(8);
  while (pos < packed.byteLength) {
    if (expectedWords !== undefined && unpackedWords === expectedWords) {
      throw new CapnpWireError("malformed-frame", "Trailing bytes after packed Cap'n Proto frame.");
    }
    const tag = packed[pos] ?? 0;
    if (tag === 0x00) {
      if (pos + 2 > packed.byteLength) {
        throw new CapnpWireError("malformed-frame", "Truncated zero run in packed Cap'n Proto frame.");
      }
      const zeroWords = (packed[pos + 1] ?? 0) + 1;
      pos += 2;
      appendZeroWords(zeroWords);
      continue;
    }
    if (tag === 0xff) {
      if (pos + 10 > packed.byteLength) {
        throw new CapnpWireError("malformed-frame", "Truncated literal run header in packed Cap'n Proto frame.");
      }
      const extraWords = packed[pos + 9] ?? 0;
      const needed = 10 + extraWords * 8;
      if (pos + needed > packed.byteLength) {
        throw new CapnpWireError("malformed-frame", "Truncated literal run in packed Cap'n Proto frame.");
      }
      appendLiteralWord(packed, pos + 1);
      for (let w = 0; w < extraWords; w++) {
        appendLiteralWord(packed, pos + 10 + w * 8);
      }
      pos += needed;
      continue;
    }
    const count = popcount8(tag);
    if (pos + 1 + count > packed.byteLength) {
      throw new CapnpWireError("malformed-frame", "Truncated word in packed Cap'n Proto frame.");
    }
    scratchWord.fill(0);
    let src = pos + 1;
    for (let b = 0; b < 8; b++) {
      if ((tag & (1 << b)) !== 0) {
        scratchWord[b] = packed[src++] ?? 0;
      }
    }
    pos = src;
    appendLiteralWord(scratchWord, 0);
  }

  if (frameBytes === undefined || expectedWords === undefined || unpackedWords !== expectedWords) {
    throw new CapnpWireError("malformed-frame", "Incomplete packed Cap'n Proto frame.");
  }
  return frameBytes;
}

interface SegmentBuffer {
  bytes: Uint8Array;
  view: DataView;
  usedBytes: number;
}

interface PointerLocation {
  readonly segmentId: number;
  readonly byteOffset: number;
}

interface ResolvedStructTarget {
  readonly kind: "struct";
  readonly segmentId: number;
  readonly byteOffset: number;
  readonly dataWords: number;
  readonly pointerCount: number;
  readonly depth: number;
}

interface ResolvedListTarget {
  readonly kind: "list";
  readonly segmentId: number;
  readonly byteOffset: number;
  readonly elementSize: ElementSize;
  readonly count: number;
  readonly elemDataWords: number;
  readonly elemPointerCount: number;
  readonly depth: number;
}

type ResolvedTarget =
  | { readonly kind: "null" }
  | ResolvedStructTarget
  | ResolvedListTarget
  | { readonly kind: "capability"; readonly index: number };

export interface StructMeta {
  readonly displayName: string;
  readonly id: bigint;
  readonly size: ObjectSize;
}

export interface StructCtor<T extends StructView> {
  readonly _capnp: StructMeta;
  new (
    message: Message,
    segmentId: number,
    byteOffset: number,
    dataByteLength: number,
    pointerCount: number,
    depth: number,
    bitOffset?: number,
  ): T;
}

function makeSegmentBuffer(initialBytes: Uint8Array, usedBytes = initialBytes.byteLength): SegmentBuffer {
  return {
    bytes: initialBytes,
    view: new DataView(initialBytes.buffer, initialBytes.byteOffset, initialBytes.byteLength),
    usedBytes,
  };
}

export class Message {
  readonly limits: ResolvedWireLimits;
  private readonly segments: SegmentBuffer[];
  private readonly maxSegmentBytes: number | undefined;
  private totalSegmentBytes: number;
  private remainingTraversalWords: number;

  constructor(input?: Uint8Array | ArrayBuffer, options?: MessageOptions) {
    this.limits = resolveWireLimits(options);
    const maxSegBytes = options?.maxSegmentBytes;
    if (maxSegBytes !== undefined) {
      if (!Number.isInteger(maxSegBytes) || maxSegBytes < 8 || maxSegBytes % 8 !== 0) {
        throw new CapnpWireError("invalid-argument", "maxSegmentBytes must be an 8-byte aligned integer >= 8.");
      }
      this.maxSegmentBytes = maxSegBytes;
    } else {
      this.maxSegmentBytes = undefined;
    }
    this.remainingTraversalWords = this.limits.traversalLimitWords;

    if (input === undefined) {
      const initialCap = this.maxSegmentBytes !== undefined ? Math.min(64, this.maxSegmentBytes) : 64;
      const seg0 = new Uint8Array(Math.max(8, initialCap));
      this.segments = [makeSegmentBuffer(seg0, 8)];
      this.totalSegmentBytes = 8;
      return;
    }

    const rawBytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    const frame = options?.packed === true ? unpackFrame(rawBytes, this.limits) : rawBytes;
    if (frame.byteLength > this.limits.maxMessageBytes) {
      throw new CapnpWireError("message-too-big", `Cap'n Proto message exceeds ${this.limits.maxMessageBytes} bytes.`);
    }
    const expected = inspectFrameLength(frame, this.limits);
    if (expected === undefined || expected !== frame.byteLength) {
      throw new CapnpWireError("malformed-frame", "Incomplete or trailing bytes in Cap'n Proto frame.");
    }
    const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
    const segCount = view.getUint32(0, true) + 1;
    const headerBytes = Math.floor((segCount + 2) / 2) * 8;
    let cursor = headerBytes;
    this.segments = [];
    this.totalSegmentBytes = 0;
    for (let i = 0; i < segCount; i++) {
      const segWords = view.getUint32(4 + i * 4, true);
      const segBytes = segWords * 8;
      if (cursor + segBytes > frame.byteLength) {
        throw new CapnpWireError("malformed-frame", "Segment length exceeds frame size.");
      }
      const copy = frame.slice(cursor, cursor + segBytes);
      this.segments.push(makeSegmentBuffer(copy, segBytes));
      this.totalSegmentBytes += segBytes;
      cursor += segBytes;
    }
  }

  static fromBytes(bytes: Uint8Array, options?: MessageOptions): Message {
    return new Message(bytes, { ...options, packed: false });
  }

  static fromPackedBytes(bytes: Uint8Array, options?: MessageOptions): Message {
    return new Message(bytes, { ...options, packed: true });
  }

  static fromFlatBytes(bytes: Uint8Array, options?: WireLimits): Message {
    const limits = resolveWireLimits(options);
    if (bytes.byteLength % 8 !== 0) {
      throw new CapnpWireError("malformed-frame", "Flat Cap'n Proto segment must be 8-byte aligned.");
    }
    if (bytes.byteLength + 8 > limits.maxMessageBytes) {
      throw new CapnpWireError("message-too-big", `Cap'n Proto message exceeds ${limits.maxMessageBytes} bytes.`);
    }
    const framed = new Uint8Array(8 + bytes.byteLength);
    const dv = new DataView(framed.buffer);
    dv.setUint32(0, 0, true);
    dv.setUint32(4, bytes.byteLength / 8, true);
    framed.set(bytes, 8);
    return new Message(framed, limits);
  }

  static fromSegments(segments: readonly Uint8Array[], options?: WireLimits): Message {
    const limits = resolveWireLimits(options);
    if (segments.length === 0 || segments.length > limits.maxSegments) {
      throw new CapnpWireError("malformed-frame", `Segment count must be in [1, ${limits.maxSegments}].`);
    }
    const headerBytes = Math.floor((segments.length + 2) / 2) * 8;
    let totalBytes = headerBytes;
    for (const seg of segments) {
      if (seg.byteLength % 8 !== 0) {
        throw new CapnpWireError("malformed-frame", "Each Cap'n Proto segment must be 8-byte aligned.");
      }
      totalBytes += seg.byteLength;
      if (totalBytes > limits.maxMessageBytes) {
        throw new CapnpWireError("message-too-big", `Cap'n Proto message exceeds ${limits.maxMessageBytes} bytes.`);
      }
    }
    const framed = new Uint8Array(totalBytes);
    const dv = new DataView(framed.buffer);
    dv.setUint32(0, segments.length - 1, true);
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg !== undefined) {
        dv.setUint32(4 + i * 4, seg.byteLength / 8, true);
      }
    }
    let cursor = headerBytes;
    for (const seg of segments) {
      framed.set(seg, cursor);
      cursor += seg.byteLength;
    }
    return new Message(framed, limits);
  }

  get segmentCount(): number {
    return this.segments.length;
  }

  get traversalRemainingWords(): number {
    return this.remainingTraversalWords;
  }

  getSegmentBytes(segmentId: number): Uint8Array {
    const seg = this.getSegment(segmentId);
    return seg.bytes.subarray(0, seg.usedBytes);
  }

  allocateSegment(): number {
    if (this.segments.length >= this.limits.maxSegments) {
      throw new CapnpWireError("malformed-frame", `Message exceeds maximum segment count (${this.limits.maxSegments}).`);
    }
    const id = this.segments.length;
    this.segments.push(makeSegmentBuffer(new Uint8Array(0), 0));
    return id;
  }

  rootPointer(): Pointer {
    const seg0 = this.getSegment(0);
    if (seg0.usedBytes < 8) {
      throw new CapnpWireError("out-of-bounds", "Root segment is empty.");
    }
    return new Pointer(this, 0, 0, this.limits.nestingLimit, false);
  }

  getRootStruct(): Struct {
    return this.rootPointer().getStruct();
  }

  initRootStruct(size: ObjectSize): Struct {
    return this.rootPointer().initStruct(size);
  }

  getRoot<T extends StructView>(ctor: StructCtor<T>): T {
    return this.rootPointer().getAs(ctor);
  }

  initRoot<T extends StructView>(ctor: StructCtor<T>): T {
    return this.rootPointer().initAs(ctor);
  }

  setRootCapability(capIndex: number): void {
    this.rootPointer().setCapabilityIndex(capIndex);
  }

  toBytes(): Uint8Array {
    const segCount = this.segments.length;
    const headerBytes = Math.floor((segCount + 2) / 2) * 8;
    const totalBytes = headerBytes + this.totalSegmentBytes;
    const out = new Uint8Array(totalBytes);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, segCount - 1, true);
    let cursor = headerBytes;
    for (let i = 0; i < segCount; i++) {
      const seg = this.segments[i];
      if (seg === undefined) continue;
      dv.setUint32(4 + i * 4, seg.usedBytes / 8, true);
      out.set(seg.bytes.subarray(0, seg.usedBytes), cursor);
      cursor += seg.usedBytes;
    }
    return out;
  }

  toArrayBuffer(): ArrayBuffer {
    const bytes = this.toBytes();
    const copy = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(copy).set(bytes);
    return copy;
  }

  toPackedBytes(): Uint8Array {
    return packFrame(this.toBytes());
  }

  toFlatBytes(): Uint8Array {
    if (this.segments.length !== 1) {
      throw new CapnpWireError("invalid-argument", "toFlatBytes requires a single-segment message.");
    }
    return this.getSegmentBytes(0).slice();
  }

  /** @internal */
  _getSegment(segmentId: number): SegmentBuffer {
    return this.getSegment(segmentId);
  }

  private getSegment(segmentId: number): SegmentBuffer {
    const seg = this.segments[segmentId];
    if (seg === undefined) {
      throw new CapnpWireError("out-of-bounds", `Segment index ${segmentId} out of bounds.`);
    }
    return seg;
  }

  /** @internal */
  _chargeWords(words: number): void {
    const cost = words <= 0 ? 1 : words;
    if (cost > this.remainingTraversalWords) {
      throw new CapnpWireError("traversal-limit-exceeded", "Cap'n Proto traversal limit exceeded.");
    }
    this.remainingTraversalWords -= cost;
  }

  /** @internal */
  _readWord(segmentId: number, byteOffset: number): bigint {
    const seg = this.getSegment(segmentId);
    if (byteOffset < 0 || byteOffset % 8 !== 0 || byteOffset + 8 > seg.usedBytes) {
      throw new CapnpWireError("out-of-bounds", `Word address (${segmentId}:${byteOffset}) out of bounds.`);
    }
    return seg.view.getBigUint64(byteOffset, true);
  }

  /** @internal */
  _writeWord(segmentId: number, byteOffset: number, word: bigint): void {
    const seg = this.getSegment(segmentId);
    if (byteOffset < 0 || byteOffset % 8 !== 0 || byteOffset + 8 > seg.usedBytes) {
      throw new CapnpWireError("out-of-bounds", `Write word address (${segmentId}:${byteOffset}) out of bounds.`);
    }
    seg.view.setBigUint64(byteOffset, BigInt.asUintN(64, word), true);
  }

  /** @internal */
  _checkRange(segmentId: number, start: number, byteLength: number): void {
    const seg = this.getSegment(segmentId);
    if (start < 0 || byteLength < 0 || start > seg.usedBytes || byteLength > seg.usedBytes - start) {
      throw new CapnpWireError("out-of-bounds", `Pointer target (${segmentId}:${start}+${byteLength}) exceeds segment bounds.`);
    }
  }

  /** @internal */
  _allocWords(preferredSegment: number, words: number): PointerLocation {
    if (!Number.isInteger(words) || words < 0 || words > MAX_UNSIGNED_29) {
      throw new CapnpWireError("message-too-big", `Allocation of ${words} words exceeds Cap'n Proto limits.`);
    }
    const byteLength = words * 8;
    const headerBytes = Math.floor((this.segments.length + 2) / 2) * 8;
    if (headerBytes + this.totalSegmentBytes + byteLength > this.limits.maxMessageBytes) {
      throw new CapnpWireError("message-too-big", `Message allocation exceeds ${this.limits.maxMessageBytes} bytes.`);
    }

    const prefSeg = this.segments[preferredSegment];
    if (prefSeg !== undefined) {
      const nextUsed = prefSeg.usedBytes + byteLength;
      const withinSegLimit = this.maxSegmentBytes === undefined || nextUsed <= this.maxSegmentBytes;
      const withinWordLimit = nextUsed / 8 <= MAX_UNSIGNED_29;
      if (withinSegLimit && withinWordLimit) {
        const offset = prefSeg.usedBytes;
        if (nextUsed > prefSeg.bytes.byteLength) {
          let nextCap = Math.max(nextUsed, prefSeg.bytes.byteLength === 0 ? 64 : prefSeg.bytes.byteLength * 2);
          if (this.maxSegmentBytes !== undefined && nextCap > this.maxSegmentBytes) {
            nextCap = this.maxSegmentBytes;
          }
          nextCap = Math.ceil(nextCap / 8) * 8;
          const resized = new Uint8Array(nextCap);
          resized.set(prefSeg.bytes.subarray(0, prefSeg.usedBytes), 0);
          prefSeg.bytes = resized;
          prefSeg.view = new DataView(resized.buffer, resized.byteOffset, resized.byteLength);
        }
        prefSeg.usedBytes = nextUsed;
        this.totalSegmentBytes += byteLength;
        return { segmentId: preferredSegment, byteOffset: offset };
      }
    }

    if (this.segments.length >= this.limits.maxSegments) {
      throw new CapnpWireError("malformed-frame", `Message exceeds maximum segment count (${this.limits.maxSegments}).`);
    }
    const nextHeaderBytes = Math.floor((this.segments.length + 3) / 2) * 8;
    if (nextHeaderBytes + this.totalSegmentBytes + byteLength > this.limits.maxMessageBytes) {
      throw new CapnpWireError("message-too-big", `Message allocation exceeds ${this.limits.maxMessageBytes} bytes.`);
    }
    const newSegId = this.segments.length;
    let initialCap = Math.max(byteLength, 64);
    if (this.maxSegmentBytes !== undefined) {
      initialCap = Math.max(byteLength, Math.min(initialCap, this.maxSegmentBytes));
    }
    const buf = new Uint8Array(initialCap);
    this.segments.push(makeSegmentBuffer(buf, byteLength));
    this.totalSegmentBytes += byteLength;
    return { segmentId: newSegId, byteOffset: 0 };
  }

  /** @internal */
  _allocWordsStrictInSegment(segmentId: number, words: number): PointerLocation | undefined {
    const seg = this.segments[segmentId];
    if (seg === undefined) return undefined;
    const byteLength = words * 8;
    const nextUsed = seg.usedBytes + byteLength;
    if (this.maxSegmentBytes !== undefined && nextUsed > this.maxSegmentBytes) return undefined;
    if (nextUsed / 8 > MAX_UNSIGNED_29) return undefined;
    const headerBytes = Math.floor((this.segments.length + 2) / 2) * 8;
    if (headerBytes + this.totalSegmentBytes + byteLength > this.limits.maxMessageBytes) {
      throw new CapnpWireError("message-too-big", `Message allocation exceeds ${this.limits.maxMessageBytes} bytes.`);
    }
    const offset = seg.usedBytes;
    if (nextUsed > seg.bytes.byteLength) {
      let nextCap = Math.max(nextUsed, seg.bytes.byteLength === 0 ? 64 : seg.bytes.byteLength * 2);
      if (this.maxSegmentBytes !== undefined && nextCap > this.maxSegmentBytes) {
        nextCap = this.maxSegmentBytes;
      }
      nextCap = Math.ceil(nextCap / 8) * 8;
      const resized = new Uint8Array(nextCap);
      resized.set(seg.bytes.subarray(0, seg.usedBytes), 0);
      seg.bytes = resized;
      seg.view = new DataView(resized.buffer, resized.byteOffset, resized.byteLength);
    }
    seg.usedBytes = nextUsed;
    this.totalSegmentBytes += byteLength;
    return { segmentId, byteOffset: offset };
  }

  /** @internal */
  _writePointerToTarget(
    ptrLoc: PointerLocation,
    targetLoc: PointerLocation,
    buildRelativeWord: (offsetWords: number) => bigint,
    forceDoubleFar = false,
  ): void {
    if (!forceDoubleFar && ptrLoc.segmentId === targetLoc.segmentId) {
      const offsetWords = (targetLoc.byteOffset - ptrLoc.byteOffset) / 8 - 1;
      if (offsetWords >= MIN_SIGNED_30 && offsetWords <= MAX_SIGNED_30) {
        this._writeWord(ptrLoc.segmentId, ptrLoc.byteOffset, buildRelativeWord(offsetWords));
        return;
      }
    }

    if (!forceDoubleFar) {
      const padLoc = this._allocWordsStrictInSegment(targetLoc.segmentId, 1);
      if (padLoc !== undefined) {
        const offsetWords = (targetLoc.byteOffset - padLoc.byteOffset) / 8 - 1;
        if (offsetWords >= MIN_SIGNED_30 && offsetWords <= MAX_SIGNED_30) {
          this._writeWord(padLoc.segmentId, padLoc.byteOffset, buildRelativeWord(offsetWords));
          const farWord = encodeFarPointer(false, padLoc.byteOffset / 8, padLoc.segmentId);
          this._writeWord(ptrLoc.segmentId, ptrLoc.byteOffset, farWord);
          return;
        }
      }
    }

    let padSegId: number | undefined;
    if (!forceDoubleFar) {
      for (let i = 0; i < this.segments.length; i++) {
        if (i === targetLoc.segmentId || i === ptrLoc.segmentId) continue;
        const candidate = this._allocWordsStrictInSegment(i, 2);
        if (candidate !== undefined) {
          this.writeDoubleFarPad(ptrLoc, targetLoc, candidate, buildRelativeWord);
          return;
        }
      }
    }
    padSegId = this.allocateSegment();
    const dblLoc = this._allocWords(padSegId, 2);
    this.writeDoubleFarPad(ptrLoc, targetLoc, dblLoc, buildRelativeWord);
  }

  private writeDoubleFarPad(
    ptrLoc: PointerLocation,
    targetLoc: PointerLocation,
    dblLoc: PointerLocation,
    buildRelativeWord: (offsetWords: number) => bigint,
  ): void {
    const innerFar = encodeFarPointer(false, targetLoc.byteOffset / 8, targetLoc.segmentId);
    const tagWord = buildRelativeWord(0);
    this._writeWord(dblLoc.segmentId, dblLoc.byteOffset, innerFar);
    this._writeWord(dblLoc.segmentId, dblLoc.byteOffset + 8, tagWord);
    const outerFar = encodeFarPointer(true, dblLoc.byteOffset / 8, dblLoc.segmentId);
    this._writeWord(ptrLoc.segmentId, ptrLoc.byteOffset, outerFar);
  }

  /** @internal */
  _followPointer(loc: PointerLocation, depth: number): ResolvedTarget {
    const word = this._readWord(loc.segmentId, loc.byteOffset);
    if (word === 0n) return { kind: "null" };
    if (depth <= 0) {
      throw new CapnpWireError("nesting-limit-exceeded", "Cap'n Proto nesting limit exceeded.");
    }
    const nextDepth = depth - 1;
    const decoded = decodePointerWord(word);
    switch (decoded.kind) {
      case "null":
        return { kind: "null" };
      case "capability":
        return { kind: "capability", index: decoded.index };
      case "struct": {
        const targetOffset = computeRelativeTarget(loc.byteOffset, decoded.offsetWords);
        return this.finishStructTarget(loc.segmentId, targetOffset, decoded.dataWords, decoded.pointerCount, nextDepth);
      }
      case "list": {
        const targetOffset = computeRelativeTarget(loc.byteOffset, decoded.offsetWords);
        return this.finishListTarget(loc.segmentId, targetOffset, decoded.elementSize, decoded.count, nextDepth);
      }
      case "far": {
        const padOffset = decoded.offsetWords * 8;
        if (!decoded.doubleFar) {
          this._chargeWords(1);
          const padWord = this._readWord(decoded.targetSegment, padOffset);
          const padDec = decodePointerWord(padWord);
          switch (padDec.kind) {
            case "null":
              throw new CapnpWireError("invalid-pointer", "Far pointer landing pad is null.");
            case "far":
              throw new CapnpWireError("invalid-pointer", "Chained single-hop far pointers are invalid.");
            case "capability":
              return { kind: "capability", index: padDec.index };
            case "struct": {
              const targetOffset = computeRelativeTarget(padOffset, padDec.offsetWords);
              return this.finishStructTarget(
                decoded.targetSegment,
                targetOffset,
                padDec.dataWords,
                padDec.pointerCount,
                nextDepth,
              );
            }
            case "list": {
              const targetOffset = computeRelativeTarget(padOffset, padDec.offsetWords);
              return this.finishListTarget(
                decoded.targetSegment,
                targetOffset,
                padDec.elementSize,
                padDec.count,
                nextDepth,
              );
            }
          }
        }
        this._chargeWords(2);
        const pad0 = this._readWord(decoded.targetSegment, padOffset);
        const pad1 = this._readWord(decoded.targetSegment, padOffset + 8);
        const dec0 = decodePointerWord(pad0);
        if (dec0.kind !== "far" || dec0.doubleFar) {
          throw new CapnpWireError("invalid-pointer", "Double-far landing pad first word must be a single far pointer.");
        }
        const finalOffset = dec0.offsetWords * 8;
        const dec1 = decodePointerWord(pad1);
        switch (dec1.kind) {
          case "null":
            return this.finishStructTarget(dec0.targetSegment, finalOffset, 0, 0, nextDepth);
          case "struct":
            if (dec1.offsetWords !== 0) {
              throw new CapnpWireError("invalid-pointer", "Double-far struct tag word must have zero offset.");
            }
            return this.finishStructTarget(
              dec0.targetSegment,
              finalOffset,
              dec1.dataWords,
              dec1.pointerCount,
              nextDepth,
            );
          case "list":
            if (dec1.offsetWords !== 0) {
              throw new CapnpWireError("invalid-pointer", "Double-far list tag word must have zero offset.");
            }
            return this.finishListTarget(dec0.targetSegment, finalOffset, dec1.elementSize, dec1.count, nextDepth);
          case "far":
          case "capability":
            throw new CapnpWireError("invalid-pointer", "Invalid double-far landing pad tag word.");
        }
      }
    }
  }

  private finishStructTarget(
    segmentId: number,
    byteOffset: number,
    dataWords: number,
    pointerCount: number,
    depth: number,
  ): ResolvedStructTarget {
    const totalWords = dataWords + pointerCount;
    this._checkRange(segmentId, byteOffset, totalWords * 8);
    this._chargeWords(totalWords === 0 ? 1 : totalWords);
    return { kind: "struct", segmentId, byteOffset, dataWords, pointerCount, depth };
  }

  private finishListTarget(
    segmentId: number,
    byteOffset: number,
    elementSize: ElementSize,
    count: number,
    depth: number,
  ): ResolvedListTarget {
    if (elementSize === ElementSize.COMPOSITE) {
      const totalWords = count;
      this._checkRange(segmentId, byteOffset, (totalWords + 1) * 8);
      const tagWord = this._readWord(segmentId, byteOffset);
      if ((tagWord & 3n) !== 0n) {
        throw new CapnpWireError("invalid-pointer", "Composite list tag word must be a struct tag.");
      }
      const elementCount = decodeSigned30(tagWord);
      if (elementCount < 0) {
        throw new CapnpWireError("invalid-pointer", "Composite list element count is negative.");
      }
      const elemDataWords = Number((tagWord >> 32n) & 0xffffn);
      const elemPointerCount = Number((tagWord >> 48n) & 0xffffn);
      const strideWords = elemDataWords + elemPointerCount;
      if (elementCount > 0 && strideWords > 0 && elementCount > Math.floor(totalWords / strideWords)) {
        throw new CapnpWireError("out-of-bounds", "Composite list elements exceed declared word count.");
      }
      const wordsPerElement = strideWords === 0 ? 1 : strideWords;
      this._chargeWords(1 + elementCount * wordsPerElement);
      return {
        kind: "list",
        segmentId,
        byteOffset: byteOffset + 8,
        elementSize: ElementSize.COMPOSITE,
        count: elementCount,
        elemDataWords,
        elemPointerCount,
        depth,
      };
    }

    const byteLength = listDataBytes(elementSize, count);
    const paddedWords = bytesToWordsCeil(byteLength);
    this._checkRange(segmentId, byteOffset, paddedWords * 8);
    // Void lists consume 0 words on the wire; charge 1 word per element to defeat amplification bombs.
    const charge = elementSize === ElementSize.VOID ? Math.max(1, count) : Math.max(1, paddedWords);
    this._chargeWords(charge);
    return {
      kind: "list",
      segmentId,
      byteOffset,
      elementSize,
      count,
      elemDataWords: 0,
      elemPointerCount: 0,
      depth,
    };
  }
}

function computeRelativeTarget(ptrByteOffset: number, offsetWords: number): number {
  const target = ptrByteOffset + 8 + offsetWords * 8;
  if (!Number.isSafeInteger(target) || target < 0) {
    throw new CapnpWireError("out-of-bounds", "Pointer target address is negative or overflows.");
  }
  return target;
}

export class Pointer {
  readonly message: Message;
  readonly segmentId: number;
  readonly byteOffset: number;
  readonly depth: number;
  private readonly outOfBoundsSentinel: boolean;

  constructor(
    message: Message,
    segmentId: number,
    byteOffset: number,
    depth: number,
    outOfBoundsSentinel = false,
  ) {
    this.message = message;
    this.segmentId = segmentId;
    this.byteOffset = byteOffset;
    this.depth = depth;
    this.outOfBoundsSentinel = outOfBoundsSentinel;
  }

  private assertWritable(): void {
    if (this.outOfBoundsSentinel) {
      throw new CapnpWireError("out-of-bounds", "Cannot write through an out-of-bounds struct pointer slot.");
    }
  }

  getWord(): bigint {
    if (this.outOfBoundsSentinel) return 0n;
    return this.message._readWord(this.segmentId, this.byteOffset);
  }

  isNull(): boolean {
    return this.getWord() === 0n;
  }

  setNull(): void {
    this.assertWritable();
    this.message._writeWord(this.segmentId, this.byteOffset, 0n);
  }

  getPointerType(): PointerType | null {
    const w = this.getWord();
    if (w === 0n) return null;
    const tag = Number(w & 3n);
    if (tag === 0) return PointerType.STRUCT;
    if (tag === 1) return PointerType.LIST;
    if (tag === 2) return PointerType.FAR;
    return PointerType.OTHER;
  }

  getCapabilityIndex(): number | undefined {
    if (this.outOfBoundsSentinel) return undefined;
    const target = this.message._followPointer({ segmentId: this.segmentId, byteOffset: this.byteOffset }, this.depth);
    if (target.kind === "null") return undefined;
    if (target.kind !== "capability") {
      throw new CapnpWireError("invalid-pointer", "Expected capability pointer.");
    }
    return target.index;
  }

  setCapabilityIndex(index: number): void {
    this.assertWritable();
    this.message._writeWord(this.segmentId, this.byteOffset, encodeCapPointer(index));
  }

  getStruct(): Struct {
    if (this.outOfBoundsSentinel) {
      return new Struct(this.message, 0, 0, 0, 0, this.depth);
    }
    const target = this.message._followPointer({ segmentId: this.segmentId, byteOffset: this.byteOffset }, this.depth);
    if (target.kind === "null") {
      return new Struct(this.message, 0, 0, 0, 0, this.depth);
    }
    if (target.kind !== "struct") {
      throw new CapnpWireError("invalid-pointer", "Expected struct pointer.");
    }
    return new Struct(
      this.message,
      target.segmentId,
      target.byteOffset,
      target.dataWords * 8,
      target.pointerCount,
      target.depth,
    );
  }

  getAs<T extends StructView>(ctor: StructCtor<T>): T {
    const s = this.getStruct();
    return new ctor(s.message, s.segmentId, s.byteOffset, s.dataByteLength, s.pointerCount, s.depth);
  }

  initStruct(size: ObjectSize): Struct {
    this.assertWritable();
    if (size.dataWords === 0 && size.pointerCount === 0) {
      // Non-null empty struct uses offset -1 so the pointer word is non-zero (0xfffffffcn).
      this.message._writeWord(this.segmentId, this.byteOffset, encodeStructPointer(-1, 0, 0));
      return new Struct(this.message, this.segmentId, this.byteOffset, 0, 0, Math.max(0, this.depth - 1));
    }
    const targetLoc = this.message._allocWords(this.segmentId, size.dataWords + size.pointerCount);
    this.message._writePointerToTarget(
      { segmentId: this.segmentId, byteOffset: this.byteOffset },
      targetLoc,
      (offsetWords) => encodeStructPointer(offsetWords, size.dataWords, size.pointerCount),
    );
    return new Struct(
      this.message,
      targetLoc.segmentId,
      targetLoc.byteOffset,
      size.dataWords * 8,
      size.pointerCount,
      Math.max(0, this.depth - 1),
    );
  }

  initStructInSegment(targetSegment: number, size: ObjectSize, forceDoubleFar = false): Struct {
    this.assertWritable();
    const totalWords = size.dataWords + size.pointerCount;
    const targetLoc = this.message._allocWords(targetSegment, totalWords);
    this.message._writePointerToTarget(
      { segmentId: this.segmentId, byteOffset: this.byteOffset },
      targetLoc,
      (offsetWords) => encodeStructPointer(offsetWords, size.dataWords, size.pointerCount),
      forceDoubleFar,
    );
    return new Struct(
      this.message,
      targetLoc.segmentId,
      targetLoc.byteOffset,
      size.dataWords * 8,
      size.pointerCount,
      Math.max(0, this.depth - 1),
    );
  }

  initAs<T extends StructView>(ctor: StructCtor<T>): T {
    const s = this.initStruct(ctor._capnp.size);
    return new ctor(s.message, s.segmentId, s.byteOffset, s.dataByteLength, s.pointerCount, s.depth);
  }

  getOrInitStruct(size: ObjectSize): Struct {
    this.assertWritable();
    if (this.isNull()) {
      return this.initStruct(size);
    }
    const existing = this.getStruct();
    if (existing.dataWords >= size.dataWords && existing.pointerCount >= size.pointerCount) {
      return existing;
    }
    const newDw = Math.max(existing.dataWords, size.dataWords);
    const newPc = Math.max(existing.pointerCount, size.pointerCount);
    const upgraded = this.initStruct(ObjectSize.fromWords(newDw, newPc));
    const oldSeg = this.message._getSegment(existing.segmentId);
    const newSeg = this.message._getSegment(upgraded.segmentId);
    const copyDataBytes = existing.dataWords * 8;
    if (copyDataBytes > 0) {
      newSeg.bytes.set(oldSeg.bytes.subarray(existing.byteOffset, existing.byteOffset + copyDataBytes), upgraded.byteOffset);
    }
    for (let i = 0; i < existing.pointerCount; i++) {
      const oldPtrLoc: PointerLocation = {
        segmentId: existing.segmentId,
        byteOffset: existing.byteOffset + existing.dataWords * 8 + i * 8,
      };
      const newPtrLoc: PointerLocation = {
        segmentId: upgraded.segmentId,
        byteOffset: upgraded.byteOffset + upgraded.dataWords * 8 + i * 8,
      };
      relocatePointer(this.message, oldPtrLoc, newPtrLoc);
    }
    const oldTotalBytes = (existing.dataWords + existing.pointerCount) * 8;
    if (oldTotalBytes > 0) {
      oldSeg.bytes.fill(0, existing.byteOffset, existing.byteOffset + oldTotalBytes);
    }
    return upgraded;
  }

  getOrInitAs<T extends StructView>(ctor: StructCtor<T>): T {
    const s = this.getOrInitStruct(ctor._capnp.size);
    return new ctor(s.message, s.segmentId, s.byteOffset, s.dataByteLength, s.pointerCount, s.depth);
  }

  getText(defaultValue = ""): string {
    if (this.outOfBoundsSentinel) return defaultValue;
    const target = this.message._followPointer({ segmentId: this.segmentId, byteOffset: this.byteOffset }, this.depth);
    if (target.kind === "null") return defaultValue;
    if (target.kind !== "list" || target.elementSize !== ElementSize.BYTE) {
      throw new CapnpWireError("invalid-pointer", "Text must be a byte list.");
    }
    if (target.count === 0) {
      throw new CapnpWireError("invalid-pointer", "Non-null Text missing NUL terminator.");
    }
    const seg = this.message._getSegment(target.segmentId);
    if (seg.bytes[target.byteOffset + target.count - 1] !== 0) {
      throw new CapnpWireError("invalid-pointer", "Text missing trailing NUL byte.");
    }
    const slice = seg.bytes.subarray(target.byteOffset, target.byteOffset + target.count - 1);
    try {
      return UTF8_DECODER.decode(slice);
    } catch {
      throw new CapnpWireError("invalid-utf8", "Text contains invalid UTF-8 bytes.");
    }
  }

  setText(value: string): void {
    this.assertWritable();
    const encoded = UTF8_ENCODER.encode(value);
    const lenWithNul = encoded.byteLength + 1;
    if (lenWithNul > MAX_UNSIGNED_29) {
      throw new CapnpWireError("invalid-argument", "Text exceeds Cap'n Proto list length limit.");
    }
    const words = bytesToWordsCeil(lenWithNul);
    const targetLoc = this.message._allocWords(this.segmentId, words);
    const seg = this.message._getSegment(targetLoc.segmentId);
    seg.bytes.set(encoded, targetLoc.byteOffset);
    seg.bytes[targetLoc.byteOffset + encoded.byteLength] = 0;
    this.message._writePointerToTarget(
      { segmentId: this.segmentId, byteOffset: this.byteOffset },
      targetLoc,
      (offsetWords) => encodeListPointer(offsetWords, ElementSize.BYTE, lenWithNul),
    );
  }

  getData(defaultValue?: Uint8Array): Uint8Array {
    if (this.outOfBoundsSentinel) {
      return defaultValue !== undefined ? defaultValue.slice() : new Uint8Array(0);
    }
    const target = this.message._followPointer({ segmentId: this.segmentId, byteOffset: this.byteOffset }, this.depth);
    if (target.kind === "null") {
      return defaultValue !== undefined ? defaultValue.slice() : new Uint8Array(0);
    }
    if (target.kind !== "list" || target.elementSize !== ElementSize.BYTE) {
      throw new CapnpWireError("invalid-pointer", "Data must be a byte list.");
    }
    const seg = this.message._getSegment(target.segmentId);
    return seg.bytes.slice(target.byteOffset, target.byteOffset + target.count);
  }

  setData(value: Uint8Array): void {
    this.assertWritable();
    if (value.byteLength > MAX_UNSIGNED_29) {
      throw new CapnpWireError("invalid-argument", "Data exceeds Cap'n Proto list length limit.");
    }
    const words = bytesToWordsCeil(value.byteLength);
    const targetLoc = this.message._allocWords(this.segmentId, words);
    if (value.byteLength > 0) {
      const seg = this.message._getSegment(targetLoc.segmentId);
      seg.bytes.set(value, targetLoc.byteOffset);
    }
    this.message._writePointerToTarget(
      { segmentId: this.segmentId, byteOffset: this.byteOffset },
      targetLoc,
      (offsetWords) => encodeListPointer(offsetWords, ElementSize.BYTE, value.byteLength),
    );
  }

  initData(byteLength: number): Uint8Array {
    this.assertWritable();
    if (!Number.isInteger(byteLength) || byteLength < 0 || byteLength > MAX_UNSIGNED_29) {
      throw new CapnpWireError("invalid-argument", "Data length out of 29-bit range.");
    }
    const words = bytesToWordsCeil(byteLength);
    const targetLoc = this.message._allocWords(this.segmentId, words);
    this.message._writePointerToTarget(
      { segmentId: this.segmentId, byteOffset: this.byteOffset },
      targetLoc,
      (offsetWords) => encodeListPointer(offsetWords, ElementSize.BYTE, byteLength),
    );
    const seg = this.message._getSegment(targetLoc.segmentId);
    return seg.bytes.subarray(targetLoc.byteOffset, targetLoc.byteOffset + byteLength);
  }

  setStruct(source: StructView): void {
    this.assertWritable();
    copyStructToPointer(source, this);
  }

  disownStructAs<T extends StructView>(ctor: StructCtor<T>): Orphan<T> {
    this.assertWritable();
    const frame = extractPointerFrame(this);
    this.setNull();
    return new Orphan(frame, ctor);
  }

  adoptStruct<T extends StructView>(orphan: Orphan<T>): void {
    this.assertWritable();
    orphan._adoptInto(this);
  }

  getList(expectedElementSize?: ElementSize): List {
    const emptyElemSize = expectedElementSize ?? ElementSize.VOID;
    if (this.outOfBoundsSentinel) {
      return new List(this.message, 0, 0, emptyElemSize, 0, 0, 0, this.depth);
    }
    const target = this.message._followPointer({ segmentId: this.segmentId, byteOffset: this.byteOffset }, this.depth);
    if (target.kind === "null") {
      return new List(this.message, 0, 0, emptyElemSize, 0, 0, 0, this.depth);
    }
    if (target.kind !== "list") {
      throw new CapnpWireError("invalid-pointer", "Expected list pointer.");
    }
    if (expectedElementSize !== undefined && expectedElementSize !== ElementSize.COMPOSITE && target.elementSize !== expectedElementSize) {
      throw new CapnpWireError(
        "invalid-pointer",
        `Expected list element size ${expectedElementSize}, got ${target.elementSize}.`,
      );
    }
    return new List(
      this.message,
      target.segmentId,
      target.byteOffset,
      target.elementSize,
      target.count,
      target.elemDataWords,
      target.elemPointerCount,
      target.depth,
    );
  }

  initList(elementSize: ElementSize, count: number): List {
    this.assertWritable();
    if (elementSize === ElementSize.COMPOSITE) {
      throw new CapnpWireError("invalid-argument", "Use initCompositeList for composite lists.");
    }
    if (!Number.isInteger(count) || count < 0 || count > MAX_UNSIGNED_29) {
      throw new CapnpWireError("invalid-argument", "List count out of 29-bit range.");
    }
    const byteLength = listDataBytes(elementSize, count);
    const words = bytesToWordsCeil(byteLength);
    const targetLoc = this.message._allocWords(this.segmentId, words);
    this.message._writePointerToTarget(
      { segmentId: this.segmentId, byteOffset: this.byteOffset },
      targetLoc,
      (offsetWords) => encodeListPointer(offsetWords, elementSize, count),
    );
    return new List(
      this.message,
      targetLoc.segmentId,
      targetLoc.byteOffset,
      elementSize,
      count,
      0,
      0,
      Math.max(0, this.depth - 1),
    );
  }

  initListInSegment(targetSegment: number, elementSize: ElementSize, count: number, forceDoubleFar = false): List {
    this.assertWritable();
    if (elementSize === ElementSize.COMPOSITE) {
      throw new CapnpWireError("invalid-argument", "Use initCompositeListInSegment for composite lists.");
    }
    const byteLength = listDataBytes(elementSize, count);
    const words = bytesToWordsCeil(byteLength);
    const targetLoc = this.message._allocWords(targetSegment, words);
    this.message._writePointerToTarget(
      { segmentId: this.segmentId, byteOffset: this.byteOffset },
      targetLoc,
      (offsetWords) => encodeListPointer(offsetWords, elementSize, count),
      forceDoubleFar,
    );
    return new List(
      this.message,
      targetLoc.segmentId,
      targetLoc.byteOffset,
      elementSize,
      count,
      0,
      0,
      Math.max(0, this.depth - 1),
    );
  }

  initCompositeList(count: number, elementSize: ObjectSize): List {
    this.assertWritable();
    if (!Number.isInteger(count) || count < 0 || count > MAX_UNSIGNED_29) {
      throw new CapnpWireError("invalid-argument", "Composite list count out of 29-bit range.");
    }
    const strideWords = elementSize.dataWords + elementSize.pointerCount;
    const bodyWords = count * strideWords;
    if (bodyWords > MAX_UNSIGNED_29) {
      throw new CapnpWireError("invalid-argument", "Composite list exceeds 29-bit word count limit.");
    }
    const tagLoc = this.message._allocWords(this.segmentId, 1 + bodyWords);
    const tagWord = encodeCompositeTag(count, elementSize.dataWords, elementSize.pointerCount);
    this.message._writeWord(tagLoc.segmentId, tagLoc.byteOffset, tagWord);
    this.message._writePointerToTarget(
      { segmentId: this.segmentId, byteOffset: this.byteOffset },
      tagLoc,
      (offsetWords) => encodeListPointer(offsetWords, ElementSize.COMPOSITE, bodyWords),
    );
    return new List(
      this.message,
      tagLoc.segmentId,
      tagLoc.byteOffset + 8,
      ElementSize.COMPOSITE,
      count,
      elementSize.dataWords,
      elementSize.pointerCount,
      Math.max(0, this.depth - 1),
    );
  }

  initCompositeListInSegment(targetSegment: number, count: number, elementSize: ObjectSize, forceDoubleFar = false): List {
    this.assertWritable();
    const strideWords = elementSize.dataWords + elementSize.pointerCount;
    const bodyWords = count * strideWords;
    if (bodyWords > MAX_UNSIGNED_29) {
      throw new CapnpWireError("invalid-argument", "Composite list exceeds 29-bit word count limit.");
    }
    const tagLoc = this.message._allocWords(targetSegment, 1 + bodyWords);
    const tagWord = encodeCompositeTag(count, elementSize.dataWords, elementSize.pointerCount);
    this.message._writeWord(tagLoc.segmentId, tagLoc.byteOffset, tagWord);
    this.message._writePointerToTarget(
      { segmentId: this.segmentId, byteOffset: this.byteOffset },
      tagLoc,
      (offsetWords) => encodeListPointer(offsetWords, ElementSize.COMPOSITE, bodyWords),
      forceDoubleFar,
    );
    return new List(
      this.message,
      tagLoc.segmentId,
      tagLoc.byteOffset + 8,
      ElementSize.COMPOSITE,
      count,
      elementSize.dataWords,
      elementSize.pointerCount,
      Math.max(0, this.depth - 1),
    );
  }

  getStructList<T extends StructView>(ctor: StructCtor<T>): StructList<T> {
    return new StructList(this.getList(), ctor);
  }

  initStructList<T extends StructView>(count: number, ctor: StructCtor<T>): StructList<T> {
    return new StructList(this.initCompositeList(count, ctor._capnp.size), ctor);
  }

  getEnumList<T extends number>(decode: (raw: number) => T): EnumList<T> {
    return new EnumList(this.getList(ElementSize.TWO_BYTES), decode);
  }

  initEnumList<T extends number>(count: number, decode: (raw: number) => T): EnumList<T> {
    return new EnumList(this.initList(ElementSize.TWO_BYTES, count), decode);
  }

  getListList<TList>(elemCodec: ListCodec<TList>): ListList<TList> {
    return new ListList(this.getList(ElementSize.POINTER), elemCodec);
  }

  initListList<TList>(count: number, elemCodec: ListCodec<TList>): ListList<TList> {
    return new ListList(this.initList(ElementSize.POINTER, count), elemCodec);
  }

  getVoidList(): VoidList {
    return new VoidList(this.getList(ElementSize.VOID));
  }

  initVoidList(count: number): VoidList {
    return new VoidList(this.initList(ElementSize.VOID, count));
  }

  getBitList(): BitList {
    return new BitList(this.getList(ElementSize.BIT));
  }

  initBitList(count: number): BitList {
    return new BitList(this.initList(ElementSize.BIT, count));
  }

  getInt8List(): Int8List {
    return new Int8List(this.getList(ElementSize.BYTE));
  }

  initInt8List(count: number): Int8List {
    return new Int8List(this.initList(ElementSize.BYTE, count));
  }

  getUint8List(): Uint8List {
    return new Uint8List(this.getList(ElementSize.BYTE));
  }

  initUint8List(count: number): Uint8List {
    return new Uint8List(this.initList(ElementSize.BYTE, count));
  }

  getInt16List(): Int16List {
    return new Int16List(this.getList(ElementSize.TWO_BYTES));
  }

  initInt16List(count: number): Int16List {
    return new Int16List(this.initList(ElementSize.TWO_BYTES, count));
  }

  getUint16List(): Uint16List {
    return new Uint16List(this.getList(ElementSize.TWO_BYTES));
  }

  initUint16List(count: number): Uint16List {
    return new Uint16List(this.initList(ElementSize.TWO_BYTES, count));
  }

  getInt32List(): Int32List {
    return new Int32List(this.getList(ElementSize.FOUR_BYTES));
  }

  initInt32List(count: number): Int32List {
    return new Int32List(this.initList(ElementSize.FOUR_BYTES, count));
  }

  getUint32List(): Uint32List {
    return new Uint32List(this.getList(ElementSize.FOUR_BYTES));
  }

  initUint32List(count: number): Uint32List {
    return new Uint32List(this.initList(ElementSize.FOUR_BYTES, count));
  }

  getFloat32List(): Float32List {
    return new Float32List(this.getList(ElementSize.FOUR_BYTES));
  }

  initFloat32List(count: number): Float32List {
    return new Float32List(this.initList(ElementSize.FOUR_BYTES, count));
  }

  getInt64List(): Int64List {
    return new Int64List(this.getList(ElementSize.EIGHT_BYTES));
  }

  initInt64List(count: number): Int64List {
    return new Int64List(this.initList(ElementSize.EIGHT_BYTES, count));
  }

  getUint64List(): Uint64List {
    return new Uint64List(this.getList(ElementSize.EIGHT_BYTES));
  }

  initUint64List(count: number): Uint64List {
    return new Uint64List(this.initList(ElementSize.EIGHT_BYTES, count));
  }

  getFloat64List(): Float64List {
    return new Float64List(this.getList(ElementSize.EIGHT_BYTES));
  }

  initFloat64List(count: number): Float64List {
    return new Float64List(this.initList(ElementSize.EIGHT_BYTES, count));
  }

  getTextList(): TextList {
    return new TextList(this.getList(ElementSize.POINTER));
  }

  initTextList(count: number): TextList {
    return new TextList(this.initList(ElementSize.POINTER, count));
  }

  getDataList(): DataList {
    return new DataList(this.getList(ElementSize.POINTER));
  }

  initDataList(count: number): DataList {
    return new DataList(this.initList(ElementSize.POINTER, count));
  }

  getPointerList(): PointerList {
    return new PointerList(this.getList(ElementSize.POINTER));
  }

  initPointerList(count: number): PointerList {
    return new PointerList(this.initList(ElementSize.POINTER, count));
  }

  getInterfaceList(): InterfaceList {
    return new InterfaceList(this.getList(ElementSize.POINTER));
  }

  initInterfaceList(count: number): InterfaceList {
    return new InterfaceList(this.initList(ElementSize.POINTER, count));
  }

  copyFrom(source: Pointer): void {
    this.assertWritable();
    copyPointer(source, this);
  }
}

function relocatePointer(message: Message, oldLoc: PointerLocation, newLoc: PointerLocation): void {
  const word = message._readWord(oldLoc.segmentId, oldLoc.byteOffset);
  if (word === 0n) {
    message._writeWord(newLoc.segmentId, newLoc.byteOffset, 0n);
    return;
  }
  const decoded = decodePointerWord(word);
  if (decoded.kind === "null" || decoded.kind === "capability" || decoded.kind === "far") {
    message._writeWord(newLoc.segmentId, newLoc.byteOffset, word);
    return;
  }
  if (decoded.kind === "struct") {
    if (decoded.dataWords === 0 && decoded.pointerCount === 0) {
      message._writeWord(newLoc.segmentId, newLoc.byteOffset, encodeStructPointer(-1, 0, 0));
      return;
    }
    const targetOffset = computeRelativeTarget(oldLoc.byteOffset, decoded.offsetWords);
    message._writePointerToTarget(
      newLoc,
      { segmentId: oldLoc.segmentId, byteOffset: targetOffset },
      (off) => encodeStructPointer(off, decoded.dataWords, decoded.pointerCount),
    );
    return;
  }
  const targetOffset = computeRelativeTarget(oldLoc.byteOffset, decoded.offsetWords);
  message._writePointerToTarget(
    newLoc,
    { segmentId: oldLoc.segmentId, byteOffset: targetOffset },
    (off) => encodeListPointer(off, decoded.elementSize, decoded.count),
  );
}

export class StructView {
  static readonly _capnp: StructMeta = {
    displayName: "Struct",
    id: 0n,
    size: new ObjectSize(0, 0),
  };

  readonly message: Message;
  readonly segmentId: number;
  readonly byteOffset: number;
  readonly dataByteLength: number;
  readonly dataWords: number;
  readonly pointerCount: number;
  readonly depth: number;
  /** @internal */
  readonly _singleBitIndex: number | undefined;

  constructor(
    message: Message,
    segmentId: number,
    byteOffset: number,
    dataByteLength: number,
    pointerCount: number,
    depth: number,
    singleBitIndex?: number,
  ) {
    this.message = message;
    this.segmentId = segmentId;
    this.byteOffset = byteOffset;
    this.dataByteLength = dataByteLength;
    this.dataWords = Math.floor(dataByteLength / 8);
    this.pointerCount = pointerCount;
    this.depth = depth;
    this._singleBitIndex = singleBitIndex;
  }
}

export function asStruct(view: StructView): Struct {
  if (view instanceof Struct) return view;
  return new Struct(
    view.message,
    view.segmentId,
    view.byteOffset,
    view.dataByteLength,
    view.pointerCount,
    view.depth,
    view._singleBitIndex,
  );
}

export class Struct extends StructView {
  getBool(bitOffset: number, defaultValue = false): boolean {
    if (this._singleBitIndex !== undefined) {
      if (bitOffset !== 0) return defaultValue;
      const seg = this.message._getSegment(this.segmentId);
      const bytePos = this.byteOffset + Math.floor(this._singleBitIndex / 8);
      const bitMask = 1 << (this._singleBitIndex & 7);
      const raw = ((seg.bytes[bytePos] ?? 0) & bitMask) !== 0;
      return raw !== defaultValue;
    }
    const byteIndex = Math.floor(bitOffset / 8);
    if (byteIndex >= this.dataByteLength) return defaultValue;
    const seg = this.message._getSegment(this.segmentId);
    const bitMask = 1 << (bitOffset & 7);
    const raw = ((seg.bytes[this.byteOffset + byteIndex] ?? 0) & bitMask) !== 0;
    return raw !== defaultValue;
  }

  setBool(bitOffset: number, value: boolean, defaultValue = false): void {
    const stored = value !== defaultValue;
    if (this._singleBitIndex !== undefined) {
      if (bitOffset !== 0) {
        throw new CapnpWireError("out-of-bounds", `Bool bit offset ${bitOffset} out of bounds for 1-bit struct.`);
      }
      const seg = this.message._getSegment(this.segmentId);
      const bytePos = this.byteOffset + Math.floor(this._singleBitIndex / 8);
      const bitMask = 1 << (this._singleBitIndex & 7);
      const cur = seg.bytes[bytePos] ?? 0;
      seg.bytes[bytePos] = stored ? cur | bitMask : cur & (~bitMask & 0xff);
      return;
    }
    const byteIndex = Math.floor(bitOffset / 8);
    if (byteIndex < 0 || byteIndex >= this.dataByteLength) {
      throw new CapnpWireError("out-of-bounds", `Bool bit offset ${bitOffset} out of struct data bounds.`);
    }
    const seg = this.message._getSegment(this.segmentId);
    const pos = this.byteOffset + byteIndex;
    const bitMask = 1 << (bitOffset & 7);
    const cur = seg.bytes[pos] ?? 0;
    seg.bytes[pos] = stored ? cur | bitMask : cur & (~bitMask & 0xff);
  }

  getUint8(byteOffset: number, defaultValue = 0): number {
    const raw = byteOffset >= 0 && byteOffset < this.dataByteLength
      ? (this.message._getSegment(this.segmentId).bytes[this.byteOffset + byteOffset] ?? 0)
      : 0;
    return (raw ^ (defaultValue & 0xff)) & 0xff;
  }

  setUint8(byteOffset: number, value: number, defaultValue = 0): void {
    if (byteOffset < 0 || byteOffset >= this.dataByteLength) {
      throw new CapnpWireError("out-of-bounds", `Uint8 offset ${byteOffset} out of struct data bounds.`);
    }
    this.message._getSegment(this.segmentId).bytes[this.byteOffset + byteOffset] = (value ^ defaultValue) & 0xff;
  }

  getInt8(byteOffset: number, defaultValue = 0): number {
    const u = this.getUint8(byteOffset, defaultValue & 0xff);
    return u >= 128 ? u - 256 : u;
  }

  setInt8(byteOffset: number, value: number, defaultValue = 0): void {
    this.setUint8(byteOffset, value & 0xff, defaultValue & 0xff);
  }

  getUint16(byteOffset: number, defaultValue = 0): number {
    const raw = byteOffset >= 0 && byteOffset + 2 <= this.dataByteLength
      ? this.message._getSegment(this.segmentId).view.getUint16(this.byteOffset + byteOffset, true)
      : 0;
    return (raw ^ (defaultValue & 0xffff)) & 0xffff;
  }

  setUint16(byteOffset: number, value: number, defaultValue = 0): void {
    if (byteOffset < 0 || byteOffset + 2 > this.dataByteLength) {
      throw new CapnpWireError("out-of-bounds", `Uint16 offset ${byteOffset} out of struct data bounds.`);
    }
    this.message._getSegment(this.segmentId).view.setUint16(
      this.byteOffset + byteOffset,
      (value ^ defaultValue) & 0xffff,
      true,
    );
  }

  getInt16(byteOffset: number, defaultValue = 0): number {
    const u = this.getUint16(byteOffset, defaultValue & 0xffff);
    return u >= 0x8000 ? u - 0x10000 : u;
  }

  setInt16(byteOffset: number, value: number, defaultValue = 0): void {
    this.setUint16(byteOffset, value & 0xffff, defaultValue & 0xffff);
  }

  getEnum(byteOffset: number, defaultValue = 0): number {
    return this.getUint16(byteOffset, defaultValue);
  }

  setEnum(byteOffset: number, value: number, defaultValue = 0): void {
    this.setUint16(byteOffset, value, defaultValue);
  }

  getUint32(byteOffset: number, defaultValue = 0): number {
    const raw = byteOffset >= 0 && byteOffset + 4 <= this.dataByteLength
      ? this.message._getSegment(this.segmentId).view.getUint32(this.byteOffset + byteOffset, true)
      : 0;
    return (raw ^ (defaultValue >>> 0)) >>> 0;
  }

  setUint32(byteOffset: number, value: number, defaultValue = 0): void {
    if (byteOffset < 0 || byteOffset + 4 > this.dataByteLength) {
      throw new CapnpWireError("out-of-bounds", `Uint32 offset ${byteOffset} out of struct data bounds.`);
    }
    this.message._getSegment(this.segmentId).view.setUint32(
      this.byteOffset + byteOffset,
      ((value >>> 0) ^ (defaultValue >>> 0)) >>> 0,
      true,
    );
  }

  getInt32(byteOffset: number, defaultValue = 0): number {
    const raw = byteOffset >= 0 && byteOffset + 4 <= this.dataByteLength
      ? this.message._getSegment(this.segmentId).view.getInt32(this.byteOffset + byteOffset, true)
      : 0;
    return (raw ^ (defaultValue | 0)) | 0;
  }

  setInt32(byteOffset: number, value: number, defaultValue = 0): void {
    if (byteOffset < 0 || byteOffset + 4 > this.dataByteLength) {
      throw new CapnpWireError("out-of-bounds", `Int32 offset ${byteOffset} out of struct data bounds.`);
    }
    this.message._getSegment(this.segmentId).view.setInt32(
      this.byteOffset + byteOffset,
      ((value | 0) ^ (defaultValue | 0)) | 0,
      true,
    );
  }

  getUint64(byteOffset: number, defaultValue = 0n): bigint {
    const raw = byteOffset >= 0 && byteOffset + 8 <= this.dataByteLength
      ? this.message._getSegment(this.segmentId).view.getBigUint64(this.byteOffset + byteOffset, true)
      : 0n;
    return BigInt.asUintN(64, raw ^ BigInt.asUintN(64, defaultValue));
  }

  setUint64(byteOffset: number, value: bigint, defaultValue = 0n): void {
    if (byteOffset < 0 || byteOffset + 8 > this.dataByteLength) {
      throw new CapnpWireError("out-of-bounds", `Uint64 offset ${byteOffset} out of struct data bounds.`);
    }
    this.message._getSegment(this.segmentId).view.setBigUint64(
      this.byteOffset + byteOffset,
      BigInt.asUintN(64, BigInt.asUintN(64, value) ^ BigInt.asUintN(64, defaultValue)),
      true,
    );
  }

  getInt64(byteOffset: number, defaultValue = 0n): bigint {
    return BigInt.asIntN(64, this.getUint64(byteOffset, BigInt.asUintN(64, defaultValue)));
  }

  setInt64(byteOffset: number, value: bigint, defaultValue = 0n): void {
    this.setUint64(byteOffset, BigInt.asUintN(64, value), BigInt.asUintN(64, defaultValue));
  }

  getFloat32(byteOffset: number, defaultValue = 0): number {
    const bits = this.getUint32(byteOffset, float32ToBits(defaultValue));
    return bitsToFloat32(bits);
  }

  setFloat32(byteOffset: number, value: number, defaultValue = 0): void {
    this.setUint32(byteOffset, float32ToBits(value), float32ToBits(defaultValue));
  }

  getFloat64(byteOffset: number, defaultValue = 0): number {
    const bits = this.getUint64(byteOffset, float64ToBits(defaultValue));
    return bitsToFloat64(bits);
  }

  setFloat64(byteOffset: number, value: number, defaultValue = 0): void {
    this.setUint64(byteOffset, float64ToBits(value), float64ToBits(defaultValue));
  }

  getPointer(ptrIndex: number): Pointer {
    if (ptrIndex < 0 || ptrIndex >= this.pointerCount) {
      return new Pointer(this.message, 0, 0, this.depth, true);
    }
    return new Pointer(
      this.message,
      this.segmentId,
      this.byteOffset + this.dataWords * 8 + ptrIndex * 8,
      this.depth,
      false,
    );
  }

  hasPointer(ptrIndex: number): boolean {
    if (ptrIndex < 0 || ptrIndex >= this.pointerCount) return false;
    return !this.getPointer(ptrIndex).isNull();
  }

  getText(ptrIndex: number, defaultValue = ""): string {
    return this.getPointer(ptrIndex).getText(defaultValue);
  }

  setText(ptrIndex: number, value: string): void {
    this.getPointer(ptrIndex).setText(value);
  }

  getData(ptrIndex: number, defaultValue?: Uint8Array): Uint8Array {
    return this.getPointer(ptrIndex).getData(defaultValue);
  }

  setData(ptrIndex: number, value: Uint8Array): void {
    this.getPointer(ptrIndex).setData(value);
  }

  getStruct(ptrIndex: number): Struct {
    return this.getPointer(ptrIndex).getStruct();
  }

  getStructAs<T extends StructView>(ptrIndex: number, ctor: StructCtor<T>): T {
    return this.getPointer(ptrIndex).getAs(ctor);
  }

  initStruct(ptrIndex: number, size: ObjectSize): Struct {
    return this.getPointer(ptrIndex).initStruct(size);
  }

  initStructAs<T extends StructView>(ptrIndex: number, ctor: StructCtor<T>): T {
    return this.getPointer(ptrIndex).initAs(ctor);
  }

  getOrInitStruct(ptrIndex: number, size: ObjectSize): Struct {
    return this.getPointer(ptrIndex).getOrInitStruct(size);
  }

  getOrInitStructAs<T extends StructView>(ptrIndex: number, ctor: StructCtor<T>): T {
    return this.getPointer(ptrIndex).getOrInitAs(ctor);
  }

  initData(ptrIndex: number, byteLength: number): Uint8Array {
    return this.getPointer(ptrIndex).initData(byteLength);
  }

  setStruct(ptrIndex: number, source: StructView): void {
    this.getPointer(ptrIndex).setStruct(source);
  }

  disownStructAs<T extends StructView>(ptrIndex: number, ctor: StructCtor<T>): Orphan<T> {
    return this.getPointer(ptrIndex).disownStructAs(ctor);
  }

  adoptStruct<T extends StructView>(ptrIndex: number, orphan: Orphan<T>): void {
    this.getPointer(ptrIndex).adoptStruct(orphan);
  }

  getList(ptrIndex: number, expectedElementSize?: ElementSize): List {
    return this.getPointer(ptrIndex).getList(expectedElementSize);
  }

  initList(ptrIndex: number, elementSize: ElementSize, count: number): List {
    return this.getPointer(ptrIndex).initList(elementSize, count);
  }

  initCompositeList(ptrIndex: number, count: number, elementSize: ObjectSize): List {
    return this.getPointer(ptrIndex).initCompositeList(count, elementSize);
  }

  getStructList<T extends StructView>(ptrIndex: number, ctor: StructCtor<T>): StructList<T> {
    return this.getPointer(ptrIndex).getStructList(ctor);
  }

  initStructList<T extends StructView>(ptrIndex: number, count: number, ctor: StructCtor<T>): StructList<T> {
    return this.getPointer(ptrIndex).initStructList(count, ctor);
  }

  getCapabilityIndex(ptrIndex: number): number | undefined {
    return this.getPointer(ptrIndex).getCapabilityIndex();
  }

  setCapabilityIndex(ptrIndex: number, capIndex: number): void {
    this.getPointer(ptrIndex).setCapabilityIndex(capIndex);
  }

  copyPointerFrom(ptrIndex: number, source: Pointer): void {
    this.getPointer(ptrIndex).copyFrom(source);
  }
}

export class List {
  readonly message: Message;
  readonly segmentId: number;
  readonly byteOffset: number;
  readonly elementSize: ElementSize;
  readonly length: number;
  readonly elemDataWords: number;
  readonly elemPointerCount: number;
  readonly depth: number;

  constructor(
    message: Message,
    segmentId: number,
    byteOffset: number,
    elementSize: ElementSize,
    length: number,
    elemDataWords: number,
    elemPointerCount: number,
    depth: number,
  ) {
    this.message = message;
    this.segmentId = segmentId;
    this.byteOffset = byteOffset;
    this.elementSize = elementSize;
    this.length = length;
    this.elemDataWords = elemDataWords;
    this.elemPointerCount = elemPointerCount;
    this.depth = depth;
  }

  private assertIndex(index: number): void {
    if (!Number.isInteger(index) || index < 0 || index >= this.length) {
      throw new CapnpWireError("out-of-bounds", `List index ${index} out of bounds (length ${this.length}).`);
    }
  }

  getBool(index: number): boolean {
    if (this.elementSize !== ElementSize.BIT) {
      throw new CapnpWireError("invalid-pointer", "Expected bit list.");
    }
    this.assertIndex(index);
    const seg = this.message._getSegment(this.segmentId);
    const mask = 1 << (index & 7);
    return ((seg.bytes[this.byteOffset + Math.floor(index / 8)] ?? 0) & mask) !== 0;
  }

  setBool(index: number, value: boolean): void {
    if (this.elementSize !== ElementSize.BIT) {
      throw new CapnpWireError("invalid-pointer", "Expected bit list.");
    }
    this.assertIndex(index);
    const seg = this.message._getSegment(this.segmentId);
    const pos = this.byteOffset + Math.floor(index / 8);
    const mask = 1 << (index & 7);
    const cur = seg.bytes[pos] ?? 0;
    seg.bytes[pos] = value ? cur | mask : cur & (~mask & 0xff);
  }

  getUint8(index: number): number {
    if (this.elementSize !== ElementSize.BYTE) {
      throw new CapnpWireError("invalid-pointer", "Expected 1-byte list.");
    }
    this.assertIndex(index);
    return this.message._getSegment(this.segmentId).bytes[this.byteOffset + index] ?? 0;
  }

  setUint8(index: number, value: number): void {
    if (this.elementSize !== ElementSize.BYTE) {
      throw new CapnpWireError("invalid-pointer", "Expected 1-byte list.");
    }
    this.assertIndex(index);
    this.message._getSegment(this.segmentId).bytes[this.byteOffset + index] = value & 0xff;
  }

  getInt8(index: number): number {
    const u = this.getUint8(index);
    return u >= 128 ? u - 256 : u;
  }

  setInt8(index: number, value: number): void {
    this.setUint8(index, value & 0xff);
  }

  getUint16(index: number): number {
    if (this.elementSize !== ElementSize.TWO_BYTES) {
      throw new CapnpWireError("invalid-pointer", "Expected 2-byte list.");
    }
    this.assertIndex(index);
    return this.message._getSegment(this.segmentId).view.getUint16(this.byteOffset + index * 2, true);
  }

  setUint16(index: number, value: number): void {
    if (this.elementSize !== ElementSize.TWO_BYTES) {
      throw new CapnpWireError("invalid-pointer", "Expected 2-byte list.");
    }
    this.assertIndex(index);
    this.message._getSegment(this.segmentId).view.setUint16(this.byteOffset + index * 2, value & 0xffff, true);
  }

  getInt16(index: number): number {
    const u = this.getUint16(index);
    return u >= 0x8000 ? u - 0x10000 : u;
  }

  setInt16(index: number, value: number): void {
    this.setUint16(index, value & 0xffff);
  }

  getUint32(index: number): number {
    if (this.elementSize !== ElementSize.FOUR_BYTES) {
      throw new CapnpWireError("invalid-pointer", "Expected 4-byte list.");
    }
    this.assertIndex(index);
    return this.message._getSegment(this.segmentId).view.getUint32(this.byteOffset + index * 4, true);
  }

  setUint32(index: number, value: number): void {
    if (this.elementSize !== ElementSize.FOUR_BYTES) {
      throw new CapnpWireError("invalid-pointer", "Expected 4-byte list.");
    }
    this.assertIndex(index);
    this.message._getSegment(this.segmentId).view.setUint32(this.byteOffset + index * 4, value >>> 0, true);
  }

  getInt32(index: number): number {
    if (this.elementSize !== ElementSize.FOUR_BYTES) {
      throw new CapnpWireError("invalid-pointer", "Expected 4-byte list.");
    }
    this.assertIndex(index);
    return this.message._getSegment(this.segmentId).view.getInt32(this.byteOffset + index * 4, true);
  }

  setInt32(index: number, value: number): void {
    if (this.elementSize !== ElementSize.FOUR_BYTES) {
      throw new CapnpWireError("invalid-pointer", "Expected 4-byte list.");
    }
    this.assertIndex(index);
    this.message._getSegment(this.segmentId).view.setInt32(this.byteOffset + index * 4, value | 0, true);
  }

  getFloat32(index: number): number {
    return bitsToFloat32(this.getUint32(index));
  }

  setFloat32(index: number, value: number): void {
    this.setUint32(index, float32ToBits(value));
  }

  getUint64(index: number): bigint {
    if (this.elementSize !== ElementSize.EIGHT_BYTES) {
      throw new CapnpWireError("invalid-pointer", "Expected 8-byte list.");
    }
    this.assertIndex(index);
    return this.message._getSegment(this.segmentId).view.getBigUint64(this.byteOffset + index * 8, true);
  }

  setUint64(index: number, value: bigint): void {
    if (this.elementSize !== ElementSize.EIGHT_BYTES) {
      throw new CapnpWireError("invalid-pointer", "Expected 8-byte list.");
    }
    this.assertIndex(index);
    this.message._getSegment(this.segmentId).view.setBigUint64(
      this.byteOffset + index * 8,
      BigInt.asUintN(64, value),
      true,
    );
  }

  getInt64(index: number): bigint {
    return BigInt.asIntN(64, this.getUint64(index));
  }

  setInt64(index: number, value: bigint): void {
    this.setUint64(index, BigInt.asUintN(64, value));
  }

  getFloat64(index: number): number {
    return bitsToFloat64(this.getUint64(index));
  }

  setFloat64(index: number, value: number): void {
    this.setUint64(index, float64ToBits(value));
  }

  getPointer(index: number): Pointer {
    if (this.elementSize !== ElementSize.POINTER) {
      throw new CapnpWireError("invalid-pointer", "Expected pointer list.");
    }
    this.assertIndex(index);
    return new Pointer(this.message, this.segmentId, this.byteOffset + index * 8, this.depth, false);
  }

  getStruct(index: number): Struct {
    this.assertIndex(index);
    switch (this.elementSize) {
      case ElementSize.COMPOSITE: {
        const strideBytes = (this.elemDataWords + this.elemPointerCount) * 8;
        return new Struct(
          this.message,
          this.segmentId,
          this.byteOffset + index * strideBytes,
          this.elemDataWords * 8,
          this.elemPointerCount,
          this.depth,
        );
      }
      case ElementSize.VOID:
        return new Struct(this.message, this.segmentId, this.byteOffset, 0, 0, this.depth);
      case ElementSize.BIT:
        return new Struct(this.message, this.segmentId, this.byteOffset, 0, 0, this.depth, index);
      case ElementSize.BYTE:
        return new Struct(this.message, this.segmentId, this.byteOffset + index, 1, 0, this.depth);
      case ElementSize.TWO_BYTES:
        return new Struct(this.message, this.segmentId, this.byteOffset + index * 2, 2, 0, this.depth);
      case ElementSize.FOUR_BYTES:
        return new Struct(this.message, this.segmentId, this.byteOffset + index * 4, 4, 0, this.depth);
      case ElementSize.EIGHT_BYTES:
        return new Struct(this.message, this.segmentId, this.byteOffset + index * 8, 8, 0, this.depth);
      case ElementSize.POINTER:
        return new Struct(this.message, this.segmentId, this.byteOffset + index * 8, 0, 1, this.depth);
    }
  }

  getStructAs<T extends StructView>(index: number, ctor: StructCtor<T>): T {
    const s = this.getStruct(index);
    const bitIdx = this.elementSize === ElementSize.BIT ? index : undefined;
    return new ctor(s.message, s.segmentId, s.byteOffset, s.dataByteLength, s.pointerCount, s.depth, bitIdx);
  }

  getText(index: number): string {
    return this.getPointer(index).getText();
  }

  setText(index: number, value: string): void {
    this.getPointer(index).setText(value);
  }

  getData(index: number): Uint8Array {
    return this.getPointer(index).getData();
  }

  setData(index: number, value: Uint8Array): void {
    this.getPointer(index).setData(value);
  }

  getCapabilityIndex(index: number): number | undefined {
    return this.getPointer(index).getCapabilityIndex();
  }

  setCapabilityIndex(index: number, capIndex: number): void {
    this.getPointer(index).setCapabilityIndex(capIndex);
  }
}

abstract class TypedListBase<T> implements Iterable<T> {
  readonly list: List;

  constructor(list: List) {
    this.list = list;
  }

  get length(): number {
    return this.list.length;
  }

  abstract get(index: number): T;

  toArray(): T[] {
    const out: T[] = [];
    for (let i = 0; i < this.length; i++) {
      out.push(this.get(i));
    }
    return out;
  }

  *[Symbol.iterator](): IterableIterator<T> {
    for (let i = 0; i < this.length; i++) {
      yield this.get(i);
    }
  }
}

export class VoidList extends TypedListBase<undefined> {
  override get(index: number): undefined {
    if (!Number.isInteger(index) || index < 0 || index >= this.length) {
      throw new CapnpWireError("out-of-bounds", `VoidList index ${index} out of bounds.`);
    }
    return undefined;
  }
}

export class BitList extends TypedListBase<boolean> {
  override get(index: number): boolean {
    return this.list.getBool(index);
  }
  set(index: number, value: boolean): void {
    this.list.setBool(index, value);
  }
}

export class Int8List extends TypedListBase<number> {
  override get(index: number): number {
    return this.list.getInt8(index);
  }
  set(index: number, value: number): void {
    this.list.setInt8(index, value);
  }
}

export class Uint8List extends TypedListBase<number> {
  override get(index: number): number {
    return this.list.getUint8(index);
  }
  set(index: number, value: number): void {
    this.list.setUint8(index, value);
  }
}

export class Int16List extends TypedListBase<number> {
  override get(index: number): number {
    return this.list.getInt16(index);
  }
  set(index: number, value: number): void {
    this.list.setInt16(index, value);
  }
}

export class Uint16List extends TypedListBase<number> {
  override get(index: number): number {
    return this.list.getUint16(index);
  }
  set(index: number, value: number): void {
    this.list.setUint16(index, value);
  }
}

export class Int32List extends TypedListBase<number> {
  override get(index: number): number {
    return this.list.getInt32(index);
  }
  set(index: number, value: number): void {
    this.list.setInt32(index, value);
  }
}

export class Uint32List extends TypedListBase<number> {
  override get(index: number): number {
    return this.list.getUint32(index);
  }
  set(index: number, value: number): void {
    this.list.setUint32(index, value);
  }
}

export class Float32List extends TypedListBase<number> {
  override get(index: number): number {
    return this.list.getFloat32(index);
  }
  set(index: number, value: number): void {
    this.list.setFloat32(index, value);
  }
}

export class Int64List extends TypedListBase<bigint> {
  override get(index: number): bigint {
    return this.list.getInt64(index);
  }
  set(index: number, value: bigint): void {
    this.list.setInt64(index, value);
  }
}

export class Uint64List extends TypedListBase<bigint> {
  override get(index: number): bigint {
    return this.list.getUint64(index);
  }
  set(index: number, value: bigint): void {
    this.list.setUint64(index, value);
  }
}

export class Float64List extends TypedListBase<number> {
  override get(index: number): number {
    return this.list.getFloat64(index);
  }
  set(index: number, value: number): void {
    this.list.setFloat64(index, value);
  }
}

export class TextList extends TypedListBase<string> {
  override get(index: number): string {
    return this.list.getText(index);
  }
  set(index: number, value: string): void {
    this.list.setText(index, value);
  }
}

export class DataList extends TypedListBase<Uint8Array> {
  override get(index: number): Uint8Array {
    return this.list.getData(index);
  }
  set(index: number, value: Uint8Array): void {
    this.list.setData(index, value);
  }
}

export class PointerList extends TypedListBase<Pointer> {
  override get(index: number): Pointer {
    return this.list.getPointer(index);
  }
}

export class InterfaceList extends TypedListBase<number | undefined> {
  override get(index: number): number | undefined {
    return this.list.getCapabilityIndex(index);
  }
  set(index: number, capIndex: number): void {
    this.list.setCapabilityIndex(index, capIndex);
  }
}

export class StructList<T extends StructView> extends TypedListBase<T> {
  private readonly ctor: StructCtor<T>;

  constructor(list: List, ctor: StructCtor<T>) {
    super(list);
    this.ctor = ctor;
  }

  override get(index: number): T {
    return this.list.getStructAs(index, this.ctor);
  }
}

export class EnumList<T extends number> extends TypedListBase<T> {
  private readonly decode: (raw: number) => T;

  constructor(list: List, decode: (raw: number) => T) {
    super(list);
    this.decode = decode;
  }

  override get(index: number): T {
    return this.decode(this.list.getUint16(index));
  }

  set(index: number, value: T): void {
    this.list.setUint16(index, value);
  }
}

export interface ListCodec<TList> {
  readonly read: (pointer: Pointer) => TList;
  readonly init: (pointer: Pointer, length: number) => TList;
}

export class ListList<TList> extends TypedListBase<TList> {
  private readonly elemCodec: ListCodec<TList>;

  constructor(list: List, elemCodec: ListCodec<TList>) {
    super(list);
    this.elemCodec = elemCodec;
  }

  override get(index: number): TList {
    return this.elemCodec.read(this.list.getPointer(index));
  }

  init(index: number, length: number): TList {
    return this.elemCodec.init(this.list.getPointer(index), length);
  }
}

export class Orphan<T extends StructView> {
  private frame: Uint8Array | undefined;
  private readonly ctor: StructCtor<T>;
  private consumed = false;

  constructor(frame: Uint8Array | undefined, ctor: StructCtor<T>) {
    this.frame = frame;
    this.ctor = ctor;
  }

  get isConsumed(): boolean {
    return this.consumed;
  }

  get(): T {
    if (this.consumed) {
      throw new CapnpWireError("invalid-argument", "Orphan has already been adopted.");
    }
    if (this.frame === undefined) {
      return new Message().getRoot(this.ctor);
    }
    return Message.fromBytes(this.frame).getRoot(this.ctor);
  }

  /** @internal */
  _adoptInto(target: Pointer): void {
    if (this.consumed) {
      throw new CapnpWireError("invalid-argument", "Orphan has already been adopted.");
    }
    this.consumed = true;
    embedFrameAtPointer(this.frame, target);
    this.frame = undefined;
  }
}

export function copyStructToPointer(source: StructView, target: Pointer): void {
  if (source._singleBitIndex !== undefined) {
    const dst = target.initStruct(ObjectSize.fromWords(1, 0));
    const seg = source.message._getSegment(source.segmentId);
    const bytePos = source.byteOffset + Math.floor(source._singleBitIndex / 8);
    const bitMask = 1 << (source._singleBitIndex & 7);
    const bit = ((seg.bytes[bytePos] ?? 0) & bitMask) !== 0;
    dst.setBool(0, bit);
    return;
  }
  const dataWords = Math.ceil(source.dataByteLength / 8);
  const dst = target.initStruct(ObjectSize.fromWords(dataWords, source.pointerCount));
  if (source.dataByteLength > 0) {
    const srcSeg = source.message._getSegment(source.segmentId);
    const dstSeg = dst.message._getSegment(dst.segmentId);
    dstSeg.bytes.set(srcSeg.bytes.subarray(source.byteOffset, source.byteOffset + source.dataByteLength), dst.byteOffset);
  }
  for (let i = 0; i < source.pointerCount; i++) {
    const srcPtr = new Pointer(
      source.message,
      source.segmentId,
      source.byteOffset + source.dataWords * 8 + i * 8,
      source.depth,
    );
    copyPointer(srcPtr, dst.getPointer(i));
  }
}

export function copyPointer(source: Pointer, target: Pointer): void {
  if (source.isNull()) {
    target.setNull();
    return;
  }
  const resolved = source.message._followPointer(
    { segmentId: source.segmentId, byteOffset: source.byteOffset },
    source.depth,
  );
  switch (resolved.kind) {
    case "null":
      target.setNull();
      return;
    case "capability":
      target.setCapabilityIndex(resolved.index);
      return;
    case "struct": {
      const dstStruct = target.initStruct(ObjectSize.fromWords(resolved.dataWords, resolved.pointerCount));
      copyStructBody(
        source.message,
        resolved.segmentId,
        resolved.byteOffset,
        resolved.dataWords,
        resolved.pointerCount,
        resolved.depth,
        dstStruct,
      );
      return;
    }
    case "list": {
      if (resolved.elementSize === ElementSize.COMPOSITE) {
        const dstList = target.initCompositeList(
          resolved.count,
          ObjectSize.fromWords(resolved.elemDataWords, resolved.elemPointerCount),
        );
        const strideBytes = (resolved.elemDataWords + resolved.elemPointerCount) * 8;
        for (let i = 0; i < resolved.count; i++) {
          copyStructBody(
            source.message,
            resolved.segmentId,
            resolved.byteOffset + i * strideBytes,
            resolved.elemDataWords,
            resolved.elemPointerCount,
            resolved.depth,
            dstList.getStruct(i),
          );
        }
        return;
      }
      if (resolved.elementSize === ElementSize.POINTER) {
        const dstList = target.initList(ElementSize.POINTER, resolved.count);
        for (let i = 0; i < resolved.count; i++) {
          const srcElem = new Pointer(source.message, resolved.segmentId, resolved.byteOffset + i * 8, resolved.depth);
          copyPointer(srcElem, dstList.getPointer(i));
        }
        return;
      }
      const dstList = target.initList(resolved.elementSize, resolved.count);
      const byteLength = listDataBytes(resolved.elementSize, resolved.count);
      if (byteLength > 0) {
        const srcSeg = source.message._getSegment(resolved.segmentId);
        const dstSeg = dstList.message._getSegment(dstList.segmentId);
        dstSeg.bytes.set(srcSeg.bytes.subarray(resolved.byteOffset, resolved.byteOffset + byteLength), dstList.byteOffset);
      }
    }
  }
}

function copyStructBody(
  srcMessage: Message,
  srcSegId: number,
  srcByteOffset: number,
  dataWords: number,
  pointerCount: number,
  depth: number,
  dstStruct: Struct,
): void {
  const dataBytes = dataWords * 8;
  if (dataBytes > 0) {
    const srcSeg = srcMessage._getSegment(srcSegId);
    const dstSeg = dstStruct.message._getSegment(dstStruct.segmentId);
    dstSeg.bytes.set(srcSeg.bytes.subarray(srcByteOffset, srcByteOffset + dataBytes), dstStruct.byteOffset);
  }
  for (let i = 0; i < pointerCount; i++) {
    const srcPtr = new Pointer(srcMessage, srcSegId, srcByteOffset + dataBytes + i * 8, depth);
    copyPointer(srcPtr, dstStruct.getPointer(i));
  }
}

export function extractPointerFrame(pointer: Pointer): Uint8Array | undefined {
  if (pointer.isNull()) return undefined;
  const dst = new Message(undefined, pointer.message.limits);
  copyPointer(pointer, dst.rootPointer());
  return dst.toBytes();
}

export function embedFrameAtPointer(frame: Uint8Array | undefined, target: Pointer, limits?: WireLimits): void {
  if (frame === undefined || frame.byteLength === 0) {
    target.setNull();
    return;
  }
  const src = Message.fromBytes(frame, limits ?? target.message.limits);
  copyPointer(src.rootPointer(), target);
}

function trimmedStructSizes(
  message: Message,
  segmentId: number,
  byteOffset: number,
  dataWords: number,
  pointerCount: number,
): readonly [number, number] {
  let dw = dataWords;
  while (dw > 0) {
    if (message._readWord(segmentId, byteOffset + (dw - 1) * 8) !== 0n) break;
    dw -= 1;
  }
  let pc = pointerCount;
  const ptrBase = byteOffset + dataWords * 8;
  while (pc > 0) {
    if (message._readWord(segmentId, ptrBase + (pc - 1) * 8) !== 0n) break;
    pc -= 1;
  }
  return [dw, pc] as const;
}

function canonicalizePointerInto(src: Pointer, dst: Pointer): void {
  if (src.isNull()) {
    dst.setNull();
    return;
  }
  const resolved = src.message._followPointer({ segmentId: src.segmentId, byteOffset: src.byteOffset }, src.depth);
  switch (resolved.kind) {
    case "null":
      dst.setNull();
      return;
    case "capability":
      throw new CapnpWireError("canonicalization-error", "Canonical Cap'n Proto messages cannot contain capability pointers.");
    case "struct": {
      const [dw, pc] = trimmedStructSizes(
        src.message,
        resolved.segmentId,
        resolved.byteOffset,
        resolved.dataWords,
        resolved.pointerCount,
      );
      const dstStruct = dst.initStruct(ObjectSize.fromWords(dw, pc));
      if (dw > 0) {
        const srcSeg = src.message._getSegment(resolved.segmentId);
        const dstSeg = dstStruct.message._getSegment(dstStruct.segmentId);
        dstSeg.bytes.set(srcSeg.bytes.subarray(resolved.byteOffset, resolved.byteOffset + dw * 8), dstStruct.byteOffset);
      }
      const srcPtrBase = resolved.byteOffset + resolved.dataWords * 8;
      for (let i = 0; i < pc; i++) {
        const childSrc = new Pointer(src.message, resolved.segmentId, srcPtrBase + i * 8, resolved.depth);
        canonicalizePointerInto(childSrc, dstStruct.getPointer(i));
      }
      return;
    }
    case "list": {
      if (resolved.elementSize === ElementSize.COMPOSITE) {
        const srcStride = (resolved.elemDataWords + resolved.elemPointerCount) * 8;
        let maxDw = 0;
        let maxPc = 0;
        for (let i = 0; i < resolved.count; i++) {
          const [dw, pc] = trimmedStructSizes(
            src.message,
            resolved.segmentId,
            resolved.byteOffset + i * srcStride,
            resolved.elemDataWords,
            resolved.elemPointerCount,
          );
          if (dw > maxDw) maxDw = dw;
          if (pc > maxPc) maxPc = pc;
        }
        const dstList = dst.initCompositeList(resolved.count, ObjectSize.fromWords(maxDw, maxPc));
        const copyDataBytes = maxDw * 8;
        const srcSeg = src.message._getSegment(resolved.segmentId);
        const dstSeg = dstList.message._getSegment(dstList.segmentId);
        for (let i = 0; i < resolved.count; i++) {
          const elemSrcOff = resolved.byteOffset + i * srcStride;
          const elemDst = dstList.getStruct(i);
          if (copyDataBytes > 0) {
            dstSeg.bytes.set(srcSeg.bytes.subarray(elemSrcOff, elemSrcOff + copyDataBytes), elemDst.byteOffset);
          }
          const srcPtrBase = elemSrcOff + resolved.elemDataWords * 8;
          for (let p = 0; p < maxPc; p++) {
            const childSrc = new Pointer(src.message, resolved.segmentId, srcPtrBase + p * 8, resolved.depth);
            canonicalizePointerInto(childSrc, elemDst.getPointer(p));
          }
        }
        return;
      }
      if (resolved.elementSize === ElementSize.POINTER) {
        const dstList = dst.initList(ElementSize.POINTER, resolved.count);
        for (let i = 0; i < resolved.count; i++) {
          const elemSrc = new Pointer(src.message, resolved.segmentId, resolved.byteOffset + i * 8, resolved.depth);
          canonicalizePointerInto(elemSrc, dstList.getPointer(i));
        }
        return;
      }
      const dstList = dst.initList(resolved.elementSize, resolved.count);
      const byteLength = listDataBytes(resolved.elementSize, resolved.count);
      if (byteLength > 0) {
        const srcSeg = src.message._getSegment(resolved.segmentId);
        const dstSeg = dstList.message._getSegment(dstList.segmentId);
        dstSeg.bytes.set(srcSeg.bytes.subarray(resolved.byteOffset, resolved.byteOffset + byteLength), dstList.byteOffset);
        if (resolved.elementSize === ElementSize.BIT) {
          const remBits = resolved.count & 7;
          if (remBits !== 0) {
            const lastPos = dstList.byteOffset + byteLength - 1;
            const mask = (1 << remBits) - 1;
            dstSeg.bytes[lastPos] = (dstSeg.bytes[lastPos] ?? 0) & mask;
          }
        }
      }
    }
  }
}

export function canonicalizeMessage(message: Message): Message {
  const fresh = Message.fromBytes(message.toBytes(), message.limits);
  const dst = new Message(undefined, {
    maxMessageBytes: message.limits.maxMessageBytes,
    maxSegments: 1,
    traversalLimitWords: message.limits.traversalLimitWords,
    nestingLimit: message.limits.nestingLimit,
  });
  canonicalizePointerInto(fresh.rootPointer(), dst.rootPointer());
  return dst;
}

export function canonicalizeFrame(frame: Uint8Array, limits?: WireLimits): Uint8Array {
  const src = Message.fromBytes(frame, limits);
  const dst = new Message(undefined, {
    maxMessageBytes: src.limits.maxMessageBytes,
    maxSegments: 1,
    traversalLimitWords: src.limits.traversalLimitWords,
    nestingLimit: src.limits.nestingLimit,
  });
  canonicalizePointerInto(src.rootPointer(), dst.rootPointer());
  return dst.toBytes();
}

export function canonicalizeFlat(frame: Uint8Array, limits?: WireLimits): Uint8Array {
  const src = Message.fromBytes(frame, limits);
  const dst = new Message(undefined, {
    maxMessageBytes: src.limits.maxMessageBytes,
    maxSegments: 1,
    traversalLimitWords: src.limits.traversalLimitWords,
    nestingLimit: src.limits.nestingLimit,
  });
  canonicalizePointerInto(src.rootPointer(), dst.rootPointer());
  return dst.toFlatBytes();
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128);
  table.fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i++) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

export function bytesToBase64(bytes: Uint8Array): string {
  const len = bytes.byteLength;
  if (len === 0) return "";
  let out = "";
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const b2 = bytes[i + 2] ?? 0;
    const n = (b0 << 16) | (b1 << 8) | b2;
    out +=
      (BASE64_ALPHABET[(n >>> 18) & 63] ?? "") +
      (BASE64_ALPHABET[(n >>> 12) & 63] ?? "") +
      (BASE64_ALPHABET[(n >>> 6) & 63] ?? "") +
      (BASE64_ALPHABET[n & 63] ?? "");
  }
  const rem = len - i;
  if (rem === 1) {
    const b0 = bytes[i] ?? 0;
    out += (BASE64_ALPHABET[(b0 >>> 2) & 63] ?? "") + (BASE64_ALPHABET[(b0 << 4) & 63] ?? "") + "==";
  } else if (rem === 2) {
    const b0 = bytes[i] ?? 0;
    const b1 = bytes[i + 1] ?? 0;
    const n = (b0 << 8) | b1;
    out +=
      (BASE64_ALPHABET[(n >>> 10) & 63] ?? "") +
      (BASE64_ALPHABET[(n >>> 4) & 63] ?? "") +
      (BASE64_ALPHABET[(n << 2) & 63] ?? "") +
      "=";
  }
  return out;
}

export function base64ToBytes(encoded: string): Uint8Array {
  const clean = encoded.replace(/\s+/g, "");
  if (clean.length === 0) return new Uint8Array(0);
  if (clean.length % 4 !== 0) {
    throw new CapnpWireError("invalid-argument", "Invalid base64 string length.");
  }
  const padding = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - padding);
  let outPos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i);
    const c1 = clean.charCodeAt(i + 1);
    const c2 = clean.charCodeAt(i + 2);
    const c3 = clean.charCodeAt(i + 3);
    const v0 = c0 < 128 ? (BASE64_LOOKUP[c0] ?? -1) : -1;
    const v1 = c1 < 128 ? (BASE64_LOOKUP[c1] ?? -1) : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? (BASE64_LOOKUP[c2] ?? -1) : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? (BASE64_LOOKUP[c3] ?? -1) : -1;
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new CapnpWireError("invalid-argument", "Invalid base64 character.");
    }
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    out[outPos++] = (n >>> 16) & 0xff;
    if (c2 !== 61) out[outPos++] = (n >>> 8) & 0xff;
    if (c3 !== 61) out[outPos++] = n & 0xff;
  }
  return out;
}

export interface PointerCodec<TRead, TInit = TRead> {
  readonly read: (pointer: Pointer) => TRead;
  readonly write: (pointer: Pointer, value: TInit) => void;
  readonly toJSON: (pointer: Pointer) => unknown;
}

export const pointerPointerCodec: PointerCodec<Pointer, Pointer> = {
  read: (pointer) => pointer,
  write: (pointer, value) => {
    pointer.copyFrom(value);
  },
  toJSON: (pointer) => {
    const frame = extractPointerFrame(pointer);
    return frame === undefined ? null : bytesToBase64(frame);
  },
};

export const textPointerCodec: PointerCodec<string, string> = {
  read: (pointer) => pointer.getText(),
  write: (pointer, value) => {
    pointer.setText(value);
  },
  toJSON: (pointer) => pointer.getText(),
};

export const dataPointerCodec: PointerCodec<Uint8Array, Uint8Array> = {
  read: (pointer) => pointer.getData(),
  write: (pointer, value) => {
    pointer.setData(value);
  },
  toJSON: (pointer) => bytesToBase64(pointer.getData()),
};

export const interfacePointerCodec: PointerCodec<number | undefined, number> = {
  read: (pointer) => pointer.getCapabilityIndex(),
  write: (pointer, value) => {
    pointer.setCapabilityIndex(value);
  },
  toJSON: (pointer) => pointer.getCapabilityIndex() ?? null,
};

export function structPointerCodec<T extends StructView, TInit>(
  getCtor: () => StructCtor<T>,
  applyInit?: (target: T, value: TInit) => void,
  toJson?: (target: T) => unknown,
): PointerCodec<T, T | TInit> {
  return {
    read: (pointer) => pointer.getAs(getCtor()),
    write: (pointer, value) => {
      const ctor = getCtor();
      if (value instanceof StructView) {
        pointer.setStruct(value);
      } else {
        const inst = pointer.initAs(ctor);
        if (applyInit !== undefined) {
          applyInit(inst, value);
        }
      }
    },
    toJSON: (pointer) => {
      if (pointer.isNull()) return null;
      const inst = pointer.getAs(getCtor());
      return toJson !== undefined ? toJson(inst) : null;
    },
  };
}

export function listPointerCodec<TList, TInit>(
  codec: ListCodec<TList>,
  applyInit: (pointer: Pointer, value: TInit) => void,
  toJson: (list: TList) => unknown,
): PointerCodec<TList, TInit> {
  return {
    read: (pointer) => codec.read(pointer),
    write: (pointer, value) => {
      applyInit(pointer, value);
    },
    toJSON: (pointer) => toJson(codec.read(pointer)),
  };
}

function viewGetPointer(view: StructView, ptrIndex: number): Pointer {
  if (ptrIndex < 0 || ptrIndex >= view.pointerCount) {
    return new Pointer(view.message, 0, 0, view.depth, true);
  }
  return new Pointer(
    view.message,
    view.segmentId,
    view.byteOffset + view.dataWords * 8 + ptrIndex * 8,
    view.depth,
    false,
  );
}

function viewGetUint8(view: StructView, byteOffset: number, defaultValue = 0): number {
  const raw = byteOffset >= 0 && byteOffset < view.dataByteLength
    ? (view.message._getSegment(view.segmentId).bytes[view.byteOffset + byteOffset] ?? 0)
    : 0;
  return (raw ^ (defaultValue & 0xff)) & 0xff;
}

function viewSetUint8(view: StructView, byteOffset: number, value: number, defaultValue = 0): void {
  if (byteOffset < 0 || byteOffset >= view.dataByteLength) {
    throw new CapnpWireError("out-of-bounds", `Uint8 offset ${byteOffset} out of struct data bounds.`);
  }
  view.message._getSegment(view.segmentId).bytes[view.byteOffset + byteOffset] = (value ^ defaultValue) & 0xff;
}

function viewGetUint16(view: StructView, byteOffset: number, defaultValue = 0): number {
  const raw = byteOffset >= 0 && byteOffset + 2 <= view.dataByteLength
    ? view.message._getSegment(view.segmentId).view.getUint16(view.byteOffset + byteOffset, true)
    : 0;
  return (raw ^ (defaultValue & 0xffff)) & 0xffff;
}

function viewSetUint16(view: StructView, byteOffset: number, value: number, defaultValue = 0): void {
  if (byteOffset < 0 || byteOffset + 2 > view.dataByteLength) {
    throw new CapnpWireError("out-of-bounds", `Uint16 offset ${byteOffset} out of struct data bounds.`);
  }
  view.message._getSegment(view.segmentId).view.setUint16(
    view.byteOffset + byteOffset,
    (value ^ defaultValue) & 0xffff,
    true,
  );
}

function viewGetUint32(view: StructView, byteOffset: number, defaultValue = 0): number {
  const raw = byteOffset >= 0 && byteOffset + 4 <= view.dataByteLength
    ? view.message._getSegment(view.segmentId).view.getUint32(view.byteOffset + byteOffset, true)
    : 0;
  return (raw ^ (defaultValue >>> 0)) >>> 0;
}

function viewSetUint32(view: StructView, byteOffset: number, value: number, defaultValue = 0): void {
  if (byteOffset < 0 || byteOffset + 4 > view.dataByteLength) {
    throw new CapnpWireError("out-of-bounds", `Uint32 offset ${byteOffset} out of struct data bounds.`);
  }
  view.message._getSegment(view.segmentId).view.setUint32(
    view.byteOffset + byteOffset,
    ((value >>> 0) ^ (defaultValue >>> 0)) >>> 0,
    true,
  );
}

function viewGetUint64(view: StructView, byteOffset: number, defaultValue = 0n): bigint {
  const raw = byteOffset >= 0 && byteOffset + 8 <= view.dataByteLength
    ? view.message._getSegment(view.segmentId).view.getBigUint64(view.byteOffset + byteOffset, true)
    : 0n;
  return BigInt.asUintN(64, raw ^ BigInt.asUintN(64, defaultValue));
}

function viewSetUint64(view: StructView, byteOffset: number, value: bigint, defaultValue = 0n): void {
  if (byteOffset < 0 || byteOffset + 8 > view.dataByteLength) {
    throw new CapnpWireError("out-of-bounds", `Uint64 offset ${byteOffset} out of struct data bounds.`);
  }
  view.message._getSegment(view.segmentId).view.setBigUint64(
    view.byteOffset + byteOffset,
    BigInt.asUintN(64, BigInt.asUintN(64, value) ^ BigInt.asUintN(64, defaultValue)),
    true,
  );
}

export const wire = {
  toBigInt(value: bigint | number): bigint {
    return typeof value === "bigint" ? value : BigInt(value);
  },

  getBool(view: StructView, bitOffset: number, defaultValue = false): boolean {
    if (view._singleBitIndex !== undefined) {
      if (bitOffset !== 0) return defaultValue;
      const seg = view.message._getSegment(view.segmentId);
      const bytePos = view.byteOffset + Math.floor(view._singleBitIndex / 8);
      const bitMask = 1 << (view._singleBitIndex & 7);
      const raw = ((seg.bytes[bytePos] ?? 0) & bitMask) !== 0;
      return raw !== defaultValue;
    }
    const byteIndex = Math.floor(bitOffset / 8);
    if (byteIndex >= view.dataByteLength) return defaultValue;
    const seg = view.message._getSegment(view.segmentId);
    const bitMask = 1 << (bitOffset & 7);
    const raw = ((seg.bytes[view.byteOffset + byteIndex] ?? 0) & bitMask) !== 0;
    return raw !== defaultValue;
  },

  setBool(view: StructView, bitOffset: number, value: boolean, defaultValue = false): void {
    const stored = value !== defaultValue;
    if (view._singleBitIndex !== undefined) {
      if (bitOffset !== 0) {
        throw new CapnpWireError("out-of-bounds", `Bool bit offset ${bitOffset} out of bounds for 1-bit struct.`);
      }
      const seg = view.message._getSegment(view.segmentId);
      const bytePos = view.byteOffset + Math.floor(view._singleBitIndex / 8);
      const bitMask = 1 << (view._singleBitIndex & 7);
      const cur = seg.bytes[bytePos] ?? 0;
      seg.bytes[bytePos] = stored ? cur | bitMask : cur & (~bitMask & 0xff);
      return;
    }
    const byteIndex = Math.floor(bitOffset / 8);
    if (byteIndex < 0 || byteIndex >= view.dataByteLength) {
      throw new CapnpWireError("out-of-bounds", `Bool bit offset ${bitOffset} out of struct data bounds.`);
    }
    const seg = view.message._getSegment(view.segmentId);
    const pos = view.byteOffset + byteIndex;
    const bitMask = 1 << (bitOffset & 7);
    const cur = seg.bytes[pos] ?? 0;
    seg.bytes[pos] = stored ? cur | bitMask : cur & (~bitMask & 0xff);
  },

  getUint8: viewGetUint8,
  setUint8: viewSetUint8,

  getInt8(view: StructView, byteOffset: number, defaultValue = 0): number {
    const u = viewGetUint8(view, byteOffset, defaultValue & 0xff);
    return u >= 128 ? u - 256 : u;
  },

  setInt8(view: StructView, byteOffset: number, value: number, defaultValue = 0): void {
    viewSetUint8(view, byteOffset, value & 0xff, defaultValue & 0xff);
  },

  getUint16: viewGetUint16,
  setUint16: viewSetUint16,

  getInt16(view: StructView, byteOffset: number, defaultValue = 0): number {
    const u = viewGetUint16(view, byteOffset, defaultValue & 0xffff);
    return u >= 0x8000 ? u - 0x10000 : u;
  },

  setInt16(view: StructView, byteOffset: number, value: number, defaultValue = 0): void {
    viewSetUint16(view, byteOffset, value & 0xffff, defaultValue & 0xffff);
  },

  getEnum: viewGetUint16,
  setEnum: viewSetUint16,

  getUint32: viewGetUint32,
  setUint32: viewSetUint32,

  getInt32(view: StructView, byteOffset: number, defaultValue = 0): number {
    const raw = byteOffset >= 0 && byteOffset + 4 <= view.dataByteLength
      ? view.message._getSegment(view.segmentId).view.getInt32(view.byteOffset + byteOffset, true)
      : 0;
    return (raw ^ (defaultValue | 0)) | 0;
  },

  setInt32(view: StructView, byteOffset: number, value: number, defaultValue = 0): void {
    if (byteOffset < 0 || byteOffset + 4 > view.dataByteLength) {
      throw new CapnpWireError("out-of-bounds", `Int32 offset ${byteOffset} out of struct data bounds.`);
    }
    view.message._getSegment(view.segmentId).view.setInt32(
      view.byteOffset + byteOffset,
      ((value | 0) ^ (defaultValue | 0)) | 0,
      true,
    );
  },

  getUint64: viewGetUint64,
  setUint64: viewSetUint64,

  getInt64(view: StructView, byteOffset: number, defaultValue = 0n): bigint {
    return BigInt.asIntN(64, viewGetUint64(view, byteOffset, BigInt.asUintN(64, defaultValue)));
  },

  setInt64(view: StructView, byteOffset: number, value: bigint, defaultValue = 0n): void {
    viewSetUint64(view, byteOffset, BigInt.asUintN(64, value), BigInt.asUintN(64, defaultValue));
  },

  getFloat32(view: StructView, byteOffset: number, defaultValue = 0): number {
    return bitsToFloat32(viewGetUint32(view, byteOffset, float32ToBits(defaultValue)));
  },

  setFloat32(view: StructView, byteOffset: number, value: number, defaultValue = 0): void {
    viewSetUint32(view, byteOffset, float32ToBits(value), float32ToBits(defaultValue));
  },

  getFloat64(view: StructView, byteOffset: number, defaultValue = 0): number {
    return bitsToFloat64(viewGetUint64(view, byteOffset, float64ToBits(defaultValue)));
  },

  setFloat64(view: StructView, byteOffset: number, value: number, defaultValue = 0): void {
    viewSetUint64(view, byteOffset, float64ToBits(value), float64ToBits(defaultValue));
  },

  getPointer: viewGetPointer,

  hasPointer(view: StructView, ptrIndex: number): boolean {
    if (ptrIndex < 0 || ptrIndex >= view.pointerCount) return false;
    return !viewGetPointer(view, ptrIndex).isNull();
  },

  getText(view: StructView, ptrIndex: number, defaultValue = ""): string {
    return viewGetPointer(view, ptrIndex).getText(defaultValue);
  },

  setText(view: StructView, ptrIndex: number, value: string): void {
    viewGetPointer(view, ptrIndex).setText(value);
  },

  getData(view: StructView, ptrIndex: number, defaultValue?: Uint8Array): Uint8Array {
    return viewGetPointer(view, ptrIndex).getData(defaultValue);
  },

  setData(view: StructView, ptrIndex: number, value: Uint8Array): void {
    viewGetPointer(view, ptrIndex).setData(value);
  },

  initData(view: StructView, ptrIndex: number, byteLength: number): Uint8Array {
    return viewGetPointer(view, ptrIndex).initData(byteLength);
  },

  getStructAs<T extends StructView>(view: StructView, ptrIndex: number, ctor: StructCtor<T>, defaultFrame?: Uint8Array): T {
    const ptr = viewGetPointer(view, ptrIndex);
    if (ptr.isNull() && defaultFrame !== undefined) {
      return Message.fromBytes(defaultFrame).getRoot(ctor);
    }
    return ptr.getAs(ctor);
  },

  initStructAs<T extends StructView>(view: StructView, ptrIndex: number, ctor: StructCtor<T>): T {
    return viewGetPointer(view, ptrIndex).initAs(ctor);
  },

  setStruct(view: StructView, ptrIndex: number, source: StructView): void {
    viewGetPointer(view, ptrIndex).setStruct(source);
  },

  adoptStruct<T extends StructView>(view: StructView, ptrIndex: number, orphan: Orphan<T>): void {
    viewGetPointer(view, ptrIndex).adoptStruct(orphan);
  },

  disownStructAs<T extends StructView>(view: StructView, ptrIndex: number, ctor: StructCtor<T>): Orphan<T> {
    return viewGetPointer(view, ptrIndex).disownStructAs(ctor);
  },

  getGroup<T extends StructView>(view: StructView, ctor: StructCtor<T>): T {
    return new ctor(
      view.message,
      view.segmentId,
      view.byteOffset,
      view.dataByteLength,
      view.pointerCount,
      view.depth,
      view._singleBitIndex,
    );
  },

  getCapabilityIndex(view: StructView, ptrIndex: number): number | undefined {
    return viewGetPointer(view, ptrIndex).getCapabilityIndex();
  },

  setCapabilityIndex(view: StructView, ptrIndex: number, capIndex: number): void {
    viewGetPointer(view, ptrIndex).setCapabilityIndex(capIndex);
  },

  getDefaultPointer(view: StructView, ptrIndex: number, defaultFrame?: Uint8Array): Pointer {
    const ptr = viewGetPointer(view, ptrIndex);
    if (ptr.isNull() && defaultFrame !== undefined) {
      return Message.fromBytes(defaultFrame).rootPointer();
    }
    return ptr;
  },
} as const;
