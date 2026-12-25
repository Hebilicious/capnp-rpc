import { ObjectSize } from "./wire.ts";
import type { Pointer } from "./wire.ts";
import { CapnpFramingError, resolveCapnpLimits } from "./framing.ts";
import type { CapnpConnectionTransport, CapnpLimits } from "./framing.ts";
import { TypedClientBase } from "./rpc-types.ts";
import {
  PersistentRegistry,
  RpcConnection,
  RpcExceptionError,
  RpcExceptionType,
  bytesEqual,
  bytesToHex,
  createTransparentProxy,
  getCapabilityIdentityId,
  getClientRefMeta,
  randomBytes,
  readJoinResult,
  setClientRefMeta,
  unwrapCapabilityIdentity,
  writeJoinKeyPart,
} from "./rpc-connection.ts";
import type {
  DecodedJoinKeyPart,
  DecodedJoinResult,
  RpcAnswerResult,
  RpcCapability,
  RpcClientRef,
  RpcJoinHostResult,
  RpcQuestionHandle,
  RpcRestoreContext,
  RpcThirdPartyOffer,
  RpcVatHooks,
  TypedClientCtor,
} from "./rpc-connection.ts";

const UTF8_ENC = new TextEncoder();
const UTF8_DEC = new TextDecoder();

export function vatIdFromString(name: string): Uint8Array {
  return UTF8_ENC.encode(name);
}

export function vatIdToString(vatId: Uint8Array): string {
  return UTF8_DEC.decode(vatId);
}

export function vatIdToHex(vatId: Uint8Array): string {
  return bytesToHex(vatId);
}

function normalizeVatId(id: string | Uint8Array): Uint8Array {
  return typeof id === "string" ? vatIdFromString(id) : id;
}

const SIZE_RECIPIENT_ID = ObjectSize.fromWords(1, 2);
const SIZE_PROVISION_ID = ObjectSize.fromWords(1, 2);
const SIZE_THIRD_PARTY_CAP_ID = ObjectSize.fromWords(1, 3);

const PROVISION_KIND_THIRD_PARTY = 0;
const PROVISION_KIND_JOIN = 1;

interface DecodedRecipientId {
  readonly recipientVatId: Uint8Array;
  readonly nonce: Uint8Array;
}

type DecodedProvisionId =
  | { readonly kind: "thirdParty"; readonly providerVatId: Uint8Array; readonly nonce: Uint8Array }
  | { readonly kind: "join"; readonly joinId: number; readonly keyHash: Uint8Array; readonly secret: Uint8Array };

interface DecodedThirdPartyCapId {
  readonly hostVatId: Uint8Array;
  readonly providerVatId: Uint8Array;
  readonly nonce: Uint8Array;
}

function writeRecipientId(ptr: Pointer, recipientVatId: Uint8Array, nonce: Uint8Array): void {
  const s = ptr.initStruct(SIZE_RECIPIENT_ID);
  s.setUint32(0, PROVISION_KIND_THIRD_PARTY);
  s.setData(0, recipientVatId);
  s.setData(1, nonce);
}

function readRecipientId(ptr: Pointer): DecodedRecipientId {
  const s = ptr.getStruct();
  return {
    recipientVatId: s.getData(0),
    nonce: s.getData(1),
  };
}

function writeThirdPartyProvisionId(ptr: Pointer, providerVatId: Uint8Array, nonce: Uint8Array): void {
  const s = ptr.initStruct(SIZE_PROVISION_ID);
  s.setUint32(0, PROVISION_KIND_THIRD_PARTY);
  s.setData(0, providerVatId);
  s.setData(1, nonce);
}

function writeJoinProvisionId(ptr: Pointer, joinId: number, keyHash: Uint8Array, secret: Uint8Array): void {
  const s = ptr.initStruct(SIZE_PROVISION_ID);
  s.setUint32(0, PROVISION_KIND_JOIN);
  s.setUint32(4, joinId);
  s.setData(0, keyHash);
  s.setData(1, secret);
}

function readProvisionId(ptr: Pointer): DecodedProvisionId {
  const s = ptr.getStruct();
  const kind = s.getUint32(0);
  if (kind === PROVISION_KIND_JOIN) {
    return {
      kind: "join",
      joinId: s.getUint32(4),
      keyHash: s.getData(0),
      secret: s.getData(1),
    };
  }
  return {
    kind: "thirdParty",
    providerVatId: s.getData(0),
    nonce: s.getData(1),
  };
}

function writeThirdPartyCapId(ptr: Pointer, hostVatId: Uint8Array, providerVatId: Uint8Array, nonce: Uint8Array): void {
  const s = ptr.initStruct(SIZE_THIRD_PARTY_CAP_ID);
  s.setData(0, hostVatId);
  s.setData(1, providerVatId);
  s.setData(2, nonce);
}

function readThirdPartyCapId(ptr: Pointer): DecodedThirdPartyCapId {
  const s = ptr.getStruct();
  return {
    hostVatId: s.getData(0),
    providerVatId: s.getData(1),
    nonce: s.getData(2),
  };
}

export interface VatNetwork {
  readonly localVatId: Uint8Array;
  connect(vatId: Uint8Array): Promise<CapnpConnectionTransport>;
  onIncomingConnection(handler: (peerVatId: Uint8Array, transport: CapnpConnectionTransport) => void): void;
  close(): void;
}

export class MemoryVatNetwork implements VatNetwork {
  readonly localVatId: Uint8Array;
  private readonly cluster: MemoryVatCluster;
  private incomingHandler: ((peerVatId: Uint8Array, transport: CapnpConnectionTransport) => void) | undefined;
  private closed = false;

