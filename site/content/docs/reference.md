---
title: "Limits, safety & interop"
description: "Resource limits, hostile-input framing guards, error types, and C++ capnp interoperability verification."
---

# Limits, safety & interop

Every wire reader, frame decoder, and RPC transport treats input bytes as untrusted. Malformed, truncated, cyclic, or oversized frames return typed errors without throwing uncaught exceptions or allocating attacker-controlled buffers.

## Resource limits

Pass `CapnpLimits` (or `WireLimits` for low-level wire calls) to any decoder, transport, or `RpcConnection`:

| Limit | Default | Enforcement |
| --- | --- | --- |
| `maxMessageBytes` | `8_388_608` (8 MiB) | Checked from the segment header before allocating frame buffers and before concatenating fragmented `ws` frames |
| `traversalLimitWords` | `8_388_608` words | Counts every word traversed on a decoded `Message`, stopping pointer amplification and cycle bombs |
| `nestingLimit` | `64` | Caps pointer dereference depth on decoded messages and incoming RPC calls |
| `MAX_SEGMENTS` | `512` | Fixed upper bound on declared segment count in a frame header |

## Framing safety guarantees

- **Pre-allocation validation:** Segment counts and word lengths are validated with overflow-safe arithmetic before allocating any `Uint8Array`.
- **Single-frame packed decoding:** `unpackCapnpFrame` stops after the first complete frame and rejects trailing packed bytes instead of expanding an unbounded stream.
- **Strict WebSocket binary framing:** `webSocketCapnpTransport` and `nodeWebSocketCapnpTransport` reject non-binary frames and close cleanly even when browser `WebSocket` forbids reserved close codes.

## Error types

| Class | Exported from | Raised when |
| --- | --- | --- |
| `CapnpError` | `capnp-typescript/wire` | Base error class carrying a machine-readable `code` |
| `CapnpWireError` | `capnp-typescript/wire` | Out-of-bounds pointer, invalid tag, cycle/traversal/nesting limit exceeded, canonicalization failure |
| `CapnpFramingError` | `capnp-typescript/framing` | Truncated frame, `maxMessageBytes` exceeded, `MAX_SEGMENTS` exceeded, invalid packed stream |
| `RpcExceptionError` | `capnp-typescript/rpc` | Remote peer returned an RPC `Exception` (`failed`, `overloaded`, `disconnected`, `unimplemented`) |

## C++ `capnp` interop

CI verifies byte-for-byte parity against the reference C++ `capnp` CLI:

- **Wire & packing:** Unpacked and `--packed` fixtures encoded/decoded across `capnp encode` and `capnp decode` (`testdata/interop.capnp`, `testdata/wire-full.capnp`).
- **Canonicalization:** `canonicalizeMessage`, `canonicalizeFrame`, and `canonicalizeFlat` match `capnp convert binary:canonical` byte-for-byte.
- **Schema compiler:** `capnp compile -o-` output feeds `compileCodeGeneratorRequest` and the generated TypeScript compiles under `tsc --strict`.
- **Package purity:** `moon run verify` checks zero Node.js / `ws` imports in browser bundles (`esbuild --platform=browser`) and installs the packed npm tarball in an isolated project.
