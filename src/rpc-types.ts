import { Message, copyPointer } from "./wire.ts";
import type { Pointer, StructCtor, StructMeta, StructView } from "./wire.ts";

export type CompiledAnnotationValue =
  | { readonly kind: "void" }
  | { readonly kind: "bool"; readonly value: boolean }
  | { readonly kind: "number"; readonly value: number }
  | { readonly kind: "bigint"; readonly value: bigint }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "data"; readonly value: Uint8Array }
  | { readonly kind: "frame"; readonly value: Uint8Array | undefined }
  | { readonly kind: "interface" };

export interface CompiledAnnotation {
  readonly id: bigint;
  readonly value: CompiledAnnotationValue;
}

export interface RpcCallOptions {
  readonly signal?: AbortSignal | undefined;
  readonly noPromisePipelining?: boolean | undefined;
  readonly onlyPromisePipeline?: boolean | undefined;
  readonly allowThirdPartyTailCall?: boolean | undefined;
}

export type RpcAddCap = (cap: RpcCapHandler | RpcClient | null) => number;
export type RpcGetCap = (index: number) => RpcClient | null;
export type RpcExportCap = (cap: RpcCapHandler | RpcClient) => number;

export interface RpcServerContext {
  readonly signal: AbortSignal;
  readonly getCap: RpcGetCap;
  readonly exportCap: RpcExportCap;
}

export interface RpcBuildResult {
  readonly build: (root: Pointer, exportCap: RpcExportCap) => void;
}

export interface RpcCapHandler {
  readonly call: (
    interfaceId: bigint,
    methodId: number,
    params: Pointer,
    context: RpcServerContext,
  ) => Promise<RpcBuildResult> | RpcBuildResult;
  readonly onRelease?: (() => void) | undefined;
}

export interface RpcAnswer {
  readonly content: Pointer;
  readonly getCap: RpcGetCap;
  readonly release: () => void;
}

export interface RpcQuestion {
  readonly questionId: number;
  readonly promise: Promise<RpcAnswer>;
  readonly pipeline: (...pointerFieldIndices: readonly number[]) => RpcClient;
  readonly cancel: () => void;
}

export interface RpcClient {
  readonly call: (
    interfaceId: bigint,
    methodId: number,
    buildParams: (root: Pointer, addCap: RpcAddCap) => void,
    options?: RpcCallOptions,
  ) => RpcQuestion;
  readonly release: () => void;
}

export interface RpcCallResponse<TResults extends StructView> {
  readonly results: TResults;
  readonly getCap: RpcGetCap;
  readonly release: () => void;
}

export interface RpcMethodDescriptor {
  readonly name: string;
  readonly interfaceId: bigint;
  readonly methodId: number;
  readonly paramsMeta: StructMeta;
  readonly resultsMeta: StructMeta;
  readonly annotations: readonly CompiledAnnotation[];
}

export class RpcMethodNotImplementedError extends Error {
  readonly interfaceId: bigint;
  readonly methodId: number;

  constructor(interfaceId: bigint, methodId: number) {
    super(`RPC method not implemented: interface 0x${interfaceId.toString(16)}, method ${methodId}.`);
    this.name = "RpcMethodNotImplementedError";
    this.interfaceId = interfaceId;
    this.methodId = methodId;
  }
}

export class RemotePromise<TResults extends StructView> extends Promise<RpcCallResponse<TResults>> {
  static override get [Symbol.species](): PromiseConstructor {
    return Promise;
  }

  protected readonly _question: RpcQuestion;

