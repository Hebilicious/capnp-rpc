import {
  CapnpFramingError,
  ObjectSize,
  RpcConnection,
  RpcExceptionError,
  decodeCapnpMessage,
  initStructAtPtr,
  packCapnpFrame,
  readRootStruct,
  unpackCapnpFrame,
  writeInterfaceField,
} from "capnp-typescript";
import type { CapnpConnectionTransport, RpcCapability } from "capnp-typescript";
import { readRpcMessage } from "capnp-typescript/rpc-schema";

const IFACE_GALLERY = 0x90a1b2c3d4e50001n;
const IFACE_ALBUM = 0x90a1b2c3d4e50002n;

export interface PipelineRunOptions {
  readonly album?: string;
  readonly photo?: string;
}

export interface WireFrameRecord {
  readonly direction: "c->s" | "s->c";
  readonly kind: string;
  readonly unpackedBytes: number;
  readonly packedBytes: number;
  readonly roundTrip: number;
  readonly raw: Uint8Array;
}

export interface PipelineRunResult {
  readonly mode: "sequential" | "pipelined";
  readonly roundTrips: number;
  readonly photoText: string | null;
  readonly errorText: string | null;
  readonly frames: readonly WireFrameRecord[];
  readonly totalUnpackedBytes: number;
  readonly totalPackedBytes: number;
}

export interface CorruptFrameOutcome {
  readonly ok: boolean;
  readonly stage: "framing" | "rpc" | "accepted";
  readonly summary: string;
}

export type WireByteRegion = "segment-table" | "root-pointer" | "rpc-body" | "text-payload" | "packed-tag" | "packed-data";

export interface WireByteAnnotation {
  readonly index: number;
  readonly hex: string;
  readonly region: WireByteRegion;
  readonly label: string;
}

function describeRpcFrame(frame: Uint8Array): string {
  try {
    const body = readRpcMessage(decodeCapnpMessage(frame).getRootStruct());
    switch (body.kind) {
      case "bootstrap":
        return `Bootstrap(q=${body.bootstrap.questionId})`;
      case "call":
        return `Call(q=${body.call.questionId}, m=${body.call.methodId})`;
      case "return":
        return `Return(a=${body.ret.answerId})`;
      case "finish":
        return `Finish(q=${body.finish.questionId})`;
      case "release":
        return `Release(id=${body.release.id})`;
      case "abort":
        return `Abort(${body.exception.reason})`;
      default:
        return `Message(${body.kind})`;
    }
  } catch {
    return "MalformedFrame";
  }
}

function createGalleryBootstrap(): RpcCapability {
  const albumCap: RpcCapability = {
    call: (ifaceId, methodId, params) => {
      if (ifaceId !== IFACE_ALBUM || methodId !== 0) {
        throw new RpcExceptionError("Unknown album method.");
      }
      const name = readRootStruct(params).getText(0);
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          out.setText(0, `photo:${name}:4096x2160.avif`);
        },
      };
    },
  };

  return {
    call: (ifaceId, methodId, params) => {
      if (ifaceId !== IFACE_GALLERY || methodId !== 0) {
        throw new RpcExceptionError("Unknown gallery method.");
      }
      const albumName = readRootStruct(params).getText(0);
      if (albumName === "forbidden") {
        throw new RpcExceptionError("Album access denied.");
      }
      return {
        build: (root, exportCap) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          writeInterfaceField(out, 0, exportCap(albumCap));
        },
      };
    },
  };
}

function createRecordedTransportPair(): {
  readonly client: CapnpConnectionTransport;
  readonly server: CapnpConnectionTransport;
  readonly frames: WireFrameRecord[];
} {
  let onFrameClient: ((frame: Uint8Array) => void) | undefined;
  let onFrameServer: ((frame: Uint8Array) => void) | undefined;
  let onCloseClient: ((error?: Error) => void) | undefined;
  let onCloseServer: ((error?: Error) => void) | undefined;
  let closed = false;
  let lastDir: "c->s" | "s->c" | undefined;
  let roundTrips = 0;
  const frames: WireFrameRecord[] = [];

  const send = (direction: "c->s" | "s->c", frame: Uint8Array) => {
    if (closed) return;
    if (direction === "c->s" && lastDir !== "c->s") {
      roundTrips += 1;
    }
    lastDir = direction;
    const copy = new Uint8Array(frame.byteLength);
    copy.set(frame);
    const packed = packCapnpFrame(copy);
    frames.push({
      direction,
      kind: describeRpcFrame(copy),
      unpackedBytes: copy.byteLength,
      packedBytes: packed.byteLength,
      roundTrip: roundTrips,
      raw: copy,
    });
    queueMicrotask(() => {
      if (closed) return;
      if (direction === "c->s") onFrameServer?.(copy);
      else onFrameClient?.(copy);
    });
  };

  const closeAll = () => {
    if (closed) return;
    closed = true;
    queueMicrotask(() => {
      onCloseClient?.();
      onCloseServer?.();
    });
  };

  const client: CapnpConnectionTransport = {
    send: (frame) => send("c->s", frame),
    onFrame: (h) => { onFrameClient = h; },
    onClose: (h) => { onCloseClient = h; },
    close: closeAll,
  };

  const server: CapnpConnectionTransport = {
    send: (frame) => send("s->c", frame),
    onFrame: (h) => { onFrameServer = h; },
    onClose: (h) => { onCloseServer = h; },
    close: closeAll,
  };

  return { client, server, frames };
}

