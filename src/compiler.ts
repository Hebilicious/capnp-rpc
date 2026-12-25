import { FIELD_NO_DISCRIMINANT, decodeCodeGeneratorRequest } from "./schema.ts";
import type {
  Brand,
  CodeGeneratorRequest,
  ConstNode,
  EnumNode,
  FileNode,
  InterfaceNode,
  SchemaAnnotation,
  SchemaField,
  SchemaMethod,
  SchemaNode,
  SchemaType,
  SchemaValue,
  SlotField,
  StructNode,
} from "./schema.ts";
import { CapnpWireError, bytesToBase64 } from "./wire.ts";

export interface CompileOptions {
  readonly runtimeImport?: string | undefined;
  readonly rpcTypesImport?: string | undefined;
  readonly importExtension?: string | undefined;
}

export interface CompiledFile {
  readonly id: bigint;
  readonly sourceFilename: string;
  readonly outputFilename: string;
  readonly content: string;
}

const RESERVED_IDENTIFIERS = new Set<string>([
  "abstract",
  "any",
  "arguments",
  "as",
  "asserts",
  "async",
  "await",
  "bigint",
  "boolean",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "constructor",
  "continue",
  "debugger",
  "declare",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "eval",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "get",
  "global",
  "hasOwnProperty",
  "if",
  "implements",
  "import",
  "in",
  "infer",
  "instanceof",
  "interface",
  "is",
  "keyof",
  "let",
  "module",
  "namespace",
  "never",
  "new",
  "null",
  "number",
  "object",
  "of",
  "override",
  "package",
  "private",
  "protected",
  "prototype",
  "public",
  "readonly",
  "require",
  "return",
  "satisfies",
  "set",
  "static",
  "string",
  "super",
  "switch",
  "symbol",
  "this",
  "throw",
  "toString",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "unique",
  "unknown",
  "valueOf",
  "var",
  "void",
  "while",
  "with",
  "yield",
]);

const STATIC_CLASS_RESERVED = new Set<string>([
  "arguments",
  "bind",
  "caller",
  "codec",
  "fromObject",
  "init",
  "length",
  "name",
  "of",
  "prototype",
  "Which",
  "_capnp",
  "annotations",
]);

const CLIENT_METHOD_RESERVED = new Set<string>([
  "client",
  "constructor",
  "release",
  "_client",
  "_call",
  "_startCall",
]);

const PROMISE_METHOD_RESERVED = new Set<string>([
  "cancel",
  "catch",
  "constructor",
  "finally",
  "pipeline",
  "questionId",
  "then",
  "_promise",
  "_question",
]);

const PIPELINE_METHOD_RESERVED = new Set<string>([
  "constructor",
  "_path",
  "_pipelineCap",
  "_question",
]);

function sanitizeIdent(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_$]/g, "_");
  if (cleaned.length === 0) return "_";
  const prefixed = /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
  return RESERVED_IDENTIFIERS.has(prefixed) ? `${prefixed}_` : prefixed;
}

function sanitizeMemberName(raw: string, reserved: ReadonlySet<string>): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_$]/g, "_");
  const prefixed = cleaned.length === 0 || /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
  return reserved.has(prefixed) ? `${prefixed}_` : prefixed;
}

function toPascal(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9_$]/g, "_");
  if (cleaned.length === 0) return "Field";
  const first = cleaned[0];
  if (first === undefined) return "Field";
  const up = first.toUpperCase() + cleaned.slice(1);
  return /^[0-9]/.test(up) ? `_${up}` : up;
}

function toUpperSnake(name: string): string {
  const withSpaces = name
    .replace(/[^A-Za-z0-9_]/g, "_")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  const upper = withSpaces.toUpperCase();
  if (upper.length === 0) return "VALUE";
  return /^[0-9]/.test(upper) ? `_${upper}` : upper;
}

function propKey(name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : JSON.stringify(name);
}

function propAccess(target: string, name: string): string {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? `${target}.${name}` : `${target}[${JSON.stringify(name)}]`;
}

function formatHexId(id: bigint): string {
  return `0x${BigInt.asUintN(64, id).toString(16)}n`;
}

function formatNumberLiteral(v: number): string {
  if (Number.isNaN(v)) return "Number.NaN";
  if (v === Number.POSITIVE_INFINITY) return "Number.POSITIVE_INFINITY";
  if (v === Number.NEGATIVE_INFINITY) return "Number.NEGATIVE_INFINITY";
  if (Object.is(v, -0)) return "-0";
  return String(v);
}

function formatBigIntLiteral(v: bigint): string {
  return `${v.toString()}n`;
}

function deriveRpcTypesImport(runtimeImport: string, explicit?: string): string {
  if (explicit !== undefined) return explicit;
  if (runtimeImport === "capnp-typescript") return "capnp-typescript";
  if (runtimeImport.endsWith("/wire")) return `${runtimeImport.slice(0, -5)}/rpc-types`;
  if (runtimeImport.endsWith("/wire.ts")) return `${runtimeImport.slice(0, -8)}/rpc-types.ts`;
  if (runtimeImport.endsWith("/wire.js")) return `${runtimeImport.slice(0, -8)}/rpc-types.js`;
  return "capnp-typescript/rpc-types";
}

function posixNormalizeParts(p: string): string[] {
  const parts = p.replace(/\\/g, "/").split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length > 0 && out[out.length - 1] !== "..") {
        out.pop();
      } else {
        out.push("..");
      }
    } else {
      out.push(part);
    }
  }
  return out;
}

function posixRelativeFile(fromFile: string, toFile: string): string {
  const fromParts = posixNormalizeParts(fromFile);
  fromParts.pop();
  const toParts = posixNormalizeParts(toFile);
  let common = 0;
  while (common < fromParts.length && common < toParts.length && fromParts[common] === toParts[common]) {
    common += 1;
  }
  const ups = fromParts.length - common;
  const rel: string[] = [];
  for (let i = 0; i < ups; i++) rel.push("..");
  for (let i = common; i < toParts.length; i++) {
    const seg = toParts[i];
    if (seg !== undefined) rel.push(seg);
  }
  const joined = rel.join("/");
  return joined.startsWith(".") ? joined : `./${joined}`;
}

interface NodeOwnership {
  readonly fileId: bigint;
  readonly exportName: string;
}

interface FlattenedMethod {
  readonly definingIface: InterfaceNode;
  readonly methodId: number;
  readonly method: SchemaMethod;
  readonly tsName: string;
}

interface GenericParamInfo {
  readonly scopeId: bigint;
  readonly parameterIndex: number;
  readonly name: string;
  readonly safeName: string;
}

class CompilerContext {
  readonly request: CodeGeneratorRequest;
  readonly nodesById: Map<bigint, SchemaNode>;
  readonly fileNodesById: Map<bigint, FileNode>;
  readonly requestedFilesById: Map<bigint, { readonly id: bigint; readonly filename: string }>;
  readonly ownership: Map<bigint, NodeOwnership>;
  readonly fileOwnedNodes: Map<bigint, bigint[]>;
  readonly runtimeImport: string;
  readonly rpcTypesImport: string;
  readonly importExtension: string;
  private readonly usedExportNamesByFile: Map<bigint, Set<string>>;

  constructor(request: CodeGeneratorRequest, options?: CompileOptions) {
    this.request = request;
    this.runtimeImport = options?.runtimeImport ?? "capnp-typescript/wire";
    this.rpcTypesImport = deriveRpcTypesImport(this.runtimeImport, options?.rpcTypesImport);
    this.importExtension = options?.importExtension ?? ".js";
    this.nodesById = new Map();
    this.fileNodesById = new Map();
    this.requestedFilesById = new Map();
    this.ownership = new Map();
    this.fileOwnedNodes = new Map();
    this.usedExportNamesByFile = new Map();

    for (const node of request.nodes) {
      this.nodesById.set(node.id, node);
      if (node.kind === "file") {
        this.fileNodesById.set(node.id, node);
      }
    }
    for (const rf of request.requestedFiles) {
      this.requestedFilesById.set(rf.id, { id: rf.id, filename: rf.filename });
    }

    this.indexOwnership();
  }

  private allocExportName(fileId: bigint, baseName: string): string {
    let used = this.usedExportNamesByFile.get(fileId);
    if (used === undefined) {
      used = new Set();
      this.usedExportNamesByFile.set(fileId, used);
    }
    const safe = sanitizeIdent(baseName);
    if (!used.has(safe)) {
      used.add(safe);
      return safe;
    }
    let suffix = 2;
    while (used.has(`${safe}_${suffix}`)) {
      suffix += 1;
    }
    const unique = `${safe}_${suffix}`;
    used.add(unique);
    return unique;
  }

  private registerOwned(fileId: bigint, nodeId: bigint, baseName: string): string {
    const existing = this.ownership.get(nodeId);
    if (existing !== undefined) return existing.exportName;
    const exportName = this.allocExportName(fileId, baseName);
    this.ownership.set(nodeId, { fileId, exportName });
    let list = this.fileOwnedNodes.get(fileId);
    if (list === undefined) {
      list = [];
      this.fileOwnedNodes.set(fileId, list);
    }
    list.push(nodeId);
    return exportName;
  }

  private walkScopeNode(fileId: bigint, nodeId: bigint, prefix: string): void {
    const node = this.nodesById.get(nodeId);
    if (node === undefined) return;
    if (this.ownership.has(nodeId)) return;

    // Register nested nodes first (post-order) so nested types are defined before their parent.
    for (const nested of node.nestedNodes) {
      this.walkScopeNode(fileId, nested.id, `${prefix}_${nested.name}`);
    }

    if (node.kind === "struct") {
      for (const field of node.fields) {
        if (field.kind === "group") {
          this.walkScopeNode(fileId, field.typeId, `${prefix}_${field.name}`);
        }
      }
    }

    if (node.kind === "interface") {
      for (const method of node.methods) {
        const paramNode = this.nodesById.get(method.paramStructType);
        if (paramNode !== undefined && paramNode.scopeId === 0n && !this.ownership.has(paramNode.id)) {
          this.walkScopeNode(fileId, paramNode.id, `${prefix}_${method.name}_Params`);
        }
        const resultNode = this.nodesById.get(method.resultStructType);
        if (resultNode !== undefined && resultNode.scopeId === 0n && !this.ownership.has(resultNode.id)) {
          this.walkScopeNode(fileId, resultNode.id, `${prefix}_${method.name}_Results`);
        }
      }
    }

    this.registerOwned(fileId, nodeId, prefix);
  }

  private indexOwnership(): void {
    const orderedFileIds: bigint[] = [];
    const seenFiles = new Set<bigint>();
    for (const rf of this.request.requestedFiles) {
      orderedFileIds.push(rf.id);
      seenFiles.add(rf.id);
    }
    for (const fileId of this.fileNodesById.keys()) {
      if (!seenFiles.has(fileId)) {
        orderedFileIds.push(fileId);
        seenFiles.add(fileId);
      }
    }

    for (const fileId of orderedFileIds) {
      const fileNode = this.fileNodesById.get(fileId);
      if (fileNode === undefined) continue;
      for (const nested of fileNode.nestedNodes) {
        this.walkScopeNode(fileId, nested.id, nested.name);
      }
    }

    // Fallback for any orphaned nodes (e.g. hand-built CodeGeneratorRequests without nestedNodes on file).
    for (const node of this.request.nodes) {
      if (node.kind === "file" || this.ownership.has(node.id)) continue;
      if (node.scopeId !== 0n && this.fileNodesById.has(node.scopeId)) {
        const short = node.displayName.slice(node.displayNamePrefixLength);
        this.walkScopeNode(node.scopeId, node.id, short.length > 0 ? short : `Node_${node.id.toString(16)}`);
      }
    }
  }

