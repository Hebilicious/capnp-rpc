import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";

import {
  PERSISTENT_ANNOTATION_ID,
  PERSISTENT_FILE_ID,
  PERSISTENT_INTERFACE_ID,
  REALM_GATEWAY_INTERFACE_ID,
  decodeExportParams,
  decodeImportParams,
  decodeSaveParams,
  decodeSaveResults,
  encodeExportParams,
  encodeImportParams,
  encodeSaveParams,
  encodeSaveResults,
} from "../src/persistent.ts";
import {
  CAP_DESCRIPTOR_NO_FD,
  RpcExceptionType,
  TwoPartySide,
  decodeRpcMessage,
  decodeTwoPartyJoinKeyPart,
  decodeTwoPartyJoinResult,
  decodeTwoPartyProvisionId,
  decodeTwoPartyVatId,
  encodeRpcMessage,
  encodeTwoPartyJoinKeyPart,
  encodeTwoPartyJoinResult,
  encodeTwoPartyProvisionId,
  encodeTwoPartyVatId,
} from "../src/rpc-schema.ts";
import type { RpcMessageInput } from "../src/rpc-schema.ts";
import { canonicalizeFlat } from "../src/wire.ts";
import {
  FIELD_NO_DISCRIMINANT,
  SCHEMA_FILE_ID,
  SchemaElementSize,
  decodeCodeGeneratorRequest,
  encodeCodeGeneratorRequest,
} from "../src/schema.ts";

const wireFullSchema = path.resolve(import.meta.dirname, "../testdata/wire-full.capnp");
const interopSchema = path.resolve(import.meta.dirname, "../testdata/interop.capnp");
const stdSchemaPath = "/usr/include/capnp/schema.capnp";
const stdRpcPath = "/usr/include/capnp/rpc.capnp";
const stdTwoPartyPath = "/usr/include/capnp/rpc-twoparty.capnp";
const stdPersistentPath = "/usr/include/capnp/persistent.capnp";