  constructor(question: RpcQuestion, resultsCtor: StructCtor<TResults>) {
    let resolveFn: ((value: RpcCallResponse<TResults>) => void) | undefined;
    let rejectFn: ((reason?: unknown) => void) | undefined;
    super((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    this._question = question;
    void question.promise.then(
      (answer) => {
        resolveFn?.({
          results: answer.content.getAs(resultsCtor),
          getCap: answer.getCap,
          release: answer.release,
        });
      },
      (err: unknown) => {
        rejectFn?.(err);
      },
    );
  }

  get questionId(): number {
    return this._question.questionId;
  }

  pipeline(...pointerFieldIndices: readonly number[]): RpcClient {
    return this._question.pipeline(...pointerFieldIndices);
  }

  cancel(): void {
    this._question.cancel();
  }
}

export class PipelineBase {
  protected readonly _question: RpcQuestion;
  protected readonly _path: readonly number[];

  constructor(question: RpcQuestion, path: readonly number[]) {
    this._question = question;
    this._path = path;
  }

  protected _pipelineCap(pointerIndex: number): RpcClient {
    return this._question.pipeline(...this._path, pointerIndex);
  }
}

export class TypedClientBase {
  protected readonly _client: RpcClient;

  constructor(client: RpcClient) {
    this._client = client;
  }

  get client(): RpcClient {
    return this._client;
  }

  release(): void {
    this._client.release();
  }

  protected _startCall<TParams extends StructView>(
    interfaceId: bigint,
    methodId: number,
    paramsCtor: StructCtor<TParams>,
    buildParams?: (params: TParams, addCap: RpcAddCap) => void,
    options?: RpcCallOptions,
  ): RpcQuestion {
    return this._client.call(
      interfaceId,
      methodId,
      (root, addCap) => {
        const params = root.initAs(paramsCtor);
        if (buildParams !== undefined) {
          buildParams(params, addCap);
        }
      },
      options,
    );
  }

  protected _call<TParams extends StructView, TResults extends StructView>(
    interfaceId: bigint,
    methodId: number,
    paramsCtor: StructCtor<TParams>,
    resultsCtor: StructCtor<TResults>,
    buildParams?: (params: TParams, addCap: RpcAddCap) => void,
    options?: RpcCallOptions,
  ): RemotePromise<TResults> {
    return new RemotePromise(
      this._startCall(interfaceId, methodId, paramsCtor, buildParams, options),
      resultsCtor,
    );
  }
}

export abstract class TypedServerBase implements RpcCapHandler {
  readonly onRelease?: (() => void) | undefined;

  constructor(onRelease?: () => void) {
    this.onRelease = onRelease;
  }

  abstract dispatch(
    interfaceId: bigint,
    methodId: number,
    params: Pointer,
    results: Pointer,
    context: RpcServerContext,
  ): Promise<void> | void;

  async call(
    interfaceId: bigint,
    methodId: number,
    params: Pointer,
    context: RpcServerContext,
  ): Promise<RpcBuildResult> {
    const outMessage = new Message();
    await this.dispatch(interfaceId, methodId, params, outMessage.rootPointer(), context);
    return {
      build: (root) => {
        copyPointer(outMessage.rootPointer(), root);
      },
    };
  }
}

let nextLocalQuestionId = 1;

function createPipelinedLocalClient(
  parentPromise: Promise<RpcAnswer>,
  path: readonly number[],
): RpcClient {
  const resolveTarget = async (): Promise<RpcClient> => {
    const answer = await parentPromise;
    let ptr = answer.content;
    for (const fieldIndex of path) {
      ptr = ptr.getStruct().getPointer(fieldIndex);
    }
    const capIndex = ptr.getCapabilityIndex();
    if (capIndex === undefined) {
      throw new Error(`Pipelined pointer path [${path.join(", ")}] did not resolve to a capability.`);
    }
    const cap = answer.getCap(capIndex);
    if (cap === null) {
      throw new Error(`Capability index ${capIndex} not found in RPC answer cap table.`);
    }
    return cap;
  };

  return {
    call(interfaceId, methodId, buildParams, options): RpcQuestion {
      const questionId = nextLocalQuestionId++;
      let cancelled = false;
      let innerQuestion: RpcQuestion | undefined;
      const promise = resolveTarget().then((target) => {
        if (cancelled) {
          throw new Error("RPC call cancelled.");
        }
        const q = target.call(interfaceId, methodId, buildParams, options);
        innerQuestion = q;
        return q.promise;
      });
      return {
        questionId,
        promise,
        pipeline: (...nextPath) => createPipelinedLocalClient(promise, nextPath),
        cancel: () => {
          cancelled = true;
          innerQuestion?.cancel();
        },
      };
    },
    release(): void {},
  };
}

export function createLocalRpcClient(handler: RpcCapHandler): RpcClient {
  return {
    call(interfaceId, methodId, buildParams, options): RpcQuestion {
      const questionId = nextLocalQuestionId++;
      const paramsMsg = new Message();
      const paramCaps: (RpcCapHandler | RpcClient | null)[] = [];
      buildParams(paramsMsg.rootPointer(), (cap) => {
        const idx = paramCaps.length;
        paramCaps.push(cap);
        return idx;
      });

      const controller = new AbortController();
      const externalSignal = options?.signal;
      if (externalSignal !== undefined) {
        if (externalSignal.aborted) {
          controller.abort();
        } else {
          externalSignal.addEventListener("abort", () => {
            controller.abort();
          }, { once: true });
        }
      }

      const resultCaps: (RpcCapHandler | RpcClient)[] = [];
      const exportCap: RpcExportCap = (cap) => {
        const idx = resultCaps.length;
        resultCaps.push(cap);
        return idx;
      };

      const context: RpcServerContext = {
        signal: controller.signal,
        getCap: (idx) => {
          const entry = paramCaps[idx];
          if (entry === undefined || entry === null) return null;
          if ("release" in entry) return entry;
          return createLocalRpcClient(entry);
        },
        exportCap,
      };

      const promise: Promise<RpcAnswer> = Promise.resolve()
        .then(() => handler.call(interfaceId, methodId, paramsMsg.rootPointer(), context))
        .then((built) => {
          const resultMsg = new Message();
          built.build(resultMsg.rootPointer(), exportCap);
          return {
            content: resultMsg.rootPointer(),
            getCap: (idx) => {
              const exported = resultCaps[idx];
              if (exported === undefined) return null;
              return "release" in exported ? exported : createLocalRpcClient(exported);
            },
            release: () => {},
          };
        });

      return {
        questionId,
        promise,
        pipeline: (...pointerFieldIndices) => createPipelinedLocalClient(promise, pointerFieldIndices),
        cancel: () => {
          controller.abort();
        },
      };
    },
    release(): void {
      handler.onRelease?.();
    },
  };
}