  getFileDisplayFilename(fileId: bigint): string {
    const rf = this.requestedFilesById.get(fileId);
    if (rf !== undefined) return rf.filename;
    const fn = this.fileNodesById.get(fileId);
    if (fn !== undefined) return fn.displayName;
    return `file_${fileId.toString(16)}.capnp`;
  }

  getGenericParams(node: StructNode): GenericParamInfo[] {
    const chain: SchemaNode[] = [];
    let cur: SchemaNode | undefined = node;
    const visited = new Set<bigint>();
    while (cur !== undefined && !visited.has(cur.id)) {
      visited.add(cur.id);
      chain.push(cur);
      if (cur.scopeId === 0n) break;
      const parent = this.nodesById.get(cur.scopeId);
      if (parent === undefined || parent.kind === "file") break;
      cur = parent;
    }
    chain.reverse();
    const out: GenericParamInfo[] = [];
    const usedNames = new Set<string>();
    for (const sc of chain) {
      for (let i = 0; i < sc.parameters.length; i++) {
        const p = sc.parameters[i];
        if (p === undefined) continue;
        let safe = sanitizeIdent(p.name);
        if (usedNames.has(safe)) {
          safe = `${safe}_${out.length}`;
        }
        usedNames.add(safe);
        out.push({ scopeId: sc.id, parameterIndex: i, name: p.name, safeName: safe });
      }
    }
    return out;
  }

  flattenInterfaceMethods(iface: InterfaceNode): FlattenedMethod[] {
    const out: FlattenedMethod[] = [];
    const visitedIfaces = new Set<bigint>();
    const usedMethodNames = new Set<string>();

    const visit = (current: InterfaceNode): void => {
      if (visitedIfaces.has(current.id)) return;
      visitedIfaces.add(current.id);
      for (const sc of current.superclasses) {
        const superNode = this.nodesById.get(sc.id);
        if (superNode !== undefined && superNode.kind === "interface") {
          visit(superNode);
        }
      }
      for (let i = 0; i < current.methods.length; i++) {
        const method = current.methods[i];
        if (method === undefined) continue;
        let tsName = sanitizeMemberName(method.name, CLIENT_METHOD_RESERVED);
        if (usedMethodNames.has(tsName)) {
          tsName = `${tsName}_${current.id.toString(16).slice(-4)}_${i}`;
        }
        usedMethodNames.add(tsName);
        out.push({ definingIface: current, methodId: i, method, tsName });
      }
    };

    visit(iface);
    return out;
  }

  structHasPipelineableFields(structId: bigint, visiting = new Set<bigint>()): boolean {
    if (visiting.has(structId)) return false;
    visiting.add(structId);
    const node = this.nodesById.get(structId);
    if (node === undefined || node.kind !== "struct") return false;
    for (const field of node.fields) {
      if (field.kind === "group") {
        if (this.structHasPipelineableFields(field.typeId, visiting)) return true;
      } else if (field.type.kind === "interface") {
        return true;
      } else if (field.type.kind === "struct") {
        if (this.structHasPipelineableFields(field.type.typeId, visiting)) return true;
      }
    }
    return false;
  }
}

class FileEmitter {
  private readonly ctx: CompilerContext;
  private readonly fileId: bigint;
  private readonly sourceFilename: string;
  private readonly wireValues = new Set<string>();
  private readonly wireTypes = new Set<string>();
  private readonly rpcValues = new Set<string>();
  private readonly rpcTypes = new Set<string>();
  private readonly fileImports = new Map<bigint, string>();
  private readonly helperDefs: string[] = [];
  private readonly emittedPipelines = new Set<bigint>();
  private readonly pendingPipelineClasses: string[] = [];
  private defaultCounter = 0;

  constructor(ctx: CompilerContext, fileId: bigint, sourceFilename: string) {
    this.ctx = ctx;
    this.fileId = fileId;
    this.sourceFilename = sourceFilename;
  }

  useWireValue(...names: string[]): void {
    for (const n of names) this.wireValues.add(n);
  }

  useWireType(...names: string[]): void {
    for (const n of names) this.wireTypes.add(n);
  }

  useRpcValue(...names: string[]): void {
    for (const n of names) this.rpcValues.add(n);
  }

  useRpcType(...names: string[]): void {
    for (const n of names) this.rpcTypes.add(n);
  }

  private getImportAlias(targetFileId: bigint): string {
    const existing = this.fileImports.get(targetFileId);
    if (existing !== undefined) return existing;
    const alias = `$imp_${this.fileImports.size}`;
    this.fileImports.set(targetFileId, alias);
    return alias;
  }

  refNode(nodeId: bigint, suffix = ""): string {
    const owned = this.ctx.ownership.get(nodeId);
    if (owned === undefined) {
      throw new CapnpWireError("invalid-argument", `Referenced schema node 0x${nodeId.toString(16)} not found.`);
    }
    const name = `${owned.exportName}${suffix}`;
    if (owned.fileId === this.fileId) return name;
    const alias = this.getImportAlias(owned.fileId);
    return `${alias}.${name}`;
  }

  refEnumDecoder(enumId: bigint): string {
    const owned = this.ctx.ownership.get(enumId);
    if (owned === undefined) {
      throw new CapnpWireError("invalid-argument", `Referenced enum node 0x${enumId.toString(16)} not found.`);
    }
    const fnName = `to${owned.exportName}`;
    if (owned.fileId === this.fileId) return fnName;
    const alias = this.getImportAlias(owned.fileId);
    return `${alias}.${fnName}`;
  }

  private addDefaultBytes(bytes: Uint8Array): string {
    const name = `_DEF_BYTES_${this.defaultCounter++}`;
    if (bytes.byteLength <= 16) {
      this.helperDefs.push(`const ${name} = new Uint8Array([${Array.from(bytes).join(", ")}]);`);
    } else {
      this.useWireValue("base64ToBytes");
      this.helperDefs.push(`const ${name} = base64ToBytes(${JSON.stringify(bytesToBase64(bytes))});`);
    }
    return name;
  }

  private emitAnnotationsLiteral(annotations: readonly SchemaAnnotation[]): string {
    if (annotations.length === 0) return "[]";
    const items = annotations.map((a) => {
      const val = this.emitAnnotationValue(a.value);
      return `{ id: ${formatHexId(a.id)}, value: ${val} }`;
    });
    return `[${items.join(", ")}]`;
  }

  private emitAnnotationValue(v: SchemaValue): string {
    switch (v.kind) {
      case "void":
        return '{ kind: "void" }';
      case "bool":
        return `{ kind: "bool", value: ${v.value ? "true" : "false"} }`;
      case "int8":
      case "int16":
      case "int32":
      case "uint8":
      case "uint16":
      case "uint32":
      case "enum":
        return `{ kind: "number", value: ${v.value} }`;
      case "float32":
      case "float64":
        return `{ kind: "number", value: ${formatNumberLiteral(v.value)} }`;
      case "int64":
      case "uint64":
        return `{ kind: "bigint", value: ${formatBigIntLiteral(v.value)} }`;
      case "text":
        return `{ kind: "text", value: ${JSON.stringify(v.value)} }`;
      case "data": {
        const ref = this.addDefaultBytes(v.value);
        return `{ kind: "data", value: ${ref} }`;
      }
      case "list":
      case "struct":
      case "anyPointer": {
        if (v.frame === undefined) return '{ kind: "frame", value: undefined }';
        const ref = this.addDefaultBytes(v.frame);
        return `{ kind: "frame", value: ${ref} }`;
      }
      case "interface":
        return '{ kind: "interface" }';
    }
  }

  private resolveBrandBindings(
    structNode: StructNode,
    brand: Brand,
    enclosingGenericParams: readonly GenericParamInfo[],
  ): {
    readonly bound: boolean;
    readonly typeArgsRead: string[];
    readonly typeArgsInit: string[];
    readonly codecExprs: string[];
  } {
    const targetParams = this.ctx.getGenericParams(structNode);
    if (targetParams.length === 0) {
      return { bound: false, typeArgsRead: [], typeArgsInit: [], codecExprs: [] };
    }
    const scopeMap = new Map<bigint, readonly { readonly kind: "unbound" }[] | readonly ({ readonly kind: "unbound" } | { readonly kind: "type"; readonly type: SchemaType })[]>();
    let hasExplicitBind = false;
    for (const sc of brand.scopes) {
      if (sc.kind === "bind") {
        scopeMap.set(sc.scopeId, sc.bindings);
        if (sc.bindings.some((b) => b.kind === "type")) {
          hasExplicitBind = true;
        }
      }
    }
    if (!hasExplicitBind) {
      return { bound: false, typeArgsRead: [], typeArgsInit: [], codecExprs: [] };
    }

    const typeArgsRead: string[] = [];
    const typeArgsInit: string[] = [];
    const codecExprs: string[] = [];
    for (const tp of targetParams) {
      const bindings = scopeMap.get(tp.scopeId);
      const binding = bindings?.[tp.parameterIndex];
      if (binding === undefined || binding.kind === "unbound") {
        this.useWireType("Pointer");
        this.useWireValue("pointerPointerCodec");
        typeArgsRead.push("Pointer");
        typeArgsInit.push("Pointer");
        codecExprs.push("pointerPointerCodec");
      } else {
        const resolved = this.pointerTypeInfo(binding.type, enclosingGenericParams);
        typeArgsRead.push(resolved.readType);
        typeArgsInit.push(resolved.initType);
        codecExprs.push(resolved.codecExpr);
      }
    }
    return { bound: true, typeArgsRead, typeArgsInit, codecExprs };
  }

  private pointerTypeInfo(
    type: SchemaType,
    enclosingGenericParams: readonly GenericParamInfo[],
  ): { readonly readType: string; readonly initType: string; readonly codecExpr: string } {
    switch (type.kind) {
      case "text":
        this.useWireValue("textPointerCodec");
        return { readType: "string", initType: "string", codecExpr: "textPointerCodec" };
      case "data":
        this.useWireValue("dataPointerCodec");
        return { readType: "Uint8Array", initType: "Uint8Array", codecExpr: "dataPointerCodec" };
      case "interface":
        this.useWireValue("interfacePointerCodec");
        return { readType: "number | undefined", initType: "number", codecExpr: "interfacePointerCodec" };
      case "struct": {
        const target = this.ctx.nodesById.get(type.typeId);
        if (target !== undefined && target.kind === "struct") {
          const bound = this.resolveBrandBindings(target, type.brand, enclosingGenericParams);
          const baseRef = this.refNode(target.id);
          if (bound.bound) {
            const boundClassRef = `${baseRef}_Bound<${bound.typeArgsRead.join(", ")}, ${bound.typeArgsInit.join(", ")}>`;
            const boundInitRef = `${baseRef}_BoundInit<${bound.typeArgsRead.join(", ")}, ${bound.typeArgsInit.join(", ")}>`;
            return {
              readType: boundClassRef,
              initType: `${boundClassRef} | ${boundInitRef}`,
              codecExpr: `${baseRef}.of(${bound.codecExprs.join(", ")}).codec`,
            };
          }
          return {
            readType: baseRef,
            initType: `${baseRef} | ${baseRef}Init`,
            codecExpr: `${baseRef}.codec`,
          };
        }
        this.useWireType("Pointer");
        this.useWireValue("pointerPointerCodec");
        return { readType: "Pointer", initType: "Pointer", codecExpr: "pointerPointerCodec" };
      }
      case "list": {
        const li = this.listTypeInfo(type.elementType, enclosingGenericParams);
        this.useWireValue("listPointerCodec");
        return {
          readType: li.listType,
          initType: li.initType,
          codecExpr: `listPointerCodec(${li.listCodecExpr}, (p, v) => { ${li.writeToPointer("p", "v", 0)} }, (l) => ${li.toJsonFromList("l", 0)})`,
        };
      }
      case "anyPointer": {
        if (type.anyPointer.kind === "parameter") {
          const ap = type.anyPointer;
          const gp = enclosingGenericParams.find(
            (p) => p.scopeId === ap.scopeId && p.parameterIndex === ap.parameterIndex,
          );
          if (gp !== undefined) {
            return {
              readType: `TRead_${gp.safeName}`,
              initType: `TInit_${gp.safeName}`,
              codecExpr: `this._codec_${gp.safeName}`,
            };
          }
        }
        this.useWireType("Pointer");
        this.useWireValue("pointerPointerCodec");
        return { readType: "Pointer", initType: "Pointer", codecExpr: "pointerPointerCodec" };
      }
      default:
        this.useWireType("Pointer");
        this.useWireValue("pointerPointerCodec");
        return { readType: "Pointer", initType: "Pointer", codecExpr: "pointerPointerCodec" };
    }
  }

