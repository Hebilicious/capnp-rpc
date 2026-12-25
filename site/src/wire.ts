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
  readonly photoText: string;
  readonly frames: readonly WireFrameRecord[];
  readonly totalUnpackedBytes: number;
  readonly totalPackedBytes: number;
}

export interface CorruptFrameOutcome {
  readonly ok: boolean;
  readonly stage: "framing" | "rpc" | "accepted";
  readonly summary: string;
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
  readonly getRoundTrips: () => number;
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

  return { client, server, frames, getRoundTrips: () => roundTrips };
}

export async function runPipelined(): Promise<PipelineRunResult> {
  const pair = createRecordedTransportPair();
  const server = new RpcConnection(pair.server, { bootstrap: createGalleryBootstrap() });
  const client = new RpcConnection(pair.client);

  try {
    const gallery = client.bootstrap();
    const albumCall = gallery.call(IFACE_GALLERY, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, "tokyo-2026");
    });
    const album = albumCall.pipeline(0);
    const photoCall = album.call(IFACE_ALBUM, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, "sunset.avif");
    });

    const photoRes = await photoCall.promise;
    const photoText = readRootStruct(photoRes.content).getText(0);
    const albumRes = await albumCall.promise;
    photoRes.release();
    album.release();
    albumRes.release();
    gallery.release();

    const activeFrames = pair.frames.filter((f) => !f.kind.startsWith("Finish") && !f.kind.startsWith("Release"));
    const totalUnpackedBytes = activeFrames.reduce((sum, f) => sum + f.unpackedBytes, 0);
    const totalPackedBytes = activeFrames.reduce((sum, f) => sum + f.packedBytes, 0);
    const rtts = new Set(activeFrames.filter((f) => f.direction === "c->s").map((f) => f.roundTrip)).size;

    return {
      mode: "pipelined",
      roundTrips: rtts,
      photoText,
      frames: activeFrames,
      totalUnpackedBytes,
      totalPackedBytes,
    };
  } finally {
    client.close();
    server.close();
  }
}

export async function runTrueSequential(): Promise<PipelineRunResult> {
  const pair = createRecordedTransportPair();
  const server = new RpcConnection(pair.server, { bootstrap: createGalleryBootstrap() });
  const client = new RpcConnection(pair.client);

  try {
    const gallery = client.bootstrap();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const albumCall = gallery.call(IFACE_GALLERY, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, "tokyo-2026");
    });
    const albumRes = await albumCall.promise;
    const album = albumRes.getCap(0);
    if (album === null) throw new Error("Missing album capability.");
    const photoCall = album.call(IFACE_ALBUM, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, "sunset.avif");
    });
    const photoRes = await photoCall.promise;
    const photoText = readRootStruct(photoRes.content).getText(0);
    photoRes.release();
    album.release();
    albumRes.release();
    gallery.release();

    const activeFrames = pair.frames.filter((f) => !f.kind.startsWith("Finish") && !f.kind.startsWith("Release"));
    const totalUnpackedBytes = activeFrames.reduce((sum, f) => sum + f.unpackedBytes, 0);
    const totalPackedBytes = activeFrames.reduce((sum, f) => sum + f.packedBytes, 0);
    const rtts = new Set(activeFrames.filter((f) => f.direction === "c->s").map((f) => f.roundTrip)).size;

    return {
      mode: "sequential",
      roundTrips: rtts,
      photoText,
      frames: activeFrames,
      totalUnpackedBytes,
      totalPackedBytes,
    };
  } finally {
    client.close();
    server.close();
  }
}

export async function captureOpenAlbumFrame(): Promise<Uint8Array> {
  const res = await runPipelined();
  const callFrame = res.frames.find((f) => f.direction === "c->s" && f.kind.startsWith("Call(q=2"));
  if (callFrame === undefined) throw new Error("Failed to capture Call frame.");
  return callFrame.raw;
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
        summary: `Decoded Call(q=${c.questionId}, iface=${iface}, method=${c.methodId}, arg=${JSON.stringify(text)})`,
      };
    }
    return { ok: true, stage: "rpc", summary: `Decoded valid RPC message ${body.kind} (dispatched safely)` };
  } catch (error) {
    return {
      ok: false,
      stage: "rpc",
      summary: error instanceof Error ? error.message : String(error),
    };
  }
}
