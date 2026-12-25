import {
  CapnpWireError,
  Message,
  ObjectSize,
  Pointer,
  copyPointer,
  embedFrameAtPointer,
} from "./wire.ts";
import type { Struct, WireLimits } from "./wire.ts";

export const RPC_SCHEMA_FILE_ID = 0xb312981b2552a250n;
export const RPC_TWOPARTY_SCHEMA_FILE_ID = 0xa184c7885cdaf2a1n;

export const RpcMessageWhich = {
  UNIMPLEMENTED: 0,
  ABORT: 1,
  CALL: 2,
  RETURN: 3,
  FINISH: 4,
  RESOLVE: 5,
  RELEASE: 6,
  OBSOLETE_SAVE: 7,
  BOOTSTRAP: 8,
  OBSOLETE_DELETE: 9,
  PROVIDE: 10,
  ACCEPT: 11,
  JOIN: 12,
  DISEMBARGO: 13,
} as const;

export type RpcMessageWhich = (typeof RpcMessageWhich)[keyof typeof RpcMessageWhich];

export const RpcExceptionType = {
  FAILED: 0,
  OVERLOADED: 1,
  DISCONNECTED: 2,
  UNIMPLEMENTED: 3,
} as const;

export type RpcExceptionType = (typeof RpcExceptionType)[keyof typeof RpcExceptionType];

export const RpcMessageTargetWhich = {
  IMPORTED_CAP: 0,
  PROMISED_ANSWER: 1,
} as const;

export type RpcMessageTargetWhich = (typeof RpcMessageTargetWhich)[keyof typeof RpcMessageTargetWhich];

export const RpcPromisedAnswerOpWhich = {
  NOOP: 0,
  GET_POINTER_FIELD: 1,
} as const;

export type RpcPromisedAnswerOpWhich = (typeof RpcPromisedAnswerOpWhich)[keyof typeof RpcPromisedAnswerOpWhich];

export const RpcSendResultsToWhich = {
  CALLER: 0,
  YOURSELF: 1,
  THIRD_PARTY: 2,
} as const;

export type RpcSendResultsToWhich = (typeof RpcSendResultsToWhich)[keyof typeof RpcSendResultsToWhich];

export const RpcReturnWhich = {
  RESULTS: 0,
  EXCEPTION: 1,
  CANCELED: 2,
  RESULTS_SENT_ELSEWHERE: 3,
  TAKE_FROM_OTHER_QUESTION: 4,
  ACCEPT_FROM_THIRD_PARTY: 5,
} as const;

export type RpcReturnWhich = (typeof RpcReturnWhich)[keyof typeof RpcReturnWhich];

export const RpcResolveWhich = {
  CAP: 0,
  EXCEPTION: 1,
} as const;

export type RpcResolveWhich = (typeof RpcResolveWhich)[keyof typeof RpcResolveWhich];

export const RpcDisembargoContextWhich = {
  SENDER_LOOPBACK: 0,
  RECEIVER_LOOPBACK: 1,
  ACCEPT: 2,
  PROVIDE: 3,
} as const;

export type RpcDisembargoContextWhich = (typeof RpcDisembargoContextWhich)[keyof typeof RpcDisembargoContextWhich];

export const RpcCapDescriptorWhich = {
  NONE: 0,
  SENDER_HOSTED: 1,
  SENDER_PROMISE: 2,
  RECEIVER_HOSTED: 3,
  RECEIVER_ANSWER: 4,
  THIRD_PARTY_HOSTED: 5,
} as const;

export type RpcCapDescriptorWhich = (typeof RpcCapDescriptorWhich)[keyof typeof RpcCapDescriptorWhich];

export const TwoPartySide = {
  SERVER: 0,
  CLIENT: 1,
} as const;

export type TwoPartySide = (typeof TwoPartySide)[keyof typeof TwoPartySide];

export const CAP_DESCRIPTOR_NO_FD = 0xff;

export type AnyPointerInput = Pointer | Uint8Array | ((ptr: Pointer) => void) | undefined;

export interface RpcException {
  readonly reason: string;
  readonly type: RpcExceptionType;
  readonly trace?: string | undefined;
}

export type RpcPromisedAnswerOp =
  | { readonly kind: "noop" }
  | { readonly kind: "getPointerField"; readonly field: number };

export interface RpcPromisedAnswer {
  readonly questionId: number;
  readonly transform: readonly RpcPromisedAnswerOp[];
}

export type RpcMessageTarget =
  | { readonly kind: "importedCap"; readonly id: number }
  | { readonly kind: "promisedAnswer"; readonly answer: RpcPromisedAnswer };

export interface RpcThirdPartyCapDescriptor {
  readonly id: Pointer;
  readonly vineId: number;
}

export interface RpcThirdPartyCapDescriptorInput {
  readonly id?: AnyPointerInput;
  readonly vineId: number;
}

export type RpcCapDescriptor =
  | { readonly kind: "none"; readonly attachedFd: number }
  | { readonly kind: "senderHosted"; readonly id: number; readonly attachedFd: number }
  | { readonly kind: "senderPromise"; readonly id: number; readonly attachedFd: number }
  | { readonly kind: "receiverHosted"; readonly id: number; readonly attachedFd: number }
  | { readonly kind: "receiverAnswer"; readonly answer: RpcPromisedAnswer; readonly attachedFd: number }
  | { readonly kind: "thirdPartyHosted"; readonly descriptor: RpcThirdPartyCapDescriptor; readonly attachedFd: number };