  constructor(localVatId: Uint8Array, cluster: MemoryVatCluster) {
    this.localVatId = localVatId.slice();
    this.cluster = cluster;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  async connect(vatId: Uint8Array): Promise<CapnpConnectionTransport> {
    if (this.closed) {
      throw new RpcExceptionError("Local VatNetwork is closed.", RpcExceptionType.DISCONNECTED);
    }
    return this.cluster._openLink(this.localVatId, vatId);
  }

  onIncomingConnection(handler: (peerVatId: Uint8Array, transport: CapnpConnectionTransport) => void): void {
    this.incomingHandler = handler;
  }

  /** @internal */
  _deliverIncoming(peerVatId: Uint8Array, transport: CapnpConnectionTransport): void {
    if (this.closed || this.incomingHandler === undefined) {
      transport.close();
      return;
    }
    this.incomingHandler(peerVatId, transport);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cluster._unregister(this.localVatId);
  }
}

export class MemoryVatCluster {
  private readonly networks = new Map<string, MemoryVatNetwork>();
  private readonly limits: CapnpLimits | undefined;
  private readonly edgeFrameCounts = new Map<string, number>();
  private readonly directPairs = new Set<string>();
  private readonly pausedEdges = new Map<string, (() => void)[]>();
  private readonly openedPairs: (readonly [string, string])[] = [];
  private totalFrameCount = 0;

  constructor(limits?: CapnpLimits) {
    this.limits = limits;
  }

  get connectionsOpened(): number {
    return this.openedPairs.length;
  }

  get connectionPairs(): readonly (readonly [string, string])[] {
    return this.openedPairs;
  }

  get totalFrames(): number {
    return this.totalFrameCount;
  }

  addVat(vatId: string | Uint8Array): MemoryVatNetwork {
    const bytes = normalizeVatId(vatId);
    const key = vatIdToHex(bytes);
    const existing = this.networks.get(key);
    if (existing !== undefined && !existing.isClosed) {
      return existing;
    }
    const net = new MemoryVatNetwork(bytes, this);
    this.networks.set(key, net);
    return net;
  }

  networkFor(vatId: string | Uint8Array): MemoryVatNetwork {
    const key = vatIdToHex(normalizeVatId(vatId));
    const net = this.networks.get(key);
    if (net === undefined) {
      throw new RpcExceptionError(`Vat ${key} is not registered in MemoryVatCluster.`);
    }
    return net;
  }

  hasDirectConnection(vatA: string | Uint8Array, vatB: string | Uint8Array): boolean {
    const a = vatIdToHex(normalizeVatId(vatA));
    const b = vatIdToHex(normalizeVatId(vatB));
    const canonical = a < b ? `${a}<->${b}` : `${b}<->${a}`;
    return this.directPairs.has(canonical);
  }

  framesBetween(fromVat: string | Uint8Array, toVat: string | Uint8Array): number {
    const edgeKey = `${vatIdToHex(normalizeVatId(fromVat))}->${vatIdToHex(normalizeVatId(toVat))}`;
    return this.edgeFrameCounts.get(edgeKey) ?? 0;
  }

  pauseEdge(fromVat: string | Uint8Array, toVat: string | Uint8Array): void {
    const edgeKey = `${vatIdToHex(normalizeVatId(fromVat))}->${vatIdToHex(normalizeVatId(toVat))}`;
    if (!this.pausedEdges.has(edgeKey)) {
      this.pausedEdges.set(edgeKey, []);
    }
  }

  resumeEdge(fromVat: string | Uint8Array, toVat: string | Uint8Array): void {
    const edgeKey = `${vatIdToHex(normalizeVatId(fromVat))}->${vatIdToHex(normalizeVatId(toVat))}`;
    const queued = this.pausedEdges.get(edgeKey);
    this.pausedEdges.delete(edgeKey);
    if (queued !== undefined) {
      for (const fn of queued) fn();
    }
  }

  closeAll(): void {
    for (const net of this.networks.values()) {
      net.close();
    }
    this.networks.clear();
  }

  /** @internal */
  _unregister(vatId: Uint8Array): void {
    this.networks.delete(vatIdToHex(vatId));
  }

