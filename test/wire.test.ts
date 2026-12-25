import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

import {
  CapnpError,
  CapnpWireError,
  ElementSize,
  Message,
  ObjectSize,
  PointerType,
  Struct,
  canonicalizeFlat,
  canonicalizeFrame,
  canonicalizeMessage,
  copyPointer,
  encodeCapPointer,
  encodeCompositeTag,
  encodeFarPointer,
  encodeListPointer,
  encodeStructPointer,
  packFrame,
  unpackFrame,
} from "../src/wire.ts";

const wireFullSchema = path.resolve(import.meta.dirname, "../testdata/wire-full.capnp");

function capnpEncode(typeName: string, text: string, extraArgs: readonly string[] = []): Uint8Array {
  const buf = execFileSync("capnp", ["encode", ...extraArgs, wireFullSchema, typeName], {
    input: text,
  });
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function capnpDecode(typeName: string, bytes: Uint8Array, extraArgs: readonly string[] = []): string {
  return execFileSync("capnp", ["decode", ...extraArgs, wireFullSchema, typeName], {
    input: Buffer.from(bytes),
    encoding: "utf-8",
  });
}

function capnpConvert(fromTo: string, input: Uint8Array | string, typeName?: string): Uint8Array {
  const args = ["convert", fromTo];
  if (typeName !== undefined) {
    args.push(wireFullSchema, typeName);
  }
  const buf = execFileSync("capnp", args, {
    input: typeof input === "string" ? input : Buffer.from(input),
  });
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

class ChildStruct extends Struct {
  static override readonly _capnp = {
    displayName: "Child",
    id: 0x1n,
    size: ObjectSize.fromWords(2, 2),
  };

  get id(): bigint {
    return this.getUint64(0, 123456789n);
  }
  set id(v: bigint) {
    this.setUint64(0, v, 123456789n);
  }
  get label(): string {
    return this.getText(0, "default-child");
  }
  set label(v: string) {
    this.setText(0, v);
  }
  get active(): boolean {
    return this.getBool(64, true);
  }
  set active(v: boolean) {
    this.setBool(64, v, true);
  }
  get payload(): Uint8Array {
    return this.getData(1, new Uint8Array([0x01, 0x02]));
  }
  set payload(v: Uint8Array) {
    this.setData(1, v);
  }
}

class WireAllStruct extends Struct {
  static override readonly _capnp = {
    displayName: "WireAll",
    id: 0x2n,
    size: ObjectSize.fromWords(7, 25),
  };
}

class EvolveV1Struct extends Struct {
  static override readonly _capnp = {
    displayName: "EvolveV1",
    id: 0x3n,
    size: ObjectSize.fromWords(1, 1),
  };
}

class EvolveV2Struct extends Struct {
  static override readonly _capnp = {
    displayName: "EvolveV2",
    id: 0x4n,
    size: ObjectSize.fromWords(2, 2),
  };
}

function buildWireAll(msg: Message): void {
  const s = msg.initRoot(WireAllStruct);
  s.setBool(0, true, false);
  s.setBool(1, false, true);
  s.setInt8(1, -128, -42);
  s.setUint8(2, 255, 200);
  s.setInt16(4, 32000, -12345);
  s.setUint16(6, 1234, 54321);
  s.setInt32(8, -2000000000, -987654321);
  s.setUint32(12, 4000000000, 305419896);
  s.setInt64(16, -9000000000000000000n, -9223372036854775000n);
  s.setUint64(24, 18000000000000000000n, 18446744073709551000n);
  s.setFloat32(32, 6.25, -12.5);
  s.setFloat64(40, -1234.5, 3.141592653589793);
  s.setEnum(36, 3, 2); // amber (default blue=2)

  s.setText(0, "hello UTF-8: café 🚀");
  s.setData(1, new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0x00, 0xff]));

  const child = s.initStructAs(2, ChildStruct);
  child.id = 9876543210n;
  child.label = "nested-child";
  child.active = false;
  child.payload = new Uint8Array([0xaa, 0xbb, 0xcc]);

  s.initStruct(3, ObjectSize.fromWords(0, 0));

  // meta group
  s.setUint32(48, 777, 99);
  s.setText(4, "meta-note");

  // choice union -> nested group (dv=3, discOff=19 -> byte 38)
  s.setUint16(38, 3);
  s.setUint16(52, 4321);
  s.setBool(432, true);

  // All 8 list element sizes
  s.initList(6, ElementSize.VOID, 4);

  const bools = s.getPointer(7).initBitList(11);
  const boolVals = [true, false, true, true, false, false, true, false, true, true, false];
  for (let i = 0; i < boolVals.length; i++) bools.set(i, boolVals[i] ?? false);

  const i8s = s.getPointer(8).initInt8List(4);
  i8s.set(0, -128);
  i8s.set(1, -1);
  i8s.set(2, 0);
  i8s.set(3, 127);

  const u16s = s.getPointer(9).initUint16List(3);
  u16s.set(0, 0);
  u16s.set(1, 1024);
  u16s.set(2, 65535);

  const i32s = s.getPointer(10).initInt32List(3);
  i32s.set(0, -2147483648);
  i32s.set(1, 0);
  i32s.set(2, 2147483647);

  const f32s = s.getPointer(11).initFloat32List(3);
  f32s.set(0, -0.5);
  f32s.set(1, 0);
  f32s.set(2, 1024.25);

  const i64s = s.getPointer(12).initInt64List(2);
  i64s.set(0, -9223372036854775808n);
  i64s.set(1, 9223372036854775807n);

  const f64s = s.getPointer(13).initFloat64List(2);
  f64s.set(0, -1e-10);
  f64s.set(1, 1e100);

  const texts = s.getPointer(14).initTextList(3);
  texts.set(0, "alpha");
  texts.set(1, "");
  texts.set(2, "γ-delta");

  const datas = s.getPointer(15).initDataList(2);
  datas.set(0, new Uint8Array([1, 2, 3]));
  datas.set(1, new Uint8Array([]));

  const nested = s.getPointer(16).initPointerList(2);
  const inner0 = nested.get(0).initUint32List(2);
  inner0.set(0, 11);
  inner0.set(1, 22);
  const inner1 = nested.get(1).initUint32List(1);
  inner1.set(0, 33);

  const children = s.initStructList(17, 2, ChildStruct);
  const c0 = children.get(0);
  c0.id = 1n;
  c0.label = "first";
  c0.active = true;
  const c1 = children.get(1);
  c1.id = 2n;
  c1.label = "second";
  c1.active = false;
  c1.payload = new Uint8Array([0x99]);

  // EmptyStruct list -> VOID list in Cap'n Proto preferredListEncoding
  s.initList(18, ElementSize.VOID, 3);
  // BitStruct list -> composite list (Cap'n Proto 1.x disallows upgrading bit lists to struct lists)
  const bsList = s.initCompositeList(19, 3, ObjectSize.fromWords(1, 0));
  bsList.getStruct(0).setBool(0, true, true);
  bsList.getStruct(1).setBool(0, false, true);
  bsList.getStruct(2).setBool(0, true, true);
  // ByteStruct list -> BYTE list (value default 7)
  const byteStructs = s.initList(20, ElementSize.BYTE, 2);
  byteStructs.getStruct(0).setUint8(0, 7, 7);
  byteStructs.getStruct(1).setUint8(0, 99, 7);
  // TwoByteStruct list -> TWO_BYTES list (value default -5)
  const twoByteStructs = s.initList(21, ElementSize.TWO_BYTES, 2);
  twoByteStructs.getStruct(0).setInt16(0, -5, -5);
  twoByteStructs.getStruct(1).setInt16(0, 400, -5);
  // FourByteStruct list -> FOUR_BYTES list (value default 1.5)
  const fourByteStructs = s.initList(22, ElementSize.FOUR_BYTES, 2);
  fourByteStructs.getStruct(0).setFloat32(0, 1.5, 1.5);
  fourByteStructs.getStruct(1).setFloat32(0, -2.25, 1.5);
  // EightByteStruct list -> EIGHT_BYTES list (value default 99)
  const eightByteStructs = s.initList(23, ElementSize.EIGHT_BYTES, 2);
  eightByteStructs.getStruct(0).setUint64(0, 99n, 99n);
  eightByteStructs.getStruct(1).setUint64(0, 5000000000n, 99n);
  // PtrStruct list -> POINTER list
  const ptrStructs = s.initList(24, ElementSize.POINTER, 2);
  ptrStructs.getStruct(0).setText(0, "p0");
  ptrStructs.getStruct(1).setText(0, "p1");
}

