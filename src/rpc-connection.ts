import {
  Message,
  ObjectSize,
  Pointer,
  PointerType,
  Struct,
  copyPointer,
  embedFrameAtPointer,
  extractPointerFrame,
} from "./wire.ts";
import { decodeCapnpMessage, resolveCapnpLimits } from "./framing.ts";
import type { CapnpConnectionTransport, CapnpLimits, ResolvedCapnpLimits } from "./framing.ts";
import {
  PERSISTENT_INTERFACE_ID,
  PERSISTENT_SAVE_METHOD_ID,
  readSaveParams,
  readSaveResults,
  writeSaveParams,
  writeSaveResults,
} from "./persistent.ts";
import {
  RpcExceptionType,
  encodeRpcMessage,
  readRpcMessage,
} from "./rpc-schema.ts";
import type {
  RpcAccept,
  RpcBootstrap,
  RpcCall,
  RpcCapDescriptor,
  RpcCapDescriptorInput,
  RpcDisembargo,
  RpcFinish,
  RpcJoin,
  RpcMessageBody,
  RpcMessageInput,
  RpcMessageTarget,
  RpcPayload,
  RpcPromisedAnswerOp,
  RpcProvide,
  RpcResolve,
  RpcReturn,
} from "./rpc-schema.ts";
import { RpcMethodNotImplementedError, TypedClientBase } from "./rpc-types.ts";
import type {
  RpcAddCap,
  RpcAnswer,
  RpcBuildResult,
  RpcCallOptions,
  RpcCapHandler,
  RpcClient,
  RpcQuestion,
  RpcServerContext,
} from "./rpc-types.ts";

export { RpcExceptionType };
export const Exception_Type = RpcExceptionType;
export type Exception_Type = RpcExceptionType;

export type RpcCallContext = RpcServerContext;
export type RpcCallResult = RpcBuildResult;
export type RpcCapability = RpcCapHandler;
export type RpcAnswerResult = RpcAnswer;
export type RpcQuestionHandle = RpcQuestion;
export type RpcClientCallOptions = RpcCallOptions;
export type RpcClientRef = RpcClient;

export type TypedClientCtor<T extends TypedClientBase> = new (client: RpcClientRef) => T;

export function initStructAtPtr(ptr: Pointer, size: ObjectSize): Struct {
  return ptr.initStruct(size);
}

export function initChildStruct(parent: Struct, pointerIndex: number, size: ObjectSize): Struct {
  return parent.initStruct(pointerIndex, size);
}

export function readRootStruct(ptr: Pointer): Struct {
  return ptr.getStruct();
}

export function readChildStruct(parent: Struct, pointerIndex: number): Struct {
  return parent.getStruct(pointerIndex);
}

export function writeDataBytes(parent: Struct, pointerIndex: number, bytes: Uint8Array): void {
  parent.setData(pointerIndex, bytes);
}

export function readDataBytes(parent: Struct, pointerIndex: number): Uint8Array {
  return parent.getData(pointerIndex);
}

export function writeInterfaceField(parent: Struct, pointerIndex: number, capIndex: number): void {
  parent.setCapabilityIndex(pointerIndex, capIndex);
}

export function readInterfaceCapIndex(parent: Struct, pointerIndex: number): number | undefined {
  const ptr = parent.getPointer(pointerIndex);
  if (ptr.isNull() || ptr.getPointerType() !== PointerType.OTHER) return undefined;
  return ptr.getCapabilityIndex();
}

export class RpcExceptionError extends Error {
  readonly rpcType: RpcExceptionType;

  constructor(reason: string, rpcType: RpcExceptionType = RpcExceptionType.FAILED) {
    super(reason);
    this.name = "RpcExceptionError";
    this.rpcType = rpcType;
  }
}

export interface RpcRestoreContext {
  readonly peerVatId?: Uint8Array | undefined;
  readonly sturdyRefBytes: Uint8Array;
}

export interface RpcThirdPartyOffer {
  readonly writeThirdPartyCapId: (ptr: Pointer) => void;
  readonly vineId: number;
  readonly provideConnection: RpcConnection;
  readonly provideQuestionId: number;
  readonly provideTarget: RpcMessageTarget;
}

export interface RpcAcceptedThirdParty {
  readonly ref: RpcClientRef;
  readonly onReady?: ((cb: () => void) => void) | undefined;
}

export interface RpcJoinHostResult {
  readonly seq: number;
  readonly succeeded: boolean;
  readonly hostVatId: Uint8Array;
  readonly directCap?: RpcCapability | undefined;
}

export interface RpcVatHooks {
  readonly localVatId: Uint8Array;
  readonly tryProvideThirdParty: (
    recipientConn: RpcConnection,
    cap: RpcClientRef,
    createVine: (proxyCap: RpcCapability) => number,
  ) => RpcThirdPartyOffer | undefined;
  readonly acceptThirdParty: (
    sourceConn: RpcConnection,
    thirdPartyCapId: Pointer,
    vineId: number,
    embargo: boolean,
    releaseVine: () => void,
  ) => RpcClientRef;
  readonly acceptThirdPartyResult: (
    sourceConn: RpcConnection,
    thirdPartyCapId: Pointer,
  ) => Promise<RpcAnswerResult>;
  readonly onProvide: (
    providerConn: RpcConnection,
    questionId: number,
    cap: RpcCapability | RpcClientRef,
    recipient: Pointer,
  ) => { readonly promise: Promise<void>; readonly cancel: () => void };
  readonly onProvideResult: (
    providerConn: RpcConnection,
    recipient: Pointer,
    resultRoot: Pointer,
    resultCaps: readonly (RpcCapability | RpcClientRef | null)[],
  ) => void;
  readonly onAccept: (
    recipientConn: RpcConnection,
    provision: Pointer,
    embargo: boolean,
  ) => {
    readonly promise: Promise<
      | { readonly kind: "cap"; readonly cap: RpcCapability | RpcClientRef }
      | { readonly kind: "payload"; readonly content: Pointer; readonly caps: readonly (RpcCapability | RpcClientRef | null)[] }
    >;
    readonly cancel: () => void;
  };
  readonly onProvideDisembargo: (
    providerConn: RpcConnection,
    provideQuestionId: number,
  ) => void;
  readonly onJoinArrival: (
    conn: RpcConnection,
    canonicalCap: RpcCapability,
    keyPart: DecodedJoinKeyPart,
  ) => { readonly result: RpcJoinHostResult; readonly cancel: () => void };
}

export interface RpcConnectionOptions {
  readonly bootstrap?: RpcCapability | undefined;
  readonly limits?: CapnpLimits | undefined;
  readonly onClose?: ((error?: Error) => void) | undefined;
  readonly onRestore?: ((sturdyRef: Pointer, context: RpcRestoreContext) => Promise<RpcCapability> | RpcCapability) | undefined;
  readonly peerVatId?: Uint8Array | undefined;
  readonly localVatId?: Uint8Array | undefined;
  readonly vatHooks?: RpcVatHooks | undefined;
}

export type ClientRefMeta =
  | { readonly kind: "import"; readonly connection: RpcConnection; readonly importId: number }
  | {
    readonly kind: "promised";
    readonly connection: RpcConnection;
    readonly questionId: number;
    readonly transform: readonly number[];
    readonly getResolvedRef: () => RpcClientRef | null | undefined;
  }
  | { readonly kind: "local"; readonly cap: RpcCapability; readonly connection?: RpcConnection | undefined }
  | {
    readonly kind: "thirdParty";
    readonly getCurrentRef: () => RpcClientRef | undefined;
    readonly waitReady: () => Promise<RpcClientRef>;
    readonly hostVatId: Uint8Array;
  };

export interface DecodedJoinKeyPart {
  readonly joinId: number;
  readonly partCount: number;
  readonly partNum: number;
  readonly keyHash: Uint8Array;
  readonly share: Uint8Array;
}

export interface DecodedJoinResult {
  readonly joinId: number;
  readonly partNum: number;
  readonly seq: number;
  readonly succeeded: boolean;
  readonly hostVatId: Uint8Array;
  readonly capIndex: number | undefined;
}

const SIZE_JOIN_KEY_PART = ObjectSize.fromWords(1, 2);
const SIZE_JOIN_RESULT = ObjectSize.fromWords(2, 2);

export function writeJoinKeyPart(ptr: Pointer, part: DecodedJoinKeyPart): void {
  const s = ptr.initStruct(SIZE_JOIN_KEY_PART);
  s.setUint32(0, part.joinId);
  s.setUint16(4, part.partCount);
  s.setUint16(6, part.partNum);
  s.setData(0, part.keyHash);
  s.setData(1, part.share);
}

export function readJoinKeyPart(ptr: Pointer): DecodedJoinKeyPart {
  const s = ptr.getStruct();
  return {
    joinId: s.getUint32(0),
    partCount: s.getUint16(4),
    partNum: s.getUint16(6),
    keyHash: s.getData(0),
    share: s.getData(1),
  };
}

export function writeJoinResult(ptr: Pointer, result: DecodedJoinResult): void {
  const s = ptr.initStruct(SIZE_JOIN_RESULT);
  s.setUint32(0, result.joinId);
  s.setUint16(4, result.partNum);
  s.setBool(48, result.succeeded);
  s.setUint32(8, result.seq);
  if (result.capIndex !== undefined) {
    s.setCapabilityIndex(0, result.capIndex);
  }
  s.setData(1, result.hostVatId);
}

export function readJoinResult(ptr: Pointer): DecodedJoinResult {
  const s = ptr.getStruct();
  const capPtr = s.getPointer(0);
  const capIndex = !capPtr.isNull() && capPtr.getPointerType() === PointerType.OTHER
    ? capPtr.getCapabilityIndex()
    : undefined;
  return {
    joinId: s.getUint32(0),
    partNum: s.getUint16(4),
    succeeded: s.getBool(48),
    seq: s.getUint32(8),
    hostVatId: s.getData(1),
    capIndex,
  };
}

export function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  globalThis.crypto.getRandomValues(out);
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return out;
}

const proxyTargetMap = new WeakMap<RpcCapability, RpcClientRef>();
const wrappedCapIdentityMap = new WeakMap<RpcCapability, RpcCapability>();
const answerCapCountMap = new WeakMap<RpcAnswerResult, number>();
const contextCapCountMap = new WeakMap<RpcCallContext, number>();
const clientRefMetaMap = new WeakMap<RpcClientRef, ClientRefMeta>();
const capObjectIds = new WeakMap<RpcCapability, number>();
let nextCapObjectId = 1;

export function getClientRefMeta(ref: RpcClientRef): ClientRefMeta | undefined {
  return clientRefMetaMap.get(ref);
}

export function setClientRefMeta(ref: RpcClientRef, meta: ClientRefMeta): void {
  clientRefMetaMap.set(ref, meta);
}

export function getProxyTarget(cap: RpcCapability): RpcClientRef | undefined {
  return proxyTargetMap.get(cap);
}

export function getAnswerCapCount(answer: RpcAnswerResult): number {
  return answerCapCountMap.get(answer) ?? 0;
}

export function unwrapCapabilityIdentity(cap: RpcCapability): RpcCapability {
  let current = cap;
  const visited = new Set<RpcCapability>();
  for (;;) {
    if (visited.has(current)) return current;
    visited.add(current);
    const inner = wrappedCapIdentityMap.get(current);
    if (inner === undefined) return current;
    current = inner;
  }
}

export function getCapabilityIdentityId(cap: RpcCapability): number {
  const canonical = unwrapCapabilityIdentity(cap);
  const existing = capObjectIds.get(canonical);
  if (existing !== undefined) return existing;
  const id = nextCapObjectId++;
  capObjectIds.set(canonical, id);
  return id;
}

export function createTransparentProxy(target: RpcClientRef, releaseOnDrop = false): RpcCapability {
  const proxy: RpcCapability = {
    call: async (interfaceId, methodId, params, ctx) => {
      const incomingCount = contextCapCountMap.get(ctx) ?? 0;
      const q = target.call(
        interfaceId,
        methodId,
        (root, addCap) => {
          copyPointer(params, root);
          for (let i = 0; i < incomingCount; i++) {
            addCap(ctx.getCap(i));
          }
        },
        { signal: ctx.signal },
      );
      const res = await q.promise;
      const outCapCount = getAnswerCapCount(res);
      const outCaps: (RpcClientRef | null)[] = [];
      for (let i = 0; i < outCapCount; i++) {
        outCaps.push(res.getCap(i));
      }
      const outMsg = new Message();
      copyPointer(res.content, outMsg.rootPointer());
      res.release();
      return {
        build: (root, exportCap) => {
          copyPointer(outMsg.rootPointer(), root);
          for (const outCap of outCaps) {
            if (outCap !== null) {
              exportCap(outCap);
            } else {
              exportCap(NULL_PLACEHOLDER_CAP);
            }
          }
        },
      };
    },
    onRelease: releaseOnDrop ? () => target.release() : undefined,
  };
  proxyTargetMap.set(proxy, target);
  return proxy;
}

const NULL_PLACEHOLDER_CAP: RpcCapability = {
  call: () => {
    throw new RpcExceptionError("Called null capability.", RpcExceptionType.FAILED);
  },
};

export function proxyCapability(target: RpcClientRef | TypedClientBase, releaseOnDrop = false): RpcCapability {
  const ref = target instanceof TypedClientBase ? target.client : target;
  return createTransparentProxy(ref, releaseOnDrop);
}