function compileSchema(filePath: string): Uint8Array {
  const buf = execFileSync("capnp", ["compile", "-I", "/usr/include", "-o-", filePath]);
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

function capnpDecodeFile(schemaPath: string, typeName: string, bytes: Uint8Array): string {
  return execFileSync("capnp", ["decode", "-I", "/usr/include", schemaPath, typeName], {
    input: Buffer.from(bytes),
    encoding: "utf-8",
  });
}

function capnpEncodeFile(schemaPath: string, typeName: string, text: string): Uint8Array {
  const buf = execFileSync("capnp", ["encode", "-I", "/usr/include", schemaPath, typeName], {
    input: text,
  });
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

test("schema.ts decodes real capnp compile -o- output for schema.capnp, rpc.capnp, persistent.capnp, interop.capnp, and wire-full.capnp", () => {
  // 1) /usr/include/capnp/schema.capnp
  const schemaReq = decodeCodeGeneratorRequest(compileSchema(stdSchemaPath));
  assert.ok(schemaReq.capnpVersion !== undefined);
  assert.ok(schemaReq.capnpVersion.major >= 1);
  assert.equal(schemaReq.requestedFiles.length, 1);
  assert.equal(schemaReq.requestedFiles[0]?.id, SCHEMA_FILE_ID);

  const byName = new Map(schemaReq.nodes.map((n) => [n.displayName.slice(n.displayNamePrefixLength), n]));
  const nodeStruct = byName.get("Node");
  assert.ok(nodeStruct !== undefined && nodeStruct.kind === "struct");
  assert.equal(nodeStruct.dataWordCount, 6);
  assert.equal(nodeStruct.pointerCount, 6);
  assert.equal(nodeStruct.discriminantCount, 6);
  assert.equal(nodeStruct.discriminantOffset, 6);

  const fieldStruct = byName.get("Field");
  assert.ok(fieldStruct !== undefined && fieldStruct.kind === "struct");
  const discValField = fieldStruct.fields.find((f) => f.name === "discriminantValue");
  assert.ok(discValField !== undefined && discValField.kind === "slot");
  assert.equal(discValField.hadExplicitDefault, true);
  assert.deepEqual(discValField.defaultValue, { kind: "uint16", value: FIELD_NO_DISCRIMINANT });

  const elemSizeEnum = byName.get("ElementSize");
  assert.ok(elemSizeEnum !== undefined && elemSizeEnum.kind === "enum");
  assert.deepEqual(
    elemSizeEnum.enumerants.map((e) => e.name),
    ["empty", "bit", "byte", "twoBytes", "fourBytes", "eightBytes", "pointer", "inlineComposite"],
  );

  // 2) /usr/include/capnp/rpc.capnp
  const rpcReq = decodeCodeGeneratorRequest(compileSchema(stdRpcPath));
  const rpcByName = new Map(rpcReq.nodes.map((n) => [n.displayName.slice(n.displayNamePrefixLength), n]));
  const rpcMessageNode = rpcByName.get("Message");
  assert.ok(rpcMessageNode !== undefined && rpcMessageNode.kind === "struct");
  assert.equal(rpcMessageNode.discriminantCount, 14);
  const capDescNode = rpcByName.get("CapDescriptor");
  assert.ok(capDescNode !== undefined && capDescNode.kind === "struct");
  const attachedFd = capDescNode.fields.find((f) => f.name === "attachedFd");
  assert.ok(attachedFd !== undefined && attachedFd.kind === "slot");
  assert.deepEqual(attachedFd.defaultValue, { kind: "uint8", value: 0xff });

  // 3) /usr/include/capnp/persistent.capnp
  const persReq = decodeCodeGeneratorRequest(compileSchema(stdPersistentPath));
  assert.equal(persReq.requestedFiles[0]?.id, PERSISTENT_FILE_ID);
  const persNode = persReq.nodes.find((n) => n.id === PERSISTENT_INTERFACE_ID);
  assert.ok(persNode !== undefined && persNode.kind === "interface");
  assert.equal(persNode.isGeneric, true);
  assert.deepEqual(persNode.parameters.map((p) => p.name), ["SturdyRef", "Owner"]);
  assert.equal(persNode.methods[0]?.name, "save");
  const persAnno = persReq.nodes.find((n) => n.id === PERSISTENT_ANNOTATION_ID);
  assert.ok(persAnno !== undefined && persAnno.kind === "annotation");
  assert.equal(persAnno.targetsInterface, true);
  assert.equal(persAnno.targetsField, true);
  assert.equal(persAnno.targetsStruct, false);

  // 4) testdata/interop.capnp & testdata/wire-full.capnp
  const interopReq = decodeCodeGeneratorRequest(compileSchema(interopSchema));
  assert.ok(interopReq.nodes.some((n) => n.displayName.endsWith("InteropMessage") && n.kind === "struct"));

  const fullReq = decodeCodeGeneratorRequest(compileSchema(wireFullSchema));
  const fullByName = new Map(fullReq.nodes.map((n) => [n.displayName.slice(n.displayNamePrefixLength), n]));

  const wireAll = fullByName.get("WireAll");
  assert.ok(wireAll !== undefined && wireAll.kind === "struct");
  assert.equal(wireAll.preferredListEncoding, SchemaElementSize.INLINE_COMPOSITE);
  const i8Field = wireAll.fields.find((f) => f.name === "i8");
  assert.ok(i8Field !== undefined && i8Field.kind === "slot");
  assert.deepEqual(i8Field.defaultValue, { kind: "int8", value: -42 });
  const f64Field = wireAll.fields.find((f) => f.name === "f64");
  assert.ok(f64Field !== undefined && f64Field.kind === "slot");
  assert.deepEqual(f64Field.defaultValue, { kind: "float64", value: 3.141592653589793 });

  const subIface = fullByName.get("SubIface");
  assert.ok(subIface !== undefined && subIface.kind === "interface");
  assert.equal(subIface.superclasses.length, 1);
  assert.equal(subIface.annotations.length, 1);
  assert.deepEqual(subIface.annotations[0]?.value, { kind: "text", value: "sub" });
  const wrapMethod = subIface.methods[0];
  assert.ok(wrapMethod !== undefined);
  assert.equal(wrapMethod.name, "wrap");
  assert.deepEqual(wrapMethod.implicitParameters.map((p) => p.name), ["T"]);

  const answerConst = fullByName.get("answer");
  assert.ok(answerConst !== undefined && answerConst.kind === "const");
  assert.deepEqual(answerConst.value, { kind: "uint32", value: 42 });

  const greetingConst = fullByName.get("greeting");
  assert.ok(greetingConst !== undefined && greetingConst.kind === "const");
  assert.deepEqual(greetingConst.value, { kind: "text", value: "capnp-typescript" });

  // Round-trip encodeCodeGeneratorRequest -> capnp decode /usr/include/capnp/schema.capnp CodeGeneratorRequest
  const reencoded = encodeCodeGeneratorRequest(fullReq);
  const decodedCgrText = capnpDecodeFile(stdSchemaPath, "CodeGeneratorRequest", reencoded);
  assert.match(decodedCgrText, /WireAll/);
  assert.match(decodedCgrText, /SubIface/);
});

test("rpc-schema.ts encodes and decodes ALL Level 0-4 rpc.capnp messages with C++ capnp parity", () => {
  const joinPartBytes = encodeTwoPartyJoinKeyPart({ joinId: 99, partCount: 2, partNum: 1 });
  const provisionBytes = encodeTwoPartyProvisionId({ joinId: 55 });

  const cases: readonly { readonly name: string; readonly input: RpcMessageInput; readonly expectRegex: RegExp }[] = [
    {
      name: "bootstrap",
      input: {
        kind: "bootstrap",
        bootstrap: { questionId: 1, deprecatedObjectId: (p) => p.setText("main") },
      },
      expectRegex: /bootstrap = \([\s\S]*questionId = 1/,
    },
    {
      name: "call (importedCap, caller, flags, capTable with all 6 CapDescriptor variants)",
      input: {
        kind: "call",
        call: {
          questionId: 2,
          target: { kind: "importedCap", id: 10 },
          interfaceId: 0x123456789abcdef0n,
          methodId: 3,
          allowThirdPartyTailCall: true,
          noPromisePipelining: true,
          onlyPromisePipeline: false,
          sendResultsTo: { kind: "caller" },
          params: {
            content: (p) => p.setText("hello-rpc"),
            capTable: [
              { kind: "none" },
              { kind: "senderHosted", id: 11, attachedFd: 4 },
              { kind: "senderPromise", id: 12 },
              { kind: "receiverHosted", id: 13 },
              {
                kind: "receiverAnswer",
                answer: { questionId: 1, transform: [{ kind: "noop" }, { kind: "getPointerField", field: 2 }] },
              },
              {
                kind: "thirdPartyHosted",
                descriptor: { id: (p) => p.setText("tp-id"), vineId: 44 },
              },
            ],
          },
        },
      },
      expectRegex: /call = \([\s\S]*questionId = 2[\s\S]*attachedFd = 4[\s\S]*vineId = 44[\s\S]*allowThirdPartyTailCall = true/,
    },
    {
      name: "call (promisedAnswer, yourself)",
      input: {
        kind: "call",
        call: {
          questionId: 3,
          target: {
            kind: "promisedAnswer",
            answer: { questionId: 1, transform: [{ kind: "getPointerField", field: 0 }] },
          },
          interfaceId: 0xdeadbeefn,
          methodId: 0,
          sendResultsTo: { kind: "yourself" },
        },
      },
      expectRegex: /sendResultsTo = \(yourself = void\)/,
    },
    {
      name: "call (thirdParty)",
      input: {
        kind: "call",
        call: {
          questionId: 4,
          target: { kind: "importedCap", id: 0 },
          interfaceId: 1n,
          methodId: 1,
          sendResultsTo: { kind: "thirdParty", recipient: (p) => p.setText("vat-c") },
        },
      },
      expectRegex: /sendResultsTo = \([\s\S]*thirdParty = /,
    },
    {
      name: "return (results, releaseParamCaps=false, noFinishNeeded=true)",
      input: {
        kind: "return",
        ret: {
          answerId: 2,
          releaseParamCaps: false,
          noFinishNeeded: true,
          body: {
            kind: "results",
            payload: { content: (p) => p.setCapabilityIndex(0), capTable: [{ kind: "senderHosted", id: 5 }] },
          },
        },
      },
      expectRegex: /return = \([\s\S]*answerId = 2[\s\S]*releaseParamCaps = false[\s\S]*noFinishNeeded = true/,
    },
    {
      name: "return (exception)",
      input: {
        kind: "return",
        ret: {
          answerId: 3,
          body: {
            kind: "exception",
            exception: { reason: "boom", type: RpcExceptionType.OVERLOADED, trace: "stack:1" },
          },
        },
      },
      expectRegex: /reason = "boom"[\s\S]*type = overloaded[\s\S]*trace = "stack:1"/,
    },
    {
      name: "return (canceled)",
      input: { kind: "return", ret: { answerId: 4, body: { kind: "canceled" } } },
      expectRegex: /canceled = void/,
    },
    {
      name: "return (resultsSentElsewhere)",
      input: { kind: "return", ret: { answerId: 5, body: { kind: "resultsSentElsewhere" } } },
      expectRegex: /resultsSentElsewhere = void/,
    },
    {
      name: "return (takeFromOtherQuestion)",
      input: { kind: "return", ret: { answerId: 6, body: { kind: "takeFromOtherQuestion", questionId: 99 } } },
      expectRegex: /takeFromOtherQuestion = 99/,
    },
    {
      name: "return (acceptFromThirdParty)",
      input: {
        kind: "return",
        ret: { answerId: 7, body: { kind: "acceptFromThirdParty", capId: (p) => p.setText("pickup") } },
      },
      expectRegex: /acceptFromThirdParty = /,
    },
    {
      name: "finish (non-default false booleans)",
      input: {
        kind: "finish",
        finish: { questionId: 2, releaseResultCaps: false, requireEarlyCancellationWorkaround: false },
      },
      expectRegex: /finish = \([\s\S]*questionId = 2[\s\S]*releaseResultCaps = false[\s\S]*requireEarlyCancellationWorkaround = false/,
    },
    {
      name: "resolve (cap)",
      input: {
        kind: "resolve",
        resolve: { promiseId: 12, body: { kind: "cap", descriptor: { kind: "senderHosted", id: 88 } } },
      },
      expectRegex: /resolve = \([\s\S]*promiseId = 12[\s\S]*senderHosted = 88/,
    },
    {
      name: "resolve (exception)",
      input: {
        kind: "resolve",
        resolve: {
          promiseId: 13,
          body: { kind: "exception", exception: { reason: "broken", type: RpcExceptionType.DISCONNECTED } },
        },
      },
      expectRegex: /resolve = \([\s\S]*promiseId = 13[\s\S]*type = disconnected/,
    },
    {
      name: "release",
      input: { kind: "release", release: { id: 10, referenceCount: 3 } },
      expectRegex: /release = \(id = 10, referenceCount = 3\)/,
    },
    {
      name: "disembargo (senderLoopback)",
      input: {
        kind: "disembargo",
        disembargo: { target: { kind: "importedCap", id: 7 }, context: { kind: "senderLoopback", embargoId: 101 } },
      },
      expectRegex: /senderLoopback = 101/,
    },
    {
      name: "disembargo (receiverLoopback)",
      input: {
        kind: "disembargo",
        disembargo: { target: { kind: "importedCap", id: 7 }, context: { kind: "receiverLoopback", embargoId: 101 } },
      },
      expectRegex: /receiverLoopback = 101/,
    },
    {
      name: "disembargo (accept)",
      input: {
        kind: "disembargo",
        disembargo: { target: { kind: "importedCap", id: 7 }, context: { kind: "accept" } },
      },
      expectRegex: /accept = void/,
    },
    {
      name: "disembargo (provide)",
      input: {
        kind: "disembargo",
        disembargo: { target: { kind: "importedCap", id: 7 }, context: { kind: "provide", questionId: 55 } },
      },
      expectRegex: /provide = 55/,
    },
    {
      name: "provide",
      input: {
        kind: "provide",
        provide: { questionId: 20, target: { kind: "importedCap", id: 5 }, recipient: (p) => p.setText("bob") },
      },
      expectRegex: /provide = \([\s\S]*questionId = 20/,
    },
    {
      name: "accept",
      input: {
        kind: "accept",
        accept: { questionId: 21, provision: provisionBytes, embargo: true },
      },
      expectRegex: /accept = \([\s\S]*questionId = 21[\s\S]*embargo = true/,
    },
    {
      name: "join",
      input: {
        kind: "join",
        join: { questionId: 22, target: { kind: "importedCap", id: 8 }, keyPart: joinPartBytes },
      },
      expectRegex: /join = \([\s\S]*questionId = 22/,
    },
    {
      name: "abort",
      input: {
        kind: "abort",
        exception: { reason: "fatal", type: RpcExceptionType.UNIMPLEMENTED },
      },
      expectRegex: /abort = \([\s\S]*reason = "fatal"[\s\S]*type = unimplemented/,
    },
    {
      name: "unimplemented",
      input: {
        kind: "unimplemented",
        message: { kind: "release", release: { id: 1, referenceCount: 1 } },
      },
      expectRegex: /unimplemented = \([\s\S]*release = \(id = 1, referenceCount = 1\)/,
    },
  ];

  for (const tc of cases) {
    const encoded = encodeRpcMessage(tc.input);
    const cppText = capnpDecodeFile(stdRpcPath, "Message", encoded);
    assert.match(cppText, tc.expectRegex, `C++ decode failed for ${tc.name}:\n${cppText}`);

    // Round-trip TS encode -> TS decode
    const decoded = decodeRpcMessage(encoded);
    assert.equal(decoded.body.kind, tc.input.kind, `TS decode kind mismatch for ${tc.name}`);

    // When C++ text has no <opaque pointer> placeholders, verify exact canonical byte parity and C++->TS decode
    if (!cppText.includes("<opaque pointer>")) {
      const cppEncoded = capnpEncodeFile(stdRpcPath, "Message", cppText);
      assert.deepEqual(
        canonicalizeFlat(encoded),
        canonicalizeFlat(cppEncoded),
        `Canonical byte parity mismatch with C++ capnp encode for ${tc.name}`,
      );
      const decodedFromCpp = decodeRpcMessage(cppEncoded);
      assert.equal(decodedFromCpp.body.kind, tc.input.kind, `TS decode from C++ kind mismatch for ${tc.name}`);
    }
  }

  // Verify C++ capnp encode -> TS decodeRpcMessage across all Level 0-4 message types
  const cppCases: readonly { readonly text: string; readonly kind: string }[] = [
    { text: "(bootstrap = (questionId = 42))", kind: "bootstrap" },
    {
      text: "(call = (questionId = 1, target = (importedCap = 3), interfaceId = 1234, methodId = 5, allowThirdPartyTailCall = true, noPromisePipelining = true, onlyPromisePipeline = true, sendResultsTo = (yourself = void), params = (capTable = [(senderHosted = 7, attachedFd = 2), (receiverAnswer = (questionId = 9, transform = [(noop = void), (getPointerField = 4)]))])))",
      kind: "call",
    },
    { text: "(return = (answerId = 1, releaseParamCaps = false, noFinishNeeded = true, takeFromOtherQuestion = 8))", kind: "return" },
    { text: "(return = (answerId = 2, exception = (reason = \"err\", type = failed, trace = \"t\")))", kind: "return" },
    { text: "(return = (answerId = 3, canceled = void))", kind: "return" },
    { text: "(return = (answerId = 4, resultsSentElsewhere = void))", kind: "return" },
    { text: "(finish = (questionId = 9, releaseResultCaps = false, requireEarlyCancellationWorkaround = false))", kind: "finish" },
    { text: "(resolve = (promiseId = 3, cap = (thirdPartyHosted = (vineId = 19))))", kind: "resolve" },
    { text: "(resolve = (promiseId = 4, exception = (reason = \"nope\", type = disconnected)))", kind: "resolve" },
    { text: "(release = (id = 5, referenceCount = 2))", kind: "release" },
    { text: "(disembargo = (target = (importedCap = 1), context = (senderLoopback = 77)))", kind: "disembargo" },
    { text: "(disembargo = (target = (importedCap = 1), context = (receiverLoopback = 78)))", kind: "disembargo" },
    { text: "(disembargo = (target = (importedCap = 1), context = (accept = void)))", kind: "disembargo" },
    { text: "(disembargo = (target = (importedCap = 1), context = (provide = 79)))", kind: "disembargo" },
    { text: "(provide = (questionId = 10, target = (importedCap = 2)))", kind: "provide" },
    { text: "(accept = (questionId = 11, embargo = true))", kind: "accept" },
    { text: "(join = (questionId = 12, target = (importedCap = 3)))", kind: "join" },
    { text: "(abort = (reason = \"stop\", type = overloaded))", kind: "abort" },
    { text: "(unimplemented = (release = (id = 9, referenceCount = 1)))", kind: "unimplemented" },
  ];
  for (const cc of cppCases) {
    const cppBytes = capnpEncodeFile(stdRpcPath, "Message", cc.text);
    const decoded = decodeRpcMessage(cppBytes);
    assert.equal(decoded.body.kind, cc.kind, `C++->TS decode mismatch for ${cc.text}`);
  }

  // Verify default fields on Finish & CapDescriptor when C++ encodes empty structs
  const cppDefaultFinish = capnpEncodeFile(stdRpcPath, "Message", "(finish = (questionId = 9))");
  const decFinish = decodeRpcMessage(cppDefaultFinish);
  assert.equal(decFinish.body.kind, "finish");
  if (decFinish.body.kind === "finish") {
    assert.equal(decFinish.body.finish.questionId, 9);
    assert.equal(decFinish.body.finish.releaseResultCaps, true);
    assert.equal(decFinish.body.finish.requireEarlyCancellationWorkaround, true);
  }

  const cppDefaultResolve = capnpEncodeFile(stdRpcPath, "Message", "(resolve = (promiseId = 3, cap = (senderHosted = 7)))");
  const decResolve = decodeRpcMessage(cppDefaultResolve);
  assert.equal(decResolve.body.kind, "resolve");
  if (decResolve.body.kind === "resolve" && decResolve.body.resolve.body.kind === "cap") {
    assert.equal(decResolve.body.resolve.body.descriptor.attachedFd, CAP_DESCRIPTOR_NO_FD);
  }
});

test("rpc-twoparty.capnp codecs match C++ capnp encode/decode", () => {
  const vatClient = encodeTwoPartyVatId({ side: TwoPartySide.CLIENT });
  assert.match(capnpDecodeFile(stdTwoPartyPath, "VatId", vatClient), /side = client/);
  assert.deepEqual(decodeTwoPartyVatId(capnpEncodeFile(stdTwoPartyPath, "VatId", "(side = server)")), {
    side: TwoPartySide.SERVER,
  });

  const prov = encodeTwoPartyProvisionId({ joinId: 12345 });
  assert.match(capnpDecodeFile(stdTwoPartyPath, "ProvisionId", prov), /joinId = 12345/);
  assert.deepEqual(decodeTwoPartyProvisionId(capnpEncodeFile(stdTwoPartyPath, "ProvisionId", "(joinId = 77)")), {
    joinId: 77,
  });

  const keyPart = encodeTwoPartyJoinKeyPart({ joinId: 42, partCount: 3, partNum: 2 });
  assert.match(capnpDecodeFile(stdTwoPartyPath, "JoinKeyPart", keyPart), /joinId = 42, partCount = 3, partNum = 2/);
  assert.deepEqual(
    decodeTwoPartyJoinKeyPart(capnpEncodeFile(stdTwoPartyPath, "JoinKeyPart", "(joinId = 9, partCount = 4, partNum = 1)")),
    { joinId: 9, partCount: 4, partNum: 1 },
  );

  const joinRes = encodeTwoPartyJoinResult({ joinId: 42, succeeded: true, capIndex: 5 });
  const decodedJoinRes = decodeTwoPartyJoinResult(joinRes);
  assert.deepEqual(decodedJoinRes, { joinId: 42, succeeded: true, capIndex: 5 });
  assert.match(capnpDecodeFile(stdTwoPartyPath, "JoinResult", joinRes), /joinId = 42, succeeded = true/);
});

test("persistent.ts codecs and interface IDs round-trip cleanly", () => {
  assert.equal(PERSISTENT_INTERFACE_ID, 0xc8cb212fcd9f5691n);
  assert.equal(REALM_GATEWAY_INTERFACE_ID, 0x84ff286cd00a3ed4n);

  const spBytes = encodeSaveParams({ sealFor: (p) => p.setText("owner-alice") });
  const sp = decodeSaveParams(spBytes);
  assert.equal(sp.value.sealFor.getText(), "owner-alice");

  const srBytes = encodeSaveResults({ sturdyRef: (p) => p.setData(new Uint8Array([1, 2, 3, 4])) });
  const sr = decodeSaveResults(srBytes);
  assert.deepEqual(sr.value.sturdyRef.getData(), new Uint8Array([1, 2, 3, 4]));

  const impBytes = encodeImportParams({
    capIndex: 3,
    params: { sealFor: (p) => p.setText("internal-owner") },
  });
  const imp = decodeImportParams(impBytes);
  assert.equal(imp.value.capIndex, 3);
  assert.equal(imp.value.params.sealFor.getText(), "internal-owner");

  const expBytes = encodeExportParams({
    capIndex: 9,
    params: { sealFor: (p) => p.setText("external-owner") },
  });
  const exp = decodeExportParams(expBytes);
  assert.equal(exp.value.capIndex, 9);
  assert.equal(exp.value.params.sealFor.getText(), "external-owner");
});
