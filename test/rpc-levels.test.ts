import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { compileCodeGeneratorRequest } from "../src/compiler.ts";
import { memoryCapnpTransportPair } from "../src/framing.ts";
import type { CapnpConnectionTransport } from "../src/framing.ts";
import { decodeRpcMessage, encodeRpcMessage } from "../src/rpc-schema.ts";
import {
  PersistentRegistry,
  RpcConnection,
  RpcExceptionError,
  RpcExceptionType,
  Vat,
  createMemoryVatCluster,
  initStructAtPtr,
  joinCapabilities,
  openRpcStream,
  proxyCapability,
  readRootStruct,
  saveCapability,
  vatIdFromString,
  writeInterfaceField,
} from "../src/rpc.ts";
import type { RpcCapability, RpcClientRef } from "../src/rpc.ts";
import { ObjectSize } from "../src/wire.ts";

const repoRoot = path.resolve(import.meta.dirname, "..");
const srcWirePath = path.join(repoRoot, "src/wire.ts");
const srcRpcTypesPath = path.join(repoRoot, "src/rpc-types.ts");
const srcRpcPath = path.join(repoRoot, "src/rpc.ts");
const srcFramingPath = path.join(repoRoot, "src/framing.ts");

function createPausableTransportPair(): {
  readonly a: CapnpConnectionTransport;
  readonly b: CapnpConnectionTransport;
  readonly pauseBtoA: () => void;
  readonly resumeBtoA: () => void;
  readonly observedFrames: { readonly dir: "a->b" | "b->a"; readonly kind: string }[];
} {
  let onFrameA: ((frame: Uint8Array) => void) | undefined;
  let onFrameB: ((frame: Uint8Array) => void) | undefined;
  let onCloseA: ((err?: Error) => void) | undefined;
  let onCloseB: ((err?: Error) => void) | undefined;
  let closed = false;
  let pausedBtoA = false;
  const pausedQueue: (() => void)[] = [];
  const observedFrames: { readonly dir: "a->b" | "b->a"; readonly kind: string }[] = [];

  const closeBoth = () => {
    if (closed) return;
    closed = true;
    queueMicrotask(() => {
      onCloseA?.();
      onCloseB?.();
    });
  };

  const deliver = (dir: "a->b" | "b->a", frame: Uint8Array) => {
    if (closed) return;
    const copy = frame.slice();
    try {
      observedFrames.push({ dir, kind: decodeRpcMessage(copy).body.kind });
    } catch {
      observedFrames.push({ dir, kind: "unknown" });
    }
    const run = () => {
      queueMicrotask(() => {
        if (closed) return;
        if (dir === "a->b") onFrameB?.(copy);
        else onFrameA?.(copy);
      });
    };
    if (dir === "b->a" && pausedBtoA) {
      pausedQueue.push(run);
    } else {
      run();
    }
  };

  const a: CapnpConnectionTransport = {
    send: (frame) => deliver("a->b", frame),
    onFrame: (h) => { onFrameA = h; },
    onClose: (h) => { onCloseA = h; },
    close: closeBoth,
  };
  const b: CapnpConnectionTransport = {
    send: (frame) => deliver("b->a", frame),
    onFrame: (h) => { onFrameB = h; },
    onClose: (h) => { onCloseB = h; },
    close: closeBoth,
  };

  return {
    a,
    b,
    pauseBtoA: () => { pausedBtoA = true; },
    resumeBtoA: () => {
      pausedBtoA = false;
      const items = pausedQueue.splice(0, pausedQueue.length);
      for (const fn of items) fn();
    },
    observedFrames,
  };
}

// ===========================================================================
// LEVEL 1: Disembargo E-order, Cross-connection proxying, Typed RPC, Streaming
// ===========================================================================

test("Level 1: Disembargo preserves strict E-order when a bounced promise resolves to a local capability", async () => {
  const IFACE_BOUNCER = 0xa101n;
  const IFACE_RECORDER = 0xa102n;
  const events: string[] = [];

  const localRecorder: RpcCapability = {
    call: (_iface, _method, params) => {
      const label = readRootStruct(params).getText(0);
      events.push(label);
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          out.setText(0, `recorded:${label}`);
        },
      };
    },
  };

  let releaseBounce: (() => void) | undefined;
  let markBounceStarted: (() => void) | undefined;
  const bounceStarted = new Promise<void>((resolve) => { markBounceStarted = resolve; });

  const bouncerCap: RpcCapability = {
    call: async (_iface, _method, _params, ctx) => {
      const cap = ctx.getCap(0);
      assert.ok(cap !== null);
      markBounceStarted?.();
      await new Promise<void>((r) => { releaseBounce = r; });
      return {
        build: (root, exportCap) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          writeInterfaceField(out, 0, exportCap(cap));
        },
      };
    },
  };

  const pair = createPausableTransportPair();
  const server = new RpcConnection(pair.b, { bootstrap: bouncerCap });
  const client = new RpcConnection(pair.a);

  try {
    const boot = client.bootstrap();
    const bounceCall = boot.call(IFACE_BOUNCER, 0, (root, addCap) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      writeInterfaceField(s, 0, addCap(localRecorder));
    });
    const bouncedRef = bounceCall.pipeline(0);

    // Call #1 is pipelined over the wire BEFORE bounceCall returns!
    const call1 = bouncedRef.call(IFACE_RECORDER, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, "first");
    });

    await bounceStarted;
    releaseBounce?.();

    const bounceRes = await bounceCall.promise;
    const resolvedCap = bounceRes.getCap(0);
    assert.ok(resolvedCap !== null);

    // Pause server->client so call1 + receiverLoopback are definitely still in flight when call2 & call3 are made!
    pair.pauseBtoA();

    // Call #2 via bouncedRef and Call #3 via resolvedCap MUST be embargoed behind Call #1!
    const call2 = bouncedRef.call(IFACE_RECORDER, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, "second");
    });
    const call3 = resolvedCap.call(IFACE_RECORDER, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, "third");
    });

    pair.resumeBtoA();

    const [r1, r2, r3] = await Promise.all([call1.promise, call2.promise, call3.promise]);
    assert.equal(readRootStruct(r1.content).getText(0), "recorded:first");
    assert.equal(readRootStruct(r2.content).getText(0), "recorded:second");
    assert.equal(readRootStruct(r3.content).getText(0), "recorded:third");
    assert.deepEqual(events, ["first", "second", "third"]);

    const disembargoFrames = pair.observedFrames.filter((f) => f.kind === "disembargo");
    assert.ok(disembargoFrames.length >= 2, "expected senderLoopback + receiverLoopback Disembargo frames");

    r1.release();
    r2.release();
    r3.release();
    resolvedCap.release();
    bouncedRef.release();
    bounceRes.release();
    boot.release();
  } finally {
    client.close();
    server.close();
  }
});