export interface SaveCapabilityOptions {
  readonly sealFor?: Uint8Array | string | Pointer | ((ptr: Pointer) => void) | undefined;
  readonly signal?: AbortSignal | undefined;
}

export function makePersistentCapability(
  cap: RpcCapability,
  onSave: (sealFor: Pointer) => Promise<Uint8Array | Pointer | ((ptr: Pointer) => void)> | Uint8Array | Pointer | ((ptr: Pointer) => void),
): RpcCapability {
  const wrapper: RpcCapability = {
    call: async (interfaceId, methodId, params, context) => {
      if (interfaceId === PERSISTENT_INTERFACE_ID && methodId === PERSISTENT_SAVE_METHOD_ID) {
        const saveParams = readSaveParams(params.getStruct());
        const saved = await onSave(saveParams.sealFor);
        return {
          build: (root) => {
            if (saved instanceof Uint8Array) {
              writeSaveResults(root, { sturdyRef: (p) => p.setData(saved) });
            } else {
              writeSaveResults(root, { sturdyRef: saved });
            }
          },
        };
      }
      return cap.call(interfaceId, methodId, params, context);
    },
    onRelease: cap.onRelease,
  };
  wrappedCapIdentityMap.set(wrapper, unwrapCapabilityIdentity(cap));
  return wrapper;
}

export async function saveCapability(
  target: RpcClientRef | TypedClientBase,
  options?: SaveCapabilityOptions,
): Promise<Uint8Array> {
  const ref = target instanceof TypedClientBase ? target.client : target;
  const call = ref.call(
    PERSISTENT_INTERFACE_ID,
    PERSISTENT_SAVE_METHOD_ID,
    (root) => {
      const seal = options?.sealFor;
      if (seal === undefined) {
        writeSaveParams(root);
      } else if (seal instanceof Uint8Array) {
        writeSaveParams(root, { sealFor: (p) => p.setData(seal) });
      } else if (typeof seal === "string") {
        writeSaveParams(root, { sealFor: (p) => p.setData(UTF8_ENC.encode(seal)) });
      } else {
        writeSaveParams(root, { sealFor: seal });
      }
    },
    options?.signal !== undefined ? { signal: options.signal } : undefined,
  );
  const res = await call.promise;
  try {
    const saveResults = readSaveResults(res.content.getStruct());
    const frame = extractPointerFrame(saveResults.sturdyRef);
    return frame ?? new Uint8Array(0);
  } finally {
    res.release();
  }
}

export interface PersistentRegisterOptions {
  readonly id?: string | undefined;
  readonly restore?: (() => Promise<RpcCapability> | RpcCapability) | undefined;
}

interface StoredSturdyRef {
  readonly cap: RpcCapability;
  readonly restoreFactory?: (() => Promise<RpcCapability> | RpcCapability) | undefined;
  readonly sealedFor?: Uint8Array | undefined;
}

const UTF8_ENC = new TextEncoder();

function readSealOwnerBytes(ptr: Pointer): Uint8Array | undefined {
  if (ptr.isNull()) return undefined;
  if (ptr.getPointerType() === PointerType.LIST) {
    return ptr.getData();
  }
  return extractPointerFrame(ptr);
}

export class PersistentRegistry {
  private readonly entries = new Map<string, StoredSturdyRef>();

  register(cap: RpcCapability, options?: PersistentRegisterOptions): RpcCapability {
    const persistent = makePersistentCapability(cap, (sealFor) => {
      const tokenBytes = options?.id !== undefined
        ? UTF8_ENC.encode(`${options.id}:${bytesToHex(randomBytes(16))}`)
        : randomBytes(24);
      const tokenKey = bytesToHex(tokenBytes);
      const sealedFor = readSealOwnerBytes(sealFor);
      this.entries.set(tokenKey, {
        cap: persistent,
        restoreFactory: options?.restore,
        sealedFor,
      });
      return tokenBytes;
    });
    return persistent;
  }

  async restore(sturdyRef: Pointer, context?: RpcRestoreContext): Promise<RpcCapability> {
    if (sturdyRef.isNull()) {
      throw new RpcExceptionError("Null SturdyRef.", RpcExceptionType.FAILED);
    }
    const tokenBytes = sturdyRef.getData();
    const tokenKey = bytesToHex(tokenBytes);
    const entry = this.entries.get(tokenKey);
    if (entry === undefined) {
      throw new RpcExceptionError("Unknown or revoked SturdyRef.", RpcExceptionType.FAILED);
    }
    if (entry.sealedFor !== undefined) {
      const caller = context?.peerVatId;
      if (caller === undefined || !bytesEqual(caller, entry.sealedFor)) {
        throw new RpcExceptionError("SturdyRef is sealed for a different owner.", RpcExceptionType.FAILED);
      }
    }
    if (entry.restoreFactory !== undefined) {
      return entry.restoreFactory();
    }
    return entry.cap;
  }

  revoke(sturdyRefBytes: Uint8Array): boolean {
    try {
      const msg = Message.fromBytes(sturdyRefBytes);
      const tokenBytes = msg.rootPointer().getData();
      return this.entries.delete(bytesToHex(tokenBytes));
    } catch {
      return this.entries.delete(bytesToHex(sturdyRefBytes));
    }
  }

  asRestoreHandler(): (sturdyRef: Pointer, context: RpcRestoreContext) => Promise<RpcCapability> {
    return (sturdyRef, context) => this.restore(sturdyRef, context);
  }
}

export const SturdyRefStore = PersistentRegistry;
export type SturdyRefStore = PersistentRegistry;

export interface RpcStreamOptions {
  readonly maxInFlight?: number | undefined;
}

export class RpcStream {
  private readonly client: RpcClientRef;
  private readonly maxInFlight: number;
  private inFlight = 0;
  private stickyError: Error | undefined;
  private readonly slotWaiters: { readonly resolve: () => void; readonly reject: (err: Error) => void }[] = [];
  private readonly flushWaiters: { readonly resolve: () => void; readonly reject: (err: Error) => void }[] = [];

  constructor(client: RpcClientRef, options?: RpcStreamOptions) {
    this.client = client;
    const max = options?.maxInFlight ?? 16;
    if (!Number.isInteger(max) || max < 1) {
      throw new RpcExceptionError("maxInFlight must be a positive integer.", RpcExceptionType.FAILED);
    }
    this.maxInFlight = max;
  }

  get inFlightCount(): number {
    return this.inFlight;
  }

  get error(): Error | undefined {
    return this.stickyError;
  }

  async send(
    interfaceId: bigint,
    methodId: number,
    buildParams: (root: Pointer, addCap: RpcAddCap) => void,
    options?: RpcClientCallOptions,
  ): Promise<void> {
    if (this.stickyError !== undefined) {
      throw this.stickyError;
    }
    if (this.inFlight >= this.maxInFlight) {
      await new Promise<void>((resolve, reject) => {
        this.slotWaiters.push({ resolve, reject });
      });
      if (this.stickyError !== undefined) {
        throw this.stickyError;
      }
    }
    this.inFlight += 1;
    const q = this.client.call(interfaceId, methodId, buildParams, {
      ...options,
      noPromisePipelining: true,
    });
    void q.promise.then(
      (res) => {
        res.release();
        this.inFlight -= 1;
        this.wakeNext();
      },
      (err: unknown) => {
        this.inFlight -= 1;
        const error = err instanceof Error ? err : new Error(String(err));
        if (this.stickyError === undefined) {
          this.stickyError = error;
        }
        this.failAllWaiters(this.stickyError);
      },
    );
  }

  async flush(): Promise<void> {
    if (this.stickyError !== undefined) {
      throw this.stickyError;
    }
    if (this.inFlight === 0) return;
    await new Promise<void>((resolve, reject) => {
      this.flushWaiters.push({ resolve, reject });
    });
  }

  private wakeNext(): void {
    if (this.stickyError !== undefined) {
      this.failAllWaiters(this.stickyError);
      return;
    }
    const nextSlot = this.slotWaiters.shift();
    if (nextSlot !== undefined) {
      nextSlot.resolve();
    }
    if (this.inFlight === 0) {
      const flushers = this.flushWaiters.splice(0, this.flushWaiters.length);
      for (const f of flushers) f.resolve();
    }
  }

  private failAllWaiters(error: Error): void {
    const slots = this.slotWaiters.splice(0, this.slotWaiters.length);
    for (const s of slots) s.reject(error);
    const flushers = this.flushWaiters.splice(0, this.flushWaiters.length);
    for (const f of flushers) f.reject(error);
  }
}

export function openRpcStream(target: RpcClientRef | TypedClientBase, options?: RpcStreamOptions): RpcStream {
  const ref = target instanceof TypedClientBase ? target.client : target;
  return new RpcStream(ref, options);
}

interface ExportEntry {
  readonly id: number;
  readonly cap: RpcCapability;
  refCount: number;
}

type ImportResolution =
  | { readonly kind: "import"; readonly importId: number }
  | { readonly kind: "export"; readonly exportId: number }
  | { readonly kind: "ref"; readonly ref: RpcClientRef }
  | { readonly kind: "error"; readonly error: Error };

interface ImportEntry {
  readonly id: number;
  remoteRefs: number;
  localRefs: number;
  hasSentCalls: boolean;
  resolvedTo?: ImportResolution | undefined;
}

interface QuestionEntry {
  readonly id: number;
  readonly sentParamExportIds: number[];
  readonly promise: Promise<RpcAnswerResult>;
  readonly resolve: (result: RpcAnswerResult) => void;
  readonly reject: (error: Error) => void;
  finished: boolean;
  releasedResultCaps: boolean;
  resolvedCapRefs: (RpcClientRef | null)[];
  readonly retainedCapIndices: Set<number>;
  readonly pipelinedPaths: number[][];
  resolvedRoot?: Pointer | undefined;
  error?: Error | undefined;
  readonly resolvedListeners: (() => void)[];
  readonly holdFinish: boolean;
  readonly onlyPromisePipeline: boolean;
}

type QueuedAnswerOp =
  | {
    readonly kind: "call";
    readonly answerId: number;
    readonly interfaceId: bigint;
    readonly methodId: number;
    readonly params: Pointer;
    readonly paramCaps: (RpcClientRef | null)[];
    readonly transform: readonly number[];
    readonly sendResultsTo: RpcCall["sendResultsTo"];
  }
  | {
    readonly kind: "disembargo";
    readonly transform: readonly number[];
    readonly context: RpcDisembargo["context"];
  }
  | {
    readonly kind: "provide";
    readonly answerId: number;
    readonly transform: readonly number[];
    readonly recipient: Pointer;
  }
  | {
    readonly kind: "join";
    readonly answerId: number;
    readonly transform: readonly number[];
    readonly keyPart: Pointer;
  };

interface AnswerEntry {
  readonly id: number;
  readonly abortController: AbortController;
  readonly exportedResultIds: number[];
  done: boolean;
  finishReceived: boolean;
  finishReleaseResultCaps: boolean;
  resultRoot?: Pointer | undefined;
  resultCapEntries?: (ExportEntry | RpcClientRef | null)[] | undefined;
  error?: Error | undefined;
  readonly queued: QueuedAnswerOp[];
  readonly resolvedListeners: (() => void)[];
  readonly vineIdByCapIndex: Map<number, number>;
  onFinishCancel?: (() => void) | undefined;
}

interface QueuedEmbargoCall {
  readonly interfaceId: bigint;
  readonly methodId: number;
  readonly paramsRoot: Pointer;
  readonly passedCaps: (RpcClientRef | null)[];
  readonly abortController: AbortController;
  readonly resolve: (res: RpcAnswerResult) => void;
  readonly reject: (err: Error) => void;
  canceled: boolean;
}

interface EmbargoState {
  readonly id: number;
  readonly targetCap: RpcCapability;
  lifted: boolean;
  readonly queued: QueuedEmbargoCall[];
}

interface VineProvideLink {
  readonly provideConnection: RpcConnection;
  readonly provideQuestionId: number;
  readonly provideTarget: RpcMessageTarget;
}

interface LocalJoinBucket {
  readonly partCount: number;
  readonly shareLength: number;
  readonly receivedParts: Map<number, Uint8Array>;
  nextSeq: number;
}

function toTransformOps(transform: readonly number[]): RpcPromisedAnswerOp[] {
  return transform.map((field) => ({ kind: "getPointerField", field }));
}

function toReadTransform(ops: readonly RpcPromisedAnswerOp[]): number[] {
  const out: number[] = [];
  for (const op of ops) {
    if (op.kind === "getPointerField") out.push(op.field);
  }
  return out;
}

function transformKey(transform: readonly number[]): string {
  return transform.join(".");
}

export class RpcConnection {
  private readonly transport: CapnpConnectionTransport;
  private readonly limits: ResolvedCapnpLimits;
  private readonly bootstrapCap: RpcCapability | undefined;
  private readonly onCloseCallback: ((error?: Error) => void) | undefined;
  private readonly onRestoreCallback: ((sturdyRef: Pointer, context: RpcRestoreContext) => Promise<RpcCapability> | RpcCapability) | undefined;
  readonly peerVatId: Uint8Array | undefined;
  readonly localVatId: Uint8Array;
  private readonly vatHooks: RpcVatHooks | undefined;

  private nextQuestionId = 1;
  private nextExportId = 1;
  private nextEmbargoId = 1;

  private readonly questions = new Map<number, QuestionEntry>();
  private readonly answers = new Map<number, AnswerEntry>();
  private readonly exports = new Map<number, ExportEntry>();
  private readonly imports = new Map<number, ImportEntry>();
  private readonly capToExportId = new WeakMap<RpcCapability, number>();
  private readonly pendingEmbargoes = new Map<number, EmbargoState>();
  private readonly vineLinks = new Map<number, VineProvideLink>();
  private readonly localJoinBuckets = new Map<string, LocalJoinBucket>();