export type RpcCapDescriptorInput =
  | { readonly kind: "none"; readonly attachedFd?: number | undefined }
  | { readonly kind: "senderHosted"; readonly id: number; readonly attachedFd?: number | undefined }
  | { readonly kind: "senderPromise"; readonly id: number; readonly attachedFd?: number | undefined }
  | { readonly kind: "receiverHosted"; readonly id: number; readonly attachedFd?: number | undefined }
  | { readonly kind: "receiverAnswer"; readonly answer: RpcPromisedAnswer; readonly attachedFd?: number | undefined }
  | { readonly kind: "thirdPartyHosted"; readonly descriptor: RpcThirdPartyCapDescriptorInput; readonly attachedFd?: number | undefined };

export interface RpcPayload {
  readonly content: Pointer;
  readonly capTable: readonly RpcCapDescriptor[];
}

export interface RpcPayloadInput {
  readonly content?: AnyPointerInput;
  readonly capTable?: readonly RpcCapDescriptorInput[] | undefined;
}

export type RpcSendResultsTo =
  | { readonly kind: "caller" }
  | { readonly kind: "yourself" }
  | { readonly kind: "thirdParty"; readonly recipient: Pointer };

export type RpcSendResultsToInput =
  | { readonly kind: "caller" }
  | { readonly kind: "yourself" }
  | { readonly kind: "thirdParty"; readonly recipient?: AnyPointerInput };

export interface RpcCall {
  readonly questionId: number;
  readonly target: RpcMessageTarget;
  readonly interfaceId: bigint;
  readonly methodId: number;
  readonly params: RpcPayload;
  readonly sendResultsTo: RpcSendResultsTo;
  readonly allowThirdPartyTailCall: boolean;
  readonly noPromisePipelining: boolean;
  readonly onlyPromisePipeline: boolean;
}

export interface RpcCallInput {
  readonly questionId: number;
  readonly target: RpcMessageTarget;
  readonly interfaceId: bigint;
  readonly methodId: number;
  readonly params?: RpcPayloadInput | undefined;
  readonly sendResultsTo?: RpcSendResultsToInput | undefined;
  readonly allowThirdPartyTailCall?: boolean | undefined;
  readonly noPromisePipelining?: boolean | undefined;
  readonly onlyPromisePipeline?: boolean | undefined;
}

export type RpcReturnBody =
  | { readonly kind: "results"; readonly payload: RpcPayload }
  | { readonly kind: "exception"; readonly exception: RpcException }
  | { readonly kind: "canceled" }
  | { readonly kind: "resultsSentElsewhere" }
  | { readonly kind: "takeFromOtherQuestion"; readonly questionId: number }
  | { readonly kind: "acceptFromThirdParty"; readonly capId: Pointer };

export type RpcReturnBodyInput =
  | { readonly kind: "results"; readonly payload?: RpcPayloadInput | undefined }
  | { readonly kind: "exception"; readonly exception: RpcException }
  | { readonly kind: "canceled" }
  | { readonly kind: "resultsSentElsewhere" }
  | { readonly kind: "takeFromOtherQuestion"; readonly questionId: number }
  | { readonly kind: "acceptFromThirdParty"; readonly capId?: AnyPointerInput };

export interface RpcReturn {
  readonly answerId: number;
  readonly releaseParamCaps: boolean;
  readonly noFinishNeeded: boolean;
  readonly body: RpcReturnBody;
}

export interface RpcReturnInput {
  readonly answerId: number;
  readonly releaseParamCaps?: boolean | undefined;
  readonly noFinishNeeded?: boolean | undefined;
  readonly body: RpcReturnBodyInput;
}

export interface RpcFinish {
  readonly questionId: number;
  readonly releaseResultCaps: boolean;
  readonly requireEarlyCancellationWorkaround: boolean;
}

export interface RpcFinishInput {
  readonly questionId: number;
  readonly releaseResultCaps?: boolean | undefined;
  readonly requireEarlyCancellationWorkaround?: boolean | undefined;
}

export type RpcResolveBody =
  | { readonly kind: "cap"; readonly descriptor: RpcCapDescriptor }
  | { readonly kind: "exception"; readonly exception: RpcException };

export type RpcResolveBodyInput =
  | { readonly kind: "cap"; readonly descriptor: RpcCapDescriptorInput }
  | { readonly kind: "exception"; readonly exception: RpcException };

export interface RpcResolve {
  readonly promiseId: number;
  readonly body: RpcResolveBody;
}

export interface RpcResolveInput {
  readonly promiseId: number;
  readonly body: RpcResolveBodyInput;
}

export interface RpcRelease {
  readonly id: number;
  readonly referenceCount: number;
}

export type RpcDisembargoContext =
  | { readonly kind: "senderLoopback"; readonly embargoId: number }
  | { readonly kind: "receiverLoopback"; readonly embargoId: number }
  | { readonly kind: "accept" }
  | { readonly kind: "provide"; readonly questionId: number };

export interface RpcDisembargo {
  readonly target: RpcMessageTarget;
  readonly context: RpcDisembargoContext;
}

export interface RpcBootstrap {
  readonly questionId: number;
  readonly deprecatedObjectId: Pointer;
}

export interface RpcBootstrapInput {
  readonly questionId: number;
  readonly deprecatedObjectId?: AnyPointerInput;
}