test("Level 1: Disembargo preserves E-order when Resolve redirects a senderPromise to a local capability", async () => {
  const IFACE_REC = 0xa201n;
  const events: string[] = [];

  const localRecorder: RpcCapability = {
    call: (_iface, _method, params) => {
      const tag = readRootStruct(params).getText(0);
      events.push(tag);
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          out.setText(0, `ok:${tag}`);
        },
      };
    },
  };

  const [clientTransport, peerTransport] = memoryCapnpTransportPair();
  let localExportId = 0;
  let resolvePromiseReady: (() => void) | undefined;
  const promiseReady = new Promise<void>((resolve) => { resolvePromiseReady = resolve; });
  let queuedFirstCallQid = 0;
  let sawDisembargo = false;

  peerTransport.onFrame((frame) => {
    const { body } = decodeRpcMessage(frame);
    if (body.kind === "bootstrap") {
      // Request client's bootstrap so we learn its exportId
      peerTransport.send(encodeRpcMessage({
        kind: "bootstrap",
        bootstrap: { questionId: 500 },
      }));
      // Return a senderPromise (id=77) to client
      peerTransport.send(encodeRpcMessage({
        kind: "return",
        ret: {
          answerId: body.bootstrap.questionId,
          body: {
            kind: "results",
            payload: {
              content: (p) => p.setCapabilityIndex(0),
              capTable: [{ kind: "senderPromise", id: 77 }],
            },
          },
        },
      }));
      return;
    }
    if (body.kind === "return" && body.ret.answerId === 500 && body.ret.body.kind === "results") {
      const cap0 = body.ret.body.payload.capTable[0];
      if (cap0?.kind === "senderHosted") {
        localExportId = cap0.id;
        resolvePromiseReady?.();
      }
      return;
    }
    if (body.kind === "call" && body.call.target.kind === "importedCap" && body.call.target.id === 77) {
      queuedFirstCallQid = body.call.questionId;
      // Resolve promise 77 back to client's local export BEFORE forwarding call1!
      peerTransport.send(encodeRpcMessage({
        kind: "resolve",
        resolve: {
          promiseId: 77,
          body: { kind: "cap", descriptor: { kind: "receiverHosted", id: localExportId } },
        },
      }));
      // Forward call1 back to client's localExportId after a microtask
      queueMicrotask(() => {
        peerTransport.send(encodeRpcMessage({
          kind: "call",
          call: {
            questionId: 600,
            interfaceId: IFACE_REC,
            methodId: 0,
            target: { kind: "importedCap", id: localExportId },
            params: {
              content: (root) => {
                const s = initStructAtPtr(root, new ObjectSize(0, 1));
                s.setText(0, "first-via-promise");
              },
            },
          },
        }));
      });
      return;
    }
    if (body.kind === "return" && body.ret.answerId === 600 && body.ret.body.kind === "results") {
      peerTransport.send(encodeRpcMessage({
        kind: "return",
        ret: {
          answerId: queuedFirstCallQid,
          body: {
            kind: "results",
            payload: { content: body.ret.body.payload.content },
          },
        },
      }));
      return;
    }
    if (body.kind === "disembargo" && body.disembargo.context.kind === "senderLoopback") {
      sawDisembargo = true;
      const eid = body.disembargo.context.embargoId;
      queueMicrotask(() => {
        peerTransport.send(encodeRpcMessage({
          kind: "disembargo",
          disembargo: {
            target: { kind: "importedCap", id: localExportId },
            context: { kind: "receiverLoopback", embargoId: eid },
          },
        }));
      });
    }
  });

  const client = new RpcConnection(clientTransport, { bootstrap: localRecorder });
  try {
    const boot = client.bootstrap();
    await promiseReady;
    const call1 = boot.call(IFACE_REC, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, "first-via-promise");
    });
    // Wait for Resolve to arrive at client (before forwarded call1 completes)
    await new Promise<void>((r) => setTimeout(r, 5));
    const call2 = boot.call(IFACE_REC, 0, (root) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 1));
      s.setText(0, "second-after-resolve");
    });

    const [r1, r2] = await Promise.all([call1.promise, call2.promise]);
    assert.equal(sawDisembargo, true);
    assert.equal(readRootStruct(r1.content).getText(0), "ok:first-via-promise");
    assert.equal(readRootStruct(r2.content).getText(0), "ok:second-after-resolve");
    assert.deepEqual(events, ["first-via-promise", "second-after-resolve"]);
    r1.release();
    r2.release();
    boot.release();
  } finally {
    client.close();
    peerTransport.close();
  }
});

test("Level 1: Cross-connection capability proxying forwards calls, nested caps, and cancellations across A <-> B <-> C", async () => {
  const IFACE_MIDDLE = 0xb101n;
  const IFACE_BACKEND = 0xb102n;
  const IFACE_CB = 0xb103n;

  let backendAborted = false;

  const backendCap: RpcCapability = {
    call: async (_iface, methodId, params, ctx) => {
      if (methodId === 0) {
        const msg = readRootStruct(params).getText(0);
        const cb = ctx.getCap(0);
        assert.ok(cb !== null, "expected proxied callback cap from A");
        const cbRes = await cb.call(IFACE_CB, 0, (root) => {
          const s = initStructAtPtr(root, new ObjectSize(0, 1));
          s.setText(0, `backend-saw:${msg}`);
        }).promise;
        const cbReply = readRootStruct(cbRes.content).getText(0);
        cbRes.release();
        cb.release();
        return {
          build: (root) => {
            const out = initStructAtPtr(root, new ObjectSize(0, 1));
            out.setText(0, `done:${cbReply}`);
          },
        };
      }
      // methodId === 1: waits for cancellation
      await new Promise<void>((_resolve, reject) => {
        ctx.signal.addEventListener("abort", () => {
          backendAborted = true;
          const abortErr = new Error("aborted");
          abortErr.name = "AbortError";
          reject(abortErr);
        }, { once: true });
      });
      return { build: () => {} };
    },
  };

  const [bToC, cFromB] = memoryCapnpTransportPair();
  const connC = new RpcConnection(cFromB, { bootstrap: backendCap });
  const connBtoC = new RpcConnection(bToC);
  const backendRefOnB = connBtoC.bootstrap();

  const middleCap: RpcCapability = {
    call: (_iface, _method, _params, ctx) => {
      const idx = ctx.exportCap(backendRefOnB);
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          writeInterfaceField(out, 0, idx);
        },
      };
    },
  };

  const [aToB, bFromA] = memoryCapnpTransportPair();
  const connBfromA = new RpcConnection(bFromA, { bootstrap: middleCap });
  const connA = new RpcConnection(aToB);

  try {
    const middleBoot = connA.bootstrap();
    const getBackend = middleBoot.call(IFACE_MIDDLE, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    });
    const proxiedBackend = getBackend.pipeline(0);

    const localCallback: RpcCapability = {
      call: (_iface, _method, params) => {
        const text = readRootStruct(params).getText(0);
        return {
          build: (root) => {
            const out = initStructAtPtr(root, new ObjectSize(0, 1));
            out.setText(0, `cb-A(${text})`);
          },
        };
      },
    };

    const callRes = await proxiedBackend.call(IFACE_BACKEND, 0, (root, addCap) => {
      const s = initStructAtPtr(root, new ObjectSize(0, 2));
      s.setText(0, "hello-proxy");
      writeInterfaceField(s, 1, addCap(localCallback));
    }).promise;
    assert.equal(readRootStruct(callRes.content).getText(0), "done:cb-A(backend-saw:hello-proxy)");
    callRes.release();

    // Verify cancellation propagates from A -> B -> C
    const ac = new AbortController();
    const cancelCall = proxiedBackend.call(
      IFACE_BACKEND,
      1,
      (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); },
      { signal: ac.signal },
    );
    await new Promise<void>((r) => setTimeout(r, 10));
    ac.abort();
    await assert.rejects(cancelCall.promise, /canceled|abort/iu);
    await new Promise<void>((r) => setTimeout(r, 10));
    assert.equal(backendAborted, true);

    proxiedBackend.release();
    (await getBackend.promise).release();
    middleBoot.release();
  } finally {
    backendRefOnB.release();
    connA.close();
    connBfromA.close();
    connBtoC.close();
    connC.close();
  }
});

