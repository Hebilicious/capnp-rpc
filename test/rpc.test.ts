import assert from "node:assert/strict";
import { test } from "node:test";
import { Message, ObjectSize, utils } from "capnp-es";
import {
  Disembargo_Context_Which,
  Exception_Type,
  Message as RpcMessage,
  Message_Which,
  Return_Which,
} from "capnp-es/capnp/rpc";

import { decodeCapnpMessage, encodeCapnpFrame, memoryCapnpTransportPair } from "../src/framing.ts";
import {
  initStructAtPtr,
  readRootStruct,
  RpcConnection,
  RpcExceptionError,
  writeInterfaceField,
} from "../src/rpc.ts";
import type { RpcCapability } from "../src/rpc.ts";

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
      const text = utils.getText(0, readRootStruct(params));
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          utils.setText(0, `echo:${text}`, out);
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
      utils.setText(0, "pipelined", p);
    });

    const echoRes = await echoCall.promise;
    assert.equal(utils.getText(0, readRootStruct(echoRes.content)), "echo:pipelined");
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
    const msg = decodeCapnpMessage(frame).getRoot(RpcMessage);
    if (msg.which() === Message_Which.BOOTSTRAP) {
      const qid = msg.bootstrap.questionId;
      const retMsg = new Message();
      const ret = retMsg.initRoot(RpcMessage)._initReturn();
      ret.answerId = qid;
      const results = ret._initResults();
      results._initCapTable(1).at(0).senderPromise = 10;
      utils.setInterfacePointer(0, results.content);
      peerTransport.send(encodeCapnpFrame(retMsg));

      const res1 = new Message();
      const r1 = res1.initRoot(RpcMessage)._initResolve();
      r1.promiseId = 10;
      r1._initCap().senderPromise = 11;
      peerTransport.send(encodeCapnpFrame(res1));

      const res2 = new Message();
      const r2 = res2.initRoot(RpcMessage)._initResolve();
      r2.promiseId = 11;
      r2._initCap().senderHosted = 12;
      peerTransport.send(encodeCapnpFrame(res2));
      queueMicrotask(() => resolveChainSent?.());
      return;
    }
    if (msg.which() === Message_Which.CALL) {
      const call = msg.call;
      assert.equal(call.target.importedCap, 12);
      sawTargetCall = true;
      const retMsg = new Message();
      const ret = retMsg.initRoot(RpcMessage)._initReturn();
      ret.answerId = call.questionId;
      const out = initStructAtPtr(ret._initResults().content, new ObjectSize(0, 1));
      utils.setText(0, "resolved-chain", out);
      peerTransport.send(encodeCapnpFrame(retMsg));
      return;
    }
    if (msg.which() === Message_Which.RELEASE) {
      releasedIds.push(msg.release.id);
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
    assert.equal(utils.getText(0, readRootStruct(res.content)), "resolved-chain");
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
          utils.setText(0, "from-receiver-answer", out);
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
    const msg = decodeCapnpMessage(frame).getRoot(RpcMessage);
    if (msg.which() === Message_Which.BOOTSTRAP) {
      peerBootstrapQid = msg.bootstrap.questionId;
      const bootReq = new Message();
      bootReq.initRoot(RpcMessage)._initBootstrap().questionId = 100;
      peerTransport.send(encodeCapnpFrame(bootReq));

      const facReq = new Message();
      const call = facReq.initRoot(RpcMessage)._initCall();
      call.questionId = 101;
      call.interfaceId = IFACE_FACTORY;
      call.methodId = 0;
      call._initTarget()._initPromisedAnswer().questionId = 100;
      call._initSendResultsTo().caller = true;
      initStructAtPtr(call._initParams().content, new ObjectSize(0, 0));
      peerTransport.send(encodeCapnpFrame(facReq));
      return;
    }
    if (msg.which() === Message_Which.RETURN && msg.return.answerId === 101 && !sawLocalFactoryReturn) {
      sawLocalFactoryReturn = true;
      const retMsg = new Message();
      const ret = retMsg.initRoot(RpcMessage)._initReturn();
      ret.answerId = peerBootstrapQid;
      const results = ret._initResults();
      results._initCapTable(1).at(0).senderPromise = 20;
      utils.setInterfacePointer(0, results.content);
      peerTransport.send(encodeCapnpFrame(retMsg));

      const resMsg = new Message();
      const res = resMsg.initRoot(RpcMessage)._initResolve();
      res.promiseId = 20;
      const ra = res._initCap()._initReceiverAnswer();
      ra.questionId = 101;
      ra._initTransform(1).at(0).getPointerField = 0;
      peerTransport.send(encodeCapnpFrame(resMsg));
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
    assert.equal(utils.getText(0, readRootStruct(res.content)), "from-receiver-answer");
    res.release();
    boot.release();
  } finally {
    client.close();
    peerTransport.close();
  }
});