export interface RpcProvide {
  readonly questionId: number;
  readonly target: RpcMessageTarget;
  readonly recipient: Pointer;
}

export interface RpcProvideInput {
  readonly questionId: number;
  readonly target: RpcMessageTarget;
  readonly recipient?: AnyPointerInput;
}

export interface RpcAccept {
  readonly questionId: number;
  readonly provision: Pointer;
  readonly embargo: boolean;
}

export interface RpcAcceptInput {
  readonly questionId: number;
  readonly provision?: AnyPointerInput;
  readonly embargo?: boolean | undefined;
}

export interface RpcJoin {
  readonly questionId: number;
  readonly target: RpcMessageTarget;
  readonly keyPart: Pointer;
}

export interface RpcJoinInput {
  readonly questionId: number;
  readonly target: RpcMessageTarget;
  readonly keyPart?: AnyPointerInput;
}

export type RpcMessageBody =
  | { readonly kind: "unimplemented"; readonly message: Pointer }
  | { readonly kind: "abort"; readonly exception: RpcException }
  | { readonly kind: "call"; readonly call: RpcCall }
  | { readonly kind: "return"; readonly ret: RpcReturn }
  | { readonly kind: "finish"; readonly finish: RpcFinish }
  | { readonly kind: "resolve"; readonly resolve: RpcResolve }
  | { readonly kind: "release"; readonly release: RpcRelease }
  | { readonly kind: "obsoleteSave"; readonly raw: Pointer }
  | { readonly kind: "bootstrap"; readonly bootstrap: RpcBootstrap }
  | { readonly kind: "obsoleteDelete"; readonly raw: Pointer }
  | { readonly kind: "provide"; readonly provide: RpcProvide }
  | { readonly kind: "accept"; readonly accept: RpcAccept }
  | { readonly kind: "join"; readonly join: RpcJoin }
  | { readonly kind: "disembargo"; readonly disembargo: RpcDisembargo }
  | { readonly kind: "unknown"; readonly tag: number; readonly raw: Struct };

export type RpcMessageInput =
  | { readonly kind: "unimplemented"; readonly message: AnyPointerInput | RpcMessageInput }
  | { readonly kind: "abort"; readonly exception: RpcException }
  | { readonly kind: "call"; readonly call: RpcCallInput }
  | { readonly kind: "return"; readonly ret: RpcReturnInput }
  | { readonly kind: "finish"; readonly finish: RpcFinishInput }
  | { readonly kind: "resolve"; readonly resolve: RpcResolveInput }
  | { readonly kind: "release"; readonly release: RpcRelease }
  | { readonly kind: "bootstrap"; readonly bootstrap: RpcBootstrapInput }
  | { readonly kind: "provide"; readonly provide: RpcProvideInput }
  | { readonly kind: "accept"; readonly accept: RpcAcceptInput }
  | { readonly kind: "join"; readonly join: RpcJoinInput }
  | { readonly kind: "disembargo"; readonly disembargo: RpcDisembargo };

export interface DecodedRpcMessage {
  readonly message: Message;
  readonly body: RpcMessageBody;
}

const SIZE_MESSAGE = ObjectSize.fromWords(1, 1);
const SIZE_EXCEPTION = ObjectSize.fromWords(1, 2);
const SIZE_CALL = ObjectSize.fromWords(3, 3);
const SIZE_RETURN = ObjectSize.fromWords(2, 1);
const SIZE_FINISH = ObjectSize.fromWords(1, 0);
const SIZE_RESOLVE = ObjectSize.fromWords(1, 1);
const SIZE_RELEASE = ObjectSize.fromWords(1, 0);
const SIZE_BOOTSTRAP = ObjectSize.fromWords(1, 1);
const SIZE_PROVIDE = ObjectSize.fromWords(1, 2);
const SIZE_ACCEPT = ObjectSize.fromWords(1, 1);
const SIZE_JOIN = ObjectSize.fromWords(1, 2);
const SIZE_DISEMBARGO = ObjectSize.fromWords(1, 1);
const SIZE_MESSAGE_TARGET = ObjectSize.fromWords(1, 1);
const SIZE_PAYLOAD = ObjectSize.fromWords(0, 2);
const SIZE_PROMISED_ANSWER = ObjectSize.fromWords(1, 1);
const SIZE_PROMISED_ANSWER_OP = ObjectSize.fromWords(1, 0);
const SIZE_CAP_DESCRIPTOR = ObjectSize.fromWords(1, 1);
const SIZE_THIRD_PARTY_CAP_DESCRIPTOR = ObjectSize.fromWords(1, 1);

const SIZE_VAT_ID = ObjectSize.fromWords(1, 0);
const SIZE_PROVISION_ID = ObjectSize.fromWords(1, 0);
const SIZE_RECIPIENT_ID = ObjectSize.fromWords(0, 0);
const SIZE_THIRD_PARTY_CAP_ID = ObjectSize.fromWords(0, 0);
const SIZE_TWO_PARTY_JOIN_KEY_PART = ObjectSize.fromWords(1, 0);
const SIZE_TWO_PARTY_JOIN_RESULT = ObjectSize.fromWords(1, 1);