  private readonly deliveryQueue: (() => void)[] = [];
  private deliveryScheduled = false;

  private readonly importFinalizer: FinalizationRegistry<number> | undefined;

  private closed = false;
  private closeError: Error | undefined;

  constructor(transport: CapnpConnectionTransport, options?: RpcConnectionOptions) {
    this.transport = transport;
    this.limits = resolveCapnpLimits(options?.limits);
    this.bootstrapCap = options?.bootstrap;
    this.onCloseCallback = options?.onClose;
    this.onRestoreCallback = options?.onRestore;
    this.peerVatId = options?.peerVatId;
    this.vatHooks = options?.vatHooks;
    this.localVatId = options?.localVatId ?? options?.vatHooks?.localVatId ?? randomBytes(16);

    this.importFinalizer = typeof FinalizationRegistry !== "undefined"
      ? new FinalizationRegistry<number>((importId) => {
        if (!this.closed) {
          this.releaseImportLocal(importId);
        }
      })
      : undefined;

    this.transport.onFrame((frame) => this.handleRawFrame(frame));
    this.transport.onClose((error) => this.handleClosed(error));
  }

  get isClosed(): boolean {
    return this.closed;
  }

  bootstrap(): RpcClientRef {
    return this.sendBootstrap(undefined);
  }

  bootstrapTyped<T extends TypedClientBase>(ClientCtor: TypedClientCtor<T>): T {
    return new ClientCtor(this.bootstrap());
  }

  restore(sturdyRef: Uint8Array | Pointer | ((ptr: Pointer) => void)): RpcClientRef {
    return this.sendBootstrap(sturdyRef);
  }

  restoreTyped<T extends TypedClientBase>(
    sturdyRef: Uint8Array | Pointer | ((ptr: Pointer) => void),
    ClientCtor: TypedClientCtor<T>,
  ): T {
    return new ClientCtor(this.restore(sturdyRef));
  }

  private sendBootstrap(objectId: Uint8Array | Pointer | ((ptr: Pointer) => void) | undefined): RpcClientRef {
    if (this.closed) {
      return this.brokenClientRef(this.closeError ?? new RpcExceptionError("Connection closed.", RpcExceptionType.DISCONNECTED));
    }
    const questionId = this.nextQuestionId++;
    const entry = this.registerQuestion(questionId, [], false);
    this.sendRpcMessage({
      kind: "bootstrap",
      bootstrap: {
        questionId,
        deprecatedObjectId: objectId === undefined
          ? undefined
          : objectId instanceof Uint8Array
            ? (ptr) => {
              try {
                embedFrameAtPointer(objectId, ptr);
              } catch {
                ptr.setData(objectId);
              }
            }
            : objectId,
      },
    });
    const ref = this.createPromisedClientRef(entry, []);
    void entry.promise.then((res) => res.release(), () => {});
    return ref;
  }

  close(code?: number, reason?: string): void {
    if (this.closed) return;
    this.transport.close(code, reason);
    this.handleClosed();
  }

  abort(reason: string, type: RpcExceptionType = RpcExceptionType.FAILED): void {
    if (this.closed) return;
    try {
      this.sendRpcMessage({
        kind: "abort",
        exception: { reason, type },
      });
    } catch {
    }
    this.close();
  }

  /** @internal */
  _sendProvide(
    target: RpcMessageTarget,
    writeRecipient: (ptr: Pointer) => void,
  ): { readonly questionId: number; readonly promise: Promise<RpcAnswerResult>; readonly cancel: () => void } {
    if (this.closed) {
      const err = this.closeError ?? new RpcExceptionError("Connection closed.", RpcExceptionType.DISCONNECTED);
      const p = Promise.reject<RpcAnswerResult>(err);
      p.catch(() => {});
      return { questionId: 0, promise: p, cancel: () => {} };
    }
    const questionId = this.nextQuestionId++;
    const entry = this.registerQuestion(questionId, [], false);
    this.sendRpcMessage({
      kind: "provide",
      provide: {
        questionId,
        target,
        recipient: writeRecipient,
      },
    });
    const handle = this.makeQuestionHandle(entry);
    return {
      questionId,
      promise: entry.promise,
      cancel: handle.cancel,
    };
  }

  /** @internal */
  _sendAccept(
    writeProvision: (ptr: Pointer) => void,
    embargo: boolean,
  ): { readonly questionId: number; readonly promise: Promise<RpcAnswerResult>; readonly ref: RpcClientRef; readonly cancel: () => void } {
    if (this.closed) {
      const err = this.closeError ?? new RpcExceptionError("Connection closed.", RpcExceptionType.DISCONNECTED);
      const p = Promise.reject<RpcAnswerResult>(err);
      p.catch(() => {});
      return { questionId: 0, promise: p, ref: this.brokenClientRef(err), cancel: () => {} };
    }
    const questionId = this.nextQuestionId++;
    const entry = this.registerQuestion(questionId, [], false);
    this.sendRpcMessage({
      kind: "accept",
      accept: {
        questionId,
        provision: writeProvision,
        embargo,
      },
    });
    const ref = this.createPromisedClientRef(entry, []);
    const handle = this.makeQuestionHandle(entry);
    return {
      questionId,
      promise: entry.promise,
      ref,
      cancel: handle.cancel,
    };
  }

  /** @internal */
  _sendJoin(
    target: RpcMessageTarget,
    writeKeyPart: (ptr: Pointer) => void,
  ): { readonly questionId: number; readonly promise: Promise<RpcAnswerResult>; readonly finish: () => void } {
    if (this.closed) {
      const err = this.closeError ?? new RpcExceptionError("Connection closed.", RpcExceptionType.DISCONNECTED);
      const p = Promise.reject<RpcAnswerResult>(err);
      p.catch(() => {});
      return { questionId: 0, promise: p, finish: () => {} };
    }
    const questionId = this.nextQuestionId++;
    const entry = this.registerQuestion(questionId, [], true);
    this.sendRpcMessage({
      kind: "join",
      join: {
        questionId,
        target,
        keyPart: writeKeyPart,
      },
    });
    const finish = () => {
      if (entry.finished || this.closed) return;
      entry.finished = true;
      this.sendRpcMessage({
        kind: "finish",
        finish: { questionId, releaseResultCaps: false, requireEarlyCancellationWorkaround: false },
      });
    };
    return { questionId, promise: entry.promise, finish };
  }

  /** @internal */
  _sendDisembargoProvide(target: RpcMessageTarget, provideQuestionId: number): void {
    if (this.closed) return;
    this.sendRpcMessage({
      kind: "disembargo",
      disembargo: {
        target,
        context: { kind: "provide", questionId: provideQuestionId },
      },
    });
  }

  /** @internal */
  _sendDisembargoAccept(target: RpcMessageTarget): void {
    if (this.closed) return;
    this.sendRpcMessage({
      kind: "disembargo",
      disembargo: {
        target,
        context: { kind: "accept" },
      },
    });
  }

  /** @internal */
  _getMessageTargetForRef(ref: RpcClientRef): RpcMessageTarget | undefined {
    const meta = clientRefMetaMap.get(ref);
    if (meta === undefined) return undefined;
    if (meta.kind === "import" && meta.connection === this) {
      const resolved = this.resolveImportTarget(meta.importId);
      if (resolved.kind === "import") {
        return { kind: "importedCap", id: resolved.importId };
      }
      if (resolved.kind === "ref") {
        return this._getMessageTargetForRef(resolved.ref);
      }
      return undefined;
    }
    if (meta.kind === "promised" && meta.connection === this) {
      const resolvedRef = meta.getResolvedRef();
      if (resolvedRef !== undefined) {
        return resolvedRef === null ? undefined : this._getMessageTargetForRef(resolvedRef);
      }
      return {
        kind: "promisedAnswer",
        answer: { questionId: meta.questionId, transform: toTransformOps(meta.transform) },
      };
    }
    return undefined;
  }

  /** @internal */
  _resolveImportIdForRef(ref: RpcClientRef): number | undefined {
    return this.importIdOfClientRef(ref);
  }

  /** @internal */
  _retainRef(ref: RpcClientRef): RpcClientRef {
    const meta = clientRefMetaMap.get(ref);
    if (meta?.kind === "import" && meta.connection === this) {
      const resolved = this.resolveImportTarget(meta.importId);
      if (resolved.kind === "import") {
        const imp = this.imports.get(resolved.importId);
        if (imp !== undefined) {
          imp.localRefs += 1;
          return this.createImportClientRef(resolved.importId);
        }
      }
    }
    return ref;
  }

  /** @internal */
  _createLocalClientRef(cap: RpcCapability): RpcClientRef {
    return this.createLocalClientRef(cap);
  }

  private enqueueDelivery(fn: () => void): void {
    this.deliveryQueue.push(fn);
    if (this.deliveryScheduled) return;
    this.deliveryScheduled = true;
    queueMicrotask(() => {
      this.deliveryScheduled = false;
      while (this.deliveryQueue.length > 0) {
        const next = this.deliveryQueue.shift();
        if (next !== undefined) {
          next();
        }
      }
    });
  }

  private sendRpcMessage(input: RpcMessageInput): void {
    if (this.closed) return;
    this.transport.send(encodeRpcMessage(input));
  }

  private handleClosed(error?: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.closeError = error ?? new RpcExceptionError("Connection closed.", RpcExceptionType.DISCONNECTED);

    for (const q of this.questions.values()) {
      q.error = this.closeError;
      q.reject(this.closeError);
      for (const listener of q.resolvedListeners) listener();
    }
    this.questions.clear();

    for (const embargo of this.pendingEmbargoes.values()) {
      embargo.lifted = true;
      const queued = embargo.queued.splice(0, embargo.queued.length);
      for (const item of queued) {
        item.reject(this.closeError);
      }
    }
    this.pendingEmbargoes.clear();

    for (const a of this.answers.values()) {
      a.abortController.abort();
      try {
        a.onFinishCancel?.();
      } catch {
      }
    }
    this.answers.clear();

    for (const exp of this.exports.values()) {
      try {
        exp.cap.onRelease?.();
      } catch {
      }
    }
    this.exports.clear();
    this.imports.clear();
    this.vineLinks.clear();
    this.localJoinBuckets.clear();
    this.onCloseCallback?.(error);
  }

  private handleRawFrame(frame: Uint8Array): void {
    if (this.closed) return;
    let decoded: Message;
    try {
      decoded = decodeCapnpMessage(frame, this.limits);
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.abort(err.message, RpcExceptionType.FAILED);
      return;
    }
    try {
      const rootStruct = decoded.getRootStruct();
      const body = readRpcMessage(rootStruct);
      this.dispatchRpcMessage(body, decoded.rootPointer());
    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      this.abort(err.message, RpcExceptionType.FAILED);
    }
  }

  private dispatchRpcMessage(body: RpcMessageBody, rawRoot: Pointer): void {
    switch (body.kind) {
      case "bootstrap":
        this.handleBootstrap(body.bootstrap);
        break;
      case "call":
        this.handleCall(body.call);
        break;
      case "return":
        this.handleReturn(body.ret);
        break;
      case "finish":
        this.handleFinish(body.finish);
        break;
      case "release":
        this.handleRelease(body.release.id, body.release.referenceCount);
        break;
      case "resolve":
        this.handleResolve(body.resolve);
        break;
      case "disembargo":
        this.handleDisembargo(body.disembargo);
        break;
      case "provide":
        this.handleProvide(body.provide);
        break;
      case "accept":
        this.handleAccept(body.accept);
        break;
      case "join":
        this.handleJoin(body.join);
        break;
      case "abort":
        this.handleClosed(new RpcExceptionError(body.exception.reason, body.exception.type));
        break;
      case "unimplemented":
        break;
      default: {
        this.sendRpcMessage({
          kind: "unimplemented",
          message: rawRoot,
        });
        break;
      }
    }
  }

  private exportLocalCap(cap: RpcCapability): ExportEntry {
    const existingId = this.capToExportId.get(cap);
    if (existingId !== undefined) {
      const entry = this.exports.get(existingId);
      if (entry !== undefined) {
        entry.refCount += 1;
        return entry;
      }
    }
    const id = this.nextExportId++;
    const entry: ExportEntry = { id, cap, refCount: 1 };
    this.exports.set(id, entry);
    this.capToExportId.set(cap, id);
    return entry;
  }

  private releaseExport(id: number, count: number): void {
    const entry = this.exports.get(id);
    if (entry === undefined) return;
    entry.refCount -= count;
    if (entry.refCount <= 0) {
      this.exports.delete(id);
      this.capToExportId.delete(entry.cap);
      this.vineLinks.delete(id);
      try {
        entry.cap.onRelease?.();
      } catch {
      }
    }
  }

  private retainImport(importId: number): ImportEntry {
    const existing = this.imports.get(importId);
    if (existing !== undefined) {
      existing.remoteRefs += 1;
      existing.localRefs += 1;
      return existing;
    }
    const entry: ImportEntry = { id: importId, remoteRefs: 1, localRefs: 1, hasSentCalls: false };
    this.imports.set(importId, entry);
    return entry;
  }