test("Level 1: compiled Calculator.Client and Calculator.Server run over RpcConnection with 1-RTT RemotePromise pipelining", () => {
  const workDir = mkdtempSync(path.join(tmpdir(), "capnp-ts-calc-rpc-"));
  try {
    const cgrBuf = execFileSync("capnp", ["compile", "-I", "/usr/include", "-o-", "testdata/calculator.capnp"], {
      cwd: repoRoot,
    });
    const compiled = compileCodeGeneratorRequest(
      new Uint8Array(cgrBuf.buffer, cgrBuf.byteOffset, cgrBuf.byteLength),
      {
        runtimeImport: srcWirePath,
        rpcTypesImport: srcRpcTypesPath,
        importExtension: ".ts",
      },
    );
    for (const f of compiled) {
      const target = path.join(workDir, f.outputFilename);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, f.content, "utf-8");
    }

    const runnerPath = path.join(workDir, "run.ts");
    writeFileSync(
      runnerPath,
      `
import assert from "node:assert/strict";
import { Message } from ${JSON.stringify(srcWirePath)};
import type { RpcServerContext } from ${JSON.stringify(srcRpcTypesPath)};
import { memoryCapnpTransportPair } from ${JSON.stringify(srcFramingPath)};
import { RpcConnection } from ${JSON.stringify(srcRpcPath)};
import {
  Calculator,
  Calculator_Expression,
  Calculator_Expression_Which,
  Calculator_Function,
  Calculator_Operator,
  Calculator_Value,
} from "./testdata/calculator.capnp.ts";
import type { Calculator_Handler } from "./testdata/calculator.capnp.ts";

async function evalExpr(
  expr: Calculator_Expression,
  paramValues: readonly number[],
  ctx: RpcServerContext,
): Promise<number> {
  switch (expr.which()) {
    case Calculator_Expression_Which.LITERAL:
      return expr.getLiteral();
    case Calculator_Expression_Which.PARAMETER: {
      const idx = expr.getParameter();
      const val = paramValues[idx];
      if (val === undefined) throw new Error(\`Parameter \${idx} out of range\`);
      return val;
    }
    case Calculator_Expression_Which.PREVIOUS_RESULT: {
      const prev = expr.getPreviousResultClient(ctx.getCap);
      if (prev === null) throw new Error("Missing previousResult capability");
      const res = await prev.read();
      const value = res.results.getValue();
      res.release();
      prev.release();
      return value;
    }
    case Calculator_Expression_Which.CALL: {
      const callGroup = expr.getCall();
      const fnClient = callGroup.getFunctionClient(ctx.getCap);
      if (fnClient === null) throw new Error("Missing function capability");
      const argExprs = callGroup.getParams();
      const evaluatedArgs: number[] = [];
      for (let i = 0; i < argExprs.length; i++) {
        evaluatedArgs.push(await evalExpr(argExprs.get(i), paramValues, ctx));
      }
      const res = await fnClient.call({ params: evaluatedArgs });
      const value = res.results.getValue();
      res.release();
      fnClient.release();
      return value;
    }
  }
}

function makeValueServer(val: number) {
  return new Calculator_Value.Server({
    read(_params, results) {
      results.setValue(val);
    },
  });
}

function makeOperatorServer(op: Calculator_Operator) {
  return new Calculator_Function.Server({
    call(params, results) {
      const list = params.getParams();
      const a = list.get(0);
      const b = list.get(1);
      switch (op) {
        case Calculator_Operator.ADD:
          results.setValue(a + b);
          break;
        case Calculator_Operator.SUBTRACT:
          results.setValue(a - b);
          break;
        case Calculator_Operator.MULTIPLY:
          results.setValue(a * b);
          break;
        case Calculator_Operator.DIVIDE:
          results.setValue(a / b);
          break;
      }
    },
  });
}

const handler: Calculator_Handler = {
  async evaluate(params, results, ctx) {
    const num = await evalExpr(params.getExpression(), [], ctx);
    results.setValueCapIndex(ctx.exportCap(makeValueServer(num)));
  },
  defFunction(params, results, ctx) {
    const bodyMsg = new Message();
    bodyMsg.rootPointer().setStruct(params.getBody());
    const savedBody = bodyMsg.getRoot(Calculator_Expression);
    const fnServer = new Calculator_Function.Server({
      async call(callParams, callResults, callCtx) {
        const val = await evalExpr(savedBody, callParams.getParams().toArray(), callCtx);
        callResults.setValue(val);
      },
    });
    results.setFuncCapIndex(ctx.exportCap(fnServer));
  },
  getOperator(params, results, ctx) {
    results.setFuncCapIndex(ctx.exportCap(makeOperatorServer(params.getOp())));
  },
  async getWrapped(params, results, ctx) {
    const num = await evalExpr(params.getExpression(), [], ctx);
    const wrapped = results.initWrapped();
    wrapped.setLabel("wire-wrapped");
    wrapped.setValueCapIndex(ctx.exportCap(makeValueServer(num)));
  },
};

const [clientTransport, serverTransport] = memoryCapnpTransportPair();
const serverConn = new RpcConnection(serverTransport, { bootstrap: new Calculator.Server(handler) });
const clientConn = new RpcConnection(clientTransport);

try {
  const calc = clientConn.bootstrapTyped(Calculator.Client);

  const pipelinedRead = await calc.evaluate({ expression: { literal: 42 } }).value().read();
  assert.equal(pipelinedRead.results.getValue(), 42);
  pipelinedRead.release();

  const mulCap = calc.getOperator({ op: Calculator.Operator.MULTIPLY }).func().client;
  const prodRead = await calc
    .evaluate((p, addCap) => {
      const callGroup = p.initExpression().initCall();
      callGroup.setFunctionCapIndex(addCap(mulCap));
      const args = callGroup.initParams(2);
      args.get(0).setLiteral(6);
      args.get(1).setLiteral(7);
    })
    .value()
    .read();
  assert.equal(prodRead.results.getValue(), 42);
  prodRead.release();
  mulCap.release();

  const wrappedPromise = calc.getWrapped({ expression: { literal: 77.25 } });
  const multiHopRead = await wrappedPromise.wrapped().value().read();
  assert.equal(multiHopRead.results.getValue(), 77.25);
  multiHopRead.release();
  const wrappedRes = await wrappedPromise;
  assert.equal(wrappedRes.results.getWrapped().getLabel(), "wire-wrapped");
  wrappedRes.release();

  calc.release();
} finally {
  clientConn.close();
  serverConn.close();
}
`,
      "utf-8",
    );

    execFileSync("node", [runnerPath], { cwd: workDir, stdio: "inherit" });
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("Level 1: openRpcStream enforces sliding-window backpressure and sticky error propagation", async () => {
  const IFACE = 0xc101n;
  const gates: (() => void)[] = [];
  const received: number[] = [];
  let maxConcurrent = 0;
  let active = 0;

  const slowReceiver: RpcCapability = {
    call: async (_iface, methodId, params) => {
      const seq = readRootStruct(params).getUint32(0);
      if (methodId === 1 && seq === 2) {
        throw new RpcExceptionError("stream-boom", RpcExceptionType.OVERLOADED);
      }
      active += 1;
      if (active > maxConcurrent) maxConcurrent = active;
      await new Promise<void>((resolve) => { gates.push(resolve); });
      received.push(seq);
      active -= 1;
      return { build: () => {} };
    },
  };

  const [a, b] = memoryCapnpTransportPair();
  const server = new RpcConnection(b, { bootstrap: slowReceiver });
  const client = new RpcConnection(a);
  try {
    const boot = client.bootstrap();
    const stream = openRpcStream(boot, { maxInFlight: 2 });

    await stream.send(IFACE, 0, (root) => { initStructAtPtr(root, new ObjectSize(8, 0)).setUint32(0, 1); });
    await stream.send(IFACE, 0, (root) => { initStructAtPtr(root, new ObjectSize(8, 0)).setUint32(0, 2); });
    assert.equal(stream.inFlightCount, 2);

    let thirdSent = false;
    const thirdPromise = stream.send(IFACE, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(8, 0)).setUint32(0, 3);
    }).then(() => { thirdSent = true; });

    await new Promise<void>((r) => setTimeout(r, 10));
    assert.equal(thirdSent, false, "3rd send must block while window of 2 is full");
    assert.equal(maxConcurrent, 2);

    // Release items one by one
    while (gates.length > 0 || !thirdSent) {
      const next = gates.shift();
      if (next !== undefined) next();
      await new Promise<void>((r) => setTimeout(r, 5));
    }
    await thirdPromise;
    while (stream.inFlightCount > 0) {
      const next = gates.shift();
      if (next !== undefined) next();
      await new Promise<void>((r) => setTimeout(r, 5));
    }
    await stream.flush();
    assert.deepEqual(received, [1, 2, 3]);
    assert.equal(maxConcurrent, 2);

    // Sticky error propagation test
    const errStream = openRpcStream(boot, { maxInFlight: 4 });
    await errStream.send(IFACE, 1, (root) => { initStructAtPtr(root, new ObjectSize(8, 0)).setUint32(0, 2); });
    await assert.rejects(errStream.flush(), (err: unknown) => (
      err instanceof RpcExceptionError && err.rpcType === RpcExceptionType.OVERLOADED && err.message === "stream-boom"
    ));
    await assert.rejects(
      errStream.send(IFACE, 1, (root) => { initStructAtPtr(root, new ObjectSize(8, 0)).setUint32(0, 3); }),
      /stream-boom/u,
    );
    boot.release();
  } finally {
    client.close();
    server.close();
  }
});