function toExceptionType(raw: number): RpcExceptionType {
  switch (raw) {
    case 1:
      return RpcExceptionType.OVERLOADED;
    case 2:
      return RpcExceptionType.DISCONNECTED;
    case 3:
      return RpcExceptionType.UNIMPLEMENTED;
    default:
      return RpcExceptionType.FAILED;
  }
}

function writeAnyPointerInput(target: Pointer, input: AnyPointerInput): void {
  if (input === undefined) {
    target.setNull();
    return;
  }
  if (typeof input === "function") {
    input(target);
    return;
  }
  if (input instanceof Uint8Array) {
    embedFrameAtPointer(input, target);
    return;
  }
  copyPointer(input, target);
}

function isRpcMessageInput(value: AnyPointerInput | RpcMessageInput): value is RpcMessageInput {
  return typeof value === "object"
    && value !== null
    && !(value instanceof Uint8Array)
    && !(value instanceof Pointer)
    && "kind" in value;
}

export function readRpcException(s: Struct): RpcException {
  const reason = s.getText(0);
  const type = toExceptionType(s.getEnum(4));
  const trace = s.hasPointer(1) ? s.getText(1) : undefined;
  return trace !== undefined ? { reason, type, trace } : { reason, type };
}

export function writeRpcException(ptr: Pointer, exc: RpcException): void {
  const s = ptr.initStruct(SIZE_EXCEPTION);
  s.setEnum(4, exc.type);
  if (exc.reason.length > 0) s.setText(0, exc.reason);
  if (exc.trace !== undefined && exc.trace.length > 0) s.setText(1, exc.trace);
}

export function readPromisedAnswer(s: Struct): RpcPromisedAnswer {
  const questionId = s.getUint32(0);
  const transform: RpcPromisedAnswerOp[] = [];
  if (s.hasPointer(0)) {
    const list = s.getList(0);
    for (let i = 0; i < list.length; i++) {
      const op = list.getStruct(i);
      const which = op.getUint16(0);
      if (which === RpcPromisedAnswerOpWhich.NOOP) {
        transform.push({ kind: "noop" });
      } else if (which === RpcPromisedAnswerOpWhich.GET_POINTER_FIELD) {
        transform.push({ kind: "getPointerField", field: op.getUint16(2) });
      } else {
        throw new CapnpWireError("invalid-pointer", `Unknown PromisedAnswer.Op discriminant ${which}.`);
      }
    }
  }
  return { questionId, transform };
}

export function writePromisedAnswer(ptr: Pointer, pa: RpcPromisedAnswer): void {
  const s = ptr.initStruct(SIZE_PROMISED_ANSWER);
  s.setUint32(0, pa.questionId);
  if (pa.transform.length > 0) {
    const list = s.initCompositeList(0, pa.transform.length, SIZE_PROMISED_ANSWER_OP);
    for (let i = 0; i < pa.transform.length; i++) {
      const op = pa.transform[i];
      if (op === undefined) continue;
      const dst = list.getStruct(i);
      if (op.kind === "noop") {
        dst.setUint16(0, RpcPromisedAnswerOpWhich.NOOP);
      } else {
        dst.setUint16(0, RpcPromisedAnswerOpWhich.GET_POINTER_FIELD);
        dst.setUint16(2, op.field);
      }
    }
  }
}

export function readMessageTarget(s: Struct): RpcMessageTarget {
  const which = s.getUint16(4);
  if (which === RpcMessageTargetWhich.IMPORTED_CAP) {
    return { kind: "importedCap", id: s.getUint32(0) };
  }
  if (which === RpcMessageTargetWhich.PROMISED_ANSWER) {
    return { kind: "promisedAnswer", answer: readPromisedAnswer(s.getStruct(0)) };
  }
  throw new CapnpWireError("invalid-pointer", `Unknown MessageTarget discriminant ${which}.`);
}

export function writeMessageTarget(ptr: Pointer, target: RpcMessageTarget): void {
  const s = ptr.initStruct(SIZE_MESSAGE_TARGET);
  if (target.kind === "importedCap") {
    s.setUint16(4, RpcMessageTargetWhich.IMPORTED_CAP);
    s.setUint32(0, target.id);
  } else {
    s.setUint16(4, RpcMessageTargetWhich.PROMISED_ANSWER);
    writePromisedAnswer(s.getPointer(0), target.answer);
  }
}

export function readCapDescriptor(s: Struct): RpcCapDescriptor {
  const which = s.getUint16(0);
  const attachedFd = s.getUint8(2, CAP_DESCRIPTOR_NO_FD);
  switch (which) {
    case RpcCapDescriptorWhich.NONE:
      return { kind: "none", attachedFd };
    case RpcCapDescriptorWhich.SENDER_HOSTED:
      return { kind: "senderHosted", id: s.getUint32(4), attachedFd };
    case RpcCapDescriptorWhich.SENDER_PROMISE:
      return { kind: "senderPromise", id: s.getUint32(4), attachedFd };
    case RpcCapDescriptorWhich.RECEIVER_HOSTED:
      return { kind: "receiverHosted", id: s.getUint32(4), attachedFd };
    case RpcCapDescriptorWhich.RECEIVER_ANSWER:
      return { kind: "receiverAnswer", answer: readPromisedAnswer(s.getStruct(0)), attachedFd };
    case RpcCapDescriptorWhich.THIRD_PARTY_HOSTED: {
      const tp = s.getStruct(0);
      return {
        kind: "thirdPartyHosted",
        descriptor: { id: tp.getPointer(0), vineId: tp.getUint32(0) },
        attachedFd,
      };
    }
    default:
      throw new CapnpWireError("invalid-pointer", `Unknown CapDescriptor discriminant ${which}.`);
  }
}