  private listTypeInfo(
    elem: SchemaType,
    enclosingGenericParams: readonly GenericParamInfo[],
  ): {
    readonly listType: string;
    readonly initType: string;
    readonly jsonType: string;
    readonly readFromPointer: (ptrExpr: string) => string;
    readonly initFromPointer: (ptrExpr: string, lenExpr: string) => string;
    readonly listCodecExpr: string;
    readonly writeToPointer: (ptrExpr: string, valExpr: string, depth: number) => string;
    readonly toJsonFromList: (listExpr: string, depth: number) => string;
  } {
    switch (elem.kind) {
      case "void":
        this.useWireType("VoidList");
        return {
          listType: "VoidList",
          initType: "number | readonly unknown[]",
          jsonType: "null[]",
          readFromPointer: (p) => `${p}.getVoidList()`,
          initFromPointer: (p, n) => `${p}.initVoidList(${n})`,
          listCodecExpr: "{ read: (p) => p.getVoidList(), init: (p, n) => p.initVoidList(n) }",
          writeToPointer: (p, v) => `${p}.initVoidList(typeof ${v} === "number" ? ${v} : ${v}.length);`,
          toJsonFromList: (l) => `Array.from({ length: ${l}.length }, () => null)`,
        };
      case "bool":
        this.useWireType("BitList");
        return {
          listType: "BitList",
          initType: "readonly boolean[]",
          jsonType: "boolean[]",
          readFromPointer: (p) => `${p}.getBitList()`,
          initFromPointer: (p, n) => `${p}.initBitList(${n})`,
          listCodecExpr: "{ read: (p) => p.getBitList(), init: (p, n) => p.initBitList(n) }",
          writeToPointer: (p, v, d) =>
            `const _l${d} = ${p}.initBitList(${v}.length); for (let _i${d} = 0; _i${d} < ${v}.length; _i${d}++) { const _el${d} = ${v}[_i${d}]; if (_el${d} !== undefined) _l${d}.set(_i${d}, _el${d}); }`,
          toJsonFromList: (l) => `${l}.toArray()`,
        };
      case "int8":
        return this.primitiveNumListInfo("Int8List", "getInt8List", "initInt8List");
      case "uint8":
        return this.primitiveNumListInfo("Uint8List", "getUint8List", "initUint8List");
      case "int16":
        return this.primitiveNumListInfo("Int16List", "getInt16List", "initInt16List");
      case "uint16":
        return this.primitiveNumListInfo("Uint16List", "getUint16List", "initUint16List");
      case "int32":
        return this.primitiveNumListInfo("Int32List", "getInt32List", "initInt32List");
      case "uint32":
        return this.primitiveNumListInfo("Uint32List", "getUint32List", "initUint32List");
      case "float32":
        return this.primitiveNumListInfo("Float32List", "getFloat32List", "initFloat32List");
      case "float64":
        return this.primitiveNumListInfo("Float64List", "getFloat64List", "initFloat64List");
      case "int64":
        return this.primitiveBigIntListInfo("Int64List", "getInt64List", "initInt64List");
      case "uint64":
        return this.primitiveBigIntListInfo("Uint64List", "getUint64List", "initUint64List");
      case "text":
        this.useWireType("TextList");
        return {
          listType: "TextList",
          initType: "readonly string[]",
          jsonType: "string[]",
          readFromPointer: (p) => `${p}.getTextList()`,
          initFromPointer: (p, n) => `${p}.initTextList(${n})`,
          listCodecExpr: "{ read: (p) => p.getTextList(), init: (p, n) => p.initTextList(n) }",
          writeToPointer: (p, v, d) =>
            `const _l${d} = ${p}.initTextList(${v}.length); for (let _i${d} = 0; _i${d} < ${v}.length; _i${d}++) { const _el${d} = ${v}[_i${d}]; if (_el${d} !== undefined) _l${d}.set(_i${d}, _el${d}); }`,
          toJsonFromList: (l) => `${l}.toArray()`,
        };
      case "data":
        this.useWireType("DataList");
        this.useWireValue("bytesToBase64");
        return {
          listType: "DataList",
          initType: "readonly Uint8Array[]",
          jsonType: "string[]",
          readFromPointer: (p) => `${p}.getDataList()`,
          initFromPointer: (p, n) => `${p}.initDataList(${n})`,
          listCodecExpr: "{ read: (p) => p.getDataList(), init: (p, n) => p.initDataList(n) }",
          writeToPointer: (p, v, d) =>
            `const _l${d} = ${p}.initDataList(${v}.length); for (let _i${d} = 0; _i${d} < ${v}.length; _i${d}++) { const _el${d} = ${v}[_i${d}]; if (_el${d} !== undefined) _l${d}.set(_i${d}, _el${d}); }`,
          toJsonFromList: (l, d) => `${l}.toArray().map((_b${d}) => bytesToBase64(_b${d}))`,
        };
      case "enum": {
        this.useWireType("EnumList");
        const enumType = this.refNode(elem.typeId);
        const decoder = this.refEnumDecoder(elem.typeId);
        return {
          listType: `EnumList<${enumType}>`,
          initType: `readonly ${enumType}[]`,
          jsonType: `${enumType}[]`,
          readFromPointer: (p) => `${p}.getEnumList(${decoder})`,
          initFromPointer: (p, n) => `${p}.initEnumList(${n}, ${decoder})`,
          listCodecExpr: `{ read: (p) => p.getEnumList(${decoder}), init: (p, n) => p.initEnumList(n, ${decoder}) }`,
          writeToPointer: (p, v, d) =>
            `const _l${d} = ${p}.initEnumList(${v}.length, ${decoder}); for (let _i${d} = 0; _i${d} < ${v}.length; _i${d}++) { const _el${d} = ${v}[_i${d}]; if (_el${d} !== undefined) _l${d}.set(_i${d}, _el${d}); }`,
          toJsonFromList: (l) => `${l}.toArray()`,
        };
      }
      case "struct": {
        this.useWireType("StructList");
        const target = this.ctx.nodesById.get(elem.typeId);
        const baseRef = this.refNode(elem.typeId);
        if (target !== undefined && target.kind === "struct") {
          const bound = this.resolveBrandBindings(target, elem.brand, enclosingGenericParams);
          if (bound.bound) {
            const boundClass = `${baseRef}_Bound<${bound.typeArgsRead.join(", ")}, ${bound.typeArgsInit.join(", ")}>`;
            const boundInit = `${baseRef}_BoundInit<${bound.typeArgsRead.join(", ")}, ${bound.typeArgsInit.join(", ")}>`;
            const boundJson = `${baseRef}_BoundJSON`;
            const ctorExpr = `${baseRef}.of(${bound.codecExprs.join(", ")})`;
            return {
              listType: `StructList<${boundClass}>`,
              initType: `readonly ${boundInit}[]`,
              jsonType: `${boundJson}[]`,
              readFromPointer: (p) => `${p}.getStructList(${ctorExpr})`,
              initFromPointer: (p, n) => `${p}.initStructList(${n}, ${ctorExpr})`,
              listCodecExpr: `{ read: (p) => p.getStructList(${ctorExpr}), init: (p, n) => p.initStructList(n, ${ctorExpr}) }`,
              writeToPointer: (p, v, d) =>
                `const _l${d} = ${p}.initStructList(${v}.length, ${ctorExpr}); for (let _i${d} = 0; _i${d} < ${v}.length; _i${d}++) { const _el${d} = ${v}[_i${d}]; if (_el${d} !== undefined) _l${d}.get(_i${d}).fromObject(_el${d}); }`,
              toJsonFromList: (l, d) => `${l}.toArray().map((_s${d}) => _s${d}.toJSON())`,
            };
          }
        }
        return {
          listType: `StructList<${baseRef}>`,
          initType: `readonly ${baseRef}Init[]`,
          jsonType: `${baseRef}JSON[]`,
          readFromPointer: (p) => `${p}.getStructList(${baseRef})`,
          initFromPointer: (p, n) => `${p}.initStructList(${n}, ${baseRef})`,
          listCodecExpr: `{ read: (p) => p.getStructList(${baseRef}), init: (p, n) => p.initStructList(n, ${baseRef}) }`,
          writeToPointer: (p, v, d) =>
            `const _l${d} = ${p}.initStructList(${v}.length, ${baseRef}); for (let _i${d} = 0; _i${d} < ${v}.length; _i${d}++) { const _el${d} = ${v}[_i${d}]; if (_el${d} !== undefined) _l${d}.get(_i${d}).fromObject(_el${d}); }`,
          toJsonFromList: (l, d) => `${l}.toArray().map((_s${d}) => _s${d}.toJSON())`,
        };
      }
      case "interface":
        this.useWireType("InterfaceList");
        return {
          listType: "InterfaceList",
          initType: "readonly number[]",
          jsonType: "(number | null)[]",
          readFromPointer: (p) => `${p}.getInterfaceList()`,
          initFromPointer: (p, n) => `${p}.initInterfaceList(${n})`,
          listCodecExpr: "{ read: (p) => p.getInterfaceList(), init: (p, n) => p.initInterfaceList(n) }",
          writeToPointer: (p, v, d) =>
            `const _l${d} = ${p}.initInterfaceList(${v}.length); for (let _i${d} = 0; _i${d} < ${v}.length; _i${d}++) { const _el${d} = ${v}[_i${d}]; if (_el${d} !== undefined) _l${d}.set(_i${d}, _el${d}); }`,
          toJsonFromList: (l, d) => `${l}.toArray().map((_c${d}) => _c${d} ?? null)`,
        };
      case "anyPointer":
        this.useWireType("PointerList");
        this.useWireType("Pointer");
        this.useWireValue("extractPointerFrame", "bytesToBase64");
        return {
          listType: "PointerList",
          initType: "readonly Pointer[]",
          jsonType: "(string | null)[]",
          readFromPointer: (p) => `${p}.getPointerList()`,
          initFromPointer: (p, n) => `${p}.initPointerList(${n})`,
          listCodecExpr: "{ read: (p) => p.getPointerList(), init: (p, n) => p.initPointerList(n) }",
          writeToPointer: (p, v, d) =>
            `const _l${d} = ${p}.initPointerList(${v}.length); for (let _i${d} = 0; _i${d} < ${v}.length; _i${d}++) { const _el${d} = ${v}[_i${d}]; if (_el${d} !== undefined) _l${d}.get(_i${d}).copyFrom(_el${d}); }`,
          toJsonFromList: (l, d) =>
            `${l}.toArray().map((_pt${d}) => { const _f${d} = extractPointerFrame(_pt${d}); return _f${d} === undefined ? null : bytesToBase64(_f${d}); })`,
        };
      case "list": {
        this.useWireType("ListList");
        const inner = this.listTypeInfo(elem.elementType, enclosingGenericParams);
        return {
          listType: `ListList<${inner.listType}>`,
          initType: `readonly (${inner.initType})[]`,
          jsonType: `(${inner.jsonType})[]`,
          readFromPointer: (p) => `${p}.getListList(${inner.listCodecExpr})`,
          initFromPointer: (p, n) => `${p}.initListList(${n}, ${inner.listCodecExpr})`,
          listCodecExpr: `{ read: (p) => p.getListList(${inner.listCodecExpr}), init: (p, n) => p.initListList(n, ${inner.listCodecExpr}) }`,
          writeToPointer: (p, v, d) =>
            `const _l${d} = ${p}.initPointerList(${v}.length); for (let _i${d} = 0; _i${d} < ${v}.length; _i${d}++) { const _el${d} = ${v}[_i${d}]; if (_el${d} !== undefined) { const _ip${d} = _l${d}.get(_i${d}); ${inner.writeToPointer(`_ip${d}`, `_el${d}`, d + 1)} } }`,
          toJsonFromList: (l, d) => `${l}.toArray().map((_inner${d}) => ${inner.toJsonFromList(`_inner${d}`, d + 1)})`,
        };
      }
    }
  }

