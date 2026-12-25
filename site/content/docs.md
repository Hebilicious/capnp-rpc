---
title: "Documentation"
description: "Install capnp-typescript, wire up browser WebSocket or Node.js stream transports, use 1-RTT promise pipelining, and configure resource limits."
---

# Documentation

`capnp-typescript` (`v%CAPNP_TYPESCRIPT_VERSION%`) is a zero-dependency pure TypeScript Cap'n Proto serialization library, schema compiler, and Level 1–4 RPC runtime.

## Install

```sh
pnpm add capnp-typescript
```

`capnp-typescript` is pure ESM with `"sideEffects": false` and zero Node.js built-ins in its core entries. If you use `nodeWebSocketCapnpTransport` from `capnp-typescript/node` with `ws`, install `ws` alongside it.

## Package entries

| Entry | Runtime | Contents |
| --- | --- | --- |
| `capnp-typescript` | Browser, Workers, Deno, Bun, Node.js | Re-exports framing and RPC |
| `capnp-typescript/framing` | Browser, Workers, Deno, Bun, Node.js | `StreamFrameDecoder`, `PackedStreamFrameDecoder`, `packCapnpFrame`, `unpackCapnpFrame`, `inspectCapnpFrameLength`, `decodeCapnpMessage`, `webSocketCapnpTransport`, `memoryCapnpTransportPair` |
| `capnp-typescript/rpc` | Browser, Workers, Deno, Bun, Node.js | `RpcConnection`, `RpcExceptionError`, struct/interface pointer helpers |
| `capnp-typescript/node` | Node.js `>=22` | `streamCapnpTransport` (`Duplex` streams, packed or custom framing), `nodeWebSocketCapnpTransport` (`ws` structural adapter) |

## Promise pipelining

Send `Bootstrap` and chained calls in one round trip with `handle.pipeline(pointerFieldIndex)`:

```ts
import {
  ObjectSize,
  RpcConnection,
  initStructAtPtr,
  memoryCapnpTransportPair,
  readRootStruct,
  writeInterfaceField,
} from "capnp-typescript";
import type { RpcCapability } from "capnp-typescript";

const IFACE_FACTORY = 0x1111222233334444n;
const IFACE_WORKER = 0x5555666677778888n;

const worker: RpcCapability = {
  call: (_iface, _method, params) => {
    const text = readRootStruct(params).getText(0);
    return {
      build: (root) => {
        const out = initStructAtPtr(root, new ObjectSize(0, 1));
        out.setText(0, `echo:${text}`);
      },
    };
  },
};

const factory: RpcCapability = {
  call: () => ({
    build: (root, exportCap) => {
      const out = initStructAtPtr(root, new ObjectSize(0, 1));
      writeInterfaceField(out, 0, exportCap(worker));
    },
  }),
};

const [clientTransport, serverTransport] = memoryCapnpTransportPair();
const server = new RpcConnection(serverTransport, { bootstrap: factory });
const client = new RpcConnection(clientTransport);

const boot = client.bootstrap();
const factoryCall = boot.call(IFACE_FACTORY, 0, (root) => {
  initStructAtPtr(root, new ObjectSize(0, 0));
});
const pipelinedWorker = factoryCall.pipeline(0);
const echoCall = pipelinedWorker.call(IFACE_WORKER, 0, (root) => {
  const params = initStructAtPtr(root, new ObjectSize(0, 1));
  params.setText(0, "pipelined");
});

const echoRes = await echoCall.promise;
console.log(readRootStruct(echoRes.content).getText(0));

echoRes.release();
pipelinedWorker.release();
(await factoryCall.promise).release();
boot.release();
client.close();
server.close();
```

## Transports

### Browser or Workers WebSocket

```ts
import { RpcConnection, webSocketCapnpTransport } from "capnp-typescript";

const socket = new WebSocket("wss://example.com/capnp");
const conn = new RpcConnection(webSocketCapnpTransport(socket, undefined, undefined, true));
```

`webSocketCapnpTransport` sets `binaryType = "arraybuffer"`, rejects text frames, enforces `maxMessageBytes`, supports unpacked or packed frames, and falls back safely when a browser `WebSocket` rejects reserved close codes.

### Node.js TCP, TLS, or Unix sockets

```ts
import net from "node:net";
import { RpcConnection } from "capnp-typescript";
import { streamCapnpTransport } from "capnp-typescript/node";

const socket = net.createConnection({ host: "127.0.0.1", port: 9000 });
const conn = new RpcConnection(streamCapnpTransport(socket, undefined, true));
```

Pass a custom `StreamFraming` object (`{ inspect, encode, decode }`) as the third argument to `streamCapnpTransport` for stateless compression such as Zstandard.

### Node.js `ws` WebSocket

```ts
import { WebSocketServer } from "ws";
import { RpcConnection } from "capnp-typescript";
import { nodeWebSocketCapnpTransport } from "capnp-typescript/node";

const wss = new WebSocketServer({ port: 9001 });
wss.on("connection", (ws) => {
  new RpcConnection(nodeWebSocketCapnpTransport(ws), { bootstrap });
});
```

## Limits and framing safety

Every decoder and transport enforces `CapnpLimits`:

| Limit | Default | Enforcement |
| --- | --- | --- |
| `maxMessageBytes` | `8_388_608` (8 MiB) | Checked from the segment header before allocating full frame buffers; checked before concatenating fragmented `ws` buffers |
| `traversalLimitWords` | `8_388_608` words | Applied to every decoded `Message` |
| `nestingLimit` | `64` | Applied as pointer `depthLimit` on incoming RPC messages |
| `MAX_SEGMENTS` | `512` | Rejects malformed headers declaring too many segments |

Packed single-frame decoding (`unpackCapnpFrame`) rejects trailing packed frames immediately after the first complete frame without expanding subsequent frames.

## RPC Levels 1–4 scope

- **Level 1 (Two-party):** `Bootstrap`, `Call`, `Return` (`results`, `exception`, `canceled`, `resultsSentElsewhere`, `takeFromOtherQuestion`), `Finish` (including early cancellation with `AbortSignal`), `Resolve`, `Release`, `Disembargo` (`senderLoopback` / `receiverLoopback` E-order embargoes), `Abort`, `Unimplemented`, multi-hop 1-RTT promise pipelining, cross-connection capability proxying, `openRpcStream` backpressure, and `FinalizationRegistry` leak cleanup.
- **Level 2 (Persistence):** `Persistent` capability interface (`makePersistentCapability`, `PersistentRegistry` / `SturdyRefStore`, `saveCapability`, `conn.restore`, `vat.restore`) with owner/vat sealing (`sealFor`).
- **Level 3 (Three-party handoff):** Pluggable `VatNetwork`, `MemoryVatNetwork` / `createMemoryVatCluster`, and `Vat` orchestrator (`Provide`, `Accept`, `ThirdPartyCapDescriptor` / `thirdPartyHosted` with Level 1/2 vine fallback, `Disembargo` `accept`/`provide`, `acceptFromThirdParty`).
- **Level 4 (Capability equivalence):** `Join` protocol (`joinCapabilities`, `vat.joinCapabilities`) across local refs, same-connection imports, and multi-vat proxy diamonds.

## Reference interop

CI verifies byte-for-byte unpacked and `--packed` framing compatibility against the reference C++ `capnp` CLI (`capnp encode` / `capnp decode` over `testdata/interop.capnp`), plus browser esbuild bundle purity and packed npm tarball installation with `tsc --strict --skipLibCheck=false`.