export function writeCapDescriptorStruct(s: Struct, desc: RpcCapDescriptorInput): void {
  if (desc.attachedFd !== undefined) {
    s.setUint8(2, desc.attachedFd, CAP_DESCRIPTOR_NO_FD);
  }
  switch (desc.kind) {
    case "none":
      s.setUint16(0, RpcCapDescriptorWhich.NONE);
      return;
    case "senderHosted":
      s.setUint16(0, RpcCapDescriptorWhich.SENDER_HOSTED);
      s.setUint32(4, desc.id);
      return;
    case "senderPromise":
      s.setUint16(0, RpcCapDescriptorWhich.SENDER_PROMISE);
      s.setUint32(4, desc.id);
      return;
    case "receiverHosted":
      s.setUint16(0, RpcCapDescriptorWhich.RECEIVER_HOSTED);
      s.setUint32(4, desc.id);
      return;
    case "receiverAnswer":
      s.setUint16(0, RpcCapDescriptorWhich.RECEIVER_ANSWER);
      writePromisedAnswer(s.getPointer(0), desc.answer);
      return;
    case "thirdPartyHosted": {
      s.setUint16(0, RpcCapDescriptorWhich.THIRD_PARTY_HOSTED);
      const tp = s.initStruct(0, SIZE_THIRD_PARTY_CAP_DESCRIPTOR);
      tp.setUint32(0, desc.descriptor.vineId);
      writeAnyPointerInput(tp.getPointer(0), desc.descriptor.id);
    }
  }
}

export function readPayload(s: Struct): RpcPayload {
  const capTable: RpcCapDescriptor[] = [];
  if (s.hasPointer(1)) {
    const list = s.getList(1);
    for (let i = 0; i < list.length; i++) {
      capTable.push(readCapDescriptor(list.getStruct(i)));
    }
  }
  return { content: s.getPointer(0), capTable };
}

export function writePayload(ptr: Pointer, payload?: RpcPayloadInput): void {
  const s = ptr.initStruct(SIZE_PAYLOAD);
  if (payload === undefined) return;
  writeAnyPointerInput(s.getPointer(0), payload.content);
  const caps = payload.capTable;
  if (caps !== undefined && caps.length > 0) {
    const list = s.initCompositeList(1, caps.length, SIZE_CAP_DESCRIPTOR);
    for (let i = 0; i < caps.length; i++) {
      const cap = caps[i];
      if (cap !== undefined) writeCapDescriptorStruct(list.getStruct(i), cap);
    }
  }
}

