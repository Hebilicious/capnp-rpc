import assert from "node:assert/strict";
import { test } from "node:test";
import { Message, ObjectSize, utils } from "capnp-es";
import { Message as RpcMessage } from "capnp-es/capnp/rpc";

import {
  CapnpFramingError,
  decodeCapnpMessage,
  encodeCapnpFrame,
  inspectCapnpFrameLength,
  memoryCapnpTransportPair,
  packCapnpFrame,
  PackedStreamFrameDecoder,
  StreamFrameDecoder,
  unpackCapnpFrame,
  webSocketCapnpTransport,
} from "../src/framing.ts";
import type { BinaryWebSocketLike } from "../src/framing.ts";
import { initStructAtPtr } from "../src/rpc.ts";

test("StreamFrameDecoder rejects frames exceeding maxMessageBytes before allocating full payload", () => {
  const decoder = new StreamFrameDecoder(64);
  const header = new Uint8Array(8);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0, true);
  view.setUint32(4, 100, true);
  assert.throws(() => decoder.push(header), /exceeds 64 bytes/u);
});

test("StreamFrameDecoder rejects excessive segment count and decodes split multi-segment frames", () => {
  const tooMany = new Uint8Array(8);
  new DataView(tooMany.buffer).setUint32(0, 512, true);
  assert.throws(() => inspectCapnpFrameLength(tooMany, 8192), (err: unknown) => (
    err instanceof CapnpFramingError && err.code === "malformed-frame"
  ));

  const msg = new Message();
  const root = initStructAtPtr(msg.initRoot(RpcMessage), new ObjectSize(8, 1));
  utils.setText(0, "stream-chunked-frame", root);
  const frame = encodeCapnpFrame(msg);

  const decoder = new StreamFrameDecoder();
  const decoded: Uint8Array[] = [];
  for (let i = 0; i < frame.byteLength; i += 3) {
    decoded.push(...decoder.push(frame.subarray(i, Math.min(frame.byteLength, i + 3))));
  }
  assert.equal(decoded.length, 1);
  assert.deepEqual(decoded[0], frame);
});

test("PackedStreamFrameDecoder round-trips byte-by-byte chunks and rejects oversized packed frames before allocation", () => {
  const msg = new Message();
  const root = initStructAtPtr(msg.initRoot(RpcMessage), new ObjectSize(64, 1));
  utils.setText(0, "packed-stream-roundtrip-payload", root);
  const unpacked = encodeCapnpFrame(msg);
  const packed = packCapnpFrame(unpacked);
  assert.ok(packed.byteLength < unpacked.byteLength, "packed frame should shrink zero-heavy message");
  assert.deepEqual(unpackCapnpFrame(packed), unpacked);

  const decoder = new PackedStreamFrameDecoder();
  const combined = new Uint8Array(packed.byteLength * 2);
  combined.set(packed, 0);
  combined.set(packed, packed.byteLength);
  const decoded: Uint8Array[] = [];
  for (let i = 0; i < combined.byteLength; i++) {
    decoded.push(...decoder.push(combined.subarray(i, i + 1)));
  }
  assert.equal(decoded.length, 2);
  assert.deepEqual(decoded[0], unpacked);
  assert.deepEqual(decoded[1], unpacked);

  const bomb = new Uint8Array([0x10, 100, 0x00, 200]);
  const bounded = new PackedStreamFrameDecoder(64);
  assert.throws(() => bounded.push(bomb), /exceeds 64 bytes/u);
});

test("decodeCapnpMessage rejects trailing bytes and oversized frames", () => {
  const msg = new Message();
  const frame = encodeCapnpFrame(msg);
  const trailing = new Uint8Array(frame.byteLength + 8);
  trailing.set(frame, 0);
  assert.throws(() => decodeCapnpMessage(trailing), (err: unknown) => (
    err instanceof CapnpFramingError && err.code === "malformed-frame"
  ));
  assert.throws(() => decodeCapnpMessage(frame, { maxMessageBytes: 4 }), (err: unknown) => (
    err instanceof CapnpFramingError && err.code === "message-too-big"
  ));
});

