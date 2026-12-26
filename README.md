<p align="center">
  <a href="https://capnp-typescript.hebilicious.workers.dev">
    <img src="site/art/banner.svg" alt="capnp-typescript: Zero-dependency pure TypeScript Cap'n Proto Level 1-4 RPC runtime with 1-RTT promise pipelining." width="100%">
  </a>
</p>

<p align="center">
  <a href="https://capnp-typescript.hebilicious.workers.dev"><img alt="Documentation" src="https://img.shields.io/badge/docs-capnp--typescript-1554ef?labelColor=0b1c3b"></a>
  <a href="https://github.com/Hebilicious/capnp-typescript/actions/workflows/ci.yml"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/Hebilicious/capnp-typescript/ci.yml?branch=main&label=CI&labelColor=0b1c3b"></a>
  <a href="https://www.npmjs.com/package/capnp-typescript"><img alt="npm version" src="https://img.shields.io/npm/v/capnp-typescript?color=1554ef&labelColor=0b1c3b"></a>
  <a href="https://capnp-typescript.hebilicious.workers.dev/docs/#package-entries"><img alt="Browser and Node ESM" src="https://img.shields.io/badge/runtime-Browser%20%2B%20Node%20ESM-1554ef?labelColor=0b1c3b"></a>
  <a href="https://capnp-typescript.hebilicious.workers.dev/docs/reference/#c-capnp-interop"><img alt="Tested against C++ capnp" src="https://img.shields.io/badge/interop-C%2B%2B%20capnp-1554ef?labelColor=0b1c3b"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/Hebilicious/capnp-typescript?color=1554ef&labelColor=0b1c3b"></a>
</p>

# capnp-typescript

Zero-dependency pure TypeScript Cap'n Proto serialization, schema compiler, and Level 1–4 RPC runtime. Read the [documentation and interactive demo](https://capnp-typescript.hebilicious.workers.dev) to get started.

## Entries

- **`capnp-typescript`** (`.`): re-exports wire, framing, typed RPC helpers, and Level 1–4 RPC. Pure ESM, `"sideEffects": false`, zero runtime dependencies, zero Node.js built-ins — runs in browsers, Cloudflare Workers, Deno, Bun, and Node.js.
- **`capnp-typescript/wire`**: multi-segment `Message`, `Struct`, lists, far pointers, canonicalization, and typed struct/list views.
- **`capnp-typescript/framing`**: unpacked and packed Cap'n Proto stream framing (`StreamFrameDecoder`, `PackedStreamFrameDecoder`, `packCapnpFrame`, `unpackCapnpFrame`, `inspectCapnpFrameLength`, `decodeCapnpMessage`), browser/WHATWG `WebSocket` transport (`webSocketCapnpTransport`), and in-memory transport pairs (`memoryCapnpTransportPair`).
- **`capnp-typescript/rpc`**: Level 1–4 `rpc.capnp` runtime (`RpcConnection`, `PersistentRegistry`, `saveCapability`, `openRpcStream`, `Vat`, `MemoryVatNetwork`, `joinCapabilities`).
- **`capnp-typescript/vat`**: Level 3–4 multi-vat orchestration (`Vat`, `VatNetwork`, `MemoryVatNetwork`, `createMemoryVatCluster`, `joinCapabilities`).
- **`capnp-typescript/compiler`**: Cap'n Proto `CodeGeneratorRequest` to strict TypeScript compiler (`compileCodeGeneratorRequest`, plus `capnpc-ts` / `capnp-typescript` CLI).
- **`capnp-typescript/node`**: Node.js `Duplex` stream adapter (`streamCapnpTransport`, supporting unpacked, packed, and custom `StreamFraming` codecs) and structural `ws` WebSocket adapter (`nodeWebSocketCapnpTransport`).

## Install

```sh
pnpm add capnp-typescript
```

If you use `nodeWebSocketCapnpTransport` from `capnp-typescript/node`, also install `ws`:

```sh
pnpm add ws
```

## Quick Examples

### 1-RTT promise pipelining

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
console.log(readRootStruct(echoRes.content).getText(0)); // "echo:pipelined"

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

`capnp-typescript` implements **Cap'n Proto RPC Levels 1–4**:

- **Level 1:** `Bootstrap`, `Call`, `Return` (`results`, `exception`, `canceled`, `resultsSentElsewhere`, `takeFromOtherQuestion`), `Finish` (early cancellation with `AbortSignal`), `Resolve`, `Release`, `Disembargo` (`senderLoopback` / `receiverLoopback` E-order embargoes), `Abort`, `Unimplemented`, multi-hop 1-RTT promise pipelining, cross-connection capability proxying, `openRpcStream` backpressure, and `FinalizationRegistry` leak cleanup.
- **Level 2:** `Persistent` capability save and `SturdyRef` restore across disconnects with owner/vat sealing (`sealFor`).
- **Level 3:** Pluggable `VatNetwork` and `Vat` orchestrator (`Provide`, `Accept`, `ThirdPartyCapDescriptor` / `thirdPartyHosted` with Level 1/2 vine fallback, `Disembargo` `accept`/`provide`, `acceptFromThirdParty`).
- **Level 4:** Multi-party `Join` capability equivalence (`joinCapabilities`, `vat.joinCapabilities`).

All frame decoders and `RpcConnection` enforce `CapnpLimits`:

- `maxMessageBytes` (default `8_388_608` bytes): checked before allocating frame buffers in `StreamFrameDecoder`, `PackedStreamFrameDecoder`, `decodeCapnpMessage`, and WebSocket transports.
- `traversalLimitWords` (default `8_388_608` words): applied to every decoded `Message`.
- `nestingLimit` (default `64`): applied as pointer depth limit when reading incoming RPC messages.
- `MAX_SEGMENTS` (`512`): caps segment table count.

## Verification

Run build, strict typecheck, type-aware `oxlint`, unit/Node/WebSocket/C++ `capnp` interop tests, browser bundle purity, tarball install smoke test, Kazix check, and site build/tests:

```sh
moon run verify site:typecheck site:test site:build
```
