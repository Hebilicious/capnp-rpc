import assert from "node:assert/strict";
import { test } from "node:test";

import { memoryCapnpTransportPair } from "../src/framing.ts";
import {
  RpcExceptionType,
  RpcMessageWhich,
  decodeRpcMessage,
  encodeRpcMessage,
} from "../src/rpc-schema.ts";
import {
  Exception_Type,
  initStructAtPtr,
  readRootStruct,
  RpcConnection,
  RpcExceptionError,
  writeInterfaceField,
} from "../src/rpc.ts";
import type { RpcCapability } from "../src/rpc.ts";
import { Message, ObjectSize } from "../src/wire.ts";

test("RpcConnection supports 1-RTT promise pipelining and releases exported capabilities cleanly", async () => {
  const IFACE_FACTORY = 0x1111222233334444n;
  const IFACE_WORKER = 0x5555666677778888n;
  let workerReleased = false;
  let releaseResolve: (() => void) | undefined;
  const releasedPromise = new Promise<void>((resolve) => {
    releaseResolve = resolve;
  });

  const workerCap: RpcCapability = {
    call: (ifaceId, methodId, params) => {
      assert.equal(ifaceId, IFACE_WORKER);
      assert.equal(methodId, 0);
      const text = readRootStruct(params).getText(0);
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          out.setText(0, `echo:${text}`);
        },
      };
    },
    onRelease: () => {
      workerReleased = true;
      releaseResolve?.();
    },
  };

  const factoryCap: RpcCapability = {
    call: (ifaceId, methodId) => {
      assert.equal(ifaceId, IFACE_FACTORY);
      assert.equal(methodId, 0);
      return {
        build: (root, exportCap) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          writeInterfaceField(out, 0, exportCap(workerCap));
        },
      };
    },
  };

  const [clientTransport, serverTransport] = memoryCapnpTransportPair();
  const server = new RpcConnection(serverTransport, { bootstrap: factoryCap });
  const client = new RpcConnection(clientTransport);

  try {
    const boot = client.bootstrap();
    const factoryCall = boot.call(IFACE_FACTORY, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    });
    const pipelinedWorker = factoryCall.pipeline(0);
    const echoCall = pipelinedWorker.call(IFACE_WORKER, 0, (root) => {
      const p = initStructAtPtr(root, new ObjectSize(0, 1));
      p.setText(0, "pipelined");
    });

    const echoRes = await echoCall.promise;
    assert.equal(readRootStruct(echoRes.content).getText(0), "echo:pipelined");
    const factoryRes = await factoryCall.promise;
    echoRes.release();
    pipelinedWorker.release();
    factoryRes.release();
    boot.release();

    await releasedPromise;
    assert.equal(workerReleased, true);
  } finally {
    client.close();
    server.close();
  }
});

test("RpcConnection resolves Resolve.cap senderPromise chains and releases every forwarded import", async () => {
  const IFACE_TARGET = 0x2222333344445555n;
  const [clientTransport, peerTransport] = memoryCapnpTransportPair();
  const releasedIds: number[] = [];
  let sawTargetCall = false;
  let resolveChainSent: (() => void) | undefined;
  const chainSent = new Promise<void>((resolve) => {
    resolveChainSent = resolve;
  });
  let resolveAllReleased: (() => void) | undefined;
  const allReleased = new Promise<void>((resolve) => {
    resolveAllReleased = resolve;
  });

  peerTransport.onFrame((frame) => {
    const { body } = decodeRpcMessage(frame);
    if (body.kind === "bootstrap") {
      peerTransport.send(encodeRpcMessage({
        kind: "return",
        ret: {
          answerId: body.bootstrap.questionId,
          body: {
            kind: "results",
            payload: {
              content: (p) => p.setCapabilityIndex(0),
              capTable: [{ kind: "senderPromise", id: 10 }],
            },
          },
        },
      }));
      peerTransport.send(encodeRpcMessage({
        kind: "resolve",
        resolve: {
          promiseId: 10,
          body: { kind: "cap", descriptor: { kind: "senderPromise", id: 11 } },
        },
      }));
      peerTransport.send(encodeRpcMessage({
        kind: "resolve",
        resolve: {
          promiseId: 11,
          body: { kind: "cap", descriptor: { kind: "senderHosted", id: 12 } },
        },
      }));
      queueMicrotask(() => resolveChainSent?.());
      return;
    }
    if (body.kind === "call") {
      assert.equal(body.call.target.kind, "importedCap");
      if (body.call.target.kind === "importedCap") {
        assert.equal(body.call.target.id, 12);
      }
      sawTargetCall = true;
      peerTransport.send(encodeRpcMessage({
        kind: "return",
        ret: {
          answerId: body.call.questionId,
          body: {
            kind: "results",
            payload: {
              content: (root) => {
                const out = initStructAtPtr(root, new ObjectSize(0, 1));
                out.setText(0, "resolved-chain");
              },
            },
          },
        },
      }));
      return;
    }
    if (body.kind === "release") {
      releasedIds.push(body.release.id);
      if (releasedIds.length >= 3) resolveAllReleased?.();
    }
  });

  const client = new RpcConnection(clientTransport);
  try {
    const boot = client.bootstrap();
    await chainSent;
    const call = boot.call(IFACE_TARGET, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    });
    const res = await call.promise;
    assert.equal(sawTargetCall, true);
    assert.equal(readRootStruct(res.content).getText(0), "resolved-chain");
    res.release();
    boot.release();
    await allReleased;
    assert.deepEqual([...releasedIds].sort((a, b) => a - b), [10, 11, 12]);
  } finally {
    client.close();
    peerTransport.close();
  }
});