  private releaseImportLocal(importId: number): void {
    const entry = this.imports.get(importId);
    if (entry === undefined) return;
    entry.localRefs -= 1;
    if (entry.localRefs <= 0) {
      const refsToRelease = entry.remoteRefs;
      const resolved = entry.resolvedTo;
      this.imports.delete(importId);
      this.sendRelease(importId, refsToRelease);
      if (resolved?.kind === "import") {
        this.releaseImportLocal(resolved.importId);
      } else if (resolved?.kind === "ref") {
        resolved.ref.release();
      }
    }
  }

  private sendRelease(importId: number, referenceCount: number): void {
    if (referenceCount <= 0 || this.closed) return;
    this.sendRpcMessage({
      kind: "release",
      release: { id: importId, referenceCount },
    });
  }

  private encodeCapForWire(
    cap: RpcCapability | RpcClientRef | null,
    sentExportIds: number[],
    forAnswer?: AnswerEntry,
    resultCapEntries?: (ExportEntry | RpcClientRef | null)[],
  ): RpcCapDescriptorInput {
    const recordExport = (localCap: RpcCapability): RpcCapDescriptorInput => {
      const exp = forAnswer !== undefined
        ? this.exportResultCapForAnswer(forAnswer, localCap)
        : this.exportLocalCap(localCap);
      if (forAnswer === undefined) {
        sentExportIds.push(exp.id);
      }
      resultCapEntries?.push(exp);
      return { kind: "senderHosted", id: exp.id };
    };

    if (cap === null || cap === NULL_PLACEHOLDER_CAP) {
      resultCapEntries?.push(null);
      return { kind: "none" };
    }

    if (!("release" in cap)) {
      return recordExport(cap);
    }

    const meta = clientRefMetaMap.get(cap);
    if (meta !== undefined) {
      if (meta.kind === "local") {
        return recordExport(meta.cap);
      }
      if (meta.kind === "import" && meta.connection === this) {
        const resolved = this.resolveImportTarget(meta.importId);
        if (resolved.kind === "import") {
          resultCapEntries?.push(cap);
          return { kind: "receiverHosted", id: resolved.importId };
        }
        if (resolved.kind === "export") {
          const exp = this.exports.get(resolved.exportId);
          if (exp !== undefined) return recordExport(exp.cap);
        }
        if (resolved.kind === "ref") {
          return this.encodeCapForWire(resolved.ref, sentExportIds, forAnswer, resultCapEntries);
        }
        resultCapEntries?.push(null);
        return { kind: "none" };
      }
      if (meta.kind === "promised" && meta.connection === this) {
        const resolvedRef = meta.getResolvedRef();
        if (resolvedRef !== undefined) {
          return this.encodeCapForWire(resolvedRef, sentExportIds, forAnswer, resultCapEntries);
        }
        resultCapEntries?.push(cap);
        return {
          kind: "receiverAnswer",
          answer: {
            questionId: meta.questionId,
            transform: toTransformOps(meta.transform),
          },
        };
      }
      if (meta.kind === "thirdParty") {
        const current = meta.getCurrentRef();
        if (current !== undefined) {
          return this.encodeCapForWire(current, sentExportIds, forAnswer, resultCapEntries);
        }
      }
    }

    if (this.vatHooks !== undefined) {
      const offer = this.vatHooks.tryProvideThirdParty(this, cap, (vineCap) => {
        const exp = forAnswer !== undefined
          ? this.exportResultCapForAnswer(forAnswer, vineCap)
          : this.exportLocalCap(vineCap);
        if (forAnswer === undefined) {
          sentExportIds.push(exp.id);
        }
        return exp.id;
      });
      if (offer !== undefined) {
        this.vineLinks.set(offer.vineId, {
          provideConnection: offer.provideConnection,
          provideQuestionId: offer.provideQuestionId,
          provideTarget: offer.provideTarget,
        });
        const capIdx = resultCapEntries !== undefined ? resultCapEntries.length : -1;
        if (forAnswer !== undefined && capIdx >= 0) {
          forAnswer.vineIdByCapIndex.set(capIdx, offer.vineId);
        }
        resultCapEntries?.push(cap);
        return {
          kind: "thirdPartyHosted",
          descriptor: {
            id: offer.writeThirdPartyCapId,
            vineId: offer.vineId,
          },
        };
      }
    }

    const proxy = createTransparentProxy(cap, false);
    return recordExport(proxy);
  }

  private decodePayloadCaps(
    payload: RpcPayload,
    embargoResolver?: (capIndex: number, localCap: RpcCapability) => RpcClientRef | undefined,
    thirdPartyEmbargoPath?: (capIndex: number) => readonly number[] | undefined,
    sourceQuestionId?: number,
  ): (RpcClientRef | null)[] {
    const refs: (RpcClientRef | null)[] = [];
    for (let i = 0; i < payload.capTable.length; i++) {
      const desc = payload.capTable[i];
      if (desc === undefined) {
        refs.push(null);
      } else {
        refs.push(this.decodeCapDescriptor(desc, i, embargoResolver, thirdPartyEmbargoPath, sourceQuestionId));
      }
    }
    return refs;
  }

  private decodeCapDescriptor(
    desc: RpcCapDescriptor,
    capIndex = -1,
    embargoResolver?: (capIndex: number, localCap: RpcCapability) => RpcClientRef | undefined,
    thirdPartyEmbargoPath?: (capIndex: number) => readonly number[] | undefined,
    sourceQuestionId?: number,
  ): RpcClientRef | null {
    switch (desc.kind) {
      case "none":
        return null;
      case "senderHosted": {
        const entry = this.retainImport(desc.id);
        return this.createImportClientRef(entry.id);
      }
      case "senderPromise": {
        const entry = this.retainImport(desc.id);
        return this.createImportClientRef(entry.id);
      }
      case "receiverHosted": {
        const exp = this.exports.get(desc.id);
        if (exp === undefined) {
          return this.brokenClientRef(new RpcExceptionError(`Unknown receiverHosted export ${desc.id}.`));
        }
        if (embargoResolver !== undefined) {
          const embargoed = embargoResolver(capIndex, exp.cap);
          if (embargoed !== undefined) return embargoed;
        }
        return this.createLocalClientRef(exp.cap);
      }
      case "receiverAnswer": {
        const ra = desc.answer;
        const answer = this.answers.get(ra.questionId);
        if (answer === undefined) {
          return this.brokenClientRef(new RpcExceptionError(`Unknown receiverAnswer ${ra.questionId}.`));
        }
        const transform = toReadTransform(ra.transform);
        return this.resolveAnswerTargetAsClientRef(answer, transform, (localCap) => (
          embargoResolver !== undefined ? embargoResolver(capIndex, localCap) : undefined
        ));
      }
      case "thirdPartyHosted": {
        const vineId = desc.descriptor.vineId;
        const vineEntry = this.retainImport(vineId);
        if (this.vatHooks !== undefined) {
          let vineReleased = false;
          const releaseVine = () => {
            if (vineReleased) return;
            vineReleased = true;
            this.releaseImportLocal(vineEntry.id);
          };
          const pipelinedPath = thirdPartyEmbargoPath !== undefined ? thirdPartyEmbargoPath(capIndex) : undefined;
          const needEmbargo = pipelinedPath !== undefined && sourceQuestionId !== undefined;
          const accepted = this.vatHooks.acceptThirdParty(this, desc.descriptor.id, vineEntry.id, needEmbargo, releaseVine);
          if (needEmbargo) {
            this._sendDisembargoAccept({
              kind: "promisedAnswer",
              answer: { questionId: sourceQuestionId, transform: toTransformOps(pipelinedPath) },
            });
          }
          return accepted;
        }
        return this.createImportClientRef(vineEntry.id);
      }
    }
  }

  private handleBootstrap(bootstrap: RpcBootstrap): void {
    const questionId = bootstrap.questionId;
    const answer: AnswerEntry = {
      id: questionId,
      abortController: new AbortController(),
      exportedResultIds: [],
      done: false,
      finishReceived: false,
      finishReleaseResultCaps: false,
      queued: [],
      resolvedListeners: [],
      vineIdByCapIndex: new Map(),
    };
    this.answers.set(questionId, answer);

    if (!bootstrap.deprecatedObjectId.isNull() && this.onRestoreCallback !== undefined) {
      const sturdyRefBytes = extractPointerFrame(bootstrap.deprecatedObjectId) ?? new Uint8Array(0);
      const restoreCtx: RpcRestoreContext = {
        peerVatId: this.peerVatId,
        sturdyRefBytes,
      };
      const onRestore = this.onRestoreCallback;
      this.enqueueDelivery(() => {
        Promise.resolve()
          .then(() => onRestore(bootstrap.deprecatedObjectId, restoreCtx))
          .then(
            (cap) => this.finishAnswerCap(answer, cap),
            (err: unknown) => {
              const error = err instanceof Error ? err : new Error(String(err));
              this.finishAnswerException(answer, error);
            },
          );
      });
      return;
    }

    if (this.bootstrapCap === undefined) {
      this.finishAnswerException(
        answer,
        new RpcExceptionError("No bootstrap capability exported.", RpcExceptionType.UNIMPLEMENTED),
      );
      return;
    }

    this.finishAnswerCap(answer, this.bootstrapCap);
  }

  private finishAnswerCap(answer: AnswerEntry, cap: RpcCapability | RpcClientRef): void {
    if (answer.done) return;
    answer.done = true;

    const resultCapEntries: (ExportEntry | RpcClientRef | null)[] = [];
    const capDesc = this.encodeCapForWire(cap, [], answer, resultCapEntries);
    const outMsg = new Message();
    outMsg.rootPointer().setCapabilityIndex(0);
    answer.resultRoot = outMsg.rootPointer();
    answer.resultCapEntries = resultCapEntries;

    if (!this.closed) {
      this.sendRpcMessage({
        kind: "return",
        ret: {
          answerId: answer.id,
          releaseParamCaps: false,
          body: {
            kind: "results",
            payload: {
              content: (ptr) => ptr.setCapabilityIndex(0),
              capTable: [capDesc],
            },
          },
        },
      });
    }

    this.drainAnswerQueues(answer);
  }

  private handleCall(call: RpcCall): void {
    const answerId = call.questionId;
    const paramCaps = this.decodePayloadCaps(call.params);

    const answer: AnswerEntry = {
      id: answerId,
      abortController: new AbortController(),
      exportedResultIds: [],
      done: false,
      finishReceived: false,
      finishReleaseResultCaps: false,
      queued: [],
      resolvedListeners: [],
      vineIdByCapIndex: new Map(),
    };
    this.answers.set(answerId, answer);

    if (call.target.kind === "importedCap") {
      const exp = this.exports.get(call.target.id);
      if (exp === undefined) {
        this.releaseParamCapsArray(paramCaps);
        this.finishAnswerException(
          answer,
          new RpcExceptionError(`Unknown export ${call.target.id}.`, RpcExceptionType.FAILED),
        );
        return;
      }
      this.executeOnCapability(
        answer,
        exp.cap,
        call.interfaceId,
        call.methodId,
        call.params.content,
        paramCaps,
        call.sendResultsTo,
      );
      return;
    }

    const pa = call.target.answer;
    const sourceAnswer = this.answers.get(pa.questionId);
    const transform = toReadTransform(pa.transform);
    if (sourceAnswer === undefined) {
      this.releaseParamCapsArray(paramCaps);
      this.finishAnswerException(
        answer,
        new RpcExceptionError(`Unknown promised answer ${pa.questionId}.`, RpcExceptionType.FAILED),
      );
      return;
    }
    const op: QueuedAnswerOp = {
      kind: "call",
      answerId,
      interfaceId: call.interfaceId,
      methodId: call.methodId,
      params: call.params.content,
      paramCaps,
      transform,
      sendResultsTo: call.sendResultsTo,
    };
    if (sourceAnswer.done) {
      this.dispatchQueuedAnswerOp(sourceAnswer, op);
    } else {
      sourceAnswer.queued.push(op);
    }
  }

  private releaseParamCapsArray(caps: readonly (RpcClientRef | null)[]): void {
    for (const c of caps) c?.release();
  }

  private dispatchQueuedAnswerOp(source: AnswerEntry, op: QueuedAnswerOp): void {
    if (op.kind === "disembargo") {
      this.completeDisembargoOnDoneAnswer(source, op.transform, op.context);
      return;
    }
    if (op.kind === "provide") {
      this.completeProvideOnDoneAnswer(source, op.answerId, op.transform, op.recipient);
      return;
    }
    if (op.kind === "join") {
      this.completeJoinOnDoneAnswer(source, op.answerId, op.transform, op.keyPart);
      return;
    }

    const answer = this.answers.get(op.answerId);
    if (answer === undefined) {
      this.releaseParamCapsArray(op.paramCaps);
      return;
    }
    if (source.error !== undefined) {
      this.releaseParamCapsArray(op.paramCaps);
      this.finishAnswerException(answer, source.error);
      return;
    }
    const targetEntry = this.followAnswerTransform(source, op.transform);
    if (targetEntry === null) {
      this.releaseParamCapsArray(op.paramCaps);
      this.finishAnswerException(answer, new RpcExceptionError("Called null capability.", RpcExceptionType.FAILED));
      return;
    }
    if ("cap" in targetEntry) {
      this.executeOnCapability(
        answer,
        targetEntry.cap,
        op.interfaceId,
        op.methodId,
        op.params,
        op.paramCaps,
        op.sendResultsTo,
      );
      return;
    }

    const q = targetEntry.call(
      op.interfaceId,
      op.methodId,
      (root, addCap) => {
        copyPointer(op.params, root);
        for (const c of op.paramCaps) {
          addCap(c);
        }
      },
      { signal: answer.abortController.signal },
    );
    void q.promise.then(
      (res) => {
        this.releaseParamCapsArray(op.paramCaps);
        const outCapCount = getAnswerCapCount(res);
        const outCaps: (RpcClientRef | null)[] = [];
        for (let i = 0; i < outCapCount; i++) {
          outCaps.push(res.getCap(i));
        }
        const outMsg = new Message();
        copyPointer(res.content, outMsg.rootPointer());
        res.release();
        this.finishAnswerResult(
          answer,
          {
            build: (root, exportCap) => {
              copyPointer(outMsg.rootPointer(), root);
              for (const c of outCaps) {
                exportCap(c ?? NULL_PLACEHOLDER_CAP);
              }
            },
          },
          [],
          op.sendResultsTo,
        );
      },
      (error: unknown) => {
        this.releaseParamCapsArray(op.paramCaps);
        const err = error instanceof Error ? error : new Error(String(error));
        this.finishAnswerException(answer, err);
      },
    );
  }