function summarizeFrames(
  mode: "sequential" | "pipelined",
  frames: readonly WireFrameRecord[],
  photoText: string | null,
  errorText: string | null,
): PipelineRunResult {
  const activeFrames = frames.filter((f) => !f.kind.startsWith("Finish") && !f.kind.startsWith("Release"));
  const totalUnpackedBytes = activeFrames.reduce((sum, f) => sum + f.unpackedBytes, 0);
  const totalPackedBytes = activeFrames.reduce((sum, f) => sum + f.packedBytes, 0);
  const rtts = new Set(activeFrames.filter((f) => f.direction === "c->s").map((f) => f.roundTrip)).size;

  return {
    mode,
    roundTrips: rtts,
    photoText,
    errorText,
    frames: activeFrames,
    totalUnpackedBytes,
    totalPackedBytes,
  };
}

export async function runPipelined(options: PipelineRunOptions = {}): Promise<PipelineRunResult> {
  const albumName = options.album ?? "tokyo-2026";
  const photoName = options.photo ?? "sunset.avif";
  const pair = createRecordedTransportPair();
  const server = new RpcConnection(pair.server, { bootstrap: createGalleryBootstrap() });
  const client = new RpcConnection(pair.client);

  try {
    const gallery = client.bootstrap();
    const albumCall = gallery.call(IFACE_GALLERY, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, albumName);
    });
    const album = albumCall.pipeline(0);
    const photoCall = album.call(IFACE_ALBUM, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, photoName);
    });

    let photoText: string | null = null;
    let errorText: string | null = null;

    try {
      const photoRes = await photoCall.promise;
      photoText = readRootStruct(photoRes.content).getText(0);
      photoRes.release();
    } catch (error) {
      errorText = error instanceof Error ? error.message : String(error);
    }

    try {
      const albumRes = await albumCall.promise;
      albumRes.release();
    } catch (error) {
      if (errorText === null) {
        errorText = error instanceof Error ? error.message : String(error);
      }
    }

    album.release();
    gallery.release();

    return summarizeFrames("pipelined", pair.frames, photoText, errorText);
  } finally {
    client.close();
    server.close();
  }
}

export async function runTrueSequential(options: PipelineRunOptions = {}): Promise<PipelineRunResult> {
  const albumName = options.album ?? "tokyo-2026";
  const photoName = options.photo ?? "sunset.avif";
  const pair = createRecordedTransportPair();
  const server = new RpcConnection(pair.server, { bootstrap: createGalleryBootstrap() });
  const client = new RpcConnection(pair.client);

  try {
    const gallery = client.bootstrap();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    let photoText: string | null = null;
    let errorText: string | null = null;

    const albumCall = gallery.call(IFACE_GALLERY, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, albumName);
    });

    try {
      const albumRes = await albumCall.promise;
      const album = albumRes.getCap(0);
      if (album === null) throw new Error("Missing album capability.");
      const photoCall = album.call(IFACE_ALBUM, 0, (root) => {
        const s = initStructAtPtr(root, new ObjectSize(0, 1));
        s.setText(0, photoName);
      });
      const photoRes = await photoCall.promise;
      photoText = readRootStruct(photoRes.content).getText(0);
      photoRes.release();
      album.release();
      albumRes.release();
    } catch (error) {
      errorText = error instanceof Error ? error.message : String(error);
    }

    gallery.release();

    return summarizeFrames("sequential", pair.frames, photoText, errorText);
  } finally {
    client.close();
    server.close();
  }
}

export async function captureOpenAlbumFrame(album = "tokyo-2026"): Promise<Uint8Array> {
  const res = await runPipelined({ album });
  const callFrame = res.frames.find((f) => f.direction === "c->s" && f.kind.startsWith("Call(q=2"));
  if (callFrame === undefined) throw new Error("Failed to capture Call frame.");
  return callFrame.raw;
}

function findAsciiRange(bytes: Uint8Array, needle: string): readonly [number, number] | undefined {
  const encoded = new TextEncoder().encode(needle);
  if (encoded.byteLength === 0 || encoded.byteLength > bytes.byteLength) return undefined;
  for (let i = 0; i <= bytes.byteLength - encoded.byteLength; i++) {
    let matched = true;
    for (let j = 0; j < encoded.byteLength; j++) {
      if (bytes[i + j] !== encoded[j]) {
        matched = false;
        break;
      }
    }
    if (matched) {
      const end = i + encoded.byteLength + (bytes[i + encoded.byteLength] === 0 ? 1 : 0);
      return [i, end];
    }
  }
  return undefined;
}