  private primitiveNumListInfo(listClass: string, getMethod: string, initMethod: string): {
    readonly listType: string;
    readonly initType: string;
    readonly jsonType: string;
    readonly readFromPointer: (ptrExpr: string) => string;
    readonly initFromPointer: (ptrExpr: string, lenExpr: string) => string;
    readonly listCodecExpr: string;
    readonly writeToPointer: (ptrExpr: string, valExpr: string, depth: number) => string;
    readonly toJsonFromList: (listExpr: string, depth: number) => string;
  } {
    this.useWireType(listClass);
    return {
      listType: listClass,
      initType: "readonly number[]",
      jsonType: "number[]",
      readFromPointer: (p) => `${p}.${getMethod}()`,
      initFromPointer: (p, n) => `${p}.${initMethod}(${n})`,
      listCodecExpr: `{ read: (p) => p.${getMethod}(), init: (p, n) => p.${initMethod}(n) }`,
      writeToPointer: (p, v, d) =>
        `const _l${d} = ${p}.${initMethod}(${v}.length); for (let _i${d} = 0; _i${d} < ${v}.length; _i${d}++) { const _el${d} = ${v}[_i${d}]; if (_el${d} !== undefined) _l${d}.set(_i${d}, _el${d}); }`,
      toJsonFromList: (l) => `${l}.toArray()`,
    };
  }

  private primitiveBigIntListInfo(listClass: string, getMethod: string, initMethod: string): {
    readonly listType: string;
    readonly initType: string;
    readonly jsonType: string;
    readonly readFromPointer: (ptrExpr: string) => string;
    readonly initFromPointer: (ptrExpr: string, lenExpr: string) => string;
    readonly listCodecExpr: string;
    readonly writeToPointer: (ptrExpr: string, valExpr: string, depth: number) => string;
    readonly toJsonFromList: (listExpr: string, depth: number) => string;
  } {
    this.useWireType(listClass);
    this.useWireValue("wire");
    return {
      listType: listClass,
      initType: "readonly (bigint | number)[]",
      jsonType: "string[]",
      readFromPointer: (p) => `${p}.${getMethod}()`,
      initFromPointer: (p, n) => `${p}.${initMethod}(${n})`,
      listCodecExpr: `{ read: (p) => p.${getMethod}(), init: (p, n) => p.${initMethod}(n) }`,
      writeToPointer: (p, v, d) =>
        `const _l${d} = ${p}.${initMethod}(${v}.length); for (let _i${d} = 0; _i${d} < ${v}.length; _i${d}++) { const _el${d} = ${v}[_i${d}]; if (_el${d} !== undefined) _l${d}.set(_i${d}, wire.toBigInt(_el${d})); }`,
      toJsonFromList: (l, d) => `${l}.toArray().map((_v${d}) => _v${d}.toString())`,
    };
  }

  private emitEnum(node: EnumNode, exportName: string): string {
    const lines: string[] = [];
    const usedKeys = new Set<string>();
    const entries: { readonly key: string; readonly ordinal: number }[] = [];
    for (let i = 0; i < node.enumerants.length; i++) {
      const e = node.enumerants[i];
      if (e === undefined) continue;
      let key = toUpperSnake(e.name);
      if (usedKeys.has(key)) key = `${key}_${i}`;
      usedKeys.add(key);
      entries.push({ key, ordinal: i });
    }

    lines.push(`export const ${exportName} = {`);
    for (const entry of entries) {
      lines.push(`  ${entry.key}: ${entry.ordinal},`);
    }
    lines.push("} as const;");

    if (entries.length === 0) {
      lines.push(`export type ${exportName} = number;`);
      lines.push(`export function to${exportName}(value: number): ${exportName} {`);
      lines.push("  return value;");
      lines.push("}");
    } else {
      lines.push(`export type ${exportName} = (typeof ${exportName})[keyof typeof ${exportName}];`);
      this.useWireValue("CapnpWireError");
      lines.push(`export function to${exportName}(value: number): ${exportName} {`);
      lines.push("  switch (value) {");
      for (const entry of entries) {
        lines.push(`    case ${entry.ordinal}:`);
        lines.push(`      return ${exportName}.${entry.key};`);
      }
      lines.push("    default:");
      lines.push(
        `      throw new CapnpWireError("invalid-argument", \`Unknown ${exportName} enumerant: \${value}.\`);`,
      );
      lines.push("  }");
      lines.push("}");
    }

    if (node.annotations.length > 0) {
      this.useRpcType("CompiledAnnotation");
      lines.push(
        `export const ${exportName}_annotations: readonly CompiledAnnotation[] = ${this.emitAnnotationsLiteral(node.annotations)};`,
      );
    }

    return lines.join("\n");
  }

  private getSlotDefaultNumber(field: SlotField): number {
    switch (field.defaultValue.kind) {
      case "int8":
      case "int16":
      case "int32":
      case "uint8":
      case "uint16":
      case "uint32":
      case "float32":
      case "float64":
      case "enum":
        return field.defaultValue.value;
      default:
        return 0;
    }
  }

  private getSlotDefaultBigInt(field: SlotField): bigint {
    if (field.defaultValue.kind === "int64" || field.defaultValue.kind === "uint64") {
      return field.defaultValue.value;
    }
    return 0n;
  }

  private getSlotDefaultBool(field: SlotField): boolean {
    return field.defaultValue.kind === "bool" ? field.defaultValue.value : false;
  }

  private getSlotDefaultText(field: SlotField): string {
    return field.defaultValue.kind === "text" ? field.defaultValue.value : "";
  }

  private getSlotDefaultData(field: SlotField): Uint8Array | undefined {
    return field.defaultValue.kind === "data" && field.defaultValue.value.byteLength > 0
      ? field.defaultValue.value
      : undefined;
  }

  private getSlotDefaultFrame(field: SlotField): Uint8Array | undefined {
    if (
      field.defaultValue.kind === "struct"
      || field.defaultValue.kind === "list"
      || field.defaultValue.kind === "anyPointer"
    ) {
      return field.defaultValue.frame;
    }
    return undefined;
  }