export function readRpcMessage(root: Struct): RpcMessageBody {
  const which = root.getUint16(0);
  switch (which) {
    case RpcMessageWhich.UNIMPLEMENTED:
      return { kind: "unimplemented", message: root.getPointer(0) };
    case RpcMessageWhich.ABORT:
      return { kind: "abort", exception: readRpcException(root.getStruct(0)) };
    case RpcMessageWhich.CALL: {
      const c = root.getStruct(0);
      const srtWhich = c.getUint16(6);
      const sendResultsTo: RpcSendResultsTo = srtWhich === RpcSendResultsToWhich.CALLER
        ? { kind: "caller" }
        : srtWhich === RpcSendResultsToWhich.YOURSELF
          ? { kind: "yourself" }
          : srtWhich === RpcSendResultsToWhich.THIRD_PARTY
            ? { kind: "thirdParty", recipient: c.getPointer(2) }
            : (() => {
              throw new CapnpWireError("invalid-pointer", `Unknown Call.sendResultsTo discriminant ${srtWhich}.`);
            })();
      return {
        kind: "call",
        call: {
          questionId: c.getUint32(0),
          target: readMessageTarget(c.getStruct(0)),
          interfaceId: c.getUint64(8),
          methodId: c.getUint16(4),
          params: readPayload(c.getStruct(1)),
          sendResultsTo,
          allowThirdPartyTailCall: c.getBool(128),
          noPromisePipelining: c.getBool(129),
          onlyPromisePipeline: c.getBool(130),
        },
      };
    }
    case RpcMessageWhich.RETURN: {
      const r = root.getStruct(0);
      const rWhich = r.getUint16(6);
      let body: RpcReturnBody;
      switch (rWhich) {
        case RpcReturnWhich.RESULTS:
          body = { kind: "results", payload: readPayload(r.getStruct(0)) };
          break;
        case RpcReturnWhich.EXCEPTION:
          body = { kind: "exception", exception: readRpcException(r.getStruct(0)) };
          break;
        case RpcReturnWhich.CANCELED:
          body = { kind: "canceled" };
          break;
        case RpcReturnWhich.RESULTS_SENT_ELSEWHERE:
          body = { kind: "resultsSentElsewhere" };
          break;
        case RpcReturnWhich.TAKE_FROM_OTHER_QUESTION:
          body = { kind: "takeFromOtherQuestion", questionId: r.getUint32(8) };
          break;
        case RpcReturnWhich.ACCEPT_FROM_THIRD_PARTY:
          body = { kind: "acceptFromThirdParty", capId: r.getPointer(0) };
          break;
        default:
          throw new CapnpWireError("invalid-pointer", `Unknown Return discriminant ${rWhich}.`);
      }
      return {
        kind: "return",
        ret: {
          answerId: r.getUint32(0),
          releaseParamCaps: r.getBool(32, true),
          noFinishNeeded: r.getBool(33, false),
          body,
        },
      };
    }
    case RpcMessageWhich.FINISH: {
      const f = root.getStruct(0);
      return {
        kind: "finish",
        finish: {
          questionId: f.getUint32(0),
          releaseResultCaps: f.getBool(32, true),
          requireEarlyCancellationWorkaround: f.getBool(33, true),
        },
      };
    }
    case RpcMessageWhich.RESOLVE: {
      const res = root.getStruct(0);
      const resWhich = res.getUint16(4);
      const body: RpcResolveBody = resWhich === RpcResolveWhich.CAP
        ? { kind: "cap", descriptor: readCapDescriptor(res.getStruct(0)) }
        : resWhich === RpcResolveWhich.EXCEPTION
          ? { kind: "exception", exception: readRpcException(res.getStruct(0)) }
          : (() => {
            throw new CapnpWireError("invalid-pointer", `Unknown Resolve discriminant ${resWhich}.`);
          })();
      return {
        kind: "resolve",
        resolve: { promiseId: res.getUint32(0), body },
      };
    }
    case RpcMessageWhich.RELEASE: {
      const rel = root.getStruct(0);
      return {
        kind: "release",
        release: {
          id: rel.getUint32(0),
          referenceCount: rel.getUint32(4),
        },
      };
    }
    case RpcMessageWhich.OBSOLETE_SAVE:
      return { kind: "obsoleteSave", raw: root.getPointer(0) };
    case RpcMessageWhich.BOOTSTRAP: {
      const b = root.getStruct(0);
      return {
        kind: "bootstrap",
        bootstrap: {
          questionId: b.getUint32(0),
          deprecatedObjectId: b.getPointer(0),
        },
      };
    }
    case RpcMessageWhich.OBSOLETE_DELETE:
      return { kind: "obsoleteDelete", raw: root.getPointer(0) };
    case RpcMessageWhich.PROVIDE: {
      const p = root.getStruct(0);
      return {
        kind: "provide",
        provide: {
          questionId: p.getUint32(0),
          target: readMessageTarget(p.getStruct(0)),
          recipient: p.getPointer(1),
        },
      };
    }
    case RpcMessageWhich.ACCEPT: {
      const a = root.getStruct(0);
      return {
        kind: "accept",
        accept: {
          questionId: a.getUint32(0),
          provision: a.getPointer(0),
          embargo: a.getBool(32, false),
        },
      };
    }
    case RpcMessageWhich.JOIN: {
      const j = root.getStruct(0);
      return {
        kind: "join",
        join: {
          questionId: j.getUint32(0),
          target: readMessageTarget(j.getStruct(0)),
          keyPart: j.getPointer(1),
        },
      };
    }
    case RpcMessageWhich.DISEMBARGO: {
      const d = root.getStruct(0);
      const ctxWhich = d.getUint16(4);
      let context: RpcDisembargoContext;
      switch (ctxWhich) {
        case RpcDisembargoContextWhich.SENDER_LOOPBACK:
          context = { kind: "senderLoopback", embargoId: d.getUint32(0) };
          break;
        case RpcDisembargoContextWhich.RECEIVER_LOOPBACK:
          context = { kind: "receiverLoopback", embargoId: d.getUint32(0) };
          break;
        case RpcDisembargoContextWhich.ACCEPT:
          context = { kind: "accept" };
          break;
        case RpcDisembargoContextWhich.PROVIDE:
          context = { kind: "provide", questionId: d.getUint32(0) };
          break;
        default:
          throw new CapnpWireError("invalid-pointer", `Unknown Disembargo.context discriminant ${ctxWhich}.`);
      }
      return {
        kind: "disembargo",
        disembargo: {
          target: readMessageTarget(d.getStruct(0)),
          context,
        },
      };
    }
    default:
      return { kind: "unknown", tag: which, raw: root };
  }
}

