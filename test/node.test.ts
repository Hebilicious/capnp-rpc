import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { ObjectSize, utils } from "capnp-es";
import { WebSocket, WebSocketServer } from "ws";

import { nodeWebSocketCapnpTransport, streamCapnpTransport } from "../src/node.ts";
import { initStructAtPtr, readRootStruct, RpcConnection } from "../src/rpc.ts";
import type { RpcCapability } from "../src/rpc.ts";

const ECHO_IFACE = 0xdeadbeef0001n;

const echoCap: RpcCapability = {
  call: (_iface, _method, params) => {
    const text = utils.getText(0, readRootStruct(params));
    return {
      build: (root) => {
        const out = initStructAtPtr(root, new ObjectSize(0, 1));
        utils.setText(0, `node:${text}`, out);
      },
    };
  },
};

for (const packed of [false, true] as const) {
  test(`streamCapnpTransport round-trips RPC over TCP (packed=${String(packed)})`, async () => {
    let serverConn: RpcConnection | undefined;
    const tcpServer = net.createServer((socket) => {
      serverConn = new RpcConnection(streamCapnpTransport(socket, undefined, packed), { bootstrap: echoCap });
    });
    await new Promise<void>((resolve) => tcpServer.listen(0, "127.0.0.1", resolve));
    const address = tcpServer.address();
    assert.ok(address !== null && typeof address === "object");

    const clientSocket = net.createConnection({ host: "127.0.0.1", port: address.port });
    await new Promise<void>((resolve, reject) => {
      clientSocket.once("connect", resolve);
      clientSocket.once("error", reject);
    });
    const clientConn = new RpcConnection(streamCapnpTransport(clientSocket, undefined, packed));

    try {
      const boot = clientConn.bootstrap();
      const res = await boot.call(ECHO_IFACE, 0, (root) => {
        const s = initStructAtPtr(root, new ObjectSize(0, 1));
        utils.setText(0, packed ? "packed-tcp" : "unpacked-tcp", s);
      }).promise;
      assert.equal(utils.getText(0, readRootStruct(res.content)), packed ? "node:packed-tcp" : "node:unpacked-tcp");
      res.release();
      boot.release();
    } finally {
      clientConn.close();
      serverConn?.close();
      await new Promise<void>((resolve) => tcpServer.close(() => resolve()));
    }
  });

  test(`nodeWebSocketCapnpTransport round-trips RPC over ws (packed=${String(packed)})`, async () => {
    let serverConn: RpcConnection | undefined;
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
    wss.on("connection", (ws) => {
      serverConn = new RpcConnection(nodeWebSocketCapnpTransport(ws, undefined, undefined, packed), { bootstrap: echoCap });
    });
    await new Promise<void>((resolve) => wss.once("listening", resolve));
    const address = wss.address();
    assert.ok(address !== null && typeof address === "object");

    const clientWs = new WebSocket(`ws://127.0.0.1:${address.port}`);
    await new Promise<void>((resolve, reject) => {
      clientWs.once("open", resolve);
      clientWs.once("error", reject);
    });
    const clientConn = new RpcConnection(nodeWebSocketCapnpTransport(clientWs, undefined, undefined, packed));

    try {
      const boot = clientConn.bootstrap();
      const res = await boot.call(ECHO_IFACE, 0, (root) => {
        const s = initStructAtPtr(root, new ObjectSize(0, 1));
        utils.setText(0, packed ? "packed-ws" : "unpacked-ws", s);
      }).promise;
      assert.equal(utils.getText(0, readRootStruct(res.content)), packed ? "node:packed-ws" : "node:unpacked-ws");
      res.release();
      boot.release();
    } finally {
      clientConn.close();
      serverConn?.close();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    }
  });
}