function assertWireAll(msg: Message): void {
  const s = msg.getRoot(WireAllStruct);
  assert.equal(s.getBool(0, false), true);
  assert.equal(s.getBool(1, true), false);
  assert.equal(s.getInt8(1, -42), -128);
  assert.equal(s.getUint8(2, 200), 255);
  assert.equal(s.getInt16(4, -12345), 32000);
  assert.equal(s.getUint16(6, 54321), 1234);
  assert.equal(s.getInt32(8, -987654321), -2000000000);
  assert.equal(s.getUint32(12, 305419896), 4000000000);
  assert.equal(s.getInt64(16, -9223372036854775000n), -9000000000000000000n);
  assert.equal(s.getUint64(24, 18446744073709551000n), 18000000000000000000n);
  assert.equal(s.getFloat32(32, -12.5), 6.25);
  assert.equal(s.getFloat64(40, 3.141592653589793), -1234.5);
  assert.equal(s.getEnum(36, 2), 3);

  assert.equal(s.getText(0, "hello-default"), "hello UTF-8: café 🚀");
  assert.deepEqual(s.getData(1), new Uint8Array([0xca, 0xfe, 0xba, 0xbe, 0x00, 0xff]));

  const child = s.getStructAs(2, ChildStruct);
  assert.equal(child.id, 9876543210n);
  assert.equal(child.label, "nested-child");
  assert.equal(child.active, false);
  assert.deepEqual(child.payload, new Uint8Array([0xaa, 0xbb, 0xcc]));

  assert.equal(s.hasPointer(3), true);
  assert.equal(s.getUint32(48, 99), 777);
  assert.equal(s.getText(4), "meta-note");
  assert.equal(s.getUint16(38), 3);
  assert.equal(s.getUint16(52), 4321);
  assert.equal(s.getBool(432), true);

  assert.equal(s.getPointer(6).getVoidList().length, 4);
  assert.deepEqual(
    s.getPointer(7).getBitList().toArray(),
    [true, false, true, true, false, false, true, false, true, true, false],
  );
  assert.deepEqual(s.getPointer(8).getInt8List().toArray(), [-128, -1, 0, 127]);
  assert.deepEqual(s.getPointer(9).getUint16List().toArray(), [0, 1024, 65535]);
  assert.deepEqual(s.getPointer(10).getInt32List().toArray(), [-2147483648, 0, 2147483647]);
  assert.deepEqual(s.getPointer(11).getFloat32List().toArray(), [-0.5, 0, 1024.25]);
  assert.deepEqual(s.getPointer(12).getInt64List().toArray(), [-9223372036854775808n, 9223372036854775807n]);
  assert.deepEqual(s.getPointer(13).getFloat64List().toArray(), [-1e-10, 1e100]);
  assert.deepEqual(s.getPointer(14).getTextList().toArray(), ["alpha", "", "γ-delta"]);
  assert.deepEqual(s.getPointer(15).getDataList().toArray(), [new Uint8Array([1, 2, 3]), new Uint8Array([])]);

  const nested = s.getPointer(16).getPointerList();
  assert.equal(nested.length, 2);
  assert.deepEqual(nested.get(0).getUint32List().toArray(), [11, 22]);
  assert.deepEqual(nested.get(1).getUint32List().toArray(), [33]);

  const children = s.getStructList(17, ChildStruct);
  assert.equal(children.length, 2);
  assert.equal(children.get(0).id, 1n);
  assert.equal(children.get(0).label, "first");
  assert.equal(children.get(0).active, true);
  assert.deepEqual(children.get(0).payload, new Uint8Array([0x01, 0x02]));
  assert.equal(children.get(1).id, 2n);
  assert.equal(children.get(1).label, "second");
  assert.equal(children.get(1).active, false);
  assert.deepEqual(children.get(1).payload, new Uint8Array([0x99]));

  assert.equal(s.getList(18).length, 3);
  const bitList = s.getList(19);
  assert.equal(bitList.getStruct(0).getBool(0, true), true);
  assert.equal(bitList.getStruct(1).getBool(0, true), false);
  assert.equal(bitList.getStruct(2).getBool(0, true), true);

  const byteList = s.getList(20);
  assert.equal(byteList.getStruct(0).getUint8(0, 7), 7);
  assert.equal(byteList.getStruct(1).getUint8(0, 7), 99);

  const twoByteList = s.getList(21);
  assert.equal(twoByteList.getStruct(0).getInt16(0, -5), -5);
  assert.equal(twoByteList.getStruct(1).getInt16(0, -5), 400);

  const fourByteList = s.getList(22);
  assert.equal(fourByteList.getStruct(0).getFloat32(0, 1.5), 1.5);
  assert.equal(fourByteList.getStruct(1).getFloat32(0, 1.5), -2.25);

  const eightByteList = s.getList(23);
  assert.equal(eightByteList.getStruct(0).getUint64(0, 99n), 99n);
  assert.equal(eightByteList.getStruct(1).getUint64(0, 99n), 5000000000n);

  const ptrList = s.getList(24);
  assert.equal(ptrList.getStruct(0).getText(0), "p0");
  assert.equal(ptrList.getStruct(1).getText(0), "p1");
}