export function writeRpcMessage(ptr: Pointer, input: RpcMessageInput): void {
  const root = ptr.initStruct(SIZE_MESSAGE);
  switch (input.kind) {
    case "unimplemented": {
      root.setUint16(0, RpcMessageWhich.UNIMPLEMENTED);
      if (isRpcMessageInput(input.message)) {
        writeRpcMessage(root.getPointer(0), input.message);
      } else {
        writeAnyPointerInput(root.getPointer(0), input.message);
      }
      return;
    }
    case "abort":
      root.setUint16(0, RpcMessageWhich.ABORT);
      writeRpcException(root.getPointer(0), input.exception);
      return;
    case "call": {
      root.setUint16(0, RpcMessageWhich.CALL);
      const c = root.initStruct(0, SIZE_CALL);
      c.setUint32(0, input.call.questionId);
      writeMessageTarget(c.getPointer(0), input.call.target);
      c.setUint64(8, input.call.interfaceId);
      c.setUint16(4, input.call.methodId);
      writePayload(c.getPointer(1), input.call.params);
      const srt = input.call.sendResultsTo ?? { kind: "caller" };
      if (srt.kind === "caller") {
        c.setUint16(6, RpcSendResultsToWhich.CALLER);
      } else if (srt.kind === "yourself") {
        c.setUint16(6, RpcSendResultsToWhich.YOURSELF);
      } else {
        c.setUint16(6, RpcSendResultsToWhich.THIRD_PARTY);
        writeAnyPointerInput(c.getPointer(2), srt.recipient);
      }
      c.setBool(128, input.call.allowThirdPartyTailCall ?? false);
      c.setBool(129, input.call.noPromisePipelining ?? false);
      c.setBool(130, input.call.onlyPromisePipeline ?? false);
      return;
    }
    case "return": {
      root.setUint16(0, RpcMessageWhich.RETURN);
      const r = root.initStruct(0, SIZE_RETURN);
      r.setUint32(0, input.ret.answerId);
      r.setBool(32, input.ret.releaseParamCaps ?? true, true);
      r.setBool(33, input.ret.noFinishNeeded ?? false, false);
      const body = input.ret.body;
      switch (body.kind) {
        case "results":
          r.setUint16(6, RpcReturnWhich.RESULTS);
          writePayload(r.getPointer(0), body.payload);
          return;
        case "exception":
          r.setUint16(6, RpcReturnWhich.EXCEPTION);
          writeRpcException(r.getPointer(0), body.exception);
          return;
        case "canceled":
          r.setUint16(6, RpcReturnWhich.CANCELED);
          return;
        case "resultsSentElsewhere":
          r.setUint16(6, RpcReturnWhich.RESULTS_SENT_ELSEWHERE);
          return;
        case "takeFromOtherQuestion":
          r.setUint16(6, RpcReturnWhich.TAKE_FROM_OTHER_QUESTION);
          r.setUint32(8, body.questionId);
          return;
        case "acceptFromThirdParty":
          r.setUint16(6, RpcReturnWhich.ACCEPT_FROM_THIRD_PARTY);
          writeAnyPointerInput(r.getPointer(0), body.capId);
          return;
      }
    }
    case "finish": {
      root.setUint16(0, RpcMessageWhich.FINISH);
      const f = root.initStruct(0, SIZE_FINISH);
      f.setUint32(0, input.finish.questionId);
      f.setBool(32, input.finish.releaseResultCaps ?? true, true);
      f.setBool(33, input.finish.requireEarlyCancellationWorkaround ?? true, true);
      return;
    }
    case "resolve": {
      root.setUint16(0, RpcMessageWhich.RESOLVE);
      const res = root.initStruct(0, SIZE_RESOLVE);
      res.setUint32(0, input.resolve.promiseId);
      if (input.resolve.body.kind === "cap") {
        res.setUint16(4, RpcResolveWhich.CAP);
        const capStruct = res.initStruct(0, SIZE_CAP_DESCRIPTOR);
        writeCapDescriptorStruct(capStruct, input.resolve.body.descriptor);
      } else {
        res.setUint16(4, RpcResolveWhich.EXCEPTION);
        writeRpcException(res.getPointer(0), input.resolve.body.exception);
      }
      return;
    }
    case "release": {
      root.setUint16(0, RpcMessageWhich.RELEASE);
      const rel = root.initStruct(0, SIZE_RELEASE);
      rel.setUint32(0, input.release.id);
      rel.setUint32(4, input.release.referenceCount);
      return;
    }
    case "bootstrap": {
      root.setUint16(0, RpcMessageWhich.BOOTSTRAP);
      const b = root.initStruct(0, SIZE_BOOTSTRAP);
      b.setUint32(0, input.bootstrap.questionId);
      writeAnyPointerInput(b.getPointer(0), input.bootstrap.deprecatedObjectId);
      return;
    }
    case "provide": {
      root.setUint16(0, RpcMessageWhich.PROVIDE);
      const p = root.initStruct(0, SIZE_PROVIDE);
      p.setUint32(0, input.provide.questionId);
      writeMessageTarget(p.getPointer(0), input.provide.target);
      writeAnyPointerInput(p.getPointer(1), input.provide.recipient);
      return;
    }
    case "accept": {
      root.setUint16(0, RpcMessageWhich.ACCEPT);
      const a = root.initStruct(0, SIZE_ACCEPT);
      a.setUint32(0, input.accept.questionId);
      writeAnyPointerInput(a.getPointer(0), input.accept.provision);
      a.setBool(32, input.accept.embargo ?? false, false);
      return;
    }
    case "join": {
      root.setUint16(0, RpcMessageWhich.JOIN);
      const j = root.initStruct(0, SIZE_JOIN);
      j.setUint32(0, input.join.questionId);
      writeMessageTarget(j.getPointer(0), input.join.target);
      writeAnyPointerInput(j.getPointer(1), input.join.keyPart);
      return;
    }
    case "disembargo": {
      root.setUint16(0, RpcMessageWhich.DISEMBARGO);
      const d = root.initStruct(0, SIZE_DISEMBARGO);
      writeMessageTarget(d.getPointer(0), input.disembargo.target);
      const ctx = input.disembargo.context;
      switch (ctx.kind) {
        case "senderLoopback":
          d.setUint16(4, RpcDisembargoContextWhich.SENDER_LOOPBACK);
          d.setUint32(0, ctx.embargoId);
          return;
        case "receiverLoopback":
          d.setUint16(4, RpcDisembargoContextWhich.RECEIVER_LOOPBACK);
          d.setUint32(0, ctx.embargoId);
          return;
        case "accept":
          d.setUint16(4, RpcDisembargoContextWhich.ACCEPT);
          return;
        case "provide":
          d.setUint16(4, RpcDisembargoContextWhich.PROVIDE);
          d.setUint32(0, ctx.questionId);
          return;
      }
    }
  }
}