  private followAnswerTransform(source: AnswerEntry, transform: readonly number[]): ExportEntry | RpcClientRef | null {
    let ptr = source.resultRoot;
    if (ptr === undefined || ptr.isNull()) return null;
    for (const fieldIndex of transform) {
      if (ptr.isNull()) return null;
      const struct = ptr.getStruct();
      if (fieldIndex >= struct.pointerCount) return null;
      ptr = struct.getPointer(fieldIndex);
    }
    if (ptr.isNull() || ptr.getPointerType() !== PointerType.OTHER) return null;
    const capIdx = ptr.getCapabilityIndex();
    if (capIdx === undefined) return null;
    const entry = source.resultCapEntries?.[capIdx];
    return entry ?? null;
  }

  private resolveAnswerTargetAsClientRef(
    source: AnswerEntry,
    transform: readonly number[],
    embargoWrap?: (localCap: RpcCapability) => RpcClientRef | undefined,
  ): RpcClientRef {
    const resolveDone = (): RpcClientRef => {
      if (source.error !== undefined) return this.brokenClientRef(source.error);
      const entry = this.followAnswerTransform(source, transform);
      if (entry === null) return this.brokenClientRef(new RpcExceptionError("Null receiverAnswer capability."));
      if ("cap" in entry) {
        const wrapped = embargoWrap?.(entry.cap);
        return wrapped ?? this.createLocalClientRef(entry.cap);
      }
      return entry;
    };
    if (source.done) {
      return resolveDone();
    }
    let resolvedRef: RpcClientRef | undefined;
    let released = false;
    const ready = new Promise<RpcClientRef>((resolve) => {
      source.resolvedListeners.push(() => {
        resolvedRef = resolveDone();
        if (released) resolvedRef.release();
        resolve(resolvedRef);
      });
    });
    return {
      call: (interfaceId, methodId, buildParams, options) => {
        if (released) return this.brokenQuestionHandle(new RpcExceptionError("Capability already released."));
        if (resolvedRef !== undefined) return resolvedRef.call(interfaceId, methodId, buildParams, options);
        let activeHandle: RpcQuestionHandle | undefined;
        let canceled = false;
        const promise = ready.then((target) => {
          if (canceled) throw new RpcExceptionError("Call cancelled before resolution.", RpcExceptionType.FAILED);
          activeHandle = target.call(interfaceId, methodId, buildParams, options);
          return activeHandle.promise;
        });
        promise.catch(() => {});
        return {
          questionId: 0,
          promise,
          pipeline: (...nextPath) => this.createPipelinedLocalClient(promise, nextPath),
          cancel: () => {
            canceled = true;
            activeHandle?.cancel();
          },
        };
      },
      release: () => {
        if (released) return;
        released = true;
        resolvedRef?.release();
      },
    };
  }

  private executeOnCapability(
    answer: AnswerEntry,
    cap: RpcCapability,
    interfaceId: bigint,
    methodId: number,
    params: Pointer,
    paramCaps: (RpcClientRef | null)[],
    sendResultsTo: RpcCall["sendResultsTo"],
  ): void {
    const usedCapIndices = new Set<number>();
    const stagedResultCaps: (RpcCapability | RpcClientRef)[] = [];

    const context: RpcCallContext = {
      signal: answer.abortController.signal,
      getCap: (index) => {
        usedCapIndices.add(index);
        return paramCaps[index] ?? null;
      },
      exportCap: (exported) => {
        stagedResultCaps.push(exported);
        return stagedResultCaps.length - 1;
      },
    };
    contextCapCountMap.set(context, paramCaps.length);

    const releaseUnusedParamCaps = () => {
      for (let i = 0; i < paramCaps.length; i++) {
        if (!usedCapIndices.has(i)) paramCaps[i]?.release();
      }
    };

    this.enqueueDelivery(() => {
      Promise.resolve()
        .then(() => cap.call(interfaceId, methodId, params, context))
        .then(
          (result) => {
            releaseUnusedParamCaps();
            this.finishAnswerResult(answer, result, stagedResultCaps, sendResultsTo);
          },
          (error: unknown) => {
            releaseUnusedParamCaps();
            const err = error instanceof RpcMethodNotImplementedError
              ? new RpcExceptionError(error.message, RpcExceptionType.UNIMPLEMENTED)
              : error instanceof Error
                ? error
                : new Error(String(error));
            this.finishAnswerException(answer, err);
          },
        );
    });
  }

  private finishAnswerResult(
    answer: AnswerEntry,
    result: RpcCallResult,
    stagedResultCaps: readonly (RpcCapability | RpcClientRef)[],
    sendResultsTo: RpcCall["sendResultsTo"],
  ): void {
    if (answer.done) return;
    answer.done = true;

    const allResultCaps: (RpcCapability | RpcClientRef | null)[] = [...stagedResultCaps];
    const contentMsg = new Message();
    result.build(contentMsg.rootPointer(), (cap) => {
      allResultCaps.push(cap);
      return allResultCaps.length - 1;
    });

    if (sendResultsTo.kind === "thirdParty" && this.vatHooks !== undefined) {
      this.vatHooks.onProvideResult(this, sendResultsTo.recipient, contentMsg.rootPointer(), allResultCaps);
      answer.resultRoot = contentMsg.rootPointer();
      answer.resultCapEntries = [];
      if (!this.closed) {
        this.sendRpcMessage({
          kind: "return",
          ret: {
            answerId: answer.id,
            releaseParamCaps: false,
            body: { kind: "resultsSentElsewhere" },
          },
        });
      }
      this.drainAnswerQueues(answer);
      return;
    }

    const resultCapEntries: (ExportEntry | RpcClientRef | null)[] = [];
    const capTable: RpcCapDescriptorInput[] = [];
    for (const c of allResultCaps) {
      capTable.push(this.encodeCapForWire(c, [], answer, resultCapEntries));
    }

    answer.resultRoot = contentMsg.rootPointer();
    answer.resultCapEntries = resultCapEntries;

    if (!this.closed) {
      if (sendResultsTo.kind === "caller") {
        this.sendRpcMessage({
          kind: "return",
          ret: {
            answerId: answer.id,
            releaseParamCaps: false,
            body: {
              kind: "results",
              payload: {
                content: contentMsg.rootPointer(),
                capTable,
              },
            },
          },
        });
      } else {
        this.sendRpcMessage({
          kind: "return",
          ret: {
            answerId: answer.id,
            releaseParamCaps: false,
            body: { kind: "resultsSentElsewhere" },
          },
        });
      }
    }

    this.drainAnswerQueues(answer);
  }

  private finishAnswerException(answer: AnswerEntry, error: Error): void {
    if (answer.done) return;
    answer.done = true;
    answer.error = error;

    if (!this.closed) {
      if (answer.abortController.signal.aborted && error.name === "AbortError") {
        this.sendRpcMessage({
          kind: "return",
          ret: {
            answerId: answer.id,
            releaseParamCaps: false,
            body: { kind: "canceled" },
          },
        });
      } else {
        this.sendRpcMessage({
          kind: "return",
          ret: {
            answerId: answer.id,
            releaseParamCaps: false,
            body: {
              kind: "exception",
              exception: {
                reason: error.message,
                type: error instanceof RpcExceptionError ? error.rpcType : RpcExceptionType.FAILED,
              },
            },
          },
        });
      }
    }

    this.drainAnswerQueues(answer);
  }

  private drainAnswerQueues(answer: AnswerEntry): void {
    const queued = answer.queued.splice(0, answer.queued.length);
    for (const op of queued) this.dispatchQueuedAnswerOp(answer, op);
    const listeners = answer.resolvedListeners.splice(0, answer.resolvedListeners.length);
    for (const listener of listeners) listener();

    if (answer.finishReceived) {
      this.finalizeFinishedAnswer(answer);
    }
  }

  private finalizeFinishedAnswer(answer: AnswerEntry): void {
    const releaseCount = answer.finishReleaseResultCaps ? 2 : 1;
    for (const expId of answer.exportedResultIds) {
      this.releaseExport(expId, releaseCount);
    }
    answer.exportedResultIds.length = 0;
    this.answers.delete(answer.id);
  }

  private exportResultCapForAnswer(answer: AnswerEntry, cap: RpcCapability): ExportEntry {
    const exp = this.exportLocalCap(cap);
    exp.refCount += 1;
    answer.exportedResultIds.push(exp.id);
    return exp;
  }

  private handleFinish(finish: RpcFinish): void {
    const answer = this.answers.get(finish.questionId);
    if (answer === undefined) return;
    answer.finishReceived = true;
    answer.finishReleaseResultCaps = finish.releaseResultCaps;
    try {
      answer.onFinishCancel?.();
    } catch {
    }
    if (!answer.done) {
      answer.abortController.abort();
      return;
    }
    this.finalizeFinishedAnswer(answer);
  }

  private handleRelease(exportId: number, referenceCount: number): void {
    this.releaseExport(exportId, referenceCount);
  }

  private createEmbargoedLocalRef(
    targetCap: RpcCapability,
    disembargoTarget: RpcMessageTarget,
  ): RpcClientRef {
    const embargoId = this.nextEmbargoId++;
    const embargo: EmbargoState = {
      id: embargoId,
      targetCap,
      lifted: false,
      queued: [],
    };
    this.pendingEmbargoes.set(embargoId, embargo);
    this.sendRpcMessage({
      kind: "disembargo",
      disembargo: {
        target: disembargoTarget,
        context: { kind: "senderLoopback", embargoId },
      },
    });

    const ref: RpcClientRef = {
      call: (interfaceId, methodId, buildParams, options) => {
        if (embargo.lifted) {
          return this.invokeLocalCap(embargo.targetCap, interfaceId, methodId, buildParams, options);
        }
        const msg = new Message();
        const paramsRoot = msg.rootPointer();
        const passedCaps: (RpcClientRef | null)[] = [];
        buildParams(paramsRoot, (item) => {
          if (item === null) {
            passedCaps.push(null);
          } else if (!("release" in item)) {
            passedCaps.push(this.createLocalClientRef(item));
          } else {
            passedCaps.push(item);
          }
          return passedCaps.length - 1;
        });

        const ac = new AbortController();
        let queuedItem: QueuedEmbargoCall | undefined;
        let resolveFn: (res: RpcAnswerResult) => void = () => {};
        let rejectFn: (err: Error) => void = () => {};
        const promise = new Promise<RpcAnswerResult>((resolve, reject) => {
          resolveFn = resolve;
          rejectFn = reject;
        });
        promise.catch(() => {});

        queuedItem = {
          interfaceId,
          methodId,
          paramsRoot,
          passedCaps,
          abortController: ac,
          resolve: resolveFn,
          reject: rejectFn,
          canceled: false,
        };
        embargo.queued.push(queuedItem);

        const cancel = () => {
          if (queuedItem !== undefined) queuedItem.canceled = true;
          ac.abort();
        };
        if (options?.signal !== undefined) {
          if (options.signal.aborted) cancel();
          else options.signal.addEventListener("abort", cancel, { once: true });
        }

        return {
          questionId: 0,
          promise,
          pipeline: (...path) => this.createPipelinedLocalClient(promise, path),
          cancel,
        };
      },
      release: () => {},
    };
    clientRefMetaMap.set(ref, { kind: "local", cap: targetCap, connection: this });
    return ref;
  }

  private liftEmbargo(embargoId: number): void {
    const embargo = this.pendingEmbargoes.get(embargoId);
    if (embargo === undefined) return;
    this.pendingEmbargoes.delete(embargoId);
    embargo.lifted = true;
    const queued = embargo.queued.splice(0, embargo.queued.length);
    for (const item of queued) {
      if (item.canceled) {
        item.reject(new RpcExceptionError("Call canceled.", RpcExceptionType.FAILED));
        continue;
      }
      this.enqueueDelivery(() => {
        const ctx: RpcCallContext = {
          signal: item.abortController.signal,
          getCap: (index) => item.passedCaps[index] ?? null,
          exportCap: () => 0,
        };
        const stagedCaps: (RpcCapability | RpcClientRef)[] = [];
        const localCtx: RpcCallContext = {
          signal: ctx.signal,
          getCap: ctx.getCap,
          exportCap: (exported) => {
            stagedCaps.push(exported);
            return stagedCaps.length - 1;
          },
        };
        contextCapCountMap.set(localCtx, item.passedCaps.length);
        Promise.resolve()
          .then(() => embargo.targetCap.call(item.interfaceId, item.methodId, item.paramsRoot, localCtx))
          .then(
            (res) => {
              const outMsg = new Message();
              const outCaps: RpcClientRef[] = stagedCaps.map((c) => ("release" in c ? c : this.createLocalClientRef(c)));
              res.build(outMsg.rootPointer(), (exported) => {
                outCaps.push("release" in exported ? exported : this.createLocalClientRef(exported));
                return outCaps.length - 1;
              });
              const answer: RpcAnswerResult = {
                content: outMsg.rootPointer(),
                getCap: (index) => outCaps[index] ?? null,
                release: () => {},
              };
              answerCapCountMap.set(answer, outCaps.length);
              item.resolve(answer);
            },
            (err: unknown) => {
              item.reject(err instanceof Error ? err : new Error(String(err)));
            },
          );
      });
    }
  }

