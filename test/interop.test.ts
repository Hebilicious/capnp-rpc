import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

import {
  decodeCapnpMessage,
  encodeCapnpFrame,
  packCapnpFrame,
  PackedStreamFrameDecoder,
  StreamFrameDecoder,
  unpackCapnpFrame,
} from "../src/framing.ts";

const schemaPath = path.resolve(import.meta.dirname, "../testdata/interop.capnp");

const sampleText = [
  "(",
  "  boolFalse = false,",
  "  boolTrue = true,",
  "  boolDefaultTrue = false,",
  "  int8Val = -42,",
  "  uint8Val = 200,",
  "  int16Val = -12000,",
  "  uint16Val = 60000,",
  "  int32Val = -1000000,",
  "  uint32Val = 4000000000,",
  "  int64Val = -9876543210123,",
  "  uint64Val = 12345678901234567890,",
  "  float32Val = 1.25,",
  "  float64Val = -99.5,",
  '  choice = (note = "interop-note"),',
  '  textVal = "hello from capnp C++",',
  '  dataVal = 0x"deadbeef01020304",',
  '  nested = (id = 77, label = "child-a", active = false, payload = 0x"cafebabe"),',
  "  voidList = [void, void, void],",
  "  boolList = [true, false, true, true, false, false, true, false, true],",
  "  uint8List = [1, 2, 3, 255],",
  "  uint16List = [10, 2000, 65535],",
  "  uint32List = [100, 200000, 3000000000],",
  "  uint64List = [1, 1000000000000],",
  '  textList = ["alpha", "beta", "gamma"],',
  '  childList = [(id = 1, label = "one"), (id = 2, label = "two", active = false)],',
  '  largeData = 0x"' + "ab".repeat(512) + '"',
  ")",
].join("\n");

test("framing matches reference C++ capnp encode/decode (unpacked and --packed) byte for byte", () => {
  const unpackedBuf = execFileSync("capnp", ["encode", schemaPath, "InteropMessage"], {
    input: sampleText,
  });
  const packedBuf = execFileSync("capnp", ["encode", "--packed", schemaPath, "InteropMessage"], {
    input: sampleText,
  });

  const cppUnpacked = new Uint8Array(unpackedBuf.buffer, unpackedBuf.byteOffset, unpackedBuf.byteLength);
  const cppPacked = new Uint8Array(packedBuf.buffer, packedBuf.byteOffset, packedBuf.byteLength);

  // 1. Unpack C++ --packed output and confirm byte-for-byte equality with C++ unpacked output.
  assert.deepEqual(unpackCapnpFrame(cppPacked), cppUnpacked);

  // 2. Pack C++ unpacked output with capnp-rpc and confirm C++ capnp decode --packed decodes identically.
  const tsPacked = packCapnpFrame(cppUnpacked);
  assert.deepEqual(unpackCapnpFrame(tsPacked), cppUnpacked);

  const decodedTextFromCpp = execFileSync("capnp", ["decode", schemaPath, "InteropMessage"], {
    input: unpackedBuf,
    encoding: "utf-8",
  });
  const decodedTextFromTsPacked = execFileSync("capnp", ["decode", "--packed", schemaPath, "InteropMessage"], {
    input: Buffer.from(tsPacked),
    encoding: "utf-8",
  });
  assert.equal(decodedTextFromTsPacked, decodedTextFromCpp);

  // 3. Round-trip through capnp-es Message + StreamFrameDecoder + PackedStreamFrameDecoder.
  const msg = decodeCapnpMessage(cppUnpacked);
  const reencoded = encodeCapnpFrame(msg);
  const decodedAfterMsg = execFileSync("capnp", ["decode", schemaPath, "InteropMessage"], {
    input: Buffer.from(reencoded),
    encoding: "utf-8",
  });
  assert.equal(decodedAfterMsg, decodedTextFromCpp);

  const streamDec = new StreamFrameDecoder();
  const unpackedFrames = streamDec.push(cppUnpacked);
  assert.equal(unpackedFrames.length, 1);
  assert.deepEqual(unpackedFrames[0], cppUnpacked);

  const packedDec = new PackedStreamFrameDecoder();
  const packedFrames: Uint8Array[] = [];
  for (let i = 0; i < cppPacked.byteLength; i += 7) {
    packedFrames.push(...packedDec.push(cppPacked.subarray(i, Math.min(cppPacked.byteLength, i + 7))));
  }
  assert.equal(packedFrames.length, 1);
  assert.deepEqual(packedFrames[0], cppUnpacked);
});
