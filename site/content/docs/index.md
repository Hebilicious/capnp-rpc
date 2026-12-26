---
title: "Getting started"
description: "Install capnp-typescript, inspect its pure ESM entry points, and run your first 1-RTT promise-pipelined Cap'n Proto RPC call."
---

# Getting started

`capnp-typescript` (`v%CAPNP_TYPESCRIPT_VERSION%`) implements Cap'n Proto wire serialization, a `capnpc` TypeScript schema compiler, and a Level 1–4 RPC runtime in pure ESM TypeScript with zero runtime dependencies.

Core entries import zero Node.js built-ins and set `"sideEffects": false`, so the same package runs in browsers, Cloudflare Workers, Deno, Bun, and Node.js.

## Install

```sh
pnpm add capnp-typescript
```

If you use `nodeWebSocketCapnpTransport` from `capnp-typescript/node`, install `ws` alongside it:

```sh
pnpm add ws
```

## Package entries

| Entry | Runtime | Purpose |
| --- | --- | --- |
| `capnp-typescript` | Universal ESM | Re-exports `wire`, `framing`, `rpc`, and `rpc-types` |
| `capnp-typescript/wire` | Universal ESM | Multi-segment `Message`, `Struct`, typed/composite lists, far pointers, canonicalization |
| `capnp-typescript/framing` | Universal ESM | Unpacked & packed stream framing, WHATWG `WebSocket` transport, in-memory transport pair |
| `capnp-typescript/rpc` | Universal ESM | Level 1–4 `RpcConnection`, `PersistentRegistry`, `openRpcStream`, `Vat`, `joinCapabilities` |
| `capnp-typescript/vat` | Universal ESM | Level 3–4 multi-vat orchestration (`Vat`, `VatNetwork`, `MemoryVatNetwork`, `createMemoryVatCluster`) |
| `capnp-typescript/compiler` | Universal ESM | `compileCodeGeneratorRequest` (`CodeGeneratorRequest` to strict TypeScript); also ships `capnpc-ts` CLI |
| `capnp-typescript/node` | Node.js `>=22` | `streamCapnpTransport` (`Duplex` TCP/TLS/Unix) and `nodeWebSocketCapnpTransport` (`ws` adapter) |
| `capnp-typescript/schema` | Universal ESM | Built-in `schema.capnp` binary decoder (`decodeCodeGeneratorRequest`) |
| `capnp-typescript/rpc-schema` | Universal ESM | Built-in `rpc.capnp` & `rpc-twoparty.capnp` message codecs |
| `capnp-typescript/persistent` | Universal ESM | Built-in `persistent.capnp` `SaveParams` / `SaveResults` codecs |
| `capnp-typescript/rpc-types` | Universal ESM | Runtime interfaces imported by compiler-generated typed RPC clients and servers |

## First 1-RTT promise pipeline

Use `callHandle.pipeline(pointerIndex)` to send calls against a capability the server has not returned yet:

```ts mark=pipeline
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
        initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, `echo:${text}`);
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
  initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "pipelined");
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

## Runtime guarantees

- **Zero runtime dependencies:** Every byte codec, packer, schema reader, and RPC state machine is self-contained TypeScript.
- **Browser and edge safe:** Core entries never import `node:*` modules or `ws`, verified on every build by bundling with `esbuild --platform=browser`.
- **Strict TypeScript:** Generated code and public declarations pass `tsc --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes`.