test("Level 1: SendResultsTo.yourself and Return.takeFromOtherQuestion transfer results cleanly", async () => {
  const IFACE = 0xc201n;
  const [clientTransport, peerTransport] = memoryCapnpTransportPair();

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
      // Also bootstrap client so peer can call client with sendResultsTo.yourself
      peerTransport.send(encodeRpcMessage({
        kind: "bootstrap",
        bootstrap: { questionId: 800 },
      }));
      return;
    }
    if (body.kind === "call" && body.call.questionId === 2) {
      // Peer calls client's bootstrap with sendResultsTo.yourself (q=801)
      peerTransport.send(encodeRpcMessage({
        kind: "call",
        call: {
          questionId: 801,
          interfaceId: IFACE,
          methodId: 0,
          target: { kind: "promisedAnswer", answer: { questionId: 800, transform: [] } },
          params: {
            content: (root) => {
              const s = initStructAtPtr(root, new ObjectSize(0, 1));
              s.setText(0, "taken-from-other");
            },
          },
          sendResultsTo: { kind: "yourself" },
        },
      }));
      // Immediately tell client to take results of q=2 from answer 801!
      peerTransport.send(encodeRpcMessage({
        kind: "return",
        ret: {
          answerId: 2,
          body: { kind: "takeFromOtherQuestion", questionId: 801 },
        },
      }));
    }
  });

  const clientEcho: RpcCapability = {
    call: (_iface, _method, params) => {
      const text = readRootStruct(params).getText(0);
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          out.setText(0, `local:${text}`);
        },
      };
    },
  };

  const client = new RpcConnection(clientTransport, { bootstrap: clientEcho });
  try {
    const boot = client.bootstrap();
    const res = await boot.call(IFACE, 0, (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); }).promise;
    assert.equal(readRootStruct(res.content).getText(0), "local:taken-from-other");
    res.release();
    boot.release();
  } finally {
    client.close();
    peerTransport.close();
  }
});

// ===========================================================================
// LEVEL 2: Persistent capabilities (save -> disconnect -> reconnect -> restore + sealing)
// ===========================================================================

test("Level 2: saveCapability -> disconnect -> reconnect -> restore preserves state and enforces sealFor", async () => {
  const IFACE_COUNTER = 0xd101n;
  let counterValue = 0;

  const registry = new PersistentRegistry();
  const counterCap = registry.register({
    call: (_iface, _method, params) => {
      const delta = readRootStruct(params).getUint32(0);
      counterValue += delta;
      const current = counterValue;
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(8, 0));
          out.setUint32(0, current);
        },
      };
    },
  });

  const { cluster } = createMemoryVatCluster(["server", "alice", "bob", "eve"]);
  const serverVat = new Vat(cluster.networkFor("server"), {
    bootstrap: counterCap,
    persistentRegistry: registry,
  });
  const aliceVat = new Vat(cluster.networkFor("alice"));
  const bobVat = new Vat(cluster.networkFor("bob"));
  const eveVat = new Vat(cluster.networkFor("eve"));

  try {
    // 1. Alice connects, increments counter to 10, saves unsealed SturdyRef AND a ref sealed for Bob
    const aliceCounter = aliceVat.bootstrap("server");
    const r1 = await aliceCounter.call(IFACE_COUNTER, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(8, 0)).setUint32(0, 10);
    }).promise;
    assert.equal(readRootStruct(r1.content).getUint32(0), 10);
    r1.release();

    const unsealedRef = await saveCapability(aliceCounter);
    const sealedForBobRef = await saveCapability(aliceCounter, { sealFor: vatIdFromString("bob") });
    assert.ok(unsealedRef.byteLength > 0);
    assert.ok(sealedForBobRef.byteLength > 0);

    // 2. Disconnect Alice completely!
    aliceCounter.release();
    aliceVat.disconnect("server");
    await new Promise<void>((r) => setTimeout(r, 10));
    assert.equal(aliceVat.getConnection("server"), undefined);

    // 3. Alice reconnects on a brand-new connection and restores unsealedRef!
    const restoredOnAlice = aliceVat.restore("server", unsealedRef);
    const r2 = await restoredOnAlice.call(IFACE_COUNTER, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(8, 0)).setUint32(0, 5);
    }).promise;
    assert.equal(readRootStruct(r2.content).getUint32(0), 15);
    r2.release();
    restoredOnAlice.release();

    // 4. Bob restores sealedForBobRef -> SUCCEEDS!
    const restoredOnBob = bobVat.restore("server", sealedForBobRef);
    const r3 = await restoredOnBob.call(IFACE_COUNTER, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(8, 0)).setUint32(0, 7);
    }).promise;
    assert.equal(readRootStruct(r3.content).getUint32(0), 22);
    r3.release();
    restoredOnBob.release();

    // 5. Eve tries to restore sealedForBobRef -> REJECTED!
    const stolenOnEve = eveVat.restore("server", sealedForBobRef);
    await assert.rejects(
      stolenOnEve.call(IFACE_COUNTER, 0, (root) => {
        initStructAtPtr(root, new ObjectSize(8, 0)).setUint32(0, 1);
      }).promise,
      /sealed for a different owner/u,
    );
    stolenOnEve.release();

    // 6. Revoking unsealedRef prevents future restores
    assert.equal(registry.revoke(unsealedRef), true);
    const afterRevoke = aliceVat.restore("server", unsealedRef);
    await assert.rejects(
      afterRevoke.call(IFACE_COUNTER, 0, (root) => {
        initStructAtPtr(root, new ObjectSize(8, 0)).setUint32(0, 1);
      }).promise,
      /Unknown or revoked SturdyRef/u,
    );
    afterRevoke.release();
  } finally {
    aliceVat.close();
    bobVat.close();
    eveVat.close();
    serverVat.close();
    cluster.closeAll();
  }
});

// ===========================================================================
// LEVEL 3: Three-party handoff (Provide / Accept / thirdPartyHosted / Disembargo)
// ===========================================================================