  private emitStruct(node: StructNode, exportName: string): string {
    this.useWireValue("ObjectSize", "StructView");
    this.useWireType("StructMeta");
    const usesWire =
      node.discriminantCount > 0
      || node.fields.some((f) => f.kind === "group" || f.type.kind !== "void");
    if (usesWire) {
      this.useWireValue("wire");
    }

    const lines: string[] = [];
    const genericParams = this.ctx.getGenericParams(node);
    const isDirectGeneric = node.parameters.length > 0 && !node.isGroup;
    const activeGenericParams = isDirectGeneric ? genericParams : [];

    const hasUnion = node.discriminantCount > 0;
    const discByteOffset = node.discriminantOffset * 2;
    const nonUnionFields = node.fields.filter((f) => f.discriminantValue === FIELD_NO_DISCRIMINANT);
    const unionFields = node.fields
      .filter((f) => f.discriminantValue !== FIELD_NO_DISCRIMINANT)
      .sort((a, b) => a.discriminantValue - b.discriminantValue);

    const whichName = `${exportName}_Which`;
    const whichKeys = new Map<number, string>();
    if (hasUnion) {
      const usedKeys = new Set<string>();
      lines.push(`export const ${whichName} = {`);
      for (const uf of unionFields) {
        let key = toUpperSnake(uf.name);
        if (usedKeys.has(key)) key = `${key}_${uf.discriminantValue}`;
        usedKeys.add(key);
        whichKeys.set(uf.discriminantValue, key);
        lines.push(`  ${key}: ${uf.discriminantValue},`);
      }
      lines.push("} as const;");
      lines.push(`export type ${whichName} = (typeof ${whichName})[keyof typeof ${whichName}];`);
      lines.push("");
    }

    const initProps: string[] = [];
    const jsonProps: string[] = [];
    const methods: string[] = [];
    const fromObjLines: string[] = [];
    const toJsonNonUnionLines: string[] = [];
    const toJsonUnionCases: string[] = [];

    const emitSetDisc = (field: SchemaField): string =>
      field.discriminantValue !== FIELD_NO_DISCRIMINANT
        ? `    wire.setUint16(this, ${discByteOffset}, ${field.discriminantValue});\n`
        : "";

    if (hasUnion) {
      this.useWireValue("CapnpWireError");
      methods.push(`  whichRaw(): number {`);
      methods.push(`    return wire.getUint16(this, ${discByteOffset});`);
      methods.push("  }");
      methods.push("");
      methods.push(`  which(): ${whichName} {`);
      methods.push("    switch (this.whichRaw()) {");
      for (const uf of unionFields) {
        const key = whichKeys.get(uf.discriminantValue) ?? `V_${uf.discriminantValue}`;
        methods.push(`      case ${uf.discriminantValue}:`);
        methods.push(`        return ${whichName}.${key};`);
      }
      methods.push("      default:");
      methods.push(
        `        throw new CapnpWireError("invalid-pointer", \`Unknown ${exportName} union discriminant: \${this.whichRaw()}.\`);`,
      );
      methods.push("    }");
      methods.push("  }");
      methods.push("");
    }

    for (const field of node.fields) {
      const pascal = toPascal(field.name);
      const isUnionField = field.discriminantValue !== FIELD_NO_DISCRIMINANT;
      const setDisc = emitSetDisc(field);
      const key = propKey(field.name);
      const accessObj = propAccess("value", field.name);

      if (isUnionField) {
        methods.push(`  is${pascal}(): boolean {`);
        methods.push(`    return wire.getUint16(this, ${discByteOffset}) === ${field.discriminantValue};`);
        methods.push("  }");
        methods.push("");
      }

      if (field.kind === "group") {
        const groupRef = this.refNode(field.typeId);
        methods.push(`  get${pascal}(): ${groupRef} {`);
        methods.push(`    return wire.getGroup(this, ${groupRef});`);
        methods.push("  }");
        methods.push("");
        methods.push(`  init${pascal}(): ${groupRef} {`);
        if (setDisc.length > 0) methods.push(setDisc.trimEnd());
        methods.push(`    return wire.getGroup(this, ${groupRef});`);
        methods.push("  }");
        methods.push("");

        initProps.push(`  readonly ${key}?: ${groupRef}Init | undefined;`);
        if (!isUnionField) {
          jsonProps.push(`  readonly ${key}: ${groupRef}JSON;`);
          toJsonNonUnionLines.push(`      ${key}: this.get${pascal}().toJSON(),`);
        } else {
          jsonProps.push(`  readonly ${key}?: ${groupRef}JSON | undefined;`);
          toJsonUnionCases.push(
            `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: this.get${pascal}().toJSON() };`,
          );
        }
        fromObjLines.push(`    if (${accessObj} !== undefined) this.init${pascal}().fromObject(${accessObj});`);
        continue;
      }

      const t = field.type;
      switch (t.kind) {
        case "void": {
          methods.push(`  get${pascal}(): void {`);
          methods.push("    return undefined;");
          methods.push("  }");
          methods.push("");
          methods.push(`  set${pascal}(): void {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push("  }");
          methods.push("");

          initProps.push(`  readonly ${key}?: true | null | undefined;`);
          if (!isUnionField) {
            jsonProps.push(`  readonly ${key}: null;`);
            toJsonNonUnionLines.push(`      ${key}: null,`);
          } else {
            jsonProps.push(`  readonly ${key}?: null | undefined;`);
            toJsonUnionCases.push(
              `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: null };`,
            );
          }
          fromObjLines.push(`    if (${accessObj} !== undefined) this.set${pascal}();`);
          break;
        }
        case "bool": {
          const def = this.getSlotDefaultBool(field);
          const defArg = def ? ", true" : "";
          methods.push(`  get${pascal}(): boolean {`);
          methods.push(`    return wire.getBool(this, ${field.offset}${defArg});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  set${pascal}(value: boolean): void {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    wire.setBool(this, ${field.offset}, value${defArg});`);
          methods.push("  }");
          methods.push("");

          initProps.push(`  readonly ${key}?: boolean | undefined;`);
          if (!isUnionField) {
            jsonProps.push(`  readonly ${key}: boolean;`);
            toJsonNonUnionLines.push(`      ${key}: this.get${pascal}(),`);
          } else {
            jsonProps.push(`  readonly ${key}?: boolean | undefined;`);
            toJsonUnionCases.push(
              `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: this.get${pascal}() };`,
            );
          }
          fromObjLines.push(`    if (${accessObj} !== undefined) this.set${pascal}(${accessObj});`);
          break;
        }
        case "int8":
        case "uint8":
        case "int16":
        case "uint16":
        case "int32":
        case "uint32":
        case "float32":
        case "float64": {
          const mul =
            t.kind === "int8" || t.kind === "uint8"
              ? 1
              : t.kind === "int16" || t.kind === "uint16"
                ? 2
                : t.kind === "int32" || t.kind === "uint32" || t.kind === "float32"
                  ? 4
                  : 8;
          const byteOffset = field.offset * mul;
          const wireName =
            t.kind === "int8"
              ? "Int8"
              : t.kind === "uint8"
                ? "Uint8"
                : t.kind === "int16"
                  ? "Int16"
                  : t.kind === "uint16"
                    ? "Uint16"
                    : t.kind === "int32"
                      ? "Int32"
                      : t.kind === "uint32"
                        ? "Uint32"
                        : t.kind === "float32"
                          ? "Float32"
                          : "Float64";
          const defVal = this.getSlotDefaultNumber(field);
          const defArg = defVal !== 0 || Object.is(defVal, -0) ? `, ${formatNumberLiteral(defVal)}` : "";
          methods.push(`  get${pascal}(): number {`);
          methods.push(`    return wire.get${wireName}(this, ${byteOffset}${defArg});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  set${pascal}(value: number): void {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    wire.set${wireName}(this, ${byteOffset}, value${defArg});`);
          methods.push("  }");
          methods.push("");

          initProps.push(`  readonly ${key}?: number | undefined;`);
          if (!isUnionField) {
            jsonProps.push(`  readonly ${key}: number;`);
            toJsonNonUnionLines.push(`      ${key}: this.get${pascal}(),`);
          } else {
            jsonProps.push(`  readonly ${key}?: number | undefined;`);
            toJsonUnionCases.push(
              `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: this.get${pascal}() };`,
            );
          }
          fromObjLines.push(`    if (${accessObj} !== undefined) this.set${pascal}(${accessObj});`);
          break;
        }
        case "int64":
        case "uint64": {
          const byteOffset = field.offset * 8;
          const wireName = t.kind === "int64" ? "Int64" : "Uint64";
          const defVal = this.getSlotDefaultBigInt(field);
          const defArg = defVal !== 0n ? `, ${formatBigIntLiteral(defVal)}` : "";
          methods.push(`  get${pascal}(): bigint {`);
          methods.push(`    return wire.get${wireName}(this, ${byteOffset}${defArg});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  set${pascal}(value: bigint | number): void {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    wire.set${wireName}(this, ${byteOffset}, wire.toBigInt(value)${defArg});`);
          methods.push("  }");
          methods.push("");

          initProps.push(`  readonly ${key}?: bigint | number | undefined;`);
          if (!isUnionField) {
            jsonProps.push(`  readonly ${key}: string;`);
            toJsonNonUnionLines.push(`      ${key}: this.get${pascal}().toString(),`);
          } else {
            jsonProps.push(`  readonly ${key}?: string | undefined;`);
            toJsonUnionCases.push(
              `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: this.get${pascal}().toString() };`,
            );
          }
          fromObjLines.push(`    if (${accessObj} !== undefined) this.set${pascal}(${accessObj});`);
          break;
        }
        case "enum": {
          const byteOffset = field.offset * 2;
          const enumType = this.refNode(t.typeId);
          const decoder = this.refEnumDecoder(t.typeId);
          const defVal = this.getSlotDefaultNumber(field);
          const defArg = defVal !== 0 ? `, ${defVal}` : "";
          methods.push(`  get${pascal}(): ${enumType} {`);
          methods.push(`    return ${decoder}(wire.getEnum(this, ${byteOffset}${defArg}));`);
          methods.push("  }");
          methods.push("");
          methods.push(`  set${pascal}(value: ${enumType}): void {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    wire.setEnum(this, ${byteOffset}, value${defArg});`);
          methods.push("  }");
          methods.push("");

          initProps.push(`  readonly ${key}?: ${enumType} | undefined;`);
          if (!isUnionField) {
            jsonProps.push(`  readonly ${key}: ${enumType};`);
            toJsonNonUnionLines.push(`      ${key}: this.get${pascal}(),`);
          } else {
            jsonProps.push(`  readonly ${key}?: ${enumType} | undefined;`);
            toJsonUnionCases.push(
              `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: this.get${pascal}() };`,
            );
          }
          fromObjLines.push(`    if (${accessObj} !== undefined) this.set${pascal}(${accessObj});`);
          break;
        }
        case "text": {
          const def = this.getSlotDefaultText(field);
          const defArg = def.length > 0 ? `, ${JSON.stringify(def)}` : "";
          methods.push(`  has${pascal}(): boolean {`);
          methods.push(`    return wire.hasPointer(this, ${field.offset});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  get${pascal}(): string {`);
          methods.push(`    return wire.getText(this, ${field.offset}${defArg});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  set${pascal}(value: string): void {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    wire.setText(this, ${field.offset}, value);`);
          methods.push("  }");
          methods.push("");
          methods.push(`  init${pascal}(value = ""): string {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    wire.setText(this, ${field.offset}, value);`);
          methods.push("    return value;");
          methods.push("  }");
          methods.push("");

          initProps.push(`  readonly ${key}?: string | undefined;`);
          if (!isUnionField) {
            jsonProps.push(`  readonly ${key}: string;`);
            toJsonNonUnionLines.push(`      ${key}: this.get${pascal}(),`);
          } else {
            jsonProps.push(`  readonly ${key}?: string | undefined;`);
            toJsonUnionCases.push(
              `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: this.get${pascal}() };`,
            );
          }
          fromObjLines.push(`    if (${accessObj} !== undefined) this.set${pascal}(${accessObj});`);
          break;
        }
        case "data": {
          const defData = this.getSlotDefaultData(field);
          const defArg = defData !== undefined ? `, ${this.addDefaultBytes(defData)}` : "";
          this.useWireValue("bytesToBase64");
          methods.push(`  has${pascal}(): boolean {`);
          methods.push(`    return wire.hasPointer(this, ${field.offset});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  get${pascal}(): Uint8Array {`);
          methods.push(`    return wire.getData(this, ${field.offset}${defArg});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  set${pascal}(value: Uint8Array): void {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    wire.setData(this, ${field.offset}, value);`);
          methods.push("  }");
          methods.push("");
          methods.push(`  init${pascal}(byteLength: number): Uint8Array {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    return wire.initData(this, ${field.offset}, byteLength);`);
          methods.push("  }");
          methods.push("");

          initProps.push(`  readonly ${key}?: Uint8Array | undefined;`);
          if (!isUnionField) {
            jsonProps.push(`  readonly ${key}: string;`);
            toJsonNonUnionLines.push(`      ${key}: bytesToBase64(this.get${pascal}()),`);
          } else {
            jsonProps.push(`  readonly ${key}?: string | undefined;`);
            toJsonUnionCases.push(
              `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: bytesToBase64(this.get${pascal}()) };`,
            );
          }
          fromObjLines.push(`    if (${accessObj} !== undefined) this.set${pascal}(${accessObj});`);
          break;
        }
        case "struct": {
          this.useWireType("Orphan");
          const target = this.ctx.nodesById.get(t.typeId);
          const baseRef = this.refNode(t.typeId);
          const bound =
            target !== undefined && target.kind === "struct"
              ? this.resolveBrandBindings(target, t.brand, activeGenericParams)
              : { bound: false, typeArgsRead: [], typeArgsInit: [], codecExprs: [] };

          const structType = bound.bound
            ? `${baseRef}_Bound<${bound.typeArgsRead.join(", ")}, ${bound.typeArgsInit.join(", ")}>`
            : baseRef;
          const structInitType = bound.bound
            ? `${baseRef}_BoundInit<${bound.typeArgsRead.join(", ")}, ${bound.typeArgsInit.join(", ")}>`
            : `${baseRef}Init`;
          const structJsonType = bound.bound ? `${baseRef}_BoundJSON` : `${baseRef}JSON`;
          const ctorExpr = bound.bound ? `${baseRef}.of(${bound.codecExprs.join(", ")})` : baseRef;

          const defFrame = this.getSlotDefaultFrame(field);
          const defFrameArg = defFrame !== undefined ? `, ${this.addDefaultBytes(defFrame)}` : "";

          methods.push(`  has${pascal}(): boolean {`);
          methods.push(`    return wire.hasPointer(this, ${field.offset});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  get${pascal}(): ${structType} {`);
          methods.push(`    return wire.getStructAs(this, ${field.offset}, ${ctorExpr}${defFrameArg});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  init${pascal}(): ${structType} {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    return wire.initStructAs(this, ${field.offset}, ${ctorExpr});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  set${pascal}(value: ${structType}): void {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    wire.setStruct(this, ${field.offset}, value);`);
          methods.push("  }");
          methods.push("");
          methods.push(`  adopt${pascal}(orphan: Orphan<${structType}>): void {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    wire.adoptStruct(this, ${field.offset}, orphan);`);
          methods.push("  }");
          methods.push("");
          methods.push(`  disown${pascal}(): Orphan<${structType}> {`);
          methods.push(`    return wire.disownStructAs(this, ${field.offset}, ${ctorExpr});`);
          methods.push("  }");
          methods.push("");

          initProps.push(`  readonly ${key}?: ${structType} | ${structInitType} | undefined;`);
          const jsonExpr =
            defFrame !== undefined
              ? `this.get${pascal}().toJSON()`
              : `this.has${pascal}() ? this.get${pascal}().toJSON() : null`;
          if (!isUnionField) {
            jsonProps.push(`  readonly ${key}: ${structJsonType}${defFrame !== undefined ? "" : " | null"};`);
            toJsonNonUnionLines.push(`      ${key}: ${jsonExpr},`);
          } else {
            jsonProps.push(`  readonly ${key}?: ${structJsonType} | null | undefined;`);
            toJsonUnionCases.push(
              `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: ${jsonExpr} };`,
            );
          }
          fromObjLines.push(
            `    if (${accessObj} !== undefined) { if (${accessObj} instanceof StructView) { this.set${pascal}(${accessObj}); } else { this.init${pascal}().fromObject(${accessObj}); } }`,
          );
          break;
        }
        case "list": {
          const li = this.listTypeInfo(t.elementType, activeGenericParams);
          const defFrame = this.getSlotDefaultFrame(field);
          const ptrExpr =
            defFrame !== undefined
              ? `wire.getDefaultPointer(this, ${field.offset}, ${this.addDefaultBytes(defFrame)})`
              : `wire.getPointer(this, ${field.offset})`;
          methods.push(`  has${pascal}(): boolean {`);
          methods.push(`    return wire.hasPointer(this, ${field.offset});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  get${pascal}(): ${li.listType} {`);
          methods.push(`    return ${li.readFromPointer(ptrExpr)};`);
          methods.push("  }");
          methods.push("");
          methods.push(`  init${pascal}(length: number): ${li.listType} {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    return ${li.initFromPointer(`wire.getPointer(this, ${field.offset})`, "length")};`);
          methods.push("  }");
          methods.push("");

          initProps.push(`  readonly ${key}?: ${li.initType} | undefined;`);
          if (!isUnionField) {
            jsonProps.push(`  readonly ${key}: ${li.jsonType};`);
            toJsonNonUnionLines.push(`      ${key}: ${li.toJsonFromList(`this.get${pascal}()`, 0)},`);
          } else {
            jsonProps.push(`  readonly ${key}?: ${li.jsonType} | undefined;`);
            toJsonUnionCases.push(
              `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: ${li.toJsonFromList(`this.get${pascal}()`, 0)} };`,
            );
          }
          fromObjLines.push(
            `    if (${accessObj} !== undefined) { ${setDisc.trim()} const _p = wire.getPointer(this, ${field.offset}); const _v = ${accessObj}; ${li.writeToPointer("_p", "_v", 0)} }`,
          );
          break;
        }
        case "interface": {
          const ifaceClientRef = this.refNode(t.typeId, "_Client");
          this.useRpcType("RpcGetCap");
          methods.push(`  has${pascal}(): boolean {`);
          methods.push(`    return wire.hasPointer(this, ${field.offset});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  get${pascal}CapIndex(): number | undefined {`);
          methods.push(`    return wire.getCapabilityIndex(this, ${field.offset});`);
          methods.push("  }");
          methods.push("");
          methods.push(`  set${pascal}CapIndex(capIndex: number): void {`);
          if (setDisc.length > 0) methods.push(setDisc.trimEnd());
          methods.push(`    wire.setCapabilityIndex(this, ${field.offset}, capIndex);`);
          methods.push("  }");
          methods.push("");
          methods.push(`  get${pascal}Client(getCap: RpcGetCap): ${ifaceClientRef} | null {`);
          methods.push(`    const idx = this.get${pascal}CapIndex();`);
          methods.push("    if (idx === undefined) return null;");
          methods.push("    const cap = getCap(idx);");
          methods.push(`    return cap !== null ? new ${ifaceClientRef}(cap) : null;`);
          methods.push("  }");
          methods.push("");

          initProps.push(`  readonly ${key}?: number | undefined;`);
          if (!isUnionField) {
            jsonProps.push(`  readonly ${key}: number | null;`);
            toJsonNonUnionLines.push(`      ${key}: this.get${pascal}CapIndex() ?? null,`);
          } else {
            jsonProps.push(`  readonly ${key}?: number | null | undefined;`);
            toJsonUnionCases.push(
              `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: this.get${pascal}CapIndex() ?? null };`,
            );
          }
          fromObjLines.push(`    if (${accessObj} !== undefined) this.set${pascal}CapIndex(${accessObj});`);
          break;
        }
        case "anyPointer": {
          const ap = t.anyPointer;
          const matchingGeneric =
            ap.kind === "parameter"
              ? activeGenericParams.find((gp) => gp.scopeId === ap.scopeId && gp.parameterIndex === ap.parameterIndex)
              : undefined;

          if (matchingGeneric !== undefined) {
            const readT = `TRead_${matchingGeneric.safeName}`;
            const initT = `TInit_${matchingGeneric.safeName}`;
            const codecField = `this._codec_${matchingGeneric.safeName}`;
            methods.push(`  has${pascal}(): boolean {`);
            methods.push(`    return wire.hasPointer(this, ${field.offset});`);
            methods.push("  }");
            methods.push("");
            methods.push(`  get${pascal}(): ${readT} {`);
            methods.push(`    return ${codecField}.read(wire.getPointer(this, ${field.offset}));`);
            methods.push("  }");
            methods.push("");
            methods.push(`  set${pascal}(value: ${initT}): void {`);
            if (setDisc.length > 0) methods.push(setDisc.trimEnd());
            methods.push(`    ${codecField}.write(wire.getPointer(this, ${field.offset}), value);`);
            methods.push("  }");
            methods.push("");

            initProps.push(`  readonly ${key}?: ${initT} | undefined;`);
            if (!isUnionField) {
              jsonProps.push(`  readonly ${key}: unknown;`);
              toJsonNonUnionLines.push(
                `      ${key}: this.has${pascal}() ? ${codecField}.toJSON(wire.getPointer(this, ${field.offset})) : null,`,
              );
            } else {
              jsonProps.push(`  readonly ${key}?: unknown;`);
              toJsonUnionCases.push(
                `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: this.has${pascal}() ? ${codecField}.toJSON(wire.getPointer(this, ${field.offset})) : null };`,
              );
            }
            fromObjLines.push(`    if (${accessObj} !== undefined) this.set${pascal}(${accessObj});`);
          } else {
            this.useWireType("Pointer");
            this.useWireValue("extractPointerFrame", "bytesToBase64");
            const defFrame = this.getSlotDefaultFrame(field);
            const ptrExpr =
              defFrame !== undefined
                ? `wire.getDefaultPointer(this, ${field.offset}, ${this.addDefaultBytes(defFrame)})`
                : `wire.getPointer(this, ${field.offset})`;
            methods.push(`  has${pascal}(): boolean {`);
            methods.push(`    return wire.hasPointer(this, ${field.offset});`);
            methods.push("  }");
            methods.push("");
            methods.push(`  get${pascal}(): Pointer {`);
            methods.push(`    return ${ptrExpr};`);
            methods.push("  }");
            methods.push("");
            methods.push(`  set${pascal}(value: Pointer): void {`);
            if (setDisc.length > 0) methods.push(setDisc.trimEnd());
            methods.push(`    wire.getPointer(this, ${field.offset}).copyFrom(value);`);
            methods.push("  }");
            methods.push("");

            initProps.push(`  readonly ${key}?: Pointer | undefined;`);
            const jsonExpr = `(() => { const _f = extractPointerFrame(this.get${pascal}()); return _f === undefined ? null : bytesToBase64(_f); })()`;
            if (!isUnionField) {
              jsonProps.push(`  readonly ${key}: string | null;`);
              toJsonNonUnionLines.push(`      ${key}: ${jsonExpr},`);
            } else {
              jsonProps.push(`  readonly ${key}?: string | null | undefined;`);
              toJsonUnionCases.push(
                `      case ${field.discriminantValue}: return { ..._base, which: ${JSON.stringify(field.name)}, ${key}: ${jsonExpr} };`,
              );
            }
            fromObjLines.push(`    if (${accessObj} !== undefined) this.set${pascal}(${accessObj});`);
          }
          break;
        }
      }
    }

    const initTypeName = isDirectGeneric ? `${exportName}_BoundInit` : `${exportName}Init`;
    const jsonTypeName = isDirectGeneric ? `${exportName}_BoundJSON` : `${exportName}JSON`;
    const boundTypeParamsDecl = isDirectGeneric
      ? `<${[
          ...activeGenericParams.map((gp) => `TRead_${gp.safeName}`),
          ...activeGenericParams.map((gp) => `TInit_${gp.safeName} = TRead_${gp.safeName}`),
        ].join(", ")}>`
      : "";
    const boundTypeArgsList = isDirectGeneric
      ? `${[
          ...activeGenericParams.map((gp) => `TRead_${gp.safeName}`),
          ...activeGenericParams.map((gp) => `TInit_${gp.safeName}`),
        ].join(", ")}`
      : "";

    if (initProps.length === 0) {
      lines.push(`export type ${initTypeName}${boundTypeParamsDecl} = Record<string, never>;`);
    } else {
      lines.push(`export interface ${initTypeName}${boundTypeParamsDecl} {`);
      for (const p of initProps) lines.push(p);
      lines.push("}");
    }
    lines.push("");

    if (hasUnion) {
      const whichUnionLiteral = unionFields.map((uf) => JSON.stringify(uf.name)).join(" | ");
      lines.push(`export interface ${jsonTypeName} {`);
      lines.push(`  readonly which: ${whichUnionLiteral.length > 0 ? `${whichUnionLiteral} | "unknown"` : "string"};`);
      for (const p of jsonProps) lines.push(p);
      lines.push("}");
    } else if (jsonProps.length === 0) {
      lines.push(`export type ${jsonTypeName} = Record<string, never>;`);
    } else {
      lines.push(`export interface ${jsonTypeName} {`);
      for (const p of jsonProps) lines.push(p);
      lines.push("}");
    }
    lines.push("");

    if (isDirectGeneric) {
      this.useWireType("Pointer");
      const pointerTypeArgs = [...activeGenericParams.map(() => "Pointer"), ...activeGenericParams.map(() => "Pointer")].join(", ");
      lines.push(`export type ${exportName}Init = ${initTypeName}<${pointerTypeArgs}>;`);
      lines.push(`export type ${exportName}JSON = ${jsonTypeName};`);
      lines.push("");
    }

    const staticAttachments: string[] = [];
    if (hasUnion) {
      staticAttachments.push(`  static readonly Which = ${whichName};`);
    }
    if (node.annotations.length > 0) {
      this.useRpcType("CompiledAnnotation");
      staticAttachments.push(
        `  static readonly annotations: readonly CompiledAnnotation[] = ${this.emitAnnotationsLiteral(node.annotations)};`,
      );
    }
    for (const nested of node.nestedNodes) {
      const nestedNode = this.ctx.nodesById.get(nested.id);
      if (nestedNode === undefined || (nestedNode.kind !== "enum" && nestedNode.kind !== "struct")) continue;
      if (!STATIC_CLASS_RESERVED.has(nested.name) && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(nested.name)) {
        const ref = this.refNode(nested.id);
        staticAttachments.push(`  static readonly ${nested.name} = ${ref};`);
      }
    }

    const fromObjectMethod: string[] = [];
    const initTypeRef = isDirectGeneric ? `${initTypeName}<${boundTypeArgsList}>` : initTypeName;
    if (fromObjLines.length === 0) {
      fromObjectMethod.push(`  fromObject(_value?: ${initTypeRef}): this {`);
      fromObjectMethod.push("    return this;");
      fromObjectMethod.push("  }");
    } else {
      fromObjectMethod.push(`  fromObject(value: ${initTypeRef}): this {`);
      for (const l of fromObjLines) fromObjectMethod.push(l);
      fromObjectMethod.push("    return this;");
      fromObjectMethod.push("  }");
    }

    const toJsonMethod: string[] = [];
    toJsonMethod.push(`  toJSON(): ${jsonTypeName} {`);
    if (hasUnion) {
      if (nonUnionFields.length > 0) {
        toJsonMethod.push("    const _base = {");
        for (const l of toJsonNonUnionLines) toJsonMethod.push(l);
        toJsonMethod.push("    };");
      } else {
        toJsonMethod.push("    const _base = {};");
      }
      toJsonMethod.push("    switch (this.whichRaw()) {");
      for (const c of toJsonUnionCases) toJsonMethod.push(c);
      toJsonMethod.push('      default: return { ..._base, which: "unknown" };');
      toJsonMethod.push("    }");
    } else if (toJsonNonUnionLines.length === 0) {
      toJsonMethod.push("    return {};");
    } else {
      toJsonMethod.push("    return {");
      for (const l of toJsonNonUnionLines) toJsonMethod.push(l);
      toJsonMethod.push("    };");
    }
    toJsonMethod.push("  }");

    const capnpMetaLines = [
      `  static override readonly _capnp: StructMeta = {`,
      `    displayName: ${JSON.stringify(node.displayName)},`,
      `    id: ${formatHexId(node.id)},`,
      `    size: new ObjectSize(${node.dataWordCount * 8}, ${node.pointerCount}),`,
      `  };`,
    ];

    if (isDirectGeneric) {
      this.useWireType("PointerCodec", "StructCtor");
      this.useWireValue("pointerPointerCodec", "structPointerCodec");

      lines.push(`export abstract class ${exportName}_Bound${boundTypeParamsDecl} extends StructView {`);
      for (const l of capnpMetaLines) lines.push(l);
      for (const gp of activeGenericParams) {
        lines.push(`  protected abstract readonly _codec_${gp.safeName}: PointerCodec<TRead_${gp.safeName}, TInit_${gp.safeName}>;`);
      }
      lines.push("");
      for (const m of methods) lines.push(m);
      for (const l of fromObjectMethod) lines.push(l);
      lines.push("");
      for (const l of toJsonMethod) lines.push(l);
      lines.push("}");
      lines.push("");

      const defaultTypeArgs = [...activeGenericParams.map(() => "Pointer"), ...activeGenericParams.map(() => "Pointer")].join(", ");
      lines.push(`export class ${exportName} extends ${exportName}_Bound<${defaultTypeArgs}> {`);
      for (const gp of activeGenericParams) {
        lines.push(`  protected override readonly _codec_${gp.safeName}: PointerCodec<Pointer, Pointer> = pointerPointerCodec;`);
      }
      for (const att of staticAttachments) lines.push(att);
      lines.push(
        `  static readonly codec: PointerCodec<${exportName}, ${exportName} | ${exportName}Init> = structPointerCodec<${exportName}, ${exportName}Init>(`,
      );
      lines.push(`    () => ${exportName},`);
      lines.push("    (target, value) => { target.fromObject(value); },");
      lines.push("    (target) => target.toJSON(),");
      lines.push("  );");
      lines.push("");
      const bindParams = activeGenericParams
        .map((gp) => `codec_${gp.safeName}: PointerCodec<TRead_${gp.safeName}, TInit_${gp.safeName}>`)
        .join(", ");
      const boundRef = `${exportName}_Bound<${boundTypeArgsList}>`;
      const boundInitRef = `${initTypeName}<${boundTypeArgsList}>`;
      lines.push(
        `  static of${boundTypeParamsDecl}(${bindParams}): StructCtor<${boundRef}> & { readonly codec: PointerCodec<${boundRef}, ${boundRef} | ${boundInitRef}> } {`,
      );
      lines.push(`    class Bound extends ${boundRef} {`);
      for (const gp of activeGenericParams) {
        lines.push(`      protected override readonly _codec_${gp.safeName} = codec_${gp.safeName};`);
      }
      lines.push(
        `      static readonly codec: PointerCodec<${boundRef}, ${boundRef} | ${boundInitRef}> = structPointerCodec<${boundRef}, ${boundInitRef}>(`,
      );
      lines.push("        () => Bound,");
      lines.push("        (target, value) => { target.fromObject(value); },");
      lines.push("        (target) => target.toJSON(),");
      lines.push("      );");
      lines.push("    }");
      lines.push("    return Bound;");
      lines.push("  }");
      lines.push("}");
    } else {
      lines.push(`export class ${exportName} extends StructView {`);
      for (const l of capnpMetaLines) lines.push(l);
      for (const att of staticAttachments) lines.push(att);
      if (!node.isGroup) {
        this.useWireType("PointerCodec");
        this.useWireValue("structPointerCodec");
        lines.push(
          `  static readonly codec: PointerCodec<${exportName}, ${exportName} | ${exportName}Init> = structPointerCodec<${exportName}, ${exportName}Init>(`,
        );
        lines.push(`    () => ${exportName},`);
        lines.push("    (target, value) => { target.fromObject(value); },");
        lines.push("    (target) => target.toJSON(),");
        lines.push("  );");
      }
      lines.push("");
      for (const m of methods) lines.push(m);
      for (const l of fromObjectMethod) lines.push(l);
      lines.push("");
      for (const l of toJsonMethod) lines.push(l);
      lines.push("}");
    }

    return lines.join("\n");
  }

  private ensurePipelineClass(structId: bigint): string {
    const owned = this.ctx.ownership.get(structId);
    const name = owned !== undefined ? `${owned.exportName}_Pipeline` : `Struct_${structId.toString(16)}_Pipeline`;
    if (this.emittedPipelines.has(structId)) return name;
    this.emittedPipelines.add(structId);

    const node = this.ctx.nodesById.get(structId);
    if (node === undefined || node.kind !== "struct") return name;

    this.useRpcValue("PipelineBase");
    const lines: string[] = [];
    lines.push(`export class ${name} extends PipelineBase {`);
    for (const field of node.fields) {
      const mName = sanitizeMemberName(field.name, PIPELINE_METHOD_RESERVED);
      if (field.kind === "group") {
        if (this.ctx.structHasPipelineableFields(field.typeId)) {
          const groupPipe = this.ensurePipelineClass(field.typeId);
          lines.push(`  ${mName}(): ${groupPipe} {`);
          lines.push(`    return new ${groupPipe}(this._question, this._path);`);
          lines.push("  }");
        }
      } else if (field.type.kind === "interface") {
        const clientRef = this.refNode(field.type.typeId, "_Client");
        lines.push(`  ${mName}(): ${clientRef} {`);
        lines.push(`    return new ${clientRef}(this._pipelineCap(${field.offset}));`);
        lines.push("  }");
      } else if (field.type.kind === "struct" && this.ctx.structHasPipelineableFields(field.type.typeId)) {
        const childPipe = this.ensurePipelineClass(field.type.typeId);
        lines.push(`  ${mName}(): ${childPipe} {`);
        lines.push(`    return new ${childPipe}(this._question, [...this._path, ${field.offset}]);`);
        lines.push("  }");
      }
    }
    lines.push("}");
    this.pendingPipelineClasses.push(lines.join("\n"));
    return name;
  }

  private emitInterface(node: InterfaceNode, exportName: string): string {
    this.useRpcValue("RemotePromise", "TypedClientBase", "TypedServerBase", "RpcMethodNotImplementedError");
    this.useRpcType(
      "CompiledAnnotation",
      "RpcAddCap",
      "RpcCallOptions",
      "RpcMethodDescriptor",
      "RpcServerContext",
    );
    this.useWireType("Pointer");

    const lines: string[] = [];
    const flattened = this.ctx.flattenInterfaceMethods(node);
    const promiseClasses: string[] = [];
    const methodPromiseTypes = new Map<FlattenedMethod, string>();

    for (const fm of flattened) {
      const resultNode = this.ctx.nodesById.get(fm.method.resultStructType);
      const resultRef = this.refNode(fm.method.resultStructType);
      if (
        resultNode !== undefined
        && resultNode.kind === "struct"
        && this.ctx.structHasPipelineableFields(resultNode.id)
      ) {
        const promiseClassName = `${exportName}_${fm.tsName}_Promise`;
        methodPromiseTypes.set(fm, promiseClassName);
        const pLines: string[] = [];
        pLines.push(`export class ${promiseClassName} extends RemotePromise<${resultRef}> {`);
        for (const field of resultNode.fields) {
          const mName = sanitizeMemberName(field.name, PROMISE_METHOD_RESERVED);
          if (field.kind === "group") {
            if (this.ctx.structHasPipelineableFields(field.typeId)) {
              const groupPipe = this.ensurePipelineClass(field.typeId);
              pLines.push(`  ${mName}(): ${groupPipe} {`);
              pLines.push(`    return new ${groupPipe}(this._question, []);`);
              pLines.push("  }");
            }
          } else if (field.type.kind === "interface") {
            const clientRef = this.refNode(field.type.typeId, "_Client");
            pLines.push(`  ${mName}(): ${clientRef} {`);
            pLines.push(`    return new ${clientRef}(this.pipeline(${field.offset}));`);
            pLines.push("  }");
          } else if (field.type.kind === "struct" && this.ctx.structHasPipelineableFields(field.type.typeId)) {
            const childPipe = this.ensurePipelineClass(field.type.typeId);
            pLines.push(`  ${mName}(): ${childPipe} {`);
            pLines.push(`    return new ${childPipe}(this._question, [${field.offset}]);`);
            pLines.push("  }");
          }
        }
        pLines.push("}");
        promiseClasses.push(pLines.join("\n"));
      } else {
        methodPromiseTypes.set(fm, `RemotePromise<${resultRef}>`);
      }
    }

    for (const pc of promiseClasses) {
      lines.push(pc);
      lines.push("");
    }

    lines.push(`export interface ${exportName}_Handler {`);
    for (const fm of flattened) {
      const paramRef = this.refNode(fm.method.paramStructType);
      const resultRef = this.refNode(fm.method.resultStructType);
      lines.push(
        `  ${fm.tsName}(params: ${paramRef}, results: ${resultRef}, context: RpcServerContext): Promise<void> | void;`,
      );
    }
    lines.push("  readonly onRelease?: (() => void) | undefined;");
    lines.push("}");
    lines.push("");

    const methodsConstName = `${exportName}_METHODS`;
    lines.push(`export const ${methodsConstName}: readonly RpcMethodDescriptor[] = [`);
    for (const fm of flattened) {
      const paramRef = this.refNode(fm.method.paramStructType);
      const resultRef = this.refNode(fm.method.resultStructType);
      lines.push("  {");
      lines.push(`    name: ${JSON.stringify(fm.method.name)},`);
      lines.push(`    interfaceId: ${formatHexId(fm.definingIface.id)},`);
      lines.push(`    methodId: ${fm.methodId},`);
      lines.push(`    paramsMeta: ${paramRef}._capnp,`);
      lines.push(`    resultsMeta: ${resultRef}._capnp,`);
      lines.push(`    annotations: ${this.emitAnnotationsLiteral(fm.method.annotations)},`);
      lines.push("  },");
    }
    lines.push("] as const;");
    lines.push("");

    const annotationsLiteral = this.emitAnnotationsLiteral(node.annotations);

    lines.push(`export class ${exportName}_Client extends TypedClientBase {`);
    lines.push(`  static readonly interfaceId: bigint = ${formatHexId(node.id)};`);
    lines.push(`  static readonly methods: readonly RpcMethodDescriptor[] = ${methodsConstName};`);
    lines.push(`  static readonly annotations: readonly CompiledAnnotation[] = ${annotationsLiteral};`);
    lines.push("");
    for (const fm of flattened) {
      const paramRef = this.refNode(fm.method.paramStructType);
      const resultRef = this.refNode(fm.method.resultStructType);
      const promiseType = methodPromiseTypes.get(fm) ?? `RemotePromise<${resultRef}>`;
      const isCustomPromise = promiseType !== `RemotePromise<${resultRef}>`;
      lines.push(
        `  ${fm.tsName}(params?: ${paramRef}Init | ((params: ${paramRef}, addCap: RpcAddCap) => void), options?: RpcCallOptions): ${promiseType} {`,
      );
      lines.push(
        `    const build = params === undefined ? undefined : typeof params === "function" ? params : (p: ${paramRef}): void => { p.fromObject(params); };`,
      );
      if (isCustomPromise) {
        lines.push(
          `    return new ${promiseType}(this._startCall(${formatHexId(fm.definingIface.id)}, ${fm.methodId}, ${paramRef}, build, options), ${resultRef});`,
        );
      } else {
        lines.push(
          `    return this._call(${formatHexId(fm.definingIface.id)}, ${fm.methodId}, ${paramRef}, ${resultRef}, build, options);`,
        );
      }
      lines.push("  }");
      lines.push("");
    }
    lines.push("}");
    lines.push("");

    lines.push(`export class ${exportName}_Server extends TypedServerBase {`);
    lines.push(`  static readonly interfaceId: bigint = ${formatHexId(node.id)};`);
    lines.push(`  static readonly methods: readonly RpcMethodDescriptor[] = ${methodsConstName};`);
    lines.push(`  static readonly annotations: readonly CompiledAnnotation[] = ${annotationsLiteral};`);
    lines.push(`  private readonly handler: ${exportName}_Handler;`);
    lines.push("");
    lines.push(`  constructor(handler: ${exportName}_Handler) {`);
    lines.push("    super(handler.onRelease);");
    lines.push("    this.handler = handler;");
    lines.push("  }");
    lines.push("");
    lines.push("  override dispatch(");
    lines.push("    interfaceId: bigint,");
    lines.push("    methodId: number,");
    lines.push("    params: Pointer,");
    lines.push("    results: Pointer,");
    lines.push("    context: RpcServerContext,");
    lines.push("  ): Promise<void> | void {");
    if (flattened.length > 0) {
      const byIface = new Map<bigint, FlattenedMethod[]>();
      for (const fm of flattened) {
        let list = byIface.get(fm.definingIface.id);
        if (list === undefined) {
          list = [];
          byIface.set(fm.definingIface.id, list);
        }
        list.push(fm);
      }
      for (const [defIfaceId, ifaceMethods] of byIface) {
        lines.push(`    if (interfaceId === ${formatHexId(defIfaceId)}) {`);
        lines.push("      switch (methodId) {");
        for (const fm of ifaceMethods) {
          const paramRef = this.refNode(fm.method.paramStructType);
          const resultRef = this.refNode(fm.method.resultStructType);
          lines.push(`        case ${fm.methodId}:`);
          lines.push(
            `          return this.handler.${fm.tsName}(params.getAs(${paramRef}), results.initAs(${resultRef}), context);`,
          );
        }
        lines.push("      }");
        lines.push("    }");
      }
    } else {
      lines.push("    void params;");
      lines.push("    void results;");
      lines.push("    void context;");
    }
    lines.push("    throw new RpcMethodNotImplementedError(interfaceId, methodId);");
    lines.push("  }");
    lines.push("}");
    lines.push("");

    const objEntries: string[] = [
      `  interfaceId: ${formatHexId(node.id)},`,
      `  Client: ${exportName}_Client,`,
      `  Server: ${exportName}_Server,`,
      `  methods: ${methodsConstName},`,
      `  annotations: ${annotationsLiteral},`,
    ];
    const usedProps = new Set<string>(["interfaceId", "Client", "Server", "methods", "annotations"]);
    for (const nested of node.nestedNodes) {
      const nestedNode = this.ctx.nodesById.get(nested.id);
      if (nestedNode === undefined || nestedNode.kind === "annotation" || nestedNode.kind === "const") continue;
      if (!usedProps.has(nested.name) && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(nested.name)) {
        usedProps.add(nested.name);
        objEntries.push(`  ${nested.name}: ${this.refNode(nested.id)},`);
      }
    }
    lines.push(`export const ${exportName} = {`);
    for (const e of objEntries) lines.push(e);
    lines.push("} as const;");

    return lines.join("\n");
  }

  private emitConst(node: ConstNode, exportName: string): string {
    const v = node.value;
    switch (v.kind) {
      case "void":
        return `export const ${exportName}: undefined = undefined;`;
      case "bool":
        return `export const ${exportName}: boolean = ${v.value ? "true" : "false"};`;
      case "int8":
      case "int16":
      case "int32":
      case "uint8":
      case "uint16":
      case "uint32":
        return `export const ${exportName}: number = ${v.value};`;
      case "float32":
      case "float64":
        return `export const ${exportName}: number = ${formatNumberLiteral(v.value)};`;
      case "int64":
      case "uint64":
        return `export const ${exportName}: bigint = ${formatBigIntLiteral(v.value)};`;
      case "enum": {
        if (node.type.kind === "enum") {
          const enumType = this.refNode(node.type.typeId);
          const decoder = this.refEnumDecoder(node.type.typeId);
          return `export const ${exportName}: ${enumType} = ${decoder}(${v.value});`;
        }
        return `export const ${exportName}: number = ${v.value};`;
      }
      case "text":
        return `export const ${exportName}: string = ${JSON.stringify(v.value)};`;
      case "data": {
        if (v.value.byteLength <= 16) {
          return `export const ${exportName}: Uint8Array = new Uint8Array([${Array.from(v.value).join(", ")}]);`;
        }
        this.useWireValue("base64ToBytes");
        return `export const ${exportName}: Uint8Array = base64ToBytes(${JSON.stringify(bytesToBase64(v.value))});`;
      }
      case "struct": {
        this.useWireValue("Message");
        const bytesRef = v.frame !== undefined ? this.addDefaultBytes(v.frame) : undefined;
        if (node.type.kind === "struct") {
          const structRef = this.refNode(node.type.typeId);
          const msgExpr = bytesRef !== undefined ? `Message.fromBytes(${bytesRef})` : "new Message()";
          return [
            `export const ${exportName}_BYTES: Uint8Array = ${bytesRef ?? "new Uint8Array(0)"};`,
            `export const ${exportName}: ${structRef} = ${msgExpr}.getRoot(${structRef});`,
          ].join("\n");
        }
        return `export const ${exportName}: Uint8Array = ${bytesRef ?? "new Uint8Array(0)"};`;
      }
      case "list": {
        this.useWireValue("Message");
        const bytesRef = v.frame !== undefined ? this.addDefaultBytes(v.frame) : undefined;
        if (node.type.kind === "list") {
          const li = this.listTypeInfo(node.type.elementType, []);
          const ptrExpr = bytesRef !== undefined ? `Message.fromBytes(${bytesRef}).rootPointer()` : "new Message().rootPointer()";
          return [
            `export const ${exportName}_BYTES: Uint8Array = ${bytesRef ?? "new Uint8Array(0)"};`,
            `export const ${exportName}: ${li.listType} = ${li.readFromPointer(ptrExpr)};`,
          ].join("\n");
        }
        return `export const ${exportName}: Uint8Array = ${bytesRef ?? "new Uint8Array(0)"};`;
      }
      case "anyPointer": {
        const bytesRef = v.frame !== undefined ? this.addDefaultBytes(v.frame) : undefined;
        return `export const ${exportName}: Uint8Array | undefined = ${bytesRef ?? "undefined"};`;
      }
      case "interface":
        return `export const ${exportName}: undefined = undefined;`;
    }
  }

  emit(): CompiledFile {
    const ownedIds = this.ctx.fileOwnedNodes.get(this.fileId) ?? [];

    const enumBlocks: string[] = [];
    const structBlocks: string[] = [];
    const interfaceBlocks: string[] = [];
    const constBlocks: string[] = [];

    for (const id of ownedIds) {
      const node = this.ctx.nodesById.get(id);
      const own = this.ctx.ownership.get(id);
      if (node === undefined || own === undefined) continue;
      switch (node.kind) {
        case "enum":
          enumBlocks.push(this.emitEnum(node, own.exportName));
          break;
        case "struct":
          structBlocks.push(this.emitStruct(node, own.exportName));
          break;
        case "interface":
          interfaceBlocks.push(this.emitInterface(node, own.exportName));
          break;
        case "const":
          constBlocks.push(this.emitConst(node, own.exportName));
          break;
        case "file":
        case "annotation":
          break;
      }
    }

    const fileNode = this.ctx.fileNodesById.get(this.fileId);
    let fileAnnotationsBlock: string | undefined;
    if (fileNode !== undefined && fileNode.annotations.length > 0) {
      this.useRpcType("CompiledAnnotation");
      fileAnnotationsBlock = `export const _FILE_ANNOTATIONS: readonly CompiledAnnotation[] = ${this.emitAnnotationsLiteral(fileNode.annotations)};`;
    }

    const headerLines: string[] = [];
    headerLines.push(`// Generated by capnp-typescript from ${this.sourceFilename}. Do not edit by hand.`);

    if (this.ctx.runtimeImport === this.ctx.rpcTypesImport) {
      const allValues = Array.from(new Set([...this.wireValues, ...this.rpcValues])).sort();
      const allTypes = Array.from(new Set([...this.wireTypes, ...this.rpcTypes]))
        .filter((t) => !allValues.includes(t))
        .sort();
      if (allValues.length > 0) {
        headerLines.push(`import { ${allValues.join(", ")} } from ${JSON.stringify(this.ctx.runtimeImport)};`);
      }
      if (allTypes.length > 0) {
        headerLines.push(`import type { ${allTypes.join(", ")} } from ${JSON.stringify(this.ctx.runtimeImport)};`);
      }
    } else {
      const wVals = Array.from(this.wireValues).sort();
      const wTypes = Array.from(this.wireTypes)
        .filter((t) => !this.wireValues.has(t))
        .sort();
      if (wVals.length > 0) {
        headerLines.push(`import { ${wVals.join(", ")} } from ${JSON.stringify(this.ctx.runtimeImport)};`);
      }
      if (wTypes.length > 0) {
        headerLines.push(`import type { ${wTypes.join(", ")} } from ${JSON.stringify(this.ctx.runtimeImport)};`);
      }

      const rVals = Array.from(this.rpcValues).sort();
      const rTypes = Array.from(this.rpcTypes)
        .filter((t) => !this.rpcValues.has(t))
        .sort();
      if (rVals.length > 0) {
        headerLines.push(`import { ${rVals.join(", ")} } from ${JSON.stringify(this.ctx.rpcTypesImport)};`);
      }
      if (rTypes.length > 0) {
        headerLines.push(`import type { ${rTypes.join(", ")} } from ${JSON.stringify(this.ctx.rpcTypesImport)};`);
      }
    }

    for (const [targetFileId, alias] of this.fileImports) {
      const targetFilename = this.ctx.getFileDisplayFilename(targetFileId);
      const rel = posixRelativeFile(this.sourceFilename, targetFilename);
      const importSpec = `${rel}${this.ctx.importExtension}`;
      headerLines.push(`import * as ${alias} from ${JSON.stringify(importSpec)};`);
    }

    const sections: string[] = [headerLines.join("\n")];
    if (this.helperDefs.length > 0) {
      sections.push(this.helperDefs.join("\n"));
    }
    for (const b of enumBlocks) sections.push(b);
    for (const b of structBlocks) sections.push(b);
    for (const b of this.pendingPipelineClasses) sections.push(b);
    for (const b of interfaceBlocks) sections.push(b);
    for (const b of constBlocks) sections.push(b);
    if (fileAnnotationsBlock !== undefined) {
      sections.push(fileAnnotationsBlock);
    }

    return {
      id: this.fileId,
      sourceFilename: this.sourceFilename,
      outputFilename: `${this.sourceFilename}.ts`,
      content: `${sections.join("\n\n")}\n`,
    };
  }
}

export function compileCodeGeneratorRequest(
  request: CodeGeneratorRequest | Uint8Array,
  options?: CompileOptions,
): CompiledFile[] {
  const decoded = request instanceof Uint8Array ? decodeCodeGeneratorRequest(request) : request;
  const ctx = new CompilerContext(decoded, options);
  const out: CompiledFile[] = [];
  for (const rf of decoded.requestedFiles) {
    const emitter = new FileEmitter(ctx, rf.id, rf.filename);
    out.push(emitter.emit());
  }
  return out;
}