test("full primitive, XOR default, group, union, and 8-list-size parity with C++ capnp encode/decode", () => {
  const msg = new Message();
  buildWireAll(msg);
  const tsBytes = msg.toBytes();
  const tsPacked = msg.toPackedBytes();

  // Verify TS -> C++ capnp decode (unpacked and packed)
  const decodedText = capnpDecode("WireAll", tsBytes);
  const decodedPackedText = capnpDecode("WireAll", tsPacked, ["--packed"]);
  assert.equal(decodedPackedText, decodedText);

  // Re-encode with C++ capnp encode (single segment, packed, and forced multi-segment --segment-size=2)
  const cppBytes = capnpEncode("WireAll", decodedText);
  const cppPacked = capnpEncode("WireAll", decodedText, ["--packed"]);
  const cppMultiSeg = capnpEncode("WireAll", decodedText, ["--segment-size=4"]);

  assert.equal(Message.fromBytes(cppMultiSeg).segmentCount > 1, true);

  // Decode all three C++ outputs in our TS wire engine
  assertWireAll(Message.fromBytes(cppBytes));
  assertWireAll(Message.fromPackedBytes(cppPacked));
  assertWireAll(Message.fromBytes(cppMultiSeg));

  // Verify unpackFrame / packFrame round-trip against C++ packed
  assert.deepEqual(unpackFrame(cppPacked), cppBytes);
  assert.deepEqual(unpackFrame(packFrame(cppBytes)), cppBytes);

  // Verify default-only empty WireAll returns every XOR default accurately
  const cppDefaults = capnpEncode("WireAll", "()");
  const defRoot = Message.fromBytes(cppDefaults).getRoot(WireAllStruct);
  assert.equal(defRoot.getBool(0, false), false);
  assert.equal(defRoot.getBool(1, true), true);
  assert.equal(defRoot.getInt8(1, -42), -42);
  assert.equal(defRoot.getUint8(2, 200), 200);
  assert.equal(defRoot.getInt16(4, -12345), -12345);
  assert.equal(defRoot.getUint16(6, 54321), 54321);
  assert.equal(defRoot.getInt32(8, -987654321), -987654321);
  assert.equal(defRoot.getUint32(12, 305419896), 305419896);
  assert.equal(defRoot.getInt64(16, -9223372036854775000n), -9223372036854775000n);
  assert.equal(defRoot.getUint64(24, 18446744073709551000n), 18446744073709551000n);
  assert.equal(defRoot.getFloat32(32, -12.5), -12.5);
  assert.equal(defRoot.getFloat64(40, 3.141592653589793), 3.141592653589793);
  assert.equal(defRoot.getEnum(36, 2), 2);
  assert.equal(defRoot.getText(0, "hello-default"), "hello-default");
  assert.deepEqual(defRoot.getData(1, new Uint8Array([0xde, 0xad, 0xbe, 0xef])), new Uint8Array([0xde, 0xad, 0xbe, 0xef]));
  assert.equal(defRoot.getUint32(48, 99), 99);
});