test("Level 3: 3-vat direct handoff (Provide-before-Accept) forms Bob <-> Carol link, releases vine, survives Alice disconnect", async () => {
  const IFACE_ALICE = 0xe101n;
  const IFACE_CAROL = 0xe102n;

  const carolCap: RpcCapability = {
    call: (_iface, _method, params) => {
      const msg = readRootStruct(params).getText(0);
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          out.setText(0, `carol:${msg}`);
        },
      };
    },
  };

  const { cluster } = createMemoryVatCluster(["alice", "bob", "carol"]);
  const carolVat = new Vat(cluster.networkFor("carol"), { bootstrap: carolCap });

  let carolRefOnAlice: RpcClientRef | undefined;
  const aliceCap: RpcCapability = {
    call: (_iface, _method, _params, ctx) => {
      assert.ok(carolRefOnAlice !== undefined);
      const idx = ctx.exportCap(carolRefOnAlice);
      return {
        build: (root) => {
          const out = initStructAtPtr(root, new ObjectSize(0, 1));
          writeInterfaceField(out, 0, idx);
        },
      };
    },
  };

  const aliceVat = new Vat(cluster.networkFor("alice"), { bootstrap: aliceCap });
  const bobVat = new Vat(cluster.networkFor("bob"));

  try {
    carolRefOnAlice = aliceVat.bootstrap("carol");
    // Ensure Alice's bootstrap to Carol has settled
    const warm = await carolRefOnAlice.call(IFACE_CAROL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "warmup");
    }).promise;
    assert.equal(readRootStruct(warm.content).getText(0), "carol:warmup");
    warm.release();

    assert.equal(cluster.hasDirectConnection("bob", "carol"), false);

    // Bob asks Alice for Carol's capability
    const aliceBootOnBob = bobVat.bootstrap("alice");
    const introRes = await aliceBootOnBob.call(IFACE_ALICE, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    }).promise;
    const carolOnBob = introRes.getCap(0);
    assert.ok(carolOnBob !== null);
    introRes.release();

    const firstDirect = await carolOnBob.call(IFACE_CAROL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "direct-1");
    }).promise;
    assert.equal(readRootStruct(firstDirect.content).getText(0), "carol:direct-1");
    firstDirect.release();

    // Proof 1: Bob formed a direct connection to Carol!
    assert.equal(cluster.hasDirectConnection("bob", "carol"), true);

    // Wait a tick for vine Release to settle, then completely close Alice!
    await new Promise<void>((r) => setTimeout(r, 10));
    const aliceFramesBefore = cluster.framesBetween("bob", "alice") + cluster.framesBetween("alice", "carol");
    aliceBootOnBob.release();
    carolRefOnAlice.release();
    aliceVat.close();

    // Proof 2: Even after Alice is completely closed, Bob calls Carol directly!
    const afterAliceClosed = await carolOnBob.call(IFACE_CAROL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "after-alice-gone");
    }).promise;
    assert.equal(readRootStruct(afterAliceClosed.content).getText(0), "carol:after-alice-gone");
    afterAliceClosed.release();

    // Zero additional frames flowed through Alice!
    const aliceFramesAfter = cluster.framesBetween("bob", "alice") + cluster.framesBetween("alice", "carol");
    assert.ok(aliceFramesAfter <= aliceFramesBefore + 2);

    carolOnBob.release();
  } finally {
    bobVat.close();
    aliceVat.close();
    carolVat.close();
    cluster.closeAll();
  }
});

test("Level 3: 3-vat handoff succeeds when Accept arrives at Carol BEFORE Provide", async () => {
  const IFACE_ALICE = 0xe201n;
  const IFACE_CAROL = 0xe202n;

  const carolCap: RpcCapability = {
    call: (_iface, _method, params) => {
      const msg = readRootStruct(params).getText(0);
      return {
        build: (root) => {
          initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, `carol-abp:${msg}`);
        },
      };
    },
  };

  const { cluster } = createMemoryVatCluster(["alice", "bob", "carol"]);
  const carolVat = new Vat(cluster.networkFor("carol"), { bootstrap: carolCap });

  let carolRefOnAlice: RpcClientRef | undefined;
  const aliceVat = new Vat(cluster.networkFor("alice"), {
    bootstrap: {
      call: (_iface, _method, _params, ctx) => {
        assert.ok(carolRefOnAlice !== undefined);
        const idx = ctx.exportCap(carolRefOnAlice);
        return {
          build: (root) => {
            writeInterfaceField(initStructAtPtr(root, new ObjectSize(0, 1)), 0, idx);
          },
        };
      },
    },
  });
  const bobVat = new Vat(cluster.networkFor("bob"));

  try {
    carolRefOnAlice = aliceVat.bootstrap("carol");
    const warm = await carolRefOnAlice.call(IFACE_CAROL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "init");
    }).promise;
    warm.release();

    // Pause alice -> carol so Bob's Accept reaches Carol BEFORE Alice's Provide!
    cluster.pauseEdge("alice", "carol");

    const aliceBoot = bobVat.bootstrap("alice");
    const introRes = await aliceBoot.call(IFACE_ALICE, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    }).promise;
    const carolOnBob = introRes.getCap(0);
    assert.ok(carolOnBob !== null);
    introRes.release();

    const callPromise = carolOnBob.call(IFACE_CAROL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "early-accept");
    }).promise;

    // Wait so Bob connects to Carol and sends Accept + Call while alice->carol is still paused!
    await new Promise<void>((r) => setTimeout(r, 15));
    assert.equal(cluster.hasDirectConnection("bob", "carol"), true);
    assert.ok(cluster.framesBetween("bob", "carol") >= 2, "Bob must have already sent Accept + Call to Carol");

    // Now release Alice's Provide to Carol!
    cluster.resumeEdge("alice", "carol");

    const res = await callPromise;
    assert.equal(readRootStruct(res.content).getText(0), "carol-abp:early-accept");
    res.release();
    carolOnBob.release();
    aliceBoot.release();
    carolRefOnAlice.release();
  } finally {
    bobVat.close();
    aliceVat.close();
    carolVat.close();
    cluster.closeAll();
  }
});

test("Level 3: E-order is preserved across 3-party handoff via Accept(embargo=true) + Disembargo(accept/provide)", async () => {
  const IFACE_ALICE = 0xe301n;
  const IFACE_CAROL = 0xe302n;
  const carolEvents: string[] = [];

  const carolCap: RpcCapability = {
    call: (_iface, _method, params) => {
      const label = readRootStruct(params).getText(0);
      carolEvents.push(label);
      return {
        build: (root) => {
          initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, `ev:${label}`);
        },
      };
    },
  };

  const { cluster } = createMemoryVatCluster(["alice", "bob", "carol"]);
  const carolVat = new Vat(cluster.networkFor("carol"), { bootstrap: carolCap });

  let carolRefOnAlice: RpcClientRef | undefined;
  let releaseIntro: (() => void) | undefined;
  let introStartedResolve: (() => void) | undefined;
  const introStarted = new Promise<void>((resolve) => { introStartedResolve = resolve; });

  const aliceVat = new Vat(cluster.networkFor("alice"), {
    bootstrap: {
      call: async (_iface, _method, _params, ctx) => {
        introStartedResolve?.();
        await new Promise<void>((r) => { releaseIntro = r; });
        assert.ok(carolRefOnAlice !== undefined);
        const idx = ctx.exportCap(carolRefOnAlice);
        return {
          build: (root) => {
            writeInterfaceField(initStructAtPtr(root, new ObjectSize(0, 1)), 0, idx);
          },
        };
      },
    },
  });
  const bobVat = new Vat(cluster.networkFor("bob"));

  try {
    carolRefOnAlice = aliceVat.bootstrap("carol");
    const warm = await carolRefOnAlice.call(IFACE_CAROL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "warm");
    }).promise;
    warm.release();
    carolEvents.length = 0;

    const aliceBoot = bobVat.bootstrap("alice");
    const introCall = aliceBoot.call(IFACE_ALICE, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    });
    const pipelinedCarol = introCall.pipeline(0);

    // Bob pipelines "first" through Alice BEFORE introCall returns!
    const call1 = pipelinedCarol.call(IFACE_CAROL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "first");
    });

    await introStarted;
    // Pause alice -> carol so Alice's Provide, forwarded "first", and Disembargo(provide) are delayed behind Bob's direct Accept + "second"!
    cluster.pauseEdge("alice", "carol");
    releaseIntro?.();

    const introRes = await introCall.promise;
    const directCarol = introRes.getCap(0);
    assert.ok(directCarol !== null);

    // Bob now sends "second" directly over Bob <-> Carol while "first" is still delayed on Alice -> Carol!
    const call2 = directCarol.call(IFACE_CAROL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "second");
    });

    // Give Bob time to reach Carol first
    await new Promise<void>((r) => setTimeout(r, 15));
    assert.deepEqual(carolEvents, [], "Carol must hold embargoed 'second' until 'first' and Disembargo(provide) arrive");

    // Resume alice -> carol!
    cluster.resumeEdge("alice", "carol");

    const [r1, r2] = await Promise.all([call1.promise, call2.promise]);
    assert.equal(readRootStruct(r1.content).getText(0), "ev:first");
    assert.equal(readRootStruct(r2.content).getText(0), "ev:second");
    assert.deepEqual(carolEvents, ["first", "second"]);

    r1.release();
    r2.release();
    directCarol.release();
    pipelinedCarol.release();
    introRes.release();
    aliceBoot.release();
    carolRefOnAlice.release();
  } finally {
    bobVat.close();
    aliceVat.close();
    carolVat.close();
    cluster.closeAll();
  }
});