  private handleResolve(resolve: RpcResolve): void {
    const imp = this.imports.get(resolve.promiseId);
    if (imp === undefined) {
      if (resolve.body.kind === "cap") {
        const desc = resolve.body.descriptor;
        if (desc.kind === "senderHosted" || desc.kind === "senderPromise") {
          this.sendRelease(desc.id, 1);
        } else if (desc.kind === "thirdPartyHosted") {
          this.sendRelease(desc.descriptor.vineId, 1);
        }
      }
      return;
    }
    const previous = imp.resolvedTo;
    if (previous?.kind === "import") {
      this.releaseImportLocal(previous.importId);
    } else if (previous?.kind === "ref") {
      previous.ref.release();
    }

    if (resolve.body.kind === "exception") {
      imp.resolvedTo = {
        kind: "error",
        error: new RpcExceptionError(resolve.body.exception.reason, resolve.body.exception.type),
      };
      return;
    }

    const desc = resolve.body.descriptor;
    switch (desc.kind) {
      case "senderHosted":
      case "senderPromise": {
        if (desc.id !== imp.id) {
          this.retainImport(desc.id);
          imp.resolvedTo = { kind: "import", importId: desc.id };
        }
        break;
      }
      case "receiverHosted": {
        const exp = this.exports.get(desc.id);
        if (exp !== undefined && imp.hasSentCalls) {
          const embargoed = this.createEmbargoedLocalRef(exp.cap, { kind: "importedCap", id: imp.id });
          imp.resolvedTo = { kind: "ref", ref: embargoed };
        } else {
          imp.resolvedTo = { kind: "export", exportId: desc.id };
        }
        break;
      }
      case "receiverAnswer": {
        const ra = desc.answer;
        const answer = this.answers.get(ra.questionId);
        if (answer === undefined) {
          imp.resolvedTo = { kind: "error", error: new RpcExceptionError(`Unknown receiverAnswer ${ra.questionId}.`) };
          break;
        }
        const transform = toReadTransform(ra.transform);
        imp.resolvedTo = {
          kind: "ref",
          ref: this.resolveAnswerTargetAsClientRef(answer, transform, (localCap) => (
            imp.hasSentCalls
              ? this.createEmbargoedLocalRef(localCap, { kind: "importedCap", id: imp.id })
              : undefined
          )),
        };
        break;
      }
      case "thirdPartyHosted": {
        const vineId = desc.descriptor.vineId;
        const vineEntry = this.retainImport(vineId);
        if (this.vatHooks !== undefined) {
          let vineReleased = false;
          const releaseVine = () => {
            if (vineReleased) return;
            vineReleased = true;
            this.releaseImportLocal(vineEntry.id);
          };
          const needEmbargo = imp.hasSentCalls;
          const accepted = this.vatHooks.acceptThirdParty(this, desc.descriptor.id, vineEntry.id, needEmbargo, releaseVine);
          if (needEmbargo) {
            this._sendDisembargoAccept({ kind: "importedCap", id: imp.id });
          }
          imp.resolvedTo = { kind: "ref", ref: accepted };
        } else {
          imp.resolvedTo = { kind: "import", importId: vineEntry.id };
        }
        break;
      }
      case "none": {
        imp.resolvedTo = { kind: "error", error: new RpcExceptionError("Resolved to null capability.") };
        break;
      }
    }
  }

  private handleDisembargo(disembargo: RpcDisembargo): void {
    const ctx = disembargo.context;
    if (ctx.kind === "receiverLoopback") {
      this.liftEmbargo(ctx.embargoId);
      return;
    }

    if (ctx.kind === "provide") {
      this.vatHooks?.onProvideDisembargo(this, ctx.questionId);
      return;
    }

    const target = disembargo.target;
    if (ctx.kind === "accept") {
      if (target.kind === "importedCap") {
        const link = this.vineLinks.get(target.id);
        if (link !== undefined) {
          link.provideConnection._sendDisembargoProvide(link.provideTarget, link.provideQuestionId);
        }
      } else {
        const sourceAnswer = this.answers.get(target.answer.questionId);
        if (sourceAnswer !== undefined) {
          const transform = toReadTransform(target.answer.transform);
          if (sourceAnswer.done) {
            this.completeDisembargoOnDoneAnswer(sourceAnswer, transform, ctx);
          } else {
            sourceAnswer.queued.push({ kind: "disembargo", transform, context: ctx });
          }
        }
      }
      return;
    }

    if (target.kind === "importedCap") {
      if (!this.exports.has(target.id)) {
        this.abort(`Unknown Disembargo target export ${target.id}.`, RpcExceptionType.FAILED);
        return;
      }
      this.sendRpcMessage({
        kind: "disembargo",
        disembargo: {
          target,
          context: { kind: "receiverLoopback", embargoId: ctx.embargoId },
        },
      });
      return;
    }

    const pa = target.answer;
    const sourceAnswer = this.answers.get(pa.questionId);
    if (sourceAnswer === undefined) {
      this.abort(`Unknown Disembargo target promisedAnswer ${pa.questionId}.`, RpcExceptionType.FAILED);
      return;
    }
    const transform = toReadTransform(pa.transform);
    if (sourceAnswer.done) {
      this.completeDisembargoOnDoneAnswer(sourceAnswer, transform, ctx);
    } else {
      sourceAnswer.queued.push({ kind: "disembargo", transform, context: ctx });
    }
  }

  private completeDisembargoOnDoneAnswer(
    source: AnswerEntry,
    transform: readonly number[],
    ctx: RpcDisembargo["context"],
  ): void {
    if (ctx.kind === "senderLoopback") {
      const targetEntry = this.followAnswerTransform(source, transform);
      let replyTarget: RpcMessageTarget = {
        kind: "promisedAnswer",
        answer: { questionId: source.id, transform: toTransformOps(transform) },
      };
      if (targetEntry !== null && !("cap" in targetEntry)) {
        const impId = this.importIdOfClientRef(targetEntry);
        if (impId !== undefined) {
          replyTarget = { kind: "importedCap", id: impId };
        }
      }
      this.sendRpcMessage({
        kind: "disembargo",
        disembargo: {
          target: replyTarget,
          context: { kind: "receiverLoopback", embargoId: ctx.embargoId },
        },
      });
      return;
    }
    if (ctx.kind === "accept") {
      const capIdx = source.resultRoot !== undefined
        ? this.followPointerPathToCapIndex(source.resultRoot, transform)
        : undefined;
      if (capIdx !== undefined) {
        const vineId = source.vineIdByCapIndex.get(capIdx);
        if (vineId !== undefined) {
          const link = this.vineLinks.get(vineId);
          if (link !== undefined) {
            link.provideConnection._sendDisembargoProvide(link.provideTarget, link.provideQuestionId);
            return;
          }
        }
      }
      for (const expId of source.exportedResultIds) {
        const link = this.vineLinks.get(expId);
        if (link !== undefined) {
          link.provideConnection._sendDisembargoProvide(link.provideTarget, link.provideQuestionId);
          return;
        }
      }
    }
  }

  private handleProvide(provide: RpcProvide): void {
    const answer: AnswerEntry = {
      id: provide.questionId,
      abortController: new AbortController(),
      exportedResultIds: [],
      done: false,
      finishReceived: false,
      finishReleaseResultCaps: false,
      queued: [],
      resolvedListeners: [],
      vineIdByCapIndex: new Map(),
    };
    this.answers.set(provide.questionId, answer);

    if (this.vatHooks === undefined) {
      this.finishAnswerException(
        answer,
        new RpcExceptionError("Level 3 Provide is not enabled on this connection.", RpcExceptionType.UNIMPLEMENTED),
      );
      return;
    }

    if (provide.target.kind === "importedCap") {
      const exp = this.exports.get(provide.target.id);
      if (exp === undefined) {
        this.finishAnswerException(
          answer,
          new RpcExceptionError(`Unknown Provide target export ${provide.target.id}.`, RpcExceptionType.FAILED),
        );
        return;
      }
      this.executeProvideOnTarget(answer, exp.cap, provide.recipient);
      return;
    }

    const pa = provide.target.answer;
    const sourceAnswer = this.answers.get(pa.questionId);
    if (sourceAnswer === undefined) {
      this.finishAnswerException(
        answer,
        new RpcExceptionError(`Unknown Provide target promisedAnswer ${pa.questionId}.`, RpcExceptionType.FAILED),
      );
      return;
    }
    const transform = toReadTransform(pa.transform);
    if (sourceAnswer.done) {
      this.completeProvideOnDoneAnswer(sourceAnswer, provide.questionId, transform, provide.recipient);
    } else {
      sourceAnswer.queued.push({ kind: "provide", answerId: provide.questionId, transform, recipient: provide.recipient });
    }
  }

  private completeProvideOnDoneAnswer(
    source: AnswerEntry,
    answerId: number,
    transform: readonly number[],
    recipient: Pointer,
  ): void {
    const answer = this.answers.get(answerId);
    if (answer === undefined) return;
    if (source.error !== undefined) {
      this.finishAnswerException(answer, source.error);
      return;
    }
    const targetEntry = this.followAnswerTransform(source, transform);
    if (targetEntry === null) {
      this.finishAnswerException(answer, new RpcExceptionError("Provide target resolved to null capability."));
      return;
    }
    const capOrRef = "cap" in targetEntry ? targetEntry.cap : targetEntry;
    this.executeProvideOnTarget(answer, capOrRef, recipient);
  }

  private executeProvideOnTarget(
    answer: AnswerEntry,
    cap: RpcCapability | RpcClientRef,
    recipient: Pointer,
  ): void {
    if (this.vatHooks === undefined) {
      this.finishAnswerException(answer, new RpcExceptionError("Provide unsupported.", RpcExceptionType.UNIMPLEMENTED));
      return;
    }
    const handle = this.vatHooks.onProvide(this, answer.id, cap, recipient);
    answer.onFinishCancel = handle.cancel;
    void handle.promise.then(
      () => {
        this.finishAnswerResult(answer, { build: () => {} }, [], { kind: "caller" });
      },
      (err: unknown) => {
        this.finishAnswerException(answer, err instanceof Error ? err : new Error(String(err)));
      },
    );
  }

  private handleAccept(accept: RpcAccept): void {
    const answer: AnswerEntry = {
      id: accept.questionId,
      abortController: new AbortController(),
      exportedResultIds: [],
      done: false,
      finishReceived: false,
      finishReleaseResultCaps: false,
      queued: [],
      resolvedListeners: [],
      vineIdByCapIndex: new Map(),
    };
    this.answers.set(accept.questionId, answer);

    if (this.vatHooks === undefined) {
      this.finishAnswerException(
        answer,
        new RpcExceptionError("Level 3 Accept is not enabled on this connection.", RpcExceptionType.UNIMPLEMENTED),
      );
      return;
    }

    const handle = this.vatHooks.onAccept(this, accept.provision, accept.embargo);
    answer.onFinishCancel = handle.cancel;
    void handle.promise.then(
      (outcome) => {
        if (outcome.kind === "cap") {
          this.finishAnswerCap(answer, outcome.cap);
        } else {
          this.finishAnswerResult(
            answer,
            {
              build: (root, exportCap) => {
                copyPointer(outcome.content, root);
                for (const c of outcome.caps) {
                  exportCap(c ?? NULL_PLACEHOLDER_CAP);
                }
              },
            },
            [],
            { kind: "caller" },
          );
        }
      },
      (err: unknown) => {
        this.finishAnswerException(answer, err instanceof Error ? err : new Error(String(err)));
      },
    );
  }

  private handleJoin(join: RpcJoin): void {
    const answer: AnswerEntry = {
      id: join.questionId,
      abortController: new AbortController(),
      exportedResultIds: [],
      done: false,
      finishReceived: false,
      finishReleaseResultCaps: false,
      queued: [],
      resolvedListeners: [],
      vineIdByCapIndex: new Map(),
    };
    this.answers.set(join.questionId, answer);

    if (join.target.kind === "importedCap") {
      const exp = this.exports.get(join.target.id);
      if (exp === undefined) {
        this.finishAnswerException(
          answer,
          new RpcExceptionError(`Unknown Join target export ${join.target.id}.`, RpcExceptionType.FAILED),
        );
        return;
      }
      this.executeJoinOnCapability(answer, exp.cap, join.keyPart);
      return;
    }

    const pa = join.target.answer;
    const sourceAnswer = this.answers.get(pa.questionId);
    if (sourceAnswer === undefined) {
      this.finishAnswerException(
        answer,
        new RpcExceptionError(`Unknown Join target promisedAnswer ${pa.questionId}.`, RpcExceptionType.FAILED),
      );
      return;
    }
    const transform = toReadTransform(pa.transform);
    if (sourceAnswer.done) {
      this.completeJoinOnDoneAnswer(sourceAnswer, join.questionId, transform, join.keyPart);
    } else {
      sourceAnswer.queued.push({ kind: "join", answerId: join.questionId, transform, keyPart: join.keyPart });
    }
  }

