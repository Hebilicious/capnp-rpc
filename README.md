<p align="center">
  <a href="https://capnp-typescript.hebilicious.workers.dev">
    <img src="site/art/banner.svg" alt="capnp-typescript: Pure TypeScript Level 1 Cap'n Proto RPC runtime with 1-RTT promise pipelining." width="100%">
  </a>
</p>

<p align="center">
  <a href="https://capnp-typescript.hebilicious.workers.dev"><img alt="Documentation" src="https://img.shields.io/badge/docs-capnp--typescript-0ea5e9?labelColor=080b12"></a>
  <a href="https://github.com/Hebilicious/capnp-typescript/actions/workflows/ci.yml"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/Hebilicious/capnp-typescript/ci.yml?branch=main&label=CI&labelColor=080b12"></a>
  <a href="https://www.npmjs.com/package/capnp-typescript"><img alt="npm version" src="https://img.shields.io/npm/v/capnp-typescript?color=0ea5e9&labelColor=080b12"></a>
  <a href="https://capnp-typescript.hebilicious.workers.dev/docs/#package-entries"><img alt="Browser and Node ESM" src="https://img.shields.io/badge/runtime-Browser%20%2B%20Node%20ESM-0ea5e9?labelColor=080b12"></a>
  <a href="https://capnp-typescript.hebilicious.workers.dev/docs/#reference-interop"><img alt="Tested against C++ capnp" src="https://img.shields.io/badge/interop-C%2B%2B%20capnp-0ea5e9?labelColor=080b12"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/Hebilicious/capnp-typescript?color=0ea5e9&labelColor=080b12"></a>
</p>

# capnp-typescript

Pure TypeScript Level 1 two-party Cap'n Proto RPC runtime and stream/WebSocket framing built on [`capnp-es`](https://github.com/unjs/capnp-es). Read the [documentation and interactive demo](https://capnp-typescript.hebilicious.workers.dev) to get started.

## Entries

- **`capnp-typescript`** (`.`): re-exports framing and RPC. Pure ESM, `"sideEffects": false`, zero Node.js built-ins — runs in browsers, Cloudflare Workers, Deno, Bun, and Node.js.
- **`capnp-typescript/framing`**: unpacked and packed Cap'n Proto stream framing (`StreamFrameDecoder`, `PackedStreamFrameDecoder`, `packCapnpFrame`, `unpackCapnpFrame`, `inspectCapnpFrameLength`, `decodeCapnpMessage`), browser/WHATWG `WebSocket` transport (`webSocketCapnpTransport`), and in-memory transport pairs (`memoryCapnpTransportPair`).
- **`capnp-typescript/rpc`**: Level 1 two-party `rpc.capnp` connection (`RpcConnection`) with 1-RTT multi-hop promise pipelining, capability tables, cancellation, and `Disembargo` loopback support.
- **`capnp-typescript/node`**: Node.js `Duplex` stream adapter (`streamCapnpTransport`, supporting unpacked, packed, and custom `StreamFraming` codecs) and structural `ws` WebSocket adapter (`nodeWebSocketCapnpTransport`).

## Install

```sh
pnpm add capnp-typescript capnp-es
```

If you use `nodeWebSocketCapnpTransport` from `capnp-typescript/node`, also install `ws`:

```sh
pnpm add ws
```

## Quick Examples

### 1-RTT promise pipelining

```ts
import { ObjectSize, utils } from "capnp-es";
import {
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
console.log(utils.getText(0, readRootStruct(echoRes.content))); // "echo:pipelined"

echoRes.release();
pipelinedWorker.release();
(await factoryCall.promise).release();
boot.release();
client.close();
server.close();
```

### Packed framing over Node.js TCP or WebSocket

```ts
import net from "node:net";
import { RpcConnection } from "capnp-typescript";
import { streamCapnpTransport } from "capnp-typescript/node";

const socket = net.createConnection({ host: "127.0.0.1", port: 9000 });
const conn = new RpcConnection(streamCapnpTransport(socket, undefined, true));
```

## RPC Scope & Resource Limits

`capnp-typescript` implements **Cap'n Proto RPC Level 1** (two-party):

- Supported: `Bootstrap`, `Call`, `Return`, `Finish` (including early cancellation and capability release), `Resolve` (`senderHosted`, `senderPromise` chains, `receiverHosted`, `receiverAnswer`), `Release`, `Disembargo` (`senderLoopback` / `receiverLoopback`), `Abort`, `Unimplemented` echoing for unknown message tags, multi-hop 1-RTT promise pipelining, and capability reference counting.
- Out of scope (Level 3+): three-party handoffs (`Provide` / `Accept` / `Join` / `ThirdPartyCapId` vine resolution) and persistence (`Save` / `Restore`).

All frame decoders and `RpcConnection` enforce `CapnpLimits`:

- `maxMessageBytes` (default `8_388_608` bytes): checked before allocating frame buffers in `StreamFrameDecoder`, `PackedStreamFrameDecoder`, `decodeCapnpMessage`, and WebSocket transports.
- `traversalLimitWords` (default `8_388_608` words): applied to every decoded `capnp-es` `Message`.
- `nestingLimit` (default `64`): applied as pointer `depthLimit` when reading incoming RPC messages.
- `MAX_SEGMENTS` (`512`): caps segment table count.

## Verification

Run build, strict typecheck, type-aware `oxlint`, unit/Node/WebSocket/C++ `capnp` interop tests, browser bundle purity, tarball install smoke test, Kazix check, and site build/tests:

```sh
moon run verify site:typecheck site:test site:build
```