test("RpcConnection resolves Resolve.cap receiverAnswer to local capability", async () => {
  const IFACE_FACTORY = 0x3333444455556666n;
  const IFACE_LOCAL = 0x4444555566667777n;
  let localCalls = 0;

  const localWorker: RpcCapability = {
    call: (ifaceId, methodId) => {
      assert.equal(ifaceId, IFACE_LOCAL);
      assert.equal(methodId, 0);
      localCalls += 1;
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          out.setText(0, "from-receiver-answer");
        },
      };
    },
  };

  const localFactory: RpcCapability = {
    call: (ifaceId) => {
      assert.equal(ifaceId, IFACE_FACTORY);
      return {
        build: (root, exportCap) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          writeInterfaceField(out, 0, exportCap(localWorker));
        },
      };
    },
  };

  const [clientTransport, peerTransport] = memoryCapnpTransportPair();
  let peerBootstrapQid = 0;
  let sawLocalFactoryReturn = false;
  let resolveAnswerSent: (() => void) | undefined;
  const answerSent = new Promise<void>((resolve) => {
    resolveAnswerSent = resolve;
  });

  peerTransport.onFrame((frame) => {
    const { body } = decodeRpcMessage(frame);
    if (body.kind === "bootstrap") {
      peerBootstrapQid = body.bootstrap.questionId;
      peerTransport.send(encodeRpcMessage({
        kind: "bootstrap",
        bootstrap: { questionId: 100 },
      }));
      peerTransport.send(encodeRpcMessage({
        kind: "call",
        call: {
          questionId: 101,
          interfaceId: IFACE_FACTORY,
          methodId: 0,
          target: { kind: "promisedAnswer", answer: { questionId: 100, transform: [] } },
          params: { content: (p) => { initStructAtPtr(p, new ObjectSize(0, 0)); } },
        },
      }));
      return;
    }
    if (body.kind === "return" && body.ret.answerId === 101 && !sawLocalFactoryReturn) {
      sawLocalFactoryReturn = true;
      peerTransport.send(encodeRpcMessage({
        kind: "return",
        ret: {
          answerId: peerBootstrapQid,
          body: {
            kind: "results",
            payload: {
              content: (p) => p.setCapabilityIndex(0),
              capTable: [{ kind: "senderPromise", id: 20 }],
            },
          },
        },
      }));
      peerTransport.send(encodeRpcMessage({
        kind: "resolve",
        resolve: {
          promiseId: 20,
          body: {
            kind: "cap",
            descriptor: {
              kind: "receiverAnswer",
              answer: { questionId: 101, transform: [{ kind: "getPointerField", field: 0 }] },
            },
          },
        },
      }));
      queueMicrotask(() => resolveAnswerSent?.());
    }
  });

  const client = new RpcConnection(clientTransport, { bootstrap: localFactory });
  try {
    const boot = client.bootstrap();
    await answerSent;
    const call = boot.call(IFACE_LOCAL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    });
    const res = await call.promise;
    assert.equal(localCalls, 1);
    assert.equal(readRootStruct(res.content).getText(0), "from-receiver-answer");
    res.release();
    boot.release();
  } finally {
    client.close();
    peerTransport.close();
  }
});