  /** @internal */
  _openLink(fromVatId: Uint8Array, toVatId: Uint8Array): CapnpConnectionTransport {
    const fromHex = vatIdToHex(fromVatId);
    const toHex = vatIdToHex(toVatId);
    const targetNet = this.networks.get(toHex);
    if (targetNet === undefined || targetNet.isClosed) {
      throw new RpcExceptionError(`Target vat ${toHex} is unreachable.`, RpcExceptionType.DISCONNECTED);
    }

    const resolved = resolveCapnpLimits(this.limits);
    let onFrameA: ((frame: Uint8Array) => void) | undefined;
    let onFrameB: ((frame: Uint8Array) => void) | undefined;
    let onCloseA: ((error?: Error) => void) | undefined;
    let onCloseB: ((error?: Error) => void) | undefined;
    const queueA: Uint8Array[] = [];
    const queueB: Uint8Array[] = [];
    let closing = false;
    let closed = false;

    const closeBoth = (error?: Error) => {
      if (closing) return;
      closing = true;
      queueMicrotask(() => {
        if (closed) return;
        closed = true;
        onCloseA?.(error);
        onCloseB?.(error);
      });
    };

    const deliver = (frame: Uint8Array, isToB: boolean) => {
      if (closing || closed) return;
      if (frame.byteLength > resolved.maxMessageBytes) {
        closeBoth(new CapnpFramingError("message-too-big", `Cap'n Proto message exceeds ${resolved.maxMessageBytes} bytes.`));
        return;
      }
      const copy = new Uint8Array(frame.byteLength);
      copy.set(frame);
      const edgeKey = isToB ? `${fromHex}->${toHex}` : `${toHex}->${fromHex}`;
      this.edgeFrameCounts.set(edgeKey, (this.edgeFrameCounts.get(edgeKey) ?? 0) + 1);
      this.totalFrameCount += 1;

      const dispatch = () => {
        queueMicrotask(() => {
          if (closed) return;
          if (isToB) {
            if (onFrameB !== undefined) onFrameB(copy);
            else queueB.push(copy);
          } else if (onFrameA !== undefined) {
            onFrameA(copy);
          } else {
            queueA.push(copy);
          }
        });
      };

      const paused = this.pausedEdges.get(edgeKey);
      if (paused !== undefined) {
        paused.push(dispatch);
      } else {
        dispatch();
      }
    };

    const transportA: CapnpConnectionTransport = {
      send: (frame) => deliver(frame, true),
      onFrame: (handler) => {
        onFrameA = handler;
        while (queueA.length > 0 && !closed) {
          const next = queueA.shift();
          if (next !== undefined) handler(next);
        }
      },
      onClose: (handler) => {
        onCloseA = handler;
        if (closed) handler();
      },
      close: () => closeBoth(),
    };

    const transportB: CapnpConnectionTransport = {
      send: (frame) => deliver(frame, false),
      onFrame: (handler) => {
        onFrameB = handler;
        while (queueB.length > 0 && !closed) {
          const next = queueB.shift();
          if (next !== undefined) handler(next);
        }
      },
      onClose: (handler) => {
        onCloseB = handler;
        if (closed) handler();
      },
      close: () => closeBoth(),
    };

    const canonical = fromHex < toHex ? `${fromHex}<->${toHex}` : `${toHex}<->${fromHex}`;
    this.directPairs.add(canonical);
    this.openedPairs.push([fromHex, toHex]);

    targetNet._deliverIncoming(fromVatId.slice(), transportB);
    return transportA;
  }
}

export function createMemoryVatCluster(
  vatIds: readonly (string | Uint8Array)[],
  limits?: CapnpLimits,
): {
  readonly cluster: MemoryVatCluster;
  readonly networks: ReadonlyMap<string, MemoryVatNetwork>;
} {
  const cluster = new MemoryVatCluster(limits);
  const networks = new Map<string, MemoryVatNetwork>();
  for (const id of vatIds) {
    const net = cluster.addVat(id);
    const label = typeof id === "string" ? id : vatIdToHex(id);
    networks.set(label, net);
  }
  return { cluster, networks };
}

type ProvisionPayload =
  | { readonly kind: "cap"; readonly cap: RpcCapability | RpcClientRef }
  | { readonly kind: "payload"; readonly content: Pointer; readonly caps: readonly (RpcCapability | RpcClientRef | null)[] };

interface PendingAcceptRecord {
  readonly embargo: boolean;
  readonly resolve: (payload: ProvisionPayload) => void;
  readonly reject: (err: Error) => void;
}

interface ProvisionRecord {
  readonly key: string;
  readonly provideQuestionKey?: string | undefined;
  readonly payload: ProvisionPayload;
  disembargoed: boolean;
  readonly resolveProvide?: (() => void) | undefined;
  readonly rejectProvide?: ((err: Error) => void) | undefined;
  pendingAccept?: PendingAcceptRecord | undefined;
}

interface VatJoinBucket {
  readonly partCount: number;
  readonly shareLength: number;
  readonly receivedParts: Map<number, Uint8Array>;
  nextSeq: number;
}

const connectionToVatMap = new WeakMap<RpcConnection, Vat>();

export interface VatOptions {
  readonly bootstrap?: RpcCapability | undefined;
  readonly limits?: CapnpLimits | undefined;
  readonly onRestore?: ((sturdyRef: Pointer, context: RpcRestoreContext) => Promise<RpcCapability> | RpcCapability) | undefined;
  readonly persistentRegistry?: PersistentRegistry | undefined;
  readonly enableThirdPartyHandoff?: boolean | undefined;
  readonly onClose?: (() => void) | undefined;
}

export class Vat {
  readonly vatId: Uint8Array;
  private readonly network: VatNetwork;
  private readonly bootstrapCap: RpcCapability | undefined;
  private readonly limits: CapnpLimits | undefined;
  private readonly onRestoreHandler: ((sturdyRef: Pointer, context: RpcRestoreContext) => Promise<RpcCapability> | RpcCapability) | undefined;
  private readonly enableThirdPartyHandoff: boolean;
  private readonly onCloseCallback: (() => void) | undefined;

  private readonly connections = new Map<string, RpcConnection>();
  private readonly pendingConnects = new Map<string, Promise<RpcConnection>>();

  private readonly provisions = new Map<string, ProvisionRecord>();
  private readonly pendingAccepts = new Map<string, PendingAcceptRecord>();
  private readonly provideQuestionKeys = new Map<string, string>();
  private readonly disembargoedKeys = new Set<string>();

  private readonly joinBuckets = new Map<string, VatJoinBucket>();
  private readonly joinProvisions = new Map<string, RpcCapability>();

  private closed = false;