  private completeJoinOnDoneAnswer(
    source: AnswerEntry,
    answerId: number,
    transform: readonly number[],
    keyPart: Pointer,
  ): void {
    const answer = this.answers.get(answerId);
    if (answer === undefined) return;
    if (source.error !== undefined) {
      this.finishAnswerException(answer, source.error);
      return;
    }
    const targetEntry = this.followAnswerTransform(source, transform);
    if (targetEntry === null) {
      this.finishAnswerException(answer, new RpcExceptionError("Join target resolved to null capability."));
      return;
    }
    if ("cap" in targetEntry) {
      this.executeJoinOnCapability(answer, targetEntry.cap, keyPart);
      return;
    }
    this.forwardJoinToRef(answer, targetEntry, keyPart);
  }

  private executeJoinOnCapability(answer: AnswerEntry, cap: RpcCapability, keyPartPtr: Pointer): void {
    const proxyTarget = getProxyTarget(cap);
    if (proxyTarget !== undefined) {
      this.forwardJoinToRef(answer, proxyTarget, keyPartPtr);
      return;
    }

    const keyPart = readJoinKeyPart(keyPartPtr);
    const canonical = unwrapCapabilityIdentity(cap);

    if (
      keyPart.partCount < 1
      || keyPart.partNum < 0
      || keyPart.partNum >= keyPart.partCount
      || keyPart.share.byteLength === 0
    ) {
      this.finishAnswerException(
        answer,
        new RpcExceptionError("Invalid JoinKeyPart parameters.", RpcExceptionType.FAILED),
      );
      return;
    }

    if (this.vatHooks !== undefined) {
      let arrival: { readonly result: RpcJoinHostResult; readonly cancel: () => void };
      try {
        arrival = this.vatHooks.onJoinArrival(this, canonical, keyPart);
      } catch (err) {
        this.finishAnswerException(answer, err instanceof Error ? err : new Error(String(err)));
        return;
      }
      const { result, cancel } = arrival;
      answer.onFinishCancel = cancel;
      this.finishAnswerResult(
        answer,
        {
          build: (root, exportCap) => {
            const capIdx = result.directCap !== undefined ? exportCap(result.directCap) : undefined;
            writeJoinResult(root, {
              joinId: keyPart.joinId,
              partNum: keyPart.partNum,
              seq: result.seq,
              succeeded: result.succeeded,
              hostVatId: result.hostVatId,
              capIndex: capIdx,
            });
          },
        },
        [],
        { kind: "caller" },
      );
      return;
    }

    const objId = getCapabilityIdentityId(canonical);
    const bucketKey = `${keyPart.joinId}:${bytesToHex(keyPart.keyHash)}:${objId}`;
    let bucket = this.localJoinBuckets.get(bucketKey);
    if (bucket === undefined) {
      bucket = {
        partCount: keyPart.partCount,
        shareLength: keyPart.share.byteLength,
        receivedParts: new Map(),
        nextSeq: 0,
      };
      this.localJoinBuckets.set(bucketKey, bucket);
    } else if (
      bucket.partCount !== keyPart.partCount
      || bucket.shareLength !== keyPart.share.byteLength
      || bucket.receivedParts.has(keyPart.partNum)
    ) {
      this.finishAnswerException(
        answer,
        new RpcExceptionError("Conflicting or duplicate JoinKeyPart.", RpcExceptionType.FAILED),
      );
      return;
    }
    const seq = bucket.nextSeq++;
    bucket.receivedParts.set(keyPart.partNum, keyPart.share);
    const allArrived = bucket.receivedParts.size === keyPart.partCount;
    if (allArrived) {
      this.localJoinBuckets.delete(bucketKey);
    }
    const cleanupKey = bucketKey;
    answer.onFinishCancel = () => {
      this.localJoinBuckets.delete(cleanupKey);
    };

    this.finishAnswerResult(
      answer,
      {
        build: (root, exportCap) => {
          const capIdx = allArrived ? exportCap(canonical) : undefined;
          writeJoinResult(root, {
            joinId: keyPart.joinId,
            partNum: keyPart.partNum,
            seq,
            succeeded: true,
            hostVatId: this.localVatId,
            capIndex: capIdx,
          });
        },
      },
      [],
      { kind: "caller" },
    );
  }

  private forwardJoinToRef(answer: AnswerEntry, targetRef: RpcClientRef, keyPartPtr: Pointer): void {
    const meta = clientRefMetaMap.get(targetRef);
    if (meta === undefined) {
      this.finishAnswerException(
        answer,
        new RpcExceptionError("Cannot forward Join to non-connection capability.", RpcExceptionType.UNIMPLEMENTED),
      );
      return;
    }
    if (meta.kind === "local") {
      this.executeJoinOnCapability(answer, meta.cap, keyPartPtr);
      return;
    }
    if (meta.kind === "thirdParty") {
      void meta.waitReady().then(
        (readyRef) => this.forwardJoinToRef(answer, readyRef, keyPartPtr),
        (err: unknown) => this.finishAnswerException(answer, err instanceof Error ? err : new Error(String(err))),
      );
      return;
    }
    const targetConn = meta.connection;
    const wireTarget = targetConn._getMessageTargetForRef(targetRef);
    if (wireTarget === undefined) {
      this.finishAnswerException(answer, new RpcExceptionError("Join target is no longer valid."));
      return;
    }
    const keyPartFrame = extractPointerFrame(keyPartPtr);
    const fwd = targetConn._sendJoin(wireTarget, (ptr) => {
      if (keyPartFrame !== undefined) {
        embedFrameAtPointer(keyPartFrame, ptr);
      } else {
        copyPointer(keyPartPtr, ptr);
      }
    });
    answer.onFinishCancel = () => {
      fwd.finish();
    };
    void fwd.promise.then(
      (res) => {
        const outCapCount = getAnswerCapCount(res);
        const outCaps: (RpcClientRef | null)[] = [];
        for (let i = 0; i < outCapCount; i++) {
          outCaps.push(res.getCap(i));
        }
        const outMsg = new Message();
        copyPointer(res.content, outMsg.rootPointer());
        res.release();
        this.finishAnswerResult(
          answer,
          {
            build: (root, exportCap) => {
              copyPointer(outMsg.rootPointer(), root);
              for (const c of outCaps) {
                exportCap(c ?? NULL_PLACEHOLDER_CAP);
              }
            },
          },
          [],
          { kind: "caller" },
        );
      },
      (err: unknown) => {
        this.finishAnswerException(answer, err instanceof Error ? err : new Error(String(err)));
      },
    );
  }

  private handleReturn(ret: RpcReturn): void {
    const questionId = ret.answerId;
    const question = this.questions.get(questionId);
    if (question === undefined) return;

    if (ret.releaseParamCaps) {
      for (const expId of question.sentParamExportIds) {
        this.releaseExport(expId, 1);
      }
    }

    const sendFinishIfNeeded = (releaseResultCaps: boolean) => {
      if (question.holdFinish || question.finished || ret.noFinishNeeded || this.closed) return;
      question.finished = true;
      question.releasedResultCaps = releaseResultCaps;
      this.sendRpcMessage({
        kind: "finish",
        finish: {
          questionId,
          releaseResultCaps,
          requireEarlyCancellationWorkaround: false,
        },
      });
    };

    const body = ret.body;
    switch (body.kind) {
      case "results": {
        if (question.releasedResultCaps) {
          this.questions.delete(questionId);
          const err = new RpcExceptionError("Call canceled.", RpcExceptionType.FAILED);
          question.error = err;
          question.reject(err);
          for (const listener of question.resolvedListeners) listener();
          break;
        }
        const results = body.payload;

        const pipelinedCapIndexToPath = new Map<number, readonly number[]>();
        for (const path of question.pipelinedPaths) {
          const capIdx = this.followPointerPathToCapIndex(results.content, path);
          if (capIdx !== undefined && !pipelinedCapIndexToPath.has(capIdx)) {
            pipelinedCapIndexToPath.set(capIdx, path);
          }
        }

        const caps = this.decodePayloadCaps(
          results,
          (capIdx, localCap) => {
            const path = pipelinedCapIndexToPath.get(capIdx);
            if (path === undefined) return undefined;
            return this.createEmbargoedLocalRef(localCap, {
              kind: "promisedAnswer",
              answer: { questionId, transform: toTransformOps(path) },
            });
          },
          (capIdx) => pipelinedCapIndexToPath.get(capIdx),
          questionId,
        );

        this.questions.delete(questionId);
        question.resolvedCapRefs = caps;
        question.resolvedRoot = results.content;

        // Resolve promised refs before sending Finish so any needed Disembargo travels before Finish!
        for (const listener of question.resolvedListeners) listener();
        sendFinishIfNeeded(false);

        let released = false;
        const answerResult: RpcAnswerResult = {
          content: results.content,
          getCap: (index) => {
            question.retainedCapIndices.add(index);
            return caps[index] ?? null;
          },
          release: () => {
            if (released) return;
            released = true;
            for (let i = 0; i < caps.length; i++) {
              if (!question.retainedCapIndices.has(i)) caps[i]?.release();
            }
          },
        };
        answerCapCountMap.set(answerResult, caps.length);
        question.resolve(answerResult);
        break;
      }
      case "exception": {
        const err = new RpcExceptionError(body.exception.reason, body.exception.type);
        this.questions.delete(questionId);
        question.error = err;
        sendFinishIfNeeded(true);
        question.reject(err);
        for (const listener of question.resolvedListeners) listener();
        break;
      }
      case "canceled": {
        const err = new RpcExceptionError("Call canceled.", RpcExceptionType.FAILED);
        this.questions.delete(questionId);
        question.error = err;
        sendFinishIfNeeded(true);
        question.reject(err);
        for (const listener of question.resolvedListeners) listener();
        break;
      }
      case "resultsSentElsewhere": {
        const emptyMsg = new Message();
        const emptyRoot = emptyMsg.rootPointer();
        this.questions.delete(questionId);
        question.resolvedRoot = emptyRoot;
        sendFinishIfNeeded(false);
        const answerResult: RpcAnswerResult = { content: emptyRoot, getCap: () => null, release: () => {} };
        answerCapCountMap.set(answerResult, 0);
        question.resolve(answerResult);
        for (const listener of question.resolvedListeners) listener();
        break;
      }
      case "takeFromOtherQuestion": {
        const otherAnswer = this.answers.get(body.questionId);
        this.questions.delete(questionId);
        sendFinishIfNeeded(false);
        if (otherAnswer === undefined) {
          const err = new RpcExceptionError(`Unknown takeFromOtherQuestion answer ${body.questionId}.`, RpcExceptionType.FAILED);
          question.error = err;
          question.reject(err);
          for (const listener of question.resolvedListeners) listener();
          break;
        }
        const completeFromAnswer = () => {
          if (otherAnswer.error !== undefined) {
            question.error = otherAnswer.error;
            question.reject(otherAnswer.error);
            for (const listener of question.resolvedListeners) listener();
            return;
          }
          const root = otherAnswer.resultRoot ?? new Message().rootPointer();
          const caps = (otherAnswer.resultCapEntries ?? []).map((entry) => (
            entry === null ? null : "cap" in entry ? this.createLocalClientRef(entry.cap) : entry
          ));
          question.resolvedCapRefs = caps;
          question.resolvedRoot = root;
          const answerResult: RpcAnswerResult = {
            content: root,
            getCap: (index) => caps[index] ?? null,
            release: () => {},
          };
          answerCapCountMap.set(answerResult, caps.length);
          for (const listener of question.resolvedListeners) listener();
          question.resolve(answerResult);
        };
        if (otherAnswer.done) {
          completeFromAnswer();
        } else {
          otherAnswer.resolvedListeners.push(completeFromAnswer);
        }
        break;
      }
      case "acceptFromThirdParty": {
        this.questions.delete(questionId);
        sendFinishIfNeeded(false);
        if (this.vatHooks === undefined) {
          const err = new RpcExceptionError("acceptFromThirdParty requires Level 3 Vat.", RpcExceptionType.UNIMPLEMENTED);
          question.error = err;
          question.reject(err);
          for (const listener of question.resolvedListeners) listener();
          break;
        }
        void this.vatHooks.acceptThirdPartyResult(this, body.capId).then(
          (res) => {
            question.resolvedRoot = res.content;
            const capCount = getAnswerCapCount(res);
            const caps: (RpcClientRef | null)[] = [];
            for (let i = 0; i < capCount; i++) {
              caps.push(res.getCap(i));
            }
            question.resolvedCapRefs = caps;
            for (const listener of question.resolvedListeners) listener();
            question.resolve(res);
          },
          (err: unknown) => {
            const error = err instanceof Error ? err : new Error(String(err));
            question.error = error;
            question.reject(error);
            for (const listener of question.resolvedListeners) listener();
          },
        );
        break;
      }
    }
  }

  private followPointerPathToCapIndex(root: Pointer, path: readonly number[]): number | undefined {
    let ptr = root;
    if (ptr.isNull()) return undefined;
    for (const idx of path) {
      if (ptr.isNull()) return undefined;
      const s = ptr.getStruct();
      if (idx >= s.pointerCount) return undefined;
      ptr = s.getPointer(idx);
    }
    if (ptr.isNull() || ptr.getPointerType() !== PointerType.OTHER) return undefined;
    return ptr.getCapabilityIndex();
  }