test("multi-segment builder emits valid single and double far pointers accepted by C++ capnp decode", () => {
  // 1) Automatic multi-segment allocation with tight maxSegmentBytes forces far pointers
  const multiMsg = new Message(undefined, { maxSegmentBytes: 256 });
  buildWireAll(multiMsg);
  assert.ok(multiMsg.segmentCount > 2, `expected >2 segments, got ${multiMsg.segmentCount}`);
  const multiBytes = multiMsg.toBytes();
  assertWireAll(Message.fromBytes(multiBytes));
  const multiDecoded = capnpDecode("WireAll", multiBytes);
  const singleMsg = new Message();
  buildWireAll(singleMsg);
  assert.equal(multiDecoded, capnpDecode("WireAll", singleMsg.toBytes()));

  // 2) Explicit double-far pointers for struct, list, and composite list
  const dfMsg = new Message();
  const root = dfMsg.initRoot(WireAllStruct);
  const targetSeg = dfMsg.allocateSegment();
  const child = root.getPointer(2).initStructInSegment(targetSeg, ChildStruct._capnp.size, true);
  child.setUint64(0, 424242n, 123456789n);
  child.setText(0, "double-far-child");
  child.setBool(64, false, true);

  const listSeg = dfMsg.allocateSegment();
  const u16List = root.getPointer(9).initListInSegment(listSeg, ElementSize.TWO_BYTES, 3, true);
  u16List.setUint16(0, 100);
  u16List.setUint16(1, 200);
  u16List.setUint16(2, 300);

  const compSeg = dfMsg.allocateSegment();
  const compList = root.getPointer(17).initCompositeListInSegment(compSeg, 2, ChildStruct._capnp.size, true);
  compList.getStruct(0).setUint64(0, 11n, 123456789n);
  compList.getStruct(0).setText(0, "df-c0");
  compList.getStruct(1).setUint64(0, 22n, 123456789n);
  compList.getStruct(1).setText(0, "df-c1");

  assert.equal(root.getPointer(2).getPointerType(), PointerType.FAR);
  assert.equal(root.getPointer(9).getPointerType(), PointerType.FAR);
  assert.equal(root.getPointer(17).getPointerType(), PointerType.FAR);

  const dfBytes = dfMsg.toBytes();
  const dfCppDecoded = capnpDecode("WireAll", dfBytes);
  assert.match(dfCppDecoded, /double-far-child/);
  assert.match(dfCppDecoded, /df-c1/);

  const reread = Message.fromBytes(dfBytes).getRoot(WireAllStruct);
  assert.equal(reread.getStructAs(2, ChildStruct).id, 424242n);
  assert.equal(reread.getStructAs(2, ChildStruct).label, "double-far-child");
  assert.deepEqual(reread.getPointer(9).getUint16List().toArray(), [100, 200, 300]);
  assert.equal(reread.getStructList(17, ChildStruct).get(1).label, "df-c1");
});