  constructor(network: VatNetwork, options?: VatOptions) {
    this.network = network;
    this.vatId = network.localVatId.slice();
    this.bootstrapCap = options?.bootstrap;
    this.limits = options?.limits;
    this.enableThirdPartyHandoff = options?.enableThirdPartyHandoff ?? true;
    this.onCloseCallback = options?.onClose;

    const registry = options?.persistentRegistry;
    const customRestore = options?.onRestore;
    if (customRestore !== undefined) {
      this.onRestoreHandler = customRestore;
    } else if (registry !== undefined) {
      this.onRestoreHandler = registry.asRestoreHandler();
    } else {
      this.onRestoreHandler = undefined;
    }

    this.network.onIncomingConnection((peerVatId, transport) => {
      if (this.closed) {
        transport.close();
        return;
      }
      this.attachConnection(peerVatId, transport);
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  getConnection(vatId: string | Uint8Array): RpcConnection | undefined {
    const conn = this.connections.get(vatIdToHex(normalizeVatId(vatId)));
    return conn !== undefined && !conn.isClosed ? conn : undefined;
  }

  async connect(vatId: string | Uint8Array): Promise<RpcConnection> {
    if (this.closed) {
      throw new RpcExceptionError("Vat is closed.", RpcExceptionType.DISCONNECTED);
    }
    const targetBytes = normalizeVatId(vatId);
    const key = vatIdToHex(targetBytes);
    const existing = this.connections.get(key);
    if (existing !== undefined && !existing.isClosed) {
      return existing;
    }
    const inflight = this.pendingConnects.get(key);
    if (inflight !== undefined) {
      return inflight;
    }
    const promise = this.network.connect(targetBytes).then((transport) => {
      const stillExisting = this.connections.get(key);
      if (stillExisting !== undefined && !stillExisting.isClosed) {
        transport.close();
        return stillExisting;
      }
      return this.attachConnection(targetBytes, transport);
    });
    this.pendingConnects.set(key, promise);
    const cleanup = () => {
      if (this.pendingConnects.get(key) === promise) {
        this.pendingConnects.delete(key);
      }
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

  bootstrap(vatId: string | Uint8Array): RpcClientRef {
    const targetBytes = normalizeVatId(vatId);
    const existing = this.getConnection(targetBytes);
    if (existing !== undefined) {
      return existing.bootstrap();
    }
    return this.createDeferredVatRef(targetBytes, (conn) => conn.bootstrap());
  }

  bootstrapTyped<T extends TypedClientBase>(vatId: string | Uint8Array, ClientCtor: TypedClientCtor<T>): T {
    return new ClientCtor(this.bootstrap(vatId));
  }

  restore(
    vatId: string | Uint8Array,
    sturdyRef: Uint8Array | Pointer | ((ptr: Pointer) => void),
  ): RpcClientRef {
    const targetBytes = normalizeVatId(vatId);
    const existing = this.getConnection(targetBytes);
    if (existing !== undefined) {
      return existing.restore(sturdyRef);
    }
    return this.createDeferredVatRef(targetBytes, (conn) => conn.restore(sturdyRef));
  }

  restoreTyped<T extends TypedClientBase>(
    vatId: string | Uint8Array,
    sturdyRef: Uint8Array | Pointer | ((ptr: Pointer) => void),
    ClientCtor: TypedClientCtor<T>,
  ): T {
    return new ClientCtor(this.restore(vatId, sturdyRef));
  }

  disconnect(vatId: string | Uint8Array): void {
    const key = vatIdToHex(normalizeVatId(vatId));
    const conn = this.connections.get(key);
    if (conn !== undefined) {
      this.connections.delete(key);
      conn.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    const closedErr = new RpcExceptionError("Vat closed.", RpcExceptionType.DISCONNECTED);
    for (const conn of this.connections.values()) {
      conn.close();
    }
    this.connections.clear();
    this.pendingConnects.clear();
    for (const prov of this.provisions.values()) {
      prov.pendingAccept?.reject(closedErr);
      prov.rejectProvide?.(closedErr);
    }
    this.provisions.clear();
    for (const pa of this.pendingAccepts.values()) {
      pa.reject(closedErr);
    }
    this.pendingAccepts.clear();
    this.provideQuestionKeys.clear();
    this.disembargoedKeys.clear();
    this.joinBuckets.clear();
    this.joinProvisions.clear();
    this.network.close();
    this.onCloseCallback?.();
  }

  async joinCapabilities(caps: readonly (RpcClientRef | TypedClientBase)[]): Promise<RpcClientRef | null> {
    return joinCapabilities(caps, this);
  }

  private attachConnection(peerVatId: Uint8Array, transport: CapnpConnectionTransport): RpcConnection {
    const key = vatIdToHex(peerVatId);
    const conn = new RpcConnection(transport, {
      bootstrap: this.bootstrapCap,
      limits: this.limits,
      onRestore: this.onRestoreHandler,
      peerVatId: peerVatId.slice(),
      localVatId: this.vatId,
      vatHooks: this.createVatHooks(),
      onClose: () => {
        if (this.connections.get(key) === conn) {
          this.connections.delete(key);
        }
      },
    });
    this.connections.set(key, conn);
    connectionToVatMap.set(conn, this);
    return conn;
  }

  private createVatHooks(): RpcVatHooks {
    return {
      localVatId: this.vatId,
      tryProvideThirdParty: (recipientConn, cap, createVine) => (
        this.handleTryProvideThirdParty(recipientConn, cap, createVine)
      ),
      acceptThirdParty: (_sourceConn, thirdPartyCapId, _vineId, embargo, releaseVine) => (
        this.handleAcceptThirdParty(thirdPartyCapId, embargo, releaseVine)
      ),
      acceptThirdPartyResult: (_sourceConn, thirdPartyCapId) => (
        this.handleAcceptThirdPartyResult(thirdPartyCapId)
      ),
      onProvide: (providerConn, questionId, cap, recipient) => (
        this.handleIncomingProvide(providerConn, questionId, cap, recipient)
      ),
      onProvideResult: (providerConn, recipient, resultRoot, resultCaps) => (
        this.handleIncomingProvideResult(providerConn, recipient, resultRoot, resultCaps)
      ),
      onAccept: (recipientConn, provision, embargo) => (
        this.handleIncomingAccept(recipientConn, provision, embargo)
      ),
      onProvideDisembargo: (providerConn, provideQuestionId) => (
        this.handleIncomingProvideDisembargo(providerConn, provideQuestionId)
      ),
      onJoinArrival: (_conn, canonicalCap, keyPart) => (
        this.handleHostJoinArrival(canonicalCap, keyPart)
      ),
    };
  }

  private handleTryProvideThirdParty(
    recipientConn: RpcConnection,
    cap: RpcClientRef,
    createVine: (proxyCap: RpcCapability) => number,
  ): RpcThirdPartyOffer | undefined {
    if (!this.enableThirdPartyHandoff) return undefined;
    const recipientVatId = recipientConn.peerVatId;
    if (recipientVatId === undefined) return undefined;

    let effectiveCap = cap;
    let meta = getClientRefMeta(effectiveCap);
    if (meta?.kind === "thirdParty") {
      const current = meta.getCurrentRef();
      if (current === undefined) return undefined;
      effectiveCap = current;
      meta = getClientRefMeta(effectiveCap);
    }
    if (meta === undefined || (meta.kind !== "import" && meta.kind !== "promised")) {
      return undefined;
    }
    const sourceConn = meta.connection;
    if (sourceConn === recipientConn) return undefined;
    const hostVatId = sourceConn.peerVatId;
    if (hostVatId === undefined) return undefined;
    if (bytesEqual(hostVatId, recipientVatId) || bytesEqual(hostVatId, this.vatId)) {
      return undefined;
    }
    const provideTarget = sourceConn._getMessageTargetForRef(effectiveCap);
    if (provideTarget === undefined) return undefined;

    const nonce = randomBytes(16);
    const provideHandle = sourceConn._sendProvide(provideTarget, (ptr) => {
      writeRecipientId(ptr, recipientVatId, nonce);
    });
    let provideFinished = false;
    void provideHandle.promise.then(
      (res) => {
        provideFinished = true;
        res.release();
      },
      () => {
        provideFinished = true;
      },
    );

    const baseProxy = createTransparentProxy(effectiveCap, false);
    const vineCap: RpcCapability = {
      call: (iface, method, params, ctx) => baseProxy.call(iface, method, params, ctx),
      onRelease: () => {
        if (!provideFinished) {
          provideHandle.cancel();
        }
        baseProxy.onRelease?.();
      },
    };
    const vineId = createVine(vineCap);

    return {
      writeThirdPartyCapId: (ptr) => writeThirdPartyCapId(ptr, hostVatId, this.vatId, nonce),
      vineId,
      provideConnection: sourceConn,
      provideQuestionId: provideHandle.questionId,
      provideTarget,
    };
  }

  private handleAcceptThirdParty(
    thirdPartyCapIdPtr: Pointer,
    embargo: boolean,
    releaseVine: () => void,
  ): RpcClientRef {
    const { hostVatId, providerVatId, nonce } = readThirdPartyCapId(thirdPartyCapIdPtr);
    const existingConn = this.getConnection(hostVatId);
    if (existingConn !== undefined) {
      const acceptHandle = existingConn._sendAccept(
        (ptr) => writeThirdPartyProvisionId(ptr, providerVatId, nonce),
        embargo,
      );
      void acceptHandle.promise.then(
        (res) => {
          releaseVine();
          res.release();
        },
        () => {
          releaseVine();
        },
      );
      return acceptHandle.ref;
    }

    return this.createDeferredVatRef(hostVatId, (conn) => {
      const acceptHandle = conn._sendAccept(
        (ptr) => writeThirdPartyProvisionId(ptr, providerVatId, nonce),
        embargo,
      );
      void acceptHandle.promise.then(
        (res) => {
          releaseVine();
          res.release();
        },
        () => {
          releaseVine();
        },
      );
      return acceptHandle.ref;
    });
  }

  private async handleAcceptThirdPartyResult(thirdPartyCapIdPtr: Pointer): Promise<RpcAnswerResult> {
    const { hostVatId, providerVatId, nonce } = readThirdPartyCapId(thirdPartyCapIdPtr);
    const conn = await this.connect(hostVatId);
    const acceptHandle = conn._sendAccept(
      (ptr) => writeThirdPartyProvisionId(ptr, providerVatId, nonce),
      false,
    );
    return acceptHandle.promise;
  }

  private provisionKey(providerVatId: Uint8Array, recipientVatId: Uint8Array, nonce: Uint8Array): string {
    return `provide:${bytesToHex(providerVatId)}:${bytesToHex(recipientVatId)}:${bytesToHex(nonce)}`;
  }

  private handleIncomingProvide(
    providerConn: RpcConnection,
    provideQuestionId: number,
    cap: RpcCapability | RpcClientRef,
    recipientPtr: Pointer,
  ): { readonly promise: Promise<void>; readonly cancel: () => void } {
    const providerVatId = providerConn.peerVatId;
    if (providerVatId === undefined) {
      return {
        promise: Promise.reject(new RpcExceptionError("Provide requires authenticated peerVatId.")),
        cancel: () => {},
      };
    }
    const { recipientVatId, nonce } = readRecipientId(recipientPtr);
    const key = this.provisionKey(providerVatId, recipientVatId, nonce);
    const qKey = `${bytesToHex(providerVatId)}:${provideQuestionId}`;
    this.provideQuestionKeys.set(qKey, key);

    let resolveProvide: () => void = () => {};
    let rejectProvide: (err: Error) => void = () => {};
    const promise = new Promise<void>((resolve, reject) => {
      resolveProvide = resolve;
      rejectProvide = reject;
    });
    promise.catch(() => {});

    const payload: ProvisionPayload = { kind: "cap", cap };
    const alreadyDisembargoed = this.disembargoedKeys.has(key);
    const pendingAccept = this.pendingAccepts.get(key);

    if (pendingAccept !== undefined) {
      this.pendingAccepts.delete(key);
      if (!pendingAccept.embargo || alreadyDisembargoed) {
        this.disembargoedKeys.delete(key);
        this.provideQuestionKeys.delete(qKey);
        pendingAccept.resolve(payload);
        resolveProvide();
        return { promise, cancel: () => {} };
      }
      const record: ProvisionRecord = {
        key,
        provideQuestionKey: qKey,
        payload,
        disembargoed: false,
        resolveProvide,
        rejectProvide,
        pendingAccept,
      };
      this.provisions.set(key, record);
    } else {
      const record: ProvisionRecord = {
        key,
        provideQuestionKey: qKey,
        payload,
        disembargoed: alreadyDisembargoed,
        resolveProvide,
        rejectProvide,
      };
      this.provisions.set(key, record);
    }

    return {
      promise,
      cancel: () => {
        const current = this.provisions.get(key);
        if (current !== undefined) {
          this.provisions.delete(key);
          this.provideQuestionKeys.delete(qKey);
          this.disembargoedKeys.delete(key);
          current.pendingAccept?.reject(new RpcExceptionError("Provide canceled.", RpcExceptionType.FAILED));
          rejectProvide(new RpcExceptionError("Provide canceled.", RpcExceptionType.FAILED));
        }
      },
    };
  }

  private handleIncomingProvideResult(
    providerConn: RpcConnection,
    recipientPtr: Pointer,
    resultRoot: Pointer,
    resultCaps: readonly (RpcCapability | RpcClientRef | null)[],
  ): void {
    const providerVatId = providerConn.peerVatId;
    if (providerVatId === undefined) return;
    const { recipientVatId, nonce } = readRecipientId(recipientPtr);
    const key = this.provisionKey(providerVatId, recipientVatId, nonce);
    const payload: ProvisionPayload = { kind: "payload", content: resultRoot, caps: resultCaps };

    const pendingAccept = this.pendingAccepts.get(key);
    if (pendingAccept !== undefined) {
      this.pendingAccepts.delete(key);
      pendingAccept.resolve(payload);
      return;
    }
    this.provisions.set(key, {
      key,
      payload,
      disembargoed: true,
    });
  }

  private handleIncomingAccept(
    recipientConn: RpcConnection,
    provisionPtr: Pointer,
    embargo: boolean,
  ): { readonly promise: Promise<ProvisionPayload>; readonly cancel: () => void } {
    const parsed = readProvisionId(provisionPtr);

    if (parsed.kind === "join") {
      const joinKey = this.joinProvisionKey(parsed.joinId, parsed.keyHash, parsed.secret);
      const cap = this.joinProvisions.get(joinKey);
      if (cap === undefined) {
        return {
          promise: Promise.reject(new RpcExceptionError("Unknown or invalid Join provision.", RpcExceptionType.FAILED)),
          cancel: () => {},
        };
      }
      this.joinProvisions.delete(joinKey);
      return {
        promise: Promise.resolve({ kind: "cap", cap }),
        cancel: () => {},
      };
    }

    const recipientVatId = recipientConn.peerVatId;
    if (recipientVatId === undefined) {
      return {
        promise: Promise.reject(new RpcExceptionError("Accept requires authenticated peerVatId.")),
        cancel: () => {},
      };
    }

    const key = this.provisionKey(parsed.providerVatId, recipientVatId, parsed.nonce);
    const existing = this.provisions.get(key);
    if (existing !== undefined) {
      if (!embargo || existing.disembargoed) {
        this.provisions.delete(key);
        if (existing.provideQuestionKey !== undefined) {
          this.provideQuestionKeys.delete(existing.provideQuestionKey);
        }
        this.disembargoedKeys.delete(key);
        existing.resolveProvide?.();
        return {
          promise: Promise.resolve(existing.payload),
          cancel: () => {},
        };
      }
      if (existing.pendingAccept !== undefined) {
        return {
          promise: Promise.reject(new RpcExceptionError("Duplicate Accept for provision.", RpcExceptionType.FAILED)),
          cancel: () => {},
        };
      }
      let resolveAccept: (p: ProvisionPayload) => void = () => {};
      let rejectAccept: (e: Error) => void = () => {};
      const promise = new Promise<ProvisionPayload>((resolve, reject) => {
        resolveAccept = resolve;
        rejectAccept = reject;
      });
      promise.catch(() => {});
      existing.pendingAccept = { embargo: true, resolve: resolveAccept, reject: rejectAccept };
      return {
        promise,
        cancel: () => {
          if (existing.pendingAccept?.resolve === resolveAccept) {
            existing.pendingAccept = undefined;
            rejectAccept(new RpcExceptionError("Accept canceled.", RpcExceptionType.FAILED));
          }
        },
      };
    }

    if (this.pendingAccepts.has(key)) {
      return {
        promise: Promise.reject(new RpcExceptionError("Duplicate Accept for provision.", RpcExceptionType.FAILED)),
        cancel: () => {},
      };
    }

    let resolveAccept: (p: ProvisionPayload) => void = () => {};
    let rejectAccept: (e: Error) => void = () => {};
    const promise = new Promise<ProvisionPayload>((resolve, reject) => {
      resolveAccept = resolve;
      rejectAccept = reject;
    });
    promise.catch(() => {});
    const pending: PendingAcceptRecord = { embargo, resolve: resolveAccept, reject: rejectAccept };
    this.pendingAccepts.set(key, pending);

    return {
      promise,
      cancel: () => {
        if (this.pendingAccepts.get(key) === pending) {
          this.pendingAccepts.delete(key);
          rejectAccept(new RpcExceptionError("Accept canceled.", RpcExceptionType.FAILED));
        }
      },
    };
  }

  private handleIncomingProvideDisembargo(providerConn: RpcConnection, provideQuestionId: number): void {
    const providerVatId = providerConn.peerVatId;
    if (providerVatId === undefined) return;
    const qKey = `${bytesToHex(providerVatId)}:${provideQuestionId}`;
    const key = this.provideQuestionKeys.get(qKey);
    if (key === undefined) return;
    this.disembargoedKeys.add(key);

    const record = this.provisions.get(key);
    if (record === undefined) return;
    record.disembargoed = true;
    if (record.pendingAccept !== undefined) {
      const pa = record.pendingAccept;
      record.pendingAccept = undefined;
      this.provisions.delete(key);
      this.provideQuestionKeys.delete(qKey);
      this.disembargoedKeys.delete(key);
      pa.resolve(record.payload);
      record.resolveProvide?.();
    }
  }

  private joinProvisionKey(joinId: number, keyHash: Uint8Array, secret: Uint8Array): string {
    return `join:${joinId}:${bytesToHex(keyHash)}:${bytesToHex(secret)}`;
  }

  private handleHostJoinArrival(
    canonicalCap: RpcCapability,
    keyPart: DecodedJoinKeyPart,
  ): { readonly result: RpcJoinHostResult; readonly cancel: () => void } {
    if (
      keyPart.partCount < 1
      || keyPart.partNum < 0
      || keyPart.partNum >= keyPart.partCount
      || keyPart.share.byteLength === 0
    ) {
      throw new RpcExceptionError("Invalid JoinKeyPart parameters.", RpcExceptionType.FAILED);
    }
    const objId = getCapabilityIdentityId(canonicalCap);
    const bucketKey = `${keyPart.joinId}:${bytesToHex(keyPart.keyHash)}:${objId}`;
    let bucket = this.joinBuckets.get(bucketKey);
    if (bucket === undefined) {
      bucket = {
        partCount: keyPart.partCount,
        shareLength: keyPart.share.byteLength,
        receivedParts: new Map(),
        nextSeq: 0,
      };
      this.joinBuckets.set(bucketKey, bucket);
    } else if (
      bucket.partCount !== keyPart.partCount
      || bucket.shareLength !== keyPart.share.byteLength
      || bucket.receivedParts.has(keyPart.partNum)
    ) {
      throw new RpcExceptionError("Conflicting or duplicate JoinKeyPart.", RpcExceptionType.FAILED);
    }
    const seq = bucket.nextSeq++;
    bucket.receivedParts.set(keyPart.partNum, keyPart.share.slice());

    let createdJoinProvisionKey: string | undefined;
    if (bucket.receivedParts.size === keyPart.partCount) {
      const shareLen = keyPart.share.byteLength;
      const secret = new Uint8Array(shareLen);
      for (const partShare of bucket.receivedParts.values()) {
        for (let i = 0; i < shareLen; i++) {
          secret[i] = (secret[i] ?? 0) ^ (partShare[i] ?? 0);
        }
      }
      createdJoinProvisionKey = this.joinProvisionKey(keyPart.joinId, keyPart.keyHash, secret);
      this.joinProvisions.set(createdJoinProvisionKey, canonicalCap);
      this.joinBuckets.delete(bucketKey);
    }

    return {
      result: {
        seq,
        succeeded: true,
        hostVatId: this.vatId,
      },
      cancel: () => {
        this.joinBuckets.delete(bucketKey);
        if (createdJoinProvisionKey !== undefined) {
          this.joinProvisions.delete(createdJoinProvisionKey);
        }
      },
    };
  }

  /** @internal */
  async _acceptJoinProvision(
    hostVatId: Uint8Array,
    joinId: number,
    keyHash: Uint8Array,
    secret: Uint8Array,
  ): Promise<RpcClientRef> {
    if (bytesEqual(hostVatId, this.vatId)) {
      const key = this.joinProvisionKey(joinId, keyHash, secret);
      const cap = this.joinProvisions.get(key);
      if (cap === undefined) {
        throw new RpcExceptionError("Join provision missing on local vat.", RpcExceptionType.FAILED);
      }
      this.joinProvisions.delete(key);
      const conn = this.connections.values().next().value;
      if (conn !== undefined) {
        return conn._createLocalClientRef(cap);
      }
    }
    const conn = await this.connect(hostVatId);
    const acceptHandle = conn._sendAccept(
      (ptr) => writeJoinProvisionId(ptr, joinId, keyHash, secret),
      false,
    );
    const res = await acceptHandle.promise;
    const cap = res.getCap(0);
    res.release();
    if (cap === null) {
      throw new RpcExceptionError("Join Accept returned null capability.", RpcExceptionType.FAILED);
    }
    return cap;
  }

  private createDeferredVatRef(
    targetVatId: Uint8Array,
    acquire: (conn: RpcConnection) => RpcClientRef,
  ): RpcClientRef {
    let activeRef: RpcClientRef | undefined;
    let released = false;

    const readyPromise: Promise<RpcClientRef> = this.connect(targetVatId).then((conn) => {
      const acquired = acquire(conn);
      activeRef = acquired;
      if (released) {
        acquired.release();
      }
      return acquired;
    });
    readyPromise.catch(() => {});

    const wrapper: RpcClientRef = {
      call: (interfaceId, methodId, buildParams, options) => {
        if (released) {
          const err = new RpcExceptionError("Capability already released.");
          const p = Promise.reject<RpcAnswerResult>(err);
          p.catch(() => {});
          return { questionId: 0, promise: p, pipeline: () => createBrokenRef(err), cancel: () => {} };
        }
        if (activeRef !== undefined) {
          return activeRef.call(interfaceId, methodId, buildParams, options);
        }
        let canceled = false;
        let innerHandle: RpcQuestionHandle | undefined;
        const promise = readyPromise.then((target) => {
          if (canceled) throw new RpcExceptionError("Call canceled.", RpcExceptionType.FAILED);
          innerHandle = target.call(interfaceId, methodId, buildParams, options);
          return innerHandle.promise;
        });
        promise.catch(() => {});
        return {
          questionId: 0,
          promise,
          pipeline: (...path) => createDeferredPipelinedRef(promise, path),
          cancel: () => {
            canceled = true;
            innerHandle?.cancel();
          },
        };
      },
      release: () => {
        if (released) return;
        released = true;
        activeRef?.release();
      },
    };

    setClientRefMeta(wrapper, {
      kind: "thirdParty",
      getCurrentRef: () => activeRef,
      waitReady: () => readyPromise,
      hostVatId: targetVatId,
    });
    return wrapper;
  }
}

function createBrokenRef(error: Error): RpcClientRef {
  return {
    call: () => {
      const p = Promise.reject<RpcAnswerResult>(error);
      p.catch(() => {});
      return { questionId: 0, promise: p, pipeline: () => createBrokenRef(error), cancel: () => {} };
    },
    release: () => {},
  };
}

function createDeferredPipelinedRef(
  parentPromise: Promise<RpcAnswerResult>,
  path: readonly number[],
): RpcClientRef {
  const resolveTarget = async (): Promise<RpcClientRef> => {
    const answer = await parentPromise;
    let ptr = answer.content;
    for (const idx of path) {
      ptr = ptr.getStruct().getPointer(idx);
    }
    const capIdx = ptr.getCapabilityIndex();
    if (capIdx === undefined) {
      throw new RpcExceptionError(`Pipelined path [${path.join(", ")}] did not resolve to capability.`);
    }
    const cap = answer.getCap(capIdx);
    if (cap === null) {
      throw new RpcExceptionError(`Capability index ${capIdx} missing.`);
    }
    return cap;
  };
  return {
    call: (interfaceId, methodId, buildParams, options) => {
      let canceled = false;
      let inner: RpcQuestionHandle | undefined;
      const promise = resolveTarget().then((target) => {
        if (canceled) throw new RpcExceptionError("Call canceled.", RpcExceptionType.FAILED);
        inner = target.call(interfaceId, methodId, buildParams, options);
        return inner.promise;
      });
      promise.catch(() => {});
      return {
        questionId: 0,
        promise,
        pipeline: (...nextPath) => createDeferredPipelinedRef(promise, nextPath),
        cancel: () => {
          canceled = true;
          inner?.cancel();
        },
      };
    },
    release: () => {},
  };
}

function isCapList(
  value: readonly (RpcClientRef | TypedClientBase)[] | RpcClientRef | TypedClientBase,
): value is readonly (RpcClientRef | TypedClientBase)[] {
  return Array.isArray(value);
}

export function joinCapabilities(
  caps: readonly (RpcClientRef | TypedClientBase)[],
  vat?: Vat,
): Promise<RpcClientRef | null>;
export function joinCapabilities(
  capA: RpcClientRef | TypedClientBase,
  capB: RpcClientRef | TypedClientBase,
  vat?: Vat,
): Promise<RpcClientRef | null>;
export async function joinCapabilities(
  first: readonly (RpcClientRef | TypedClientBase)[] | RpcClientRef | TypedClientBase,
  second?: RpcClientRef | TypedClientBase | Vat,
  third?: Vat,
): Promise<RpcClientRef | null> {
  let rawCaps: readonly (RpcClientRef | TypedClientBase)[];
  let explicitVat: Vat | undefined;
  if (isCapList(first)) {
    rawCaps = first;
    explicitVat = second instanceof Vat ? second : undefined;
  } else {
    if (second === undefined || second instanceof Vat) {
      throw new RpcExceptionError("joinCapabilities requires at least two capabilities.");
    }
    rawCaps = [first, second];
    explicitVat = third;
  }

  if (rawCaps.length < 2) {
    throw new RpcExceptionError("joinCapabilities requires at least two capabilities.");
  }

  const refs: RpcClientRef[] = [];
  for (const item of rawCaps) {
    let ref = item instanceof TypedClientBase ? item.client : item;
    const meta = getClientRefMeta(ref);
    if (meta?.kind === "thirdParty") {
      ref = await meta.waitReady();
    }
    refs.push(ref);
  }

  const firstRef = refs[0];
  if (firstRef === undefined) return null;

  const metas = refs.map((r) => getClientRefMeta(r));
  if (metas.every((m) => m?.kind === "local")) {
    const firstMeta = metas[0];
    if (firstMeta?.kind !== "local") return null;
    const baseCanonical = unwrapCapabilityIdentity(firstMeta.cap);
    for (const m of metas) {
      if (m?.kind !== "local" || !Object.is(unwrapCapabilityIdentity(m.cap), baseCanonical)) {
        return null;
      }
    }
    return firstRef;
  }

  if (metas.every((m) => m?.kind === "import")) {
    const firstMeta = metas[0];
    if (firstMeta?.kind === "import") {
      const baseConn = firstMeta.connection;
      const baseImp = baseConn._resolveImportIdForRef(firstRef);
      if (
        baseImp !== undefined
        && refs.every((r, idx) => {
          const m = metas[idx];
          return m?.kind === "import" && m.connection === baseConn && baseConn._resolveImportIdForRef(r) === baseImp;
        })
      ) {
        return baseConn._retainRef(firstRef);
      }
    }
  }

  let vat = explicitVat;
  if (vat === undefined) {
    for (const m of metas) {
      if (m !== undefined && (m.kind === "import" || m.kind === "promised")) {
        const found = connectionToVatMap.get(m.connection);
        if (found !== undefined) {
          vat = found;
          break;
        }
      }
    }
  }

  const n = refs.length;
  const joinIdBytes = randomBytes(4);
  const joinId = new DataView(joinIdBytes.buffer).getUint32(0, true);
  const keyHash = randomBytes(16);
  const secret = randomBytes(16);
  const shares: Uint8Array[] = [];
  const runningXor = new Uint8Array(16);
  for (let i = 0; i < n - 1; i++) {
    const s = randomBytes(16);
    shares.push(s);
    for (let b = 0; b < 16; b++) {
      runningXor[b] = (runningXor[b] ?? 0) ^ (s[b] ?? 0);
    }
  }
  const finalShare = new Uint8Array(16);
  for (let b = 0; b < 16; b++) {
    finalShare[b] = (secret[b] ?? 0) ^ (runningXor[b] ?? 0);
  }
  shares.push(finalShare);

  const sentJoins: {
    readonly finish: () => void;
    readonly promise: Promise<RpcAnswerResult>;
  }[] = [];

  for (let i = 0; i < n; i++) {
    const ref = refs[i];
    const meta = metas[i];
    const share = shares[i];
    if (ref === undefined || meta === undefined || share === undefined) {
      for (const j of sentJoins) j.finish();
      return null;
    }
    if (meta.kind !== "import" && meta.kind !== "promised") {
      for (const j of sentJoins) j.finish();
      return null;
    }
    const wireTarget = meta.connection._getMessageTargetForRef(ref);
    if (wireTarget === undefined) {
      for (const j of sentJoins) j.finish();
      return null;
    }
    const partNum = i;
    const handle = meta.connection._sendJoin(wireTarget, (ptr) => {
      writeJoinKeyPart(ptr, {
        joinId,
        partCount: n,
        partNum,
        keyHash,
        share,
      });
    });
    sentJoins.push(handle);
  }

  const finishAll = () => {
    for (const j of sentJoins) j.finish();
  };

  let answers: RpcAnswerResult[];
  try {
    answers = await Promise.all(sentJoins.map((j) => j.promise));
  } catch {
    finishAll();
    return null;
  }

  const decodedResults: DecodedJoinResult[] = [];
  let directCapFromResult: RpcClientRef | null = null;
  try {
    for (const ans of answers) {
      const jr = readJoinResult(ans.content);
      decodedResults.push(jr);
      if (jr.capIndex !== undefined && directCapFromResult === null) {
        directCapFromResult = ans.getCap(jr.capIndex);
      }
    }
  } catch {
    for (const ans of answers) ans.release();
    finishAll();
    return null;
  }

  for (const ans of answers) ans.release();

  const firstResult = decodedResults[0];
  if (firstResult === undefined || !firstResult.succeeded || firstResult.hostVatId.byteLength === 0) {
    directCapFromResult?.release();
    finishAll();
    return null;
  }

  const seenSeqs = new Set<number>();
  for (const jr of decodedResults) {
    if (!jr.succeeded || jr.joinId !== joinId || !bytesEqual(jr.hostVatId, firstResult.hostVatId)) {
      directCapFromResult?.release();
      finishAll();
      return null;
    }
    if (seenSeqs.has(jr.seq)) {
      // Duplicate sequence number means parts landed on different underlying objects!
      directCapFromResult?.release();
      finishAll();
      return null;
    }
    seenSeqs.add(jr.seq);
  }

  if (seenSeqs.size !== n) {
    directCapFromResult?.release();
    finishAll();
    return null;
  }

  if (vat !== undefined) {
    try {
      const directCap = await vat._acceptJoinProvision(firstResult.hostVatId, joinId, keyHash, secret);
      directCapFromResult?.release();
      finishAll();
      return directCap;
    } catch {
      directCapFromResult?.release();
      finishAll();
      return null;
    }
  }

  finishAll();
  if (directCapFromResult !== null) {
    return directCapFromResult;
  }

  const firstMeta = metas[0];
  if (firstMeta?.kind === "import") {
    return firstMeta.connection._retainRef(firstRef);
  }
  return firstRef;
}