  private registerQuestion(
    questionId: number,
    sentParamExportIds: number[],
    holdFinish: boolean,
    onlyPromisePipeline = false,
  ): QuestionEntry {
    let resolveFn: (result: RpcAnswerResult) => void = () => {};
    let rejectFn: (error: Error) => void = () => {};
    const promise = new Promise<RpcAnswerResult>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    promise.catch(() => {});
    const entry: QuestionEntry = {
      id: questionId,
      sentParamExportIds,
      promise,
      resolve: resolveFn,
      reject: rejectFn,
      finished: false,
      releasedResultCaps: false,
      resolvedCapRefs: [],
      retainedCapIndices: new Set<number>(),
      pipelinedPaths: [],
      resolvedListeners: [],
      holdFinish,
      onlyPromisePipeline,
    };
    this.questions.set(questionId, entry);
    return entry;
  }

  private makeQuestionHandle(entry: QuestionEntry, signal?: AbortSignal): RpcQuestionHandle {
    const cancel = () => {
      if (entry.finished || this.closed) return;
      entry.finished = true;
      entry.releasedResultCaps = true;
      this.sendRpcMessage({
        kind: "finish",
        finish: {
          questionId: entry.id,
          releaseResultCaps: true,
          requireEarlyCancellationWorkaround: false,
        },
      });
      if (entry.onlyPromisePipeline) {
        this.questions.delete(entry.id);
        const cancelErr = new RpcExceptionError("Call canceled.", RpcExceptionType.FAILED);
        entry.error = cancelErr;
        entry.reject(cancelErr);
        for (const listener of entry.resolvedListeners) listener();
      }
    };

    if (signal !== undefined) {
      if (signal.aborted) {
        cancel();
      } else {
        const onAbort = () => cancel();
        signal.addEventListener("abort", onAbort, { once: true });
        const cleanup = () => signal.removeEventListener("abort", onAbort);
        void entry.promise.then(cleanup, cleanup);
      }
    }

    return {
      questionId: entry.id,
      promise: entry.promise,
      pipeline: (...pointerFieldIndices) => this.createPromisedClientRef(entry, pointerFieldIndices),
      cancel,
    };
  }

  private sendCall(
    target: RpcMessageTarget,
    interfaceId: bigint,
    methodId: number,
    buildParams: (root: Pointer, addCap: RpcAddCap) => void,
    options?: RpcClientCallOptions,
  ): RpcQuestionHandle {
    if (this.closed) {
      return this.brokenQuestionHandle(this.closeError ?? new RpcExceptionError("Connection closed.", RpcExceptionType.DISCONNECTED));
    }
    const questionId = this.nextQuestionId++;
    const sentExportIds: number[] = [];
    const capDescriptors: RpcCapDescriptorInput[] = [];
    const paramsMsg = new Message();
    buildParams(paramsMsg.rootPointer(), (cap) => {
      capDescriptors.push(this.encodeCapForWire(cap, sentExportIds));
      return capDescriptors.length - 1;
    });

    const onlyPromisePipeline = options?.onlyPromisePipeline ?? false;
    const entry = this.registerQuestion(questionId, sentExportIds, false, onlyPromisePipeline);
    this.sendRpcMessage({
      kind: "call",
      call: {
        questionId,
        target,
        interfaceId,
        methodId,
        params: {
          content: paramsMsg.rootPointer(),
          capTable: capDescriptors,
        },
        sendResultsTo: { kind: "caller" },
        allowThirdPartyTailCall: options?.allowThirdPartyTailCall ?? (this.vatHooks !== undefined),
        noPromisePipelining: options?.noPromisePipelining ?? false,
        onlyPromisePipeline,
      },
    });
    return this.makeQuestionHandle(entry, options?.signal);
  }

  private resolveImportTarget(importId: number): ImportResolution {
    const visited = new Set<number>();
    let currentId = importId;
    for (;;) {
      if (visited.has(currentId)) {
        return { kind: "error", error: new RpcExceptionError("Cyclic capability resolution.") };
      }
      visited.add(currentId);
      const imp = this.imports.get(currentId);
      if (imp?.resolvedTo === undefined) {
        return { kind: "import", importId: currentId };
      }
      if (imp.resolvedTo.kind === "import") {
        currentId = imp.resolvedTo.importId;
        continue;
      }
      return imp.resolvedTo;
    }
  }

  private importIdOfClientRef(ref: RpcClientRef): number | undefined {
    const meta = clientRefMetaMap.get(ref);
    if (meta === undefined || meta.kind !== "import" || meta.connection !== this) return undefined;
    const resolved = this.resolveImportTarget(meta.importId);
    return resolved.kind === "import" ? resolved.importId : undefined;
  }

  private createImportClientRef(importId: number): RpcClientRef {
    let released = false;
    const finalizerToken = {};
    const ref: RpcClientRef = {
      call: (interfaceId, methodId, buildParams, options) => {
        if (released) return this.brokenQuestionHandle(new RpcExceptionError("Capability already released."));
        const target = this.resolveImportTarget(importId);
        if (target.kind === "error") return this.brokenQuestionHandle(target.error);
        if (target.kind === "export") {
          const exp = this.exports.get(target.exportId);
          if (exp !== undefined) return this.invokeLocalCap(exp.cap, interfaceId, methodId, buildParams, options);
          return this.brokenQuestionHandle(new RpcExceptionError(`Unknown resolved export ${target.exportId}.`));
        }
        if (target.kind === "ref") {
          return target.ref.call(interfaceId, methodId, buildParams, options);
        }
        const targetImp = this.imports.get(target.importId);
        if (targetImp !== undefined) targetImp.hasSentCalls = true;
        return this.sendCall({ kind: "importedCap", id: target.importId }, interfaceId, methodId, buildParams, options);
      },
      release: () => {
        if (released) return;
        released = true;
        this.importFinalizer?.unregister(finalizerToken);
        this.releaseImportLocal(importId);
      },
    };
    this.importFinalizer?.register(ref, importId, finalizerToken);
    clientRefMetaMap.set(ref, { kind: "import", connection: this, importId });
    return ref;
  }

  private createPromisedClientRef(question: QuestionEntry, transform: readonly number[]): RpcClientRef {
    let resolvedRef: RpcClientRef | null | undefined;
    let released = false;
    let recordedPipelinedPath = false;

    const resolveNow = () => {
      if (resolvedRef !== undefined) return;
      if (question.error !== undefined) {
        resolvedRef = this.brokenClientRef(question.error);
        return;
      }
      const capIdx = question.resolvedRoot !== undefined
        ? this.followPointerPathToCapIndex(question.resolvedRoot, transform)
        : undefined;
      if (capIdx === undefined) {
        resolvedRef = null;
        return;
      }
      const baseRef = question.resolvedCapRefs[capIdx] ?? null;
      if (baseRef !== null) {
        const importId = this.importIdOfClientRef(baseRef);
        if (importId !== undefined) {
          const entry = this.imports.get(importId);
          if (entry !== undefined) {
            entry.localRefs += 1;
            resolvedRef = this.createImportClientRef(importId);
          } else {
            question.retainedCapIndices.add(capIdx);
            resolvedRef = baseRef;
          }
        } else {
          question.retainedCapIndices.add(capIdx);
          resolvedRef = baseRef;
        }
      } else {
        resolvedRef = null;
      }
      if (released && resolvedRef !== null) {
        resolvedRef.release();
      }
    };

    if (question.resolvedRoot !== undefined || question.error !== undefined) {
      resolveNow();
    } else {
      question.resolvedListeners.push(resolveNow);
    }

    const ref: RpcClientRef = {
      call: (interfaceId, methodId, buildParams, options) => {
        if (released) return this.brokenQuestionHandle(new RpcExceptionError("Capability already released."));
        if (resolvedRef !== undefined) {
          if (resolvedRef === null) return this.brokenQuestionHandle(new RpcExceptionError("Called null capability."));
          return resolvedRef.call(interfaceId, methodId, buildParams, options);
        }
        if (!recordedPipelinedPath) {
          recordedPipelinedPath = true;
          const key = transformKey(transform);
          if (!question.pipelinedPaths.some((p) => transformKey(p) === key)) {
            question.pipelinedPaths.push([...transform]);
          }
        }
        return this.sendCall(
          {
            kind: "promisedAnswer",
            answer: { questionId: question.id, transform: toTransformOps(transform) },
          },
          interfaceId,
          methodId,
          buildParams,
          options,
        );
      },
      release: () => {
        if (released) return;
        released = true;
        if (resolvedRef !== undefined && resolvedRef !== null) {
          resolvedRef.release();
        }
      },
    };
    clientRefMetaMap.set(ref, {
      kind: "promised",
      connection: this,
      questionId: question.id,
      transform,
      getResolvedRef: () => resolvedRef,
    });
    return ref;
  }

  private invokeLocalCap(
    cap: RpcCapability,
    interfaceId: bigint,
    methodId: number,
    buildParams: (root: Pointer, addCap: RpcAddCap) => void,
    options?: RpcClientCallOptions,
  ): RpcQuestionHandle {
    const msg = new Message();
    const paramsRoot = msg.rootPointer();
    const passedCaps: (RpcClientRef | null)[] = [];
    buildParams(paramsRoot, (item) => {
      if (item === null) {
        passedCaps.push(null);
      } else if (!("release" in item)) {
        passedCaps.push(this.createLocalClientRef(item));
      } else {
        passedCaps.push(item);
      }
      return passedCaps.length - 1;
    });
    const ac = new AbortController();
    if (options?.signal !== undefined) {
      if (options.signal.aborted) ac.abort();
      else options.signal.addEventListener("abort", () => ac.abort(), { once: true });
    }
    const stagedCaps: (RpcCapability | RpcClientRef)[] = [];
    const ctx: RpcCallContext = {
      signal: ac.signal,
      getCap: (index) => passedCaps[index] ?? null,
      exportCap: (exported) => {
        stagedCaps.push(exported);
        return stagedCaps.length - 1;
      },
    };
    contextCapCountMap.set(ctx, passedCaps.length);

    let resolveFn: (res: RpcAnswerResult) => void = () => {};
    let rejectFn: (err: Error) => void = () => {};
    const promise = new Promise<RpcAnswerResult>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    promise.catch(() => {});

    this.enqueueDelivery(() => {
      Promise.resolve()
        .then(() => cap.call(interfaceId, methodId, paramsRoot, ctx))
        .then(
          (res) => {
            const outMsg = new Message();
            const outRoot = outMsg.rootPointer();
            const outCaps: RpcClientRef[] = stagedCaps.map((c) => ("release" in c ? c : this.createLocalClientRef(c)));
            res.build(outRoot, (exported) => {
              outCaps.push("release" in exported ? exported : this.createLocalClientRef(exported));
              return outCaps.length - 1;
            });
            const answer: RpcAnswerResult = {
              content: outRoot,
              getCap: (index: number) => outCaps[index] ?? null,
              release: () => {},
            };
            answerCapCountMap.set(answer, outCaps.length);
            resolveFn(answer);
          },
          (err: unknown) => {
            rejectFn(err instanceof Error ? err : new Error(String(err)));
          },
        );
    });

    return {
      questionId: 0,
      promise,
      pipeline: (...path) => this.createPipelinedLocalClient(promise, path),
      cancel: () => ac.abort(),
    };
  }

  private createPipelinedLocalClient(
    parentPromise: Promise<RpcAnswerResult>,
    path: readonly number[],
  ): RpcClientRef {
    const resolveTarget = async (): Promise<RpcClientRef> => {
      const answer = await parentPromise;
      const capIndex = this.followPointerPathToCapIndex(answer.content, path);
      if (capIndex === undefined) {
        throw new RpcExceptionError(`Pipelined pointer path [${path.join(", ")}] did not resolve to a capability.`);
      }
      const cap = answer.getCap(capIndex);
      if (cap === null) {
        throw new RpcExceptionError(`Capability index ${capIndex} not found in RPC answer cap table.`);
      }
      return cap;
    };

    return {
      call: (interfaceId, methodId, buildParams, options) => {
        let canceled = false;
        let innerHandle: RpcQuestionHandle | undefined;
        const promise = resolveTarget().then((target) => {
          if (canceled) throw new RpcExceptionError("Call canceled.", RpcExceptionType.FAILED);
          innerHandle = target.call(interfaceId, methodId, buildParams, options);
          return innerHandle.promise;
        });
        promise.catch(() => {});
        return {
          questionId: 0,
          promise,
          pipeline: (...nextPath) => this.createPipelinedLocalClient(promise, nextPath),
          cancel: () => {
            canceled = true;
            innerHandle?.cancel();
          },
        };
      },
      release: () => {},
    };
  }

  private createLocalClientRef(cap: RpcCapability): RpcClientRef {
    const ref: RpcClientRef = {
      call: (interfaceId, methodId, buildParams, options) => (
        this.invokeLocalCap(cap, interfaceId, methodId, buildParams, options)
      ),
      release: () => {},
    };
    clientRefMetaMap.set(ref, { kind: "local", cap, connection: this });
    return ref;
  }

  private brokenClientRef(error: Error): RpcClientRef {
    return {
      call: () => this.brokenQuestionHandle(error),
      release: () => {},
    };
  }

  private brokenQuestionHandle(error: Error): RpcQuestionHandle {
    const promise = Promise.reject<RpcAnswerResult>(error);
    promise.catch(() => {});
    return {
      questionId: 0,
      promise,
      pipeline: () => this.brokenClientRef(error),
      cancel: () => {},
    };
  }
}