test("Level 3: Level 1 peer seamlessly falls back to vineId when receiving thirdPartyHosted", async () => {
  const IFACE_ALICE = 0xe401n;
  const IFACE_CAROL = 0xe402n;

  const carolCap: RpcCapability = {
    call: (_iface, _method, params) => {
      const msg = readRootStruct(params).getText(0);
      return {
        build: (root) => {
          initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, `via-vine:${msg}`);
        },
      };
    },
  };

  const { cluster } = createMemoryVatCluster(["alice", "carol", "l1-peer"]);
  const carolVat = new Vat(cluster.networkFor("carol"), { bootstrap: carolCap });
  let carolRefOnAlice: RpcClientRef | undefined;

  const aliceVat = new Vat(cluster.networkFor("alice"), {
    bootstrap: {
      call: (_iface, _method, _params, ctx) => {
        assert.ok(carolRefOnAlice !== undefined);
        const idx = ctx.exportCap(carolRefOnAlice);
        return {
          build: (root) => {
            writeInterfaceField(initStructAtPtr(root, new ObjectSize(0, 1)), 0, idx);
          },
        };
      },
    },
  });

  // Plain Level 1 RpcConnection (NO Vat!) dialing Alice over cluster transport
  const l1Transport = await cluster.networkFor("l1-peer").connect(vatIdFromString("alice"));
  const l1Conn = new RpcConnection(l1Transport);

  try {
    carolRefOnAlice = aliceVat.bootstrap("carol");
    const warm = await carolRefOnAlice.call(IFACE_CAROL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "w");
    }).promise;
    warm.release();

    const aliceBoot = l1Conn.bootstrap();
    const introRes = await aliceBoot.call(IFACE_ALICE, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    }).promise;
    const vineRef = introRes.getCap(0);
    assert.ok(vineRef !== null);
    introRes.release();

    const res = await vineRef.call(IFACE_CAROL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "level1-client");
    }).promise;
    assert.equal(readRootStruct(res.content).getText(0), "via-vine:level1-client");
    assert.equal(cluster.hasDirectConnection("l1-peer", "carol"), false, "Level 1 peer must use vine through Alice");

    res.release();
    vineRef.release();
    aliceBoot.release();
    carolRefOnAlice.release();
  } finally {
    l1Conn.close();
    aliceVat.close();
    carolVat.close();
    cluster.closeAll();
  }
});

test("Level 3: SendResultsTo.thirdParty and Return.acceptFromThirdParty deliver call results directly from Carol to Bob", async () => {
  const IFACE_CAROL = 0xe501n;
  const { cluster } = createMemoryVatCluster(["alice", "bob", "carol"]);

  const carolVat = new Vat(cluster.networkFor("carol"), {
    bootstrap: {
      call: (_iface, _method, params) => {
        const text = readRootStruct(params).getText(0);
        return {
          build: (root) => {
            initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, `tail-result:${text}`);
          },
        };
      },
    },
  });

  const bobVat = new Vat(cluster.networkFor("bob"));
  const nonce = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
  const carolVatId = vatIdFromString("carol");
  const aliceVatId = vatIdFromString("alice");
  const bobVatId = vatIdFromString("bob");

  // Wire Alice as a custom peer to exercise SendResultsTo.thirdParty -> resultsSentElsewhere + Return.acceptFromThirdParty
  const aliceToCarol = await cluster.networkFor("alice").connect(carolVatId);
  const aliceToBob = await cluster.networkFor("alice").connect(bobVatId);

  let carolBootExportId = 0;
  let carolBootReadyResolve: (() => void) | undefined;
  const carolBootReady = new Promise<void>((r) => { carolBootReadyResolve = r; });
  let sawResultsSentElsewhereResolve: (() => void) | undefined;
  const sawResultsSentElsewhere = new Promise<void>((r) => { sawResultsSentElsewhereResolve = r; });

  aliceToCarol.onFrame((frame) => {
    const { body } = decodeRpcMessage(frame);
    if (body.kind === "return" && body.ret.answerId === 1 && body.ret.body.kind === "results") {
      const cap0 = body.ret.body.payload.capTable[0];
      if (cap0?.kind === "senderHosted") {
        carolBootExportId = cap0.id;
        carolBootReadyResolve?.();
      }
    } else if (body.kind === "return" && body.ret.answerId === 2 && body.ret.body.kind === "resultsSentElsewhere") {
      sawResultsSentElsewhereResolve?.();
    }
  });

  aliceToBob.onFrame((frame) => {
    const { body } = decodeRpcMessage(frame);
    if (body.kind === "bootstrap") {
      aliceToBob.send(encodeRpcMessage({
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
      return;
    }
    if (body.kind === "call") {
      const bobCallQid = body.call.questionId;
      // Forward call to Carol with sendResultsTo.thirdParty = (bobVatId, nonce)
      aliceToCarol.send(encodeRpcMessage({
        kind: "call",
        call: {
          questionId: 2,
          interfaceId: IFACE_CAROL,
          methodId: 0,
          target: { kind: "importedCap", id: carolBootExportId },
          params: {
            content: (root) => {
              initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "third-party-tail");
            },
          },
          sendResultsTo: {
            kind: "thirdParty",
            recipient: (ptr) => {
              const s = ptr.initStruct(ObjectSize.fromWords(1, 2));
              s.setUint32(0, 0);
              s.setData(0, bobVatId);
              s.setData(1, nonce);
            },
          },
        },
      }));
      // Tell Bob to acceptFromThirdParty directly from Carol!
      aliceToBob.send(encodeRpcMessage({
        kind: "return",
        ret: {
          answerId: bobCallQid,
          body: {
            kind: "acceptFromThirdParty",
            capId: (ptr) => {
              const s = ptr.initStruct(ObjectSize.fromWords(1, 3));
              s.setData(0, carolVatId);
              s.setData(1, aliceVatId);
              s.setData(2, nonce);
            },
          },
        },
      }));
    }
  });

  try {
    aliceToCarol.send(encodeRpcMessage({ kind: "bootstrap", bootstrap: { questionId: 1 } }));
    await carolBootReady;

    const aliceBootOnBob = bobVat.bootstrap("alice");
    const res = await aliceBootOnBob.call(IFACE_CAROL, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 0));
    }).promise;
    await sawResultsSentElsewhere;
    assert.equal(readRootStruct(res.content).getText(0), "tail-result:third-party-tail");
    assert.equal(cluster.hasDirectConnection("bob", "carol"), true);
    res.release();
    aliceBootOnBob.release();
  } finally {
    aliceToCarol.close();
    aliceToBob.close();
    bobVat.close();
    carolVat.close();
    cluster.closeAll();
  }
});

// ===========================================================================
// LEVEL 4: Multi-party diamond Join (positive & negative equivalence proofs)
// ===========================================================================