test("RpcConnection aborts on malformed PromisedAnswer.Op transform discriminants", async () => {
  const [peerTransport, serverTransport] = memoryCapnpTransportPair();
  const server = new RpcConnection(serverTransport, {
    bootstrap: {
      call: () => ({ build: (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); } }),
    },
  });

  const abortPromise = new Promise<string>((resolve) => {
    peerTransport.onFrame((frame) => {
      const { body } = decodeRpcMessage(frame);
      if (body.kind === "abort") {
        resolve(body.exception.reason);
      }
    });
  });

  try {
    peerTransport.send(encodeRpcMessage({
      kind: "bootstrap",
      bootstrap: { questionId: 1 },
    }));

    const badMsg = new Message();
    const root = badMsg.initRootStruct(ObjectSize.fromWords(1, 1));
    root.setUint16(0, RpcMessageWhich.CALL);
    const call = root.initStruct(0, ObjectSize.fromWords(3, 3));
    call.setUint32(0, 2);
    call.setUint64(8, 0x9999n);
    call.setUint16(4, 0);
    const target = call.initStruct(0, ObjectSize.fromWords(1, 1));
    target.setUint16(4, 1);
    const pa = target.initStruct(0, ObjectSize.fromWords(1, 1));
    pa.setUint32(0, 1);
    const ops = pa.initCompositeList(0, 1, ObjectSize.fromWords(1, 0));
    ops.getStruct(0).setUint16(0, 7);
    const payload = call.initStruct(1, ObjectSize.fromWords(0, 2));
    payload.initStruct(0, new ObjectSize(0, 0));
    peerTransport.send(badMsg.toBytes());

    const reason = await abortPromise;
    assert.match(reason, /Unknown PromisedAnswer\.Op discriminant 7/u);
  } finally {
    peerTransport.close();
    server.close();
  }
});

test("RpcConnection handles early Finish without leaking exported result caps or dropping queued pipelined calls", async () => {
  const IFACE_FACTORY = 0x1001n;
  const IFACE_CHILD = 0x1002n;
  let releaseHandler: (() => void) | undefined;
  let childReleased = false;
  let childReleaseResolve: (() => void) | undefined;
  const childReleasedPromise = new Promise<void>((resolve) => {
    childReleaseResolve = resolve;
  });

  const childCap: RpcCapability = {
    call: () => ({
      build: (root) => {
        const s = initStructAtPtr(root, new ObjectSize(0, 1));
        s.setText(0, "still-answered");
      },
    }),
    onRelease: () => {
      childReleased = true;
      childReleaseResolve?.();
    },
  };

  let handlerStartedResolve: (() => void) | undefined;
  const handlerStarted = new Promise<void>((resolve) => {
    handlerStartedResolve = resolve;
  });

  const factoryCap: RpcCapability = {
    call: async (_iface, _method, _params, ctx) => {
      await new Promise<void>((resolve) => {
        releaseHandler = resolve;
        handlerStartedResolve?.();
        ctx.signal.addEventListener("abort", () => {}, { once: true });
      });
      return {
        build: (root, exportCap) => {
          const s = initStructAtPtr(root, new ObjectSize(0, 1));
          writeInterfaceField(s, 0, exportCap(childCap));
        },
      };
    },
  };

  const [clientTransport, serverTransport] = memoryCapnpTransportPair();
  const server = new RpcConnection(serverTransport, { bootstrap: factoryCap });
  const client = new RpcConnection(clientTransport);

  try {
    const boot = client.bootstrap();
    const factoryCall = boot.call(IFACE_FACTORY, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    });
    const pipelined = factoryCall.pipeline(0);
    const childCall = pipelined.call(IFACE_CHILD, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    });

    await handlerStarted;
    factoryCall.cancel();
    releaseHandler?.();

    const childRes = await childCall.promise;
    assert.equal(readRootStruct(childRes.content).getText(0), "still-answered");
    childRes.release();
    pipelined.release();
    boot.release();

    await childReleasedPromise;
    assert.equal(childReleased, true);
  } finally {
    client.close();
    server.close();
  }
});