test("RpcConnection rejects unsupported PromisedAnswer.Op transform discriminants with UNIMPLEMENTED", async () => {
  const [peerTransport, serverTransport] = memoryCapnpTransportPair();
  const server = new RpcConnection(serverTransport, {
    bootstrap: {
      call: () => ({ build: (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); } }),
    },
  });

  const returnPromise = new Promise<{ readonly which: Return_Which; readonly type?: Exception_Type; readonly reason?: string }>((resolve) => {
    peerTransport.onFrame((frame) => {
      const msg = decodeCapnpMessage(frame).getRoot(RpcMessage);
      if (msg.which() === Message_Which.RETURN && msg.return.answerId === 2) {
        const ret = msg.return;
        if (ret.which() === Return_Which.EXCEPTION) {
          resolve({ which: ret.which(), type: ret.exception.type, reason: ret.exception.reason });
        } else {
          resolve({ which: ret.which() });
        }
      }
    });
  });

  try {
    const bootReq = new Message();
    bootReq.initRoot(RpcMessage)._initBootstrap().questionId = 1;
    peerTransport.send(encodeCapnpFrame(bootReq));

    const badCall = new Message();
    const call = badCall.initRoot(RpcMessage)._initCall();
    call.questionId = 2;
    call.interfaceId = 0x9999n;
    call.methodId = 0;
    const pa = call._initTarget()._initPromisedAnswer();
    pa.questionId = 1;
    const ops = pa._initTransform(1);
    utils.setUint16(0, 7, ops.at(0));
    call._initSendResultsTo().caller = true;
    initStructAtPtr(call._initParams().content, new ObjectSize(0, 0));
    peerTransport.send(encodeCapnpFrame(badCall));

    const result = await returnPromise;
    assert.equal(result.which, Return_Which.EXCEPTION);
    assert.equal(result.type, Exception_Type.UNIMPLEMENTED);
    assert.match(result.reason ?? "", /Unsupported PromisedAnswer\.Op/u);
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
        utils.setText(0, "still-answered", s);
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
    assert.equal(utils.getText(0, readRootStruct(childRes.content)), "still-answered");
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
      const msg = decodeCapnpMessage(frame).getRoot(RpcMessage);
      if (msg.which() === Message_Which.RETURN && msg.return.answerId === 1) {
        bootExportId = msg.return.results.capTable.at(0).senderHosted;
        bootReadyResolve?.();
      }
      if (msg.which() === Message_Which.DISEMBARGO && msg.disembargo.context.which() === Disembargo_Context_Which.RECEIVER_LOOPBACK) {
        resolve(msg.disembargo.context.receiverLoopback);
      }
    });
  });

  const bootMsg = new Message();
  bootMsg.initRoot(RpcMessage)._initBootstrap().questionId = 1;
  peerTransport.send(encodeCapnpFrame(bootMsg));
  await bootReady;

  const embMsg = new Message();
  const emb = embMsg.initRoot(RpcMessage)._initDisembargo();
  emb._initContext().senderLoopback = 42;
  emb._initTarget().importedCap = bootExportId;
  peerTransport.send(encodeCapnpFrame(embMsg));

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
      const msg = decodeCapnpMessage(frame).getRoot(RpcMessage);
      if (msg.which() === Message_Which.ABORT) resolve(msg.abort.reason);
    });
  });
  const server = new RpcConnection(serverTransport);
  const embMsg = new Message();
  const emb = embMsg.initRoot(RpcMessage)._initDisembargo();
  emb._initContext().senderLoopback = 7;
  emb._initTarget().importedCap = 999;
  peerTransport.send(encodeCapnpFrame(embMsg));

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
    const msg = decodeCapnpMessage(frame).getRoot(RpcMessage);
    if (msg.which() === Message_Which.BOOTSTRAP) {
      const ret = new Message();
      const r = ret.initRoot(RpcMessage)._initReturn();
      r.answerId = msg.bootstrap.questionId;
      const res = r._initResults();
      res._initCapTable(1).at(0).senderHosted = 1;
      utils.setInterfacePointer(0, res.content);
      peerTransport.send(encodeCapnpFrame(ret));
    } else if (msg.which() === Message_Which.FINISH && msg.finish.questionId === 2) {
      sawFinish = true;
      finishResolve?.();
    } else if (msg.which() === Message_Which.RELEASE) {
      releases.push(msg.release.id);
    }
  });

  const client = new RpcConnection(clientTransport);
  try {
    const boot = client.bootstrap();
    const call = boot.call(0x1n, 0, (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); });
    call.cancel();
    await finishSeen;
    assert.equal(sawFinish, true);

    const lateRet = new Message();
    const r = lateRet.initRoot(RpcMessage)._initReturn();
    r.answerId = call.questionId;
    const res = r._initResults();
    res._initCapTable(1).at(0).senderHosted = 77;
    utils.setInterfacePointer(0, res.content);
    peerTransport.send(encodeCapnpFrame(lateRet));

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
            utils.setText(0, "pong", s);
          },
        };
      }
      const passed = ctx.getCap(0);
      assert.ok(passed !== null, "expected promised boot cap parameter");
      const pong = await passed.call(IFACE, 1, (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); }).promise;
      receivedCapWorks = utils.getText(0, readRootStruct(pong.content)) === "pong";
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
    const msg = decodeCapnpMessage(frame).getRoot(RpcMessage);
    if (msg.which() === Message_Which.BOOTSTRAP) {
      const ret = new Message();
      const r = ret.initRoot(RpcMessage)._initReturn();
      r.answerId = msg.bootstrap.questionId;
      const res = r._initResults();
      res._initCapTable(1).at(0).senderPromise = 50;
      utils.setInterfacePointer(0, res.content);
      peerTransport.send(encodeCapnpFrame(ret));
    } else if (msg.which() === Message_Which.RELEASE) {
      releases.push({ id: msg.release.id, count: msg.release.referenceCount });
      if (msg.release.id === 50) {
        const lateResolve = new Message();
        const res = lateResolve.initRoot(RpcMessage)._initResolve();
        res.promiseId = 50;
        res._initCap().senderHosted = 51;
        peerTransport.send(encodeCapnpFrame(lateResolve));
      } else if (msg.release.id === 51) {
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
      call: () => { throw new RpcExceptionError("server-fail", Exception_Type.FAILED); },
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
    const msg = decodeCapnpMessage(frame).getRoot(RpcMessage);
    if (msg.which() === Message_Which.BOOTSTRAP) {
      const ret = new Message();
      const r = ret.initRoot(RpcMessage)._initReturn();
      r.answerId = msg.bootstrap.questionId;
      const res = r._initResults();
      res._initCapTable(1).at(0).senderHosted = 1;
      utils.setInterfacePointer(0, res.content);
      p2.send(encodeCapnpFrame(ret));
    }
  });
  const tightClient = new RpcConnection(c2, { limits: { nestingLimit: 2 } });
  try {
    const boot = tightClient.bootstrap();
    const call = boot.call(0x1n, 0, (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); });
    await assert.rejects(call.promise, /depth|exceeded|closed/iu);
    boot.release();
  } finally {
    tightClient.close();
    p2.close();
  }
});
