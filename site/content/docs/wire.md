---
title: "Wire, packing & canonicalization"
description: "Build and read multi-segment Cap'n Proto messages, pack and frame streams, and emit deterministic canonical bytes."
---

# Wire, packing & canonicalization

`capnp-typescript/wire` reads and writes Cap'n Proto segments directly over `ArrayBuffer` / `DataView` with no intermediate AST. `capnp-typescript/framing` wraps messages in unpacked or packed stream frames.

## Messages and structs

Initialize a `Message`, allocate its root `Struct` with `ObjectSize.fromWords(dataWords, pointerCount)` (or `new ObjectSize(dataBytes, pointerCount)`), and serialize directly with `toBytes()`:

```ts
import { Message, ObjectSize } from "capnp-typescript/wire";

const msg = new Message();
const root = msg.initRootStruct(ObjectSize.fromWords(2, 2));
root.setUint64(0, 42n);
root.setFloat64(8, 3.14159);
root.setText(0, "capnp-typescript");

const tags = root.getPointer(1).initTextList(2);
tags.set(0, "wire");
tags.set(1, "zero-copy");

const bytes = msg.toBytes();
const decoded = Message.fromBytes(bytes);
const view = decoded.getRootStruct();
console.log(view.getUint64(0), view.getText(0), view.getPointer(1).getTextList().get(0));
```

### Supported wire types

- **Primitives:** `Bool`, `Int8`/`Uint8`, `Int16`/`Uint16`, `Int32`/`Uint32`, `Int64`/`Uint64` (`bigint`), `Float32`, `Float64`, and default-value XOR masks.
- **Pointers:** Nested structs, `Text` (UTF-8 + NUL terminator), `Data` (`Uint8Array`), capability pointers, `Orphan<T>`, and single/double far pointers across up to `512` segments.
- **Lists:** `VoidList`, `BitList`, `Int8List`–`Float64List`, `TextList`, `DataList`, `PointerList`, `InterfaceList`, `EnumList`, `StructList` (composite lists), and nested `ListList`.

## Multi-segment and pointer transfer

Messages grow automatically across segments when a write outgrows the active segment, emitting far pointers when cross-segment references are needed. To copy or embed subtrees between messages:

- `copyStructToPointer(source, target)` and `copyPointer(source, target)` deep-copy a struct or pointer graph into another message.
- `extractPointerFrame(pointer)` detaches a pointer subtree into a standalone frame; `embedFrameAtPointer(frame, target)` writes it back.

## Unpacked and packed framing

Cap'n Proto streams prefix each message with a segment table (unpacked) or zero-byte run-length compression (packed):

```ts
import {
  PackedStreamFrameDecoder,
  StreamFrameDecoder,
  decodeCapnpMessage,
  encodeCapnpFrame,
  packCapnpFrame,
  unpackCapnpFrame,
} from "capnp-typescript/framing";

const frame = encodeCapnpFrame(msg);
const packed = packCapnpFrame(frame);
const unpacked = unpackCapnpFrame(packed);
const parsed = decodeCapnpMessage(unpacked);

const stream = new PackedStreamFrameDecoder(1_048_576);
const messages = stream.push(packed);
```

- `inspectCapnpFrameLength(bytes, maxMessageBytes)` returns the exact byte length of a complete unpacked frame (or `undefined` when incomplete) before allocating a frame buffer.
- `StreamFrameDecoder` and `PackedStreamFrameDecoder` buffer arbitrary TCP/WebSocket chunk boundaries and emit complete frames in order.
- `unpackCapnpFrame` rejects trailing packed frames after the first complete message without expanding them.

## Canonicalization

Cap'n Proto canonicalization produces a single-segment, deterministic byte representation with zero unused padding, required for hashing and signing:

```ts
import { canonicalizeFlat, canonicalizeFrame, canonicalizeMessage } from "capnp-typescript/wire";

const canonicalMsg = canonicalizeMessage(msg);
const canonicalWithHeader = canonicalizeFrame(frame); // segment table + single canonical segment
const canonicalSegmentOnly = canonicalizeFlat(frame); // raw canonical segment words
```

Canonicalization rejects messages containing capability pointers and matches `capnp convert binary:canonical` byte-for-byte.