test("RpcConnection echoes valid Disembargo senderLoopback and propagates Abort reason", async () => {
  const [peerTransport, serverTransport] = memoryCapnpTransportPair();
  let serverCloseErr: Error | undefined;
  const serverClosed = new Promise<void>((resolve) => {
    new RpcConnection(serverTransport, {
      bootstrap: {
        call: () => { throw new RpcExceptionError("boom", Exception_Type.FAILED); },
      },
      onClose: (err) => {
        serverCloseErr = err;
        resolve();
      },
    });
  });

  let bootExportId = 0;
  let bootReadyResolve: (() => void) | undefined;
  const bootReady = new Promise<void>((resolve) => {
    bootReadyResolve = resolve;
  });
  const loopback = new Promise<number>((resolve) => {
    peerTransport.onFrame((frame) => {
      const { body } = decodeRpcMessage(frame);
      if (body.kind === "return" && body.ret.answerId === 1 && body.ret.body.kind === "results") {
        const cap0 = body.ret.body.payload.capTable[0];
        if (cap0?.kind === "senderHosted") {
          bootExportId = cap0.id;
          bootReadyResolve?.();
        }
      }
      if (body.kind === "disembargo" && body.disembargo.context.kind === "receiverLoopback") {
        resolve(body.disembargo.context.embargoId);
      }
    });
  });

  peerTransport.send(encodeRpcMessage({
    kind: "bootstrap",
    bootstrap: { questionId: 1 },
  }));
  await bootReady;

  peerTransport.send(encodeRpcMessage({
    kind: "disembargo",
    disembargo: {
      target: { kind: "importedCap", id: bootExportId },
      context: { kind: "senderLoopback", embargoId: 42 },
    },
  }));

  const echoed = await loopback;
  assert.equal(echoed, 42);

  const peerConn = new RpcConnection(peerTransport);
  peerConn.abort("shutting down", Exception_Type.OVERLOADED);

  await serverClosed;
  assert.ok(serverCloseErr instanceof RpcExceptionError);
  assert.equal(serverCloseErr.rpcType, Exception_Type.OVERLOADED);
  assert.equal(serverCloseErr.message, "shutting down");
});

test("RpcConnection aborts on Disembargo targeting unknown export", async () => {
  const [peerTransport, serverTransport] = memoryCapnpTransportPair();
  const abortReceived = new Promise<string>((resolve) => {
    peerTransport.onFrame((frame) => {
      const { body } = decodeRpcMessage(frame);
      if (body.kind === "abort") resolve(body.exception.reason);
    });
  });
  const server = new RpcConnection(serverTransport);
  peerTransport.send(encodeRpcMessage({
    kind: "disembargo",
    disembargo: {
      target: { kind: "importedCap", id: 999 },
      context: { kind: "senderLoopback", embargoId: 7 },
    },
  }));

  assert.match(await abortReceived, /Unknown Disembargo target export 999/u);
  peerTransport.close();
  server.close();
});

test("RpcConnection does not double-release caps after cancel + late Return.results", async () => {
  const [clientTransport, peerTransport] = memoryCapnpTransportPair();
  const releases: number[] = [];
  let sawFinish = false;
  let finishResolve: (() => void) | undefined;
  const finishSeen = new Promise<void>((resolve) => { finishResolve = resolve; });

  peerTransport.onFrame((frame) => {
    const { body } = decodeRpcMessage(frame);
    if (body.kind === "bootstrap") {
      peerTransport.send(encodeRpcMessage({
        kind: "return",
        ret: {
          answerId: body.bootstrap.questionId,
          body: {
            kind: "results",
            payload: {
              content: (p) => p.setCapabilityIndex(0),
              capTable: [{ kind: "senderHosted", id: 1 }],
            },
          },
        },
      }));
    } else if (body.kind === "finish" && body.finish.questionId === 2) {
      sawFinish = true;
      finishResolve?.();
    } else if (body.kind === "release") {
      releases.push(body.release.id);
    }
  });

  const client = new RpcConnection(clientTransport);
  try {
    const boot = client.bootstrap();
    const call = boot.call(0x1n, 0, (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); });
    call.cancel();
    await finishSeen;
    assert.equal(sawFinish, true);

    peerTransport.send(encodeRpcMessage({
      kind: "return",
      ret: {
        answerId: call.questionId,
        body: {
          kind: "results",
          payload: {
            content: (p) => p.setCapabilityIndex(0),
            capTable: [{ kind: "senderHosted", id: 77 }],
          },
        },
      },
    }));

    await assert.rejects(call.promise, /Call canceled/u);
    assert.deepEqual(releases, []);
    boot.release();
  } finally {
    client.close();
    peerTransport.close();
  }
});

