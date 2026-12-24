---
title: "Documentation"
description: "Install capnp-rpc, wire up browser WebSocket or Node.js stream transports, use 1-RTT promise pipelining, and configure resource limits."
---

# Documentation

`capnp-rpc` (`v%CAPNP_RPC_VERSION%`) is a pure TypeScript Level 1 two-party Cap'n Proto RPC runtime and framing library built on [`capnp-es`](https://github.com/unjs/capnp-es).

## Install

```sh
pnpm add capnp-rpc capnp-es
```

`capnp-rpc` is pure ESM with `"sideEffects": false` and zero Node.js built-ins in its core entries. If you use `nodeWebSocketCapnpTransport` from `capnp-rpc/node` with `ws`, install `ws` alongside it.

## Package entries

| Entry | Runtime | Contents |
| --- | --- | --- |
| `capnp-rpc` | Browser, Workers, Deno, Bun, Node.js | Re-exports framing and RPC |
| `capnp-rpc/framing` | Browser, Workers, Deno, Bun, Node.js | `StreamFrameDecoder`, `PackedStreamFrameDecoder`, `packCapnpFrame`, `unpackCapnpFrame`, `inspectCapnpFrameLength`, `decodeCapnpMessage`, `webSocketCapnpTransport`, `memoryCapnpTransportPair` |
| `capnp-rpc/rpc` | Browser, Workers, Deno, Bun, Node.js | `RpcConnection`, `RpcExceptionError`, struct/interface pointer helpers |
| `capnp-rpc/node` | Node.js `>=22` | `streamCapnpTransport` (`Duplex` streams, packed or custom framing), `nodeWebSocketCapnpTransport` (`ws` structural adapter) |

## Promise pipelining

Send `Bootstrap` and chained calls in one round trip with `handle.pipeline(pointerFieldIndex)`:

```ts
import { ObjectSize, utils } from "capnp-es";
import {
  RpcConnection,
  initStructAtPtr,
  memoryCapnpTransportPair,
  readRootStruct,
  writeInterfaceField,
} from "capnp-rpc";
import type { RpcCapability } from "capnp-rpc";

const IFACE_FACTORY = 0x1111222233334444n;
const IFACE_WORKER = 0x5555666677778888n;

const worker: RpcCapability = {
  call: (_iface, _method, params) => {
    const text = utils.getText(0, readRootStruct(params));
    return {
      build: (root) => {
        const out = initStructAtPtr(root, new ObjectSize(0, 1));
        utils.setText(0, `echo:${text}`, out);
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
  utils.setText(0, "pipelined", params);
});

const echoRes = await echoCall.promise;
console.log(utils.getText(0, readRootStruct(echoRes.content)));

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
import { RpcConnection, webSocketCapnpTransport } from "capnp-rpc";

const socket = new WebSocket("wss://example.com/capnp");
const conn = new RpcConnection(webSocketCapnpTransport(socket, undefined, undefined, true));
```

`webSocketCapnpTransport` sets `binaryType = "arraybuffer"`, rejects text frames, enforces `maxMessageBytes`, supports unpacked or packed frames, and falls back safely when a browser `WebSocket` rejects reserved close codes.

### Node.js TCP, TLS, or Unix sockets

```ts
import net from "node:net";
import { RpcConnection } from "capnp-rpc";
import { streamCapnpTransport } from "capnp-rpc/node";

const socket = net.createConnection({ host: "127.0.0.1", port: 9000 });
const conn = new RpcConnection(streamCapnpTransport(socket, undefined, true));
```

Pass a custom `StreamFraming` object (`{ inspect, encode, decode }`) as the third argument to `streamCapnpTransport` for stateless compression such as Zstandard.

### Node.js `ws` WebSocket

```ts
import { WebSocketServer } from "ws";
import { RpcConnection } from "capnp-rpc";
import { nodeWebSocketCapnpTransport } from "capnp-rpc/node";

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
| `traversalLimitWords` | `8_388_608` words | Applied to every decoded `capnp-es` `Message` |
| `nestingLimit` | `64` | Applied as pointer `depthLimit` on incoming RPC messages |
| `MAX_SEGMENTS` | `512` | Rejects malformed headers declaring too many segments |

Packed single-frame decoding (`unpackCapnpFrame`) rejects trailing packed frames immediately after the first complete frame without expanding subsequent frames.

## Level 1 RPC scope

- **Supported:** `Bootstrap`, `Call`, `Return` (`results`, `exception`, `canceled`, `resultsSentElsewhere`), `Finish` (including early cancellation without double-releasing capabilities or dropping queued pipelined calls), `Resolve` (`senderHosted`, `senderPromise` chains, `receiverHosted`, `receiverAnswer`, plus safe release on late `Resolve`), `Release`, `Disembargo` (`senderLoopback` / `receiverLoopback` with target validation), `Abort`, `Unimplemented` echo for unknown tags, multi-hop promise pipelining, and capability reference counting.
- **Out of scope (Level 3+):** three-party handoffs (`Provide`, `Accept`, `Join`, `ThirdPartyCapId` vines) and persistence (`Save`, `Restore`).

## Reference interop

CI verifies byte-for-byte unpacked and `--packed` framing compatibility against the reference C++ `capnp` CLI (`capnp encode` / `capnp decode` over `testdata/interop.capnp`), plus browser esbuild bundle purity and packed npm tarball installation with `tsc --strict --skipLibCheck=false`.