test("canonicalizeMessage / canonicalizeFrame / canonicalizeFlat match C++ capnp convert binary:canonical byte-for-byte", () => {
  // Complex multi-segment WireAll
  const multiMsg = new Message(undefined, { maxSegmentBytes: 256 });
  buildWireAll(multiMsg);
  const multiBytes = multiMsg.toBytes();

  const cppCanonFlat = capnpConvert("binary:canonical", multiBytes);
  const tsCanonFlat = canonicalizeFlat(multiBytes);
  assert.deepEqual(tsCanonFlat, cppCanonFlat);

  const tsCanonFrame = canonicalizeFrame(multiBytes);
  assert.deepEqual(tsCanonFrame.subarray(8), cppCanonFlat);
  assert.equal(capnpDecode("WireAll", tsCanonFrame), capnpDecode("WireAll", multiBytes));

  const tsCanonMsg = canonicalizeMessage(multiMsg);
  assert.equal(tsCanonMsg.segmentCount, 1);
  assert.deepEqual(tsCanonMsg.toFlatBytes(), cppCanonFlat);
  assertWireAll(Message.fromFlatBytes(cppCanonFlat));
  assertWireAll(new Message(tsCanonMsg.toArrayBuffer()));
  assertWireAll(Message.fromSegments([cppCanonFlat]));

  // Edge cases: all-defaults, empty nested struct, void lists, empty composite list, mixed composite list trimming
  const edgeInputs = [
    "()",
    "(empty = ())",
    "(voidList = [void, void], emptyList = [(), ()])",
    "(childList = [])",
    "(childList = [()])",
    '(childList = [(id = 123456789, label = "only-ptr"), ()])',
    "(boolList = [true, false, true])",
    "(bTrue = true, i8 = -42, u64 = 18446744073709551000)",
  ];
  for (const text of edgeInputs) {
    const bin = capnpEncode("WireAll", text);
    const cppCanon = capnpConvert("binary:canonical", bin);
    assert.deepEqual(canonicalizeFlat(bin), cppCanon, `canonical mismatch for ${text}`);
  }

  // Dirty padding bits in a BIT list must be masked off in canonical output
  const dirtyBitMsg = new Message();
  const root = dirtyBitMsg.initRootStruct(ObjectSize.fromWords(0, 1));
  const bl = root.initList(0, ElementSize.BIT, 3);
  bl.setBool(0, true);
  bl.setBool(2, true);
  // Write dirty high bits in byte 0 of the bit list
  const dirtyFrame = dirtyBitMsg.toBytes();
  dirtyFrame[dirtyFrame.byteLength - 8] = 0b11111101;
  const cleanCanon = canonicalizeFrame(dirtyFrame);
  assert.equal(cleanCanon[cleanCanon.byteLength - 8], 0b00000101);

  // Capability pointers MUST be rejected by canonicalization
  const capMsg = new Message();
  const capRoot = capMsg.initRootStruct(ObjectSize.fromWords(0, 1));
  capRoot.setCapabilityIndex(0, 3);
  assert.throws(
    () => canonicalizeMessage(capMsg),
    (err: unknown) => err instanceof CapnpWireError && err.code === "canonicalization-error",
  );
  assert.throws(
    () => canonicalizeFrame(capMsg.toBytes()),
    (err: unknown) => err instanceof CapnpWireError && err.code === "canonicalization-error",
  );
});