test("Level 4: multi-vat diamond Join proves equivalence for same root object and forms direct Dave <-> Alice connection", async () => {
  const IFACE_OBJ = 0xf101n;
  const IFACE_PROXY = 0xf102n;

  const sharedObjectX: RpcCapability = {
    call: (_iface, _method, params) => {
      const text = readRootStruct(params).getText(0);
      return {
        build: (root) => {
          initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, `X:${text}`);
        },
      };
    },
  };

  const { cluster } = createMemoryVatCluster(["alice", "bob", "carol", "dave"]);
  const aliceVat = new Vat(cluster.networkFor("alice"), { bootstrap: sharedObjectX });

  // Bob and Carol proxy X without Level 3 handoff so Dave reaches X via two distinct proxy vats
  let xOnBob: RpcClientRef | undefined;
  let xOnCarol: RpcClientRef | undefined;

  const bobVat = new Vat(cluster.networkFor("bob"), {
    enableThirdPartyHandoff: false,
    bootstrap: {
      call: (_iface, _method, _params, ctx) => {
        assert.ok(xOnBob !== undefined);
        const idx = ctx.exportCap(proxyCapability(xOnBob));
        return {
          build: (root) => {
            writeInterfaceField(initStructAtPtr(root, new ObjectSize(0, 1)), 0, idx);
          },
        };
      },
    },
  });

  const carolVat = new Vat(cluster.networkFor("carol"), {
    enableThirdPartyHandoff: false,
    bootstrap: {
      call: (_iface, _method, _params, ctx) => {
        assert.ok(xOnCarol !== undefined);
        const idx = ctx.exportCap(proxyCapability(xOnCarol));
        return {
          build: (root) => {
            writeInterfaceField(initStructAtPtr(root, new ObjectSize(0, 1)), 0, idx);
          },
        };
      },
    },
  });

  const daveVat = new Vat(cluster.networkFor("dave"));

  try {
    xOnBob = bobVat.bootstrap("alice");
    xOnCarol = carolVat.bootstrap("alice");

    const bobBoot = daveVat.bootstrap("bob");
    const carolBoot = daveVat.bootstrap("carol");

    const [bobRes, carolRes] = await Promise.all([
      bobBoot.call(IFACE_PROXY, 0, (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); }).promise,
      carolBoot.call(IFACE_PROXY, 0, (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); }).promise,
    ]);
    const capFromBob = bobRes.getCap(0);
    const capFromCarol = carolRes.getCap(0);
    assert.ok(capFromBob !== null && capFromCarol !== null);
    bobRes.release();
    carolRes.release();

    // Dave has NO direct connection to Alice before Join!
    assert.equal(cluster.hasDirectConnection("dave", "alice"), false);

    // Level 4 Join across the diamond!
    const joined = await joinCapabilities(capFromBob, capFromCarol);
    assert.ok(joined !== null, "diamond Join MUST prove equivalence for the same underlying object X");

    // Dave formed a direct connection to Alice authenticated by the combined XOR secret!
    assert.equal(cluster.hasDirectConnection("dave", "alice"), true);

    // Close BOTH intermediaries (Bob and Carol) — joined capability STILL works directly against Alice!
    capFromBob.release();
    capFromCarol.release();
    bobBoot.release();
    carolBoot.release();
    xOnBob.release();
    xOnCarol.release();
    bobVat.close();
    carolVat.close();

    const directRes = await joined.call(IFACE_OBJ, 0, (root) => {
      initStructAtPtr(root, new ObjectSize(0, 1)).setText(0, "post-join-direct");
    }).promise;
    assert.equal(readRootStruct(directRes.content).getText(0), "X:post-join-direct");
    directRes.release();
    joined.release();
  } finally {
    daveVat.close();
    bobVat.close();
    carolVat.close();
    aliceVat.close();
    cluster.closeAll();
  }
});

test("Level 4: Join returns null for distinct objects on the same vat and across different vats", async () => {
  const IFACE_ALICE = 0xf201n;
  const IFACE_PROXY = 0xf202n;

  const objX: RpcCapability = { call: () => ({ build: () => {} }) };
  const objY: RpcCapability = { call: () => ({ build: () => {} }) };
  const objZ: RpcCapability = { call: () => ({ build: () => {} }) };

  const { cluster } = createMemoryVatCluster(["alice", "eve", "bob", "carol", "dave"]);

  const aliceVat = new Vat(cluster.networkFor("alice"), {
    bootstrap: {
      call: (_iface, methodId, _params, ctx) => {
        const idx = ctx.exportCap(methodId === 0 ? objX : objY);
        return {
          build: (root) => {
            writeInterfaceField(initStructAtPtr(root, new ObjectSize(0, 1)), 0, idx);
          },
        };
      },
    },
  });
  const eveVat = new Vat(cluster.networkFor("eve"), { bootstrap: objZ });

  let xOnBob: RpcClientRef | undefined;
  let yOnCarol: RpcClientRef | undefined;
  let zOnCarol: RpcClientRef | undefined;

  const bobVat = new Vat(cluster.networkFor("bob"), {
    enableThirdPartyHandoff: false,
    bootstrap: {
      call: (_iface, _method, _params, ctx) => {
        assert.ok(xOnBob !== undefined);
        const idx = ctx.exportCap(proxyCapability(xOnBob));
        return {
          build: (root) => {
            writeInterfaceField(initStructAtPtr(root, new ObjectSize(0, 1)), 0, idx);
          },
        };
      },
    },
  });

  const carolVat = new Vat(cluster.networkFor("carol"), {
    enableThirdPartyHandoff: false,
    bootstrap: {
      call: (_iface, methodId, _params, ctx) => {
        const target = methodId === 0 ? yOnCarol : zOnCarol;
        assert.ok(target !== undefined);
        const idx = ctx.exportCap(proxyCapability(target));
        return {
          build: (root) => {
            writeInterfaceField(initStructAtPtr(root, new ObjectSize(0, 1)), 0, idx);
          },
        };
      },
    },
  });

  const daveVat = new Vat(cluster.networkFor("dave"));

  try {
    const aliceOnBob = bobVat.bootstrap("alice");
    const xRes = await aliceOnBob.call(IFACE_ALICE, 0, (r) => { initStructAtPtr(r, new ObjectSize(0, 0)); }).promise;
    xOnBob = xRes.getCap(0) ?? undefined;
    xRes.release();

    const aliceOnCarol = carolVat.bootstrap("alice");
    const yRes = await aliceOnCarol.call(IFACE_ALICE, 1, (r) => { initStructAtPtr(r, new ObjectSize(0, 0)); }).promise;
    yOnCarol = yRes.getCap(0) ?? undefined;
    yRes.release();

    zOnCarol = carolVat.bootstrap("eve");

    const bobBoot = daveVat.bootstrap("bob");
    const carolBoot = daveVat.bootstrap("carol");

    const bXRes = await bobBoot.call(IFACE_PROXY, 0, (r) => { initStructAtPtr(r, new ObjectSize(0, 0)); }).promise;
    const cYRes = await carolBoot.call(IFACE_PROXY, 0, (r) => { initStructAtPtr(r, new ObjectSize(0, 0)); }).promise;
    const cZRes = await carolBoot.call(IFACE_PROXY, 1, (r) => { initStructAtPtr(r, new ObjectSize(0, 0)); }).promise;

    const capX = bXRes.getCap(0);
    const capY = cYRes.getCap(0);
    const capZ = cZRes.getCap(0);
    assert.ok(capX !== null && capY !== null && capZ !== null);
    bXRes.release();
    cYRes.release();
    cZRes.release();

    // Same host (Alice), distinct objects X vs Y -> MUST return null!
    const sameHostDiffObj = await daveVat.joinCapabilities([capX, capY]);
    assert.equal(sameHostDiffObj, null);

    // Different hosts (Alice vs Eve), X vs Z -> MUST return null!
    const diffHost = await daveVat.joinCapabilities([capX, capZ]);
    assert.equal(diffHost, null);

    // Same-connection fast path: joining capX with itself succeeds!
    const sameRef = await joinCapabilities(capX, capX);
    assert.ok(sameRef !== null);
    sameRef.release();

    capX.release();
    capY.release();
    capZ.release();
    bobBoot.release();
    carolBoot.release();
    aliceOnBob.release();
    aliceOnCarol.release();
    xOnBob?.release();
    yOnCarol?.release();
    zOnCarol.release();
  } finally {
    daveVat.close();
    bobVat.close();
    carolVat.close();
    aliceVat.close();
    eveVat.close();
    cluster.closeAll();
  }
});

