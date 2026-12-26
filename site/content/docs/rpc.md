---
title: "RPC Levels 1–4"
description: "Two-party promise pipelining, streaming, Level 2 persistence, Level 3 three-vat direct handoff, Level 4 Join, and transports."
---

# RPC Levels 1–4

`capnp-typescript/rpc` implements the Cap'n Proto RPC protocol across Levels 1 through 4. All levels run over the same `CapnpConnectionTransport` interface in browsers, edge workers, and Node.js.

## Level 1: Two-party RPC

`RpcConnection` handles `Bootstrap`, `Call`, `Return` (`results`, `exception`, `canceled`, `resultsSentElsewhere`, `takeFromOtherQuestion`), `Finish`, `Resolve`, `Release`, `Disembargo`, `Abort`, and `Unimplemented`.

### Pipelining and cancellation

- Call `question.pipeline(pointerIndex)` to address a capability returned by an in-flight call in the same round trip.
- Pass `{ signal }` in call options to send a `Finish` cancellation when an `AbortSignal` fires.
- E-order `Disembargo` (`senderLoopback` / `receiverLoopback`) preserves causal call ordering when a promised capability resolves to a local or imported target.
- `proxyCapability(client)` forwards calls across connections; a `FinalizationRegistry` releases leaked handles if a caller forgets `.release()`.

### Streaming backpressure

`openRpcStream(target, { maxInFlight })` bounds in-flight `-> stream` calls so fast producers cannot overwhelm a slow receiver:

```ts
import { ObjectSize, initStructAtPtr, openRpcStream } from "capnp-typescript/rpc";

const stream = openRpcStream(uploader, { maxInFlight: 8 });
for (const chunk of chunks) {
  await stream.send(IFACE_UPLOAD, 0, (root) => {
    initStructAtPtr(root, new ObjectSize(0, 1)).setData(0, chunk);
  });
}
await stream.waitAll();
```

## Level 2: Persistent capabilities

Register capabilities in a `PersistentRegistry` (alias `SturdyRefStore`), save opaque `SturdyRef` bytes with `saveCapability`, and restore them on a later connection:

```ts
import {
  PersistentRegistry,
  Vat,
  createMemoryVatCluster,
  saveCapability,
  vatIdFromString,
} from "capnp-typescript/rpc";

const registry = new PersistentRegistry();
const persistentCounter = registry.register(counterCap);

const { cluster } = createMemoryVatCluster(["server", "alice", "bob"]);
const server = new Vat(cluster.networkFor("server"), {
  bootstrap: persistentCounter,
  persistentRegistry: registry,
});
const alice = new Vat(cluster.networkFor("alice"));
const bob = new Vat(cluster.networkFor("bob"));

const live = alice.bootstrap("server");
const sealedForBob = await saveCapability(live, { sealFor: vatIdFromString("bob") });

// Bob restores on a separate connection; any other vat is rejected.
const restored = bob.restore("server", sealedForBob);
```

Revoke issued references at any time with `registry.revoke(sturdyRef)`.

## Level 3: Three-party handoff

`Vat` coordinates a pluggable `VatNetwork` (`Provide`, `Accept`, `ThirdPartyCapDescriptor` / `thirdPartyHosted`, and `Disembargo`). When Alice introduces Bob to Carol's capability:

1. Alice sends `Provide` to Carol and returns a `thirdPartyHosted` descriptor to Bob.
2. Bob opens a direct connection to Carol on the `VatNetwork` and sends `Accept`.
3. Once disembargoed, Bob calls Carol directly and releases the vine through Alice — calls keep working even if Alice disconnects.
4. If a peer speaks only Level 1 or 2, `Vat` falls back cleanly to proxying through Alice.

Use `createMemoryVatCluster(names)` for deterministic in-process multi-vat tests, or implement `VatNetwork` over TLS/WebSockets for distributed deployments.

## Level 4: Capability equivalence (`Join`)

`joinCapabilities(a, b)` (and `vat.joinCapabilities([a, b, ...])`) runs the Cap'n Proto `Join` protocol to test whether capability references obtained along different paths resolve to the same underlying host capability without trusting intermediaries:

```ts
import { joinCapabilities } from "capnp-typescript/rpc";

const unified = await joinCapabilities(capFromBob, capFromCarol);
// Throws if the two capabilities do not originate from the same object.
```

## Transports

### Browser or Cloudflare Workers WebSocket

```ts
import { RpcConnection, webSocketCapnpTransport } from "capnp-typescript";

const socket = new WebSocket("wss://example.com/capnp");
const conn = new RpcConnection(webSocketCapnpTransport(socket, undefined, undefined, true));
```

Sets `binaryType = "arraybuffer"`, rejects text frames, enforces `maxMessageBytes`, and optionally enables packed framing (4th argument `true`).

### Node.js TCP, TLS, or Unix sockets

```ts
import net from "node:net";
import { RpcConnection } from "capnp-typescript";
import { streamCapnpTransport } from "capnp-typescript/node";

const socket = net.createConnection({ host: "127.0.0.1", port: 9000 });
const conn = new RpcConnection(streamCapnpTransport(socket, undefined, true));
```

Pass a custom `StreamFraming` object (`{ inspect, encode, decode }`) as the third argument for stateless codecs such as Zstandard.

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