test("schema evolution: reading smaller struct returns defaults and upgrading preserves existing fields", () => {
  const v1Bytes = capnpEncode("EvolveV1", '(a = 999, name = "orig")');
  const msg = Message.fromBytes(v1Bytes);
  assert.equal(msg.getRoot(EvolveV1Struct).getUint32(0, 10), 999);

  // Reading V1 bytes as V2 returns defaults for new fields
  const v2Read = msg.getRoot(EvolveV2Struct);
  assert.equal(v2Read.getUint32(0, 10), 999);
  assert.equal(v2Read.getText(0), "orig");
  assert.equal(v2Read.getInt64(8, -777n), -777n);
  assert.equal(v2Read.getBool(32, true), true);
  assert.equal(v2Read.getText(1, "fallback"), "fallback");

  // Upgrading V1 struct in-place to V2 preserves existing fields & writes new fields cleanly
  const upgraded = msg.rootPointer().getOrInitAs(EvolveV2Struct);
  upgraded.setInt64(8, 123456n, -777n);
  upgraded.setBool(32, false, true);
  upgraded.setText(1, "added-in-v2");

  const decodedByCpp = capnpDecode("EvolveV2", msg.toBytes());
  assert.match(decodedByCpp, /a = 999/);
  assert.match(decodedByCpp, /name = "orig"/);
  assert.match(decodedByCpp, /b = 123456/);
  assert.match(decodedByCpp, /flag = false/);
  assert.match(decodedByCpp, /extra = "added-in-v2"/);
});

test("copyPointer deep-copies structs, lists, composite lists, text, data, and capabilities across messages", () => {
  const src = new Message(undefined, { maxSegmentBytes: 256 });
  buildWireAll(src);

  const dst = new Message();
  copyPointer(src.rootPointer(), dst.rootPointer());
  assertWireAll(Message.fromBytes(dst.toBytes()));
  assert.equal(capnpDecode("WireAll", dst.toBytes()), capnpDecode("WireAll", src.toBytes()));

  // Capability pointer copy
  const capSrc = new Message();
  const cr = capSrc.initRootStruct(ObjectSize.fromWords(0, 2));
  cr.setCapabilityIndex(0, 7);
  const capList = cr.getPointer(1).initInterfaceList(2);
  capList.set(0, 11);
  capList.set(1, 22);

  const capDst = new Message();
  copyPointer(capSrc.rootPointer(), capDst.rootPointer());
  const capOut = capDst.getRootStruct();
  assert.equal(capOut.getCapabilityIndex(0), 7);
  assert.deepEqual(capOut.getPointer(1).getInterfaceList().toArray(), [11, 22]);
});