test("webSocketCapnpTransport enforces binary frames, size limits, and packed framing", () => {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const sent: Uint8Array[] = [];
  let closedWith: { readonly code?: number | undefined; readonly reason?: string | undefined } | undefined;

  const mockSocket: BinaryWebSocketLike = {
    send: (data) => { sent.push(data); },
    close: (code, reason) => { closedWith = { code, reason }; },
    addEventListener: (type, listener) => {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
    binaryType: "blob",
  };

  const emit = (type: string, event: unknown) => {
    for (const fn of listeners.get(type) ?? []) fn(event);
  };

  const transport = webSocketCapnpTransport(mockSocket, { maxMessageBytes: 1024 }, undefined, true);
  assert.equal(mockSocket.binaryType, "arraybuffer");

  const received: Uint8Array[] = [];
  transport.onFrame((f) => { received.push(f); });

  const msg = new Message();
  const frame = encodeCapnpFrame(msg);
  transport.send(frame);
  assert.equal(sent.length, 1);
  const wire = sent[0];
  assert.ok(wire !== undefined);
  assert.deepEqual(unpackCapnpFrame(wire), frame);

  emit("message", { data: wire.buffer.slice(wire.byteOffset, wire.byteOffset + wire.byteLength) });
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], frame);

  let closeErr: Error | undefined;
  transport.onClose((err) => { closeErr = err; });
  emit("message", { data: "illegal-text-frame" });
  assert.equal(closedWith?.code, 1003);
  assert.ok(closeErr instanceof CapnpFramingError);
});

test("memoryCapnpTransportPair closes both sides on oversized frames", async () => {
  const [a, b] = memoryCapnpTransportPair({ maxMessageBytes: 16 });
  let errA: Error | undefined;
  let errB: Error | undefined;
  const closed = new Promise<void>((resolve) => {
    let count = 0;
    const done = () => {
      count += 1;
      if (count === 2) resolve();
    };
    a.onClose((err) => { errA = err; done(); });
    b.onClose((err) => { errB = err; done(); });
  });
  a.send(new Uint8Array(32));
  await closed;
  assert.ok(errA instanceof CapnpFramingError && errA.code === "message-too-big");
  assert.ok(errB instanceof CapnpFramingError && errB.code === "message-too-big");
});

test("unpackCapnpFrame rejects trailing packed frames immediately without expanding the whole bomb", () => {
  const unit = new Uint8Array([0x10, 0xff, 0x00, 0xfe]);
  const bomb = new Uint8Array(unit.byteLength * 256);
  for (let i = 0; i < 256; i++) bomb.set(unit, i * unit.byteLength);
  assert.throws(() => unpackCapnpFrame(bomb, 2048), (err: unknown) => (
    err instanceof CapnpFramingError && err.code === "malformed-frame"
  ));
});

test("webSocketCapnpTransport falls back cleanly when browser WebSocket rejects reserved close codes", () => {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const closedCodes: (number | undefined)[] = [];
  const strictSocket: BinaryWebSocketLike = {
    send: () => {},
    close: (code) => {
      if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) {
        throw new DOMException("invalid code", "InvalidAccessError");
      }
      closedCodes.push(code);
    },
    addEventListener: (type, listener) => {
      const list = listeners.get(type) ?? [];
      list.push(listener);
      listeners.set(type, list);
    },
  };
  let closeErr: Error | undefined;
  const transport = webSocketCapnpTransport(strictSocket);
  transport.onClose((err) => { closeErr = err; });
  for (const fn of listeners.get("message") ?? []) fn({ data: "text-not-allowed" });
  assert.deepEqual(closedCodes, [1000]);
  assert.ok(closeErr instanceof CapnpFramingError);
});