export function annotateCapnpFrame(bytes: Uint8Array, packed: boolean, textHint = "tokyo-2026"): readonly WireByteAnnotation[] {
  if (packed) {
    const out: WireByteAnnotation[] = [];
    let i = 0;
    while (i < bytes.byteLength) {
      const tag = bytes[i] ?? 0;
      out.push({
        index: i,
        hex: tag.toString(16).padStart(2, "0"),
        region: "packed-tag",
        label: tag === 0x00 ? "Zero-word run tag" : tag === 0xff ? "Literal-word run tag" : "Packed word bitmask tag",
      });
      i += 1;
      if (tag === 0x00) {
        if (i < bytes.byteLength) {
          const count = bytes[i] ?? 0;
          out.push({
            index: i,
            hex: count.toString(16).padStart(2, "0"),
            region: "packed-data",
            label: `Zero-word run count (+${count} words)`,
          });
          i += 1;
        }
      } else if (tag === 0xff) {
        for (let k = 0; k < 8 && i < bytes.byteLength; k++) {
          const b = bytes[i] ?? 0;
          out.push({ index: i, hex: b.toString(16).padStart(2, "0"), region: "packed-data", label: "Literal word byte" });
          i += 1;
        }
        if (i < bytes.byteLength) {
          const runCount = bytes[i] ?? 0;
          out.push({ index: i, hex: runCount.toString(16).padStart(2, "0"), region: "packed-tag", label: `Literal run length (${runCount} words)` });
          i += 1;
          for (let k = 0; k < runCount * 8 && i < bytes.byteLength; k++) {
            const b = bytes[i] ?? 0;
            out.push({ index: i, hex: b.toString(16).padStart(2, "0"), region: "packed-data", label: "Literal run payload" });
            i += 1;
          }
        }
      } else {
        let ones = 0;
        for (let bit = 0; bit < 8; bit++) {
          if ((tag & (1 << bit)) !== 0) ones += 1;
        }
        for (let k = 0; k < ones && i < bytes.byteLength; k++) {
          const b = bytes[i] ?? 0;
          out.push({ index: i, hex: b.toString(16).padStart(2, "0"), region: "packed-data", label: "Non-zero packed payload byte" });
          i += 1;
        }
      }
    }
    return out;
  }

  const textRange = findAsciiRange(bytes, textHint);
  return Array.from(bytes, (b, index) => {
    const hex = b.toString(16).padStart(2, "0");
    if (index < 8) {
      return {
        index,
        hex,
        region: "segment-table",
        label: index < 4 ? "Segment count - 1 (uint32 LE)" : "Segment 0 word count (uint32 LE)",
      };
    }
    if (index < 16) {
      return {
        index,
        hex,
        region: "root-pointer",
        label: "Root RPC Message struct pointer",
      };
    }
    if (textRange !== undefined && index >= textRange[0] && index < textRange[1]) {
      const ch = b === 0 ? "\\0" : String.fromCharCode(b);
      return {
        index,
        hex,
        region: "text-payload",
        label: `Inline UTF-8 argument byte ('${ch}')`,
      };
    }
    return {
      index,
      hex,
      region: "rpc-body",
      label: "RPC Call struct & params words",
    };
  });
}

export function probeCorruptedFrame(bytes: Uint8Array, packed: boolean): CorruptFrameOutcome {
  let unpacked: Uint8Array;
  try {
    unpacked = packed ? unpackCapnpFrame(bytes, 65_536) : bytes;
  } catch (error) {
    const msg = error instanceof CapnpFramingError ? `${error.code}: ${error.message}` : String(error);
    return { ok: false, stage: "framing", summary: msg };
  }

  let body: ReturnType<typeof readRpcMessage>;
  try {
    const decoded = decodeCapnpMessage(unpacked, { maxMessageBytes: 65_536, traversalLimitWords: 4096, nestingLimit: 32 });
    body = readRpcMessage(decoded.getRootStruct());
  } catch (error) {
    const text = error instanceof CapnpFramingError ? `${error.code}: ${error.message}` : error instanceof Error ? error.message : String(error);
    return { ok: false, stage: "framing", summary: text };
  }

  try {
    if (body.kind === "call") {
      const c = body.call;
      const iface = `0x${c.interfaceId.toString(16)}`;
      const content = c.params.content;
      const text = content.isNull() ? "(null)" : readRootStruct(content).getText(0);
      return {
        ok: true,
        stage: "accepted",
        summary: `Call(q=${c.questionId}, iface=${iface}, method=${c.methodId}, arg=${JSON.stringify(text)})`,
      };
    }
    return { ok: true, stage: "rpc", summary: `Decoded RPC ${body.kind} message safely` };
  } catch (error) {
    return {
      ok: false,
      stage: "rpc",
      summary: error instanceof Error ? error.message : String(error),
    };
  }
}