test("RpcConnection serializes promised bootstrap refs as receiverAnswer parameters", async () => {
  const IFACE = 0x7777n;
  let receivedCapWorks = false;
  const serverCap: RpcCapability = {
    call: async (_iface, methodId, _params, ctx) => {
      if (methodId === 1) {
        return {
          build: (root) => {
            const s = initStructAtPtr(root, new ObjectSize(0, 1));
            s.setText(0, "pong");
          },
        };
      }
      const passed = ctx.getCap(0);
      assert.ok(passed !== null, "expected promised boot cap parameter");
      const pong = await passed.call(IFACE, 1, (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); }).promise;
      receivedCapWorks = readRootStruct(pong.content).getText(0) === "pong";
      pong.release();
      passed.release();
      return { build: (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); } };
    },
  };

  const [clientTransport, serverTransport] = memoryCapnpTransportPair();
  const server = new RpcConnection(serverTransport, { bootstrap: serverCap });
  const client = new RpcConnection(clientTransport);
  try {
    const boot = client.bootstrap();
    const call = boot.call(IFACE, 0, (root, addCap) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      writeInterfaceField(s, 0, addCap(boot));
    });
    const res = await call.promise;
    assert.equal(receivedCapWorks, true);
    res.release();
    boot.release();
  } finally {
    client.close();
    server.close();
  }
});

test("RpcConnection releases capabilities delivered by late Resolve for an already-released promise", async () => {
  const [clientTransport, peerTransport] = memoryCapnpTransportPair();
  const releases: { readonly id: number; readonly count: number }[] = [];
  let releaseDoneResolve: (() => void) | undefined;
  const releaseDone = new Promise<void>((resolve) => { releaseDoneResolve = resolve; });

  peerTransport.onFrame((frame) => {
    const { body } = decodeRpcMessage(frame);
    if (body.kind === "bootstrap") {
      peerTransport.send(encodeRpcMessage({
        kind: "return",
        ret: {
          answerId: body.bootstrap.questionId,
          body: {
            kind: "results",
            payload: {
              content: (p) => p.setCapabilityIndex(0),
              capTable: [{ kind: "senderPromise", id: 50 }],
            },
          },
        },
      }));
    } else if (body.kind === "release") {
      releases.push({ id: body.release.id, count: body.release.referenceCount });
      if (body.release.id === 50) {
        peerTransport.send(encodeRpcMessage({
          kind: "resolve",
          resolve: {
            promiseId: 50,
            body: { kind: "cap", descriptor: { kind: "senderHosted", id: 51 } },
          },
        }));
      } else if (body.release.id === 51) {
        releaseDoneResolve?.();
      }
    }
  });

  const client = new RpcConnection(clientTransport);
  try {
    const boot = client.bootstrap();
    await new Promise<void>((resolve) => queueMicrotask(() => queueMicrotask(resolve)));
    boot.release();
    await releaseDone;
    assert.deepEqual(releases, [{ id: 50, count: 1 }, { id: 51, count: 1 }]);
  } finally {
    client.close();
    peerTransport.close();
  }
});

test("RpcConnection rejects pending call cleanly on Return depth limit error and avoids unhandled rejection with AbortSignal", async () => {
  const [clientTransport, serverTransport] = memoryCapnpTransportPair();
  const server = new RpcConnection(serverTransport, {
    bootstrap: {
      call: () => { throw new RpcExceptionError("server-fail", RpcExceptionType.FAILED); },
    },
  });
  const client = new RpcConnection(clientTransport);
  let unhandled: unknown;
  const onUnhandled = (reason: unknown) => { unhandled = reason; };
  process.on("unhandledRejection", onUnhandled);
  try {
    const ac = new AbortController();
    const boot = client.bootstrap();
    const call = boot.call(0x1n, 0, (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); }, { signal: ac.signal });
    await assert.rejects(call.promise, /server-fail/u);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(unhandled, undefined);
    boot.release();
  } finally {
    process.off("unhandledRejection", onUnhandled);
    client.close();
    server.close();
  }

  const [c2, p2] = memoryCapnpTransportPair();
  p2.onFrame((frame) => {
    const { body } = decodeRpcMessage(frame);
    if (body.kind === "bootstrap") {
      p2.send(encodeRpcMessage({
        kind: "return",
        ret: {
          answerId: body.bootstrap.questionId,
          body: {
            kind: "results",
            payload: {
              content: (p) => p.setCapabilityIndex(0),
              capTable: [{ kind: "senderHosted", id: 1 }],
            },
          },
        },
      }));
    }
  });
  const tightClient = new RpcConnection(c2, { limits: { nestingLimit: 2 } });
  try {
    const boot = tightClient.bootstrap();
    const call = boot.call(0x1n, 0, (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); });
    await assert.rejects(call.promise, /depth|nesting|exceeded|closed/iu);
    boot.release();
  } finally {
    tightClient.close();
    p2.close();
  }
});