export function encodeRpcMessage(input: RpcMessageInput): Uint8Array {
  const message = new Message();
  writeRpcMessage(message.rootPointer(), input);
  return message.toBytes();
}

export function decodeRpcMessage(frame: Uint8Array, limits?: WireLimits): DecodedRpcMessage {
  const message = Message.fromBytes(frame, limits);
  const body = readRpcMessage(message.getRootStruct());
  return { message, body };
}

export interface TwoPartyVatId {
  readonly side: TwoPartySide;
}

export interface TwoPartyProvisionId {
  readonly joinId: number;
}

export interface TwoPartyJoinKeyPart {
  readonly joinId: number;
  readonly partCount: number;
  readonly partNum: number;
}

export interface TwoPartyJoinResult {
  readonly joinId: number;
  readonly succeeded: boolean;
  readonly capIndex: number | undefined;
}

export function readTwoPartyVatId(s: Struct): TwoPartyVatId {
  const raw = s.getEnum(0);
  if (raw !== TwoPartySide.SERVER && raw !== TwoPartySide.CLIENT) {
    throw new CapnpWireError("invalid-pointer", `Unknown rpc-twoparty Side enum value ${raw}.`);
  }
  return { side: raw };
}

export function writeTwoPartyVatId(ptr: Pointer, vatId: TwoPartyVatId): void {
  const s = ptr.initStruct(SIZE_VAT_ID);
  s.setEnum(0, vatId.side);
}

export function encodeTwoPartyVatId(vatId: TwoPartyVatId): Uint8Array {
  const msg = new Message();
  writeTwoPartyVatId(msg.rootPointer(), vatId);
  return msg.toBytes();
}

export function decodeTwoPartyVatId(frame: Uint8Array, limits?: WireLimits): TwoPartyVatId {
  return readTwoPartyVatId(Message.fromBytes(frame, limits).getRootStruct());
}

export function readTwoPartyProvisionId(s: Struct): TwoPartyProvisionId {
  return { joinId: s.getUint32(0) };
}

export function writeTwoPartyProvisionId(ptr: Pointer, provisionId: TwoPartyProvisionId): void {
  const s = ptr.initStruct(SIZE_PROVISION_ID);
  s.setUint32(0, provisionId.joinId);
}

export function encodeTwoPartyProvisionId(provisionId: TwoPartyProvisionId): Uint8Array {
  const msg = new Message();
  writeTwoPartyProvisionId(msg.rootPointer(), provisionId);
  return msg.toBytes();
}

export function decodeTwoPartyProvisionId(frame: Uint8Array, limits?: WireLimits): TwoPartyProvisionId {
  return readTwoPartyProvisionId(Message.fromBytes(frame, limits).getRootStruct());
}

export function writeTwoPartyRecipientId(ptr: Pointer): void {
  ptr.initStruct(SIZE_RECIPIENT_ID);
}

export function writeTwoPartyThirdPartyCapId(ptr: Pointer): void {
  ptr.initStruct(SIZE_THIRD_PARTY_CAP_ID);
}

export function readTwoPartyJoinKeyPart(s: Struct): TwoPartyJoinKeyPart {
  return {
    joinId: s.getUint32(0),
    partCount: s.getUint16(4),
    partNum: s.getUint16(6),
  };
}

export function writeTwoPartyJoinKeyPart(ptr: Pointer, part: TwoPartyJoinKeyPart): void {
  const s = ptr.initStruct(SIZE_TWO_PARTY_JOIN_KEY_PART);
  s.setUint32(0, part.joinId);
  s.setUint16(4, part.partCount);
  s.setUint16(6, part.partNum);
}

export function encodeTwoPartyJoinKeyPart(part: TwoPartyJoinKeyPart): Uint8Array {
  const msg = new Message();
  writeTwoPartyJoinKeyPart(msg.rootPointer(), part);
  return msg.toBytes();
}

export function decodeTwoPartyJoinKeyPart(frame: Uint8Array, limits?: WireLimits): TwoPartyJoinKeyPart {
  return readTwoPartyJoinKeyPart(Message.fromBytes(frame, limits).getRootStruct());
}

export function readTwoPartyJoinResult(s: Struct): TwoPartyJoinResult {
  return {
    joinId: s.getUint32(0),
    succeeded: s.getBool(32),
    capIndex: s.getCapabilityIndex(0),
  };
}

export function writeTwoPartyJoinResult(ptr: Pointer, result: TwoPartyJoinResult): void {
  const s = ptr.initStruct(SIZE_TWO_PARTY_JOIN_RESULT);
  s.setUint32(0, result.joinId);
  s.setBool(32, result.succeeded);
  if (result.capIndex !== undefined) {
    s.setCapabilityIndex(0, result.capIndex);
  }
}

export function encodeTwoPartyJoinResult(result: TwoPartyJoinResult): Uint8Array {
  const msg = new Message();
  writeTwoPartyJoinResult(msg.rootPointer(), result);
  return msg.toBytes();
}

export function decodeTwoPartyJoinResult(frame: Uint8Array, limits?: WireLimits): TwoPartyJoinResult {
  return readTwoPartyJoinResult(Message.fromBytes(frame, limits).getRootStruct());
}