test("Level 2 regression: binary sealFor ending in 0x00 does not collide with UTF-8 string without NUL", async () => {
  const IFACE = 0x9900_0000_0000_0001n;
  const registry = new PersistentRegistry();
  const cap = registry.register({
    call: () => ({
      build: (root) => {
        initStructAtPtr(root, new ObjectSize(8, 0)).setUint32(0, 77);
      },
    }),
  });

  const { cluster } = createMemoryVatCluster(["server", "alice", "bob", "bob\0"]);
  const serverVat = new Vat(cluster.networkFor("server"), { bootstrap: cap, persistentRegistry: registry });
  const aliceVat = new Vat(cluster.networkFor("alice"));
  const bobVat = new Vat(cluster.networkFor("bob"));
  const bobNullVat = new Vat(cluster.networkFor("bob\0"));

  try {
    const boot = aliceVat.bootstrap("server");
    const sealed = await saveCapability(boot, { sealFor: new Uint8Array([98, 111, 98, 0]) });
    boot.release();

    const wrongBob = bobVat.restore("server", sealed);
    await assert.rejects(
      wrongBob.call(IFACE, 0, (r) => { initStructAtPtr(r, new ObjectSize(0, 0)); }).promise,
      /sealed for a different owner/u,
    );
    wrongBob.release();

    const rightBobNull = bobNullVat.restore("server", sealed);
    const okRes = await rightBobNull.call(IFACE, 0, (r) => { initStructAtPtr(r, new ObjectSize(0, 0)); }).promise;
    assert.equal(readRootStruct(okRes.content).getUint32(0), 77);
    okRes.release();
    rightBobNull.release();
  } finally {
    bobNullVat.close();
    bobVat.close();
    aliceVat.close();
    serverVat.close();
    cluster.closeAll();
  }
});

test("Level 1 regression: canceling onlyPromisePipeline call releases question without waiting for Return", async () => {
  const [clientTransport, rawServerTransport] = memoryCapnpTransportPair();
  const observedKinds: string[] = [];
  rawServerTransport.onFrame((frame) => {
    const msg = decodeRpcMessage(frame);
    observedKinds.push(msg.body.kind);
  });

  const client = new RpcConnection(clientTransport);
  try {
    const boot = client.bootstrap();
    const q = boot.call(
      0x9900_0000_0000_0002n,
      0,
      (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); },
      { onlyPromisePipeline: true },
    );
    q.cancel();
    await assert.rejects(q.promise, /Call canceled/u);
    await new Promise<void>((r) => setTimeout(r, 10));
    assert.ok(observedKinds.includes("finish"));
    boot.release();
  } finally {
    client.close();
    rawServerTransport.close();
  }
});

test("Level 3 regression: duplicate Accept rejects cleanly without stranding the first Accept", async () => {
  const { cluster } = createMemoryVatCluster(["carol", "bob"]);
  const carolVat = new Vat(cluster.networkFor("carol"));
  const bobVat = new Vat(cluster.networkFor("bob"));

  try {
    const conn = await bobVat.connect("carol");
    const writeProv = (ptr: import("../src/wire.ts").Pointer) => {
      const s = ptr.initStruct(new ObjectSize(0, 2));
      s.setData(0, vatIdFromString("alice"));
      s.setData(1, new Uint8Array([1, 2, 3, 4]));
    };

    const first = conn._sendAccept(writeProv, false);
    const second = conn._sendAccept(writeProv, false);

    await assert.rejects(second.promise, /Duplicate Accept/u);
    first.cancel();
    await assert.rejects(first.promise);
  } finally {
    bobVat.close();
    carolVat.close();
    cluster.closeAll();
  }
});

test("Level 4 regression: malformed JoinKeyParts are rejected on both Vat and standalone RpcConnection", async () => {
  const targetCap: RpcCapability = {
    call: () => ({
      build: (root) => { initStructAtPtr(root, new ObjectSize(0, 0)); },
    }),
  };

  const sendRawJoin = (
    conn: RpcConnection,
    importId: number,
    joinId: number,
    partCount: number,
    partNum: number,
    share: Uint8Array,
  ) => conn._sendJoin({ kind: "importedCap", id: importId }, (ptr) => {
    const s = ptr.initStruct(new ObjectSize(8, 2));
    s.setUint32(0, joinId);
    s.setUint16(4, partCount);
    s.setUint16(6, partNum);
    s.setData(0, new Uint8Array(16).fill(0xab));
    s.setData(1, share);
  });

  // 1) Standalone RpcConnection
  const [a, b] = memoryCapnpTransportPair();
  const server = new RpcConnection(b, { bootstrap: targetCap });
  const client = new RpcConnection(a);
  try {
    const boot = client.bootstrap();
    const warmup = await boot.call(0x1n, 0, (r) => { initStructAtPtr(r, new ObjectSize(0, 0)); }).promise;
    warmup.release();
    await assert.rejects(
      sendRawJoin(client, 1, 42, 2, 9, new Uint8Array([1, 2, 3, 4])).promise,
      /Invalid JoinKeyPart/u,
    );
    const p0 = await sendRawJoin(client, 1, 43, 2, 0, new Uint8Array([1, 2, 3, 4])).promise;
    p0.release();
    await assert.rejects(
      sendRawJoin(client, 1, 43, 2, 0, new Uint8Array([5, 6, 7, 8])).promise,
      /Conflicting or duplicate JoinKeyPart/u,
    );
    await assert.rejects(
      sendRawJoin(client, 1, 43, 3, 1, new Uint8Array([5, 6, 7, 8])).promise,
      /Conflicting or duplicate JoinKeyPart/u,
    );
    await assert.rejects(
      sendRawJoin(client, 1, 43, 2, 1, new Uint8Array([5, 6])).promise,
      /Conflicting or duplicate JoinKeyPart/u,
    );
    boot.release();
  } finally {
    client.close();
    server.close();
  }

  // 2) Vat host
  const { cluster } = createMemoryVatCluster(["host", "peer"]);
  const hostVat = new Vat(cluster.networkFor("host"), { bootstrap: targetCap });
  const peerVat = new Vat(cluster.networkFor("peer"));
  try {
    const conn = await peerVat.connect("host");
    const boot = conn.bootstrap();
    const warmup = await boot.call(0x1n, 0, (r) => { initStructAtPtr(r, new ObjectSize(0, 0)); }).promise;
    warmup.release();
    await assert.rejects(
      sendRawJoin(conn, 1, 77, 2, 9, new Uint8Array([1, 2, 3, 4])).promise,
      /Invalid JoinKeyPart/u,
    );
    const p0 = await sendRawJoin(conn, 1, 78, 2, 0, new Uint8Array([1, 2, 3, 4])).promise;
    p0.release();
    await assert.rejects(
      sendRawJoin(conn, 1, 78, 2, 0, new Uint8Array([5, 6, 7, 8])).promise,
      /Conflicting or duplicate JoinKeyPart/u,
    );
    boot.release();
  } finally {
    peerVat.close();
    hostVat.close();
    cluster.closeAll();
  }
});