test("adversarial inputs throw typed CapnpWireError without uncaught RangeError or TypeError", () => {
  const expectWireError = (fn: () => unknown, expectedCode?: string) => {
    assert.throws(fn, (err: unknown) => {
      assert.ok(err instanceof CapnpError, `expected CapnpError, got ${String(err)}`);
      assert.ok(err instanceof CapnpWireError, `expected CapnpWireError, got ${String(err)}`);
      if (expectedCode !== undefined) {
        assert.equal(err.code, expectedCode);
      }
      return true;
    });
  };

  // 1) Truncated headers & trailing bytes & empty segment 0
  expectWireError(() => Message.fromBytes(new Uint8Array(0)), "malformed-frame");
  expectWireError(() => Message.fromBytes(new Uint8Array([0, 0, 0])), "malformed-frame");
  expectWireError(() => Message.fromBytes(new Uint8Array([0, 0, 0, 0, 1, 0, 0, 0])), "malformed-frame");
  expectWireError(() => Message.fromBytes(new Uint8Array(24)), "malformed-frame");
  const emptySeg0 = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0]);
  expectWireError(() => Message.fromBytes(emptySeg0).rootPointer(), "out-of-bounds");

  // 2) Segment count bomb (512 segments -> segCountMinusOne = 512)
  const segBomb = new Uint8Array(8);
  new DataView(segBomb.buffer).setUint32(0, 512, true);
  expectWireError(() => Message.fromBytes(segBomb), "malformed-frame");

  // 3) Message size bomb (declared segment words > maxMessageBytes)
  const sizeBomb = new Uint8Array(8);
  new DataView(sizeBomb.buffer).setUint32(0, 0, true);
  new DataView(sizeBomb.buffer).setUint32(4, 0x20000000, true);
  expectWireError(() => Message.fromBytes(sizeBomb, { maxMessageBytes: 1024 }), "message-too-big");

  // 4) Packed expansion bomb: header claims 1000 words, followed by zero runs exceeding maxMessageBytes=128
  const packedBomb = new Uint8Array([
    0x10, 0x00, 0x04, // invalid/big or let's build a real packed header claiming 30 words (> 128 bytes)
  ]);
  expectWireError(() => unpackFrame(packedBomb, { maxMessageBytes: 128 }));
  const realBigHeader = new Uint8Array(8);
  new DataView(realBigHeader.buffer).setUint32(0, 0, true);
  new DataView(realBigHeader.buffer).setUint32(4, 100, true);
  const packedBig = new Uint8Array([...packFrame(realBigHeader), 0x00, 0xff]);
  expectWireError(() => unpackFrame(packedBig, { maxMessageBytes: 128 }), "message-too-big");

  // 5) Cyclic pointer chain (struct pointing to itself -> nesting limit)
  const cyclic = new Uint8Array(16);
  const cyclicView = new DataView(cyclic.buffer);
  cyclicView.setUint32(0, 0, true);
  cyclicView.setUint32(4, 1, true);
  // Word 0: struct pointer with offset -1, dw=0, pc=1 -> points back to word 0 itself!
  cyclicView.setBigUint64(8, encodeStructPointer(-1, 0, 1), true);
  expectWireError(() => {
    const m = Message.fromBytes(cyclic, { nestingLimit: 8 });
    let s = m.getRootStruct();
    for (let i = 0; i < 20; i++) {
      s = s.getStruct(0);
    }
  }, "nesting-limit-exceeded");

  // 6) Amplification bomb: VOID list with count = 1_000_000 vs traversalLimitWords = 100
  const voidBomb = new Uint8Array(24);
  const vbv = new DataView(voidBomb.buffer);
  vbv.setUint32(0, 0, true);
  vbv.setUint32(4, 2, true);
  vbv.setBigUint64(8, encodeStructPointer(0, 0, 1), true);
  vbv.setBigUint64(16, encodeListPointer(0, ElementSize.VOID, 1_000_000), true);
  expectWireError(
    () => Message.fromBytes(voidBomb, { traversalLimitWords: 100 }).getRootStruct().getList(0),
    "traversal-limit-exceeded",
  );

  // 7) Amplification bomb: composite list of empty structs (dw=0, pc=0) with elemCount = 1000
  const compBomb = new Uint8Array(32);
  const cbv = new DataView(compBomb.buffer);
  cbv.setUint32(0, 0, true);
  cbv.setUint32(4, 3, true);
  cbv.setBigUint64(8, encodeStructPointer(0, 0, 1), true);
  cbv.setBigUint64(16, encodeListPointer(0, ElementSize.COMPOSITE, 0), true);
  cbv.setBigUint64(24, encodeCompositeTag(1000, 0, 0), true);
  expectWireError(
    () => Message.fromBytes(compBomb, { traversalLimitWords: 100 }).getRootStruct().getList(0),
    "traversal-limit-exceeded",
  );

  // 8) Composite list tag mismatch: elemCount * stride > totalWords
  const compOverflow = new Uint8Array(32);
  const cov = new DataView(compOverflow.buffer);
  cov.setUint32(0, 0, true);
  cov.setUint32(4, 3, true);
  cov.setBigUint64(8, encodeStructPointer(0, 0, 1), true);
  cov.setBigUint64(16, encodeListPointer(0, ElementSize.COMPOSITE, 0), true);
  cov.setBigUint64(24, encodeCompositeTag(5, 2, 0), true);
  expectWireError(
    () => Message.fromBytes(compOverflow).getRootStruct().getList(0),
    "out-of-bounds",
  );

  // 9) Non-NUL-terminated Text, 0-length non-null Text, and invalid UTF-8
  const badText = new Uint8Array(32);
  const btv = new DataView(badText.buffer);
  btv.setUint32(0, 0, true);
  btv.setUint32(4, 3, true);
  btv.setBigUint64(8, encodeStructPointer(0, 0, 1), true);
  btv.setBigUint64(16, encodeListPointer(0, ElementSize.BYTE, 3), true);
  badText[24] = 0x41;
  badText[25] = 0x42;
  badText[26] = 0x43; // missing NUL
  expectWireError(() => Message.fromBytes(badText).getRootStruct().getText(0), "invalid-pointer");

  // 0-length non-null Text
  btv.setBigUint64(16, encodeListPointer(0, ElementSize.BYTE, 0), true);
  expectWireError(() => Message.fromBytes(badText).getRootStruct().getText(0), "invalid-pointer");

  // Invalid UTF-8 bytes with NUL terminator
  btv.setBigUint64(16, encodeListPointer(0, ElementSize.BYTE, 3), true);
  badText[24] = 0xff;
  badText[25] = 0xfe;
  badText[26] = 0x00;
  expectWireError(() => Message.fromBytes(badText).getRootStruct().getText(0), "invalid-utf8");

  // 10) Far pointer errors: out-of-bounds segment, chained single-far, double-far to double-far, double-far non-zero tag offset
  const oobFar = new Uint8Array(16);
  const ofv = new DataView(oobFar.buffer);
  ofv.setUint32(0, 0, true);
  ofv.setUint32(4, 1, true);
  ofv.setBigUint64(8, encodeFarPointer(false, 0, 5), true);
  expectWireError(() => Message.fromBytes(oobFar).getRootStruct(), "out-of-bounds");

  const chainedFar = new Uint8Array(24);
  const cfv = new DataView(chainedFar.buffer);
  cfv.setUint32(0, 0, true);
  cfv.setUint32(4, 2, true);
  cfv.setBigUint64(8, encodeFarPointer(false, 1, 0), true);
  cfv.setBigUint64(16, encodeFarPointer(false, 0, 0), true);
  expectWireError(() => Message.fromBytes(chainedFar).getRootStruct(), "invalid-pointer");

  const dblToDbl = new Uint8Array(32);
  const ddv = new DataView(dblToDbl.buffer);
  ddv.setUint32(0, 0, true);
  ddv.setUint32(4, 3, true);
  ddv.setBigUint64(8, encodeFarPointer(true, 1, 0), true);
  ddv.setBigUint64(16, encodeFarPointer(true, 0, 0), true);
  ddv.setBigUint64(24, encodeStructPointer(0, 0, 0), true);
  expectWireError(() => Message.fromBytes(dblToDbl).getRootStruct(), "invalid-pointer");

  const dblBadTag = new Uint8Array(32);
  const dtv = new DataView(dblBadTag.buffer);
  dtv.setUint32(0, 0, true);
  dtv.setUint32(4, 3, true);
  dtv.setBigUint64(8, encodeFarPointer(true, 1, 0), true);
  dtv.setBigUint64(16, encodeFarPointer(false, 0, 0), true);
  dtv.setBigUint64(24, encodeStructPointer(2, 1, 0), true);
  expectWireError(() => Message.fromBytes(dblBadTag).getRootStruct(), "invalid-pointer");

  // 11) Capability pointer read as struct throws invalid-pointer
  const capAsStruct = new Uint8Array(16);
  const csv = new DataView(capAsStruct.buffer);
  csv.setUint32(0, 0, true);
  csv.setUint32(4, 1, true);
  csv.setBigUint64(8, encodeCapPointer(0), true);
  expectWireError(() => Message.fromBytes(capAsStruct).getRootStruct(), "invalid-pointer");
});

test("Text preserves leading U+FEFF BOM", () => {
  const msg = new Message();
  const root = msg.initRootStruct(new ObjectSize(0, 1));
  root.setText(0, "\uFEFFabc");
  const roundTripped = Message.fromBytes(msg.toBytes()).getRootStruct().getText(0);
  assert.equal(roundTripped, "\uFEFFabc");
});
