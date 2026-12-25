import {
  CapnpWireError,
  Message,
  ObjectSize,
  Struct,
  embedFrameAtPointer,
  extractPointerFrame,
} from "./wire.ts";
import type { Pointer, WireLimits } from "./wire.ts";

export const SCHEMA_FILE_ID = 0xa93fc509624c72d9n;
export const FIELD_NO_DISCRIMINANT = 0xffff;

export const SchemaElementSize = {
  EMPTY: 0,
  BIT: 1,
  BYTE: 2,
  TWO_BYTES: 3,
  FOUR_BYTES: 4,
  EIGHT_BYTES: 5,
  POINTER: 6,
  INLINE_COMPOSITE: 7,
} as const;

export type SchemaElementSize = (typeof SchemaElementSize)[keyof typeof SchemaElementSize];

export interface CapnpVersion {
  readonly major: number;
  readonly minor: number;
  readonly micro: number;
}

export interface NodeParameter {
  readonly name: string;
}

export interface NestedNode {
  readonly name: string;
  readonly id: bigint;
}

export type BrandBinding =
  | { readonly kind: "unbound" }
  | { readonly kind: "type"; readonly type: SchemaType };

export type BrandScope =
  | { readonly scopeId: bigint; readonly kind: "bind"; readonly bindings: readonly BrandBinding[] }
  | { readonly scopeId: bigint; readonly kind: "inherit" };

export interface Brand {
  readonly scopes: readonly BrandScope[];
}

export type AnyPointerUnconstrainedKind = "anyKind" | "struct" | "list" | "capability";

export type AnyPointerType =
  | { readonly kind: "unconstrained"; readonly constraint: AnyPointerUnconstrainedKind }
  | { readonly kind: "parameter"; readonly scopeId: bigint; readonly parameterIndex: number }
  | { readonly kind: "implicitMethodParameter"; readonly parameterIndex: number };

export type SchemaType =
  | { readonly kind: "void" }
  | { readonly kind: "bool" }
  | { readonly kind: "int8" }
  | { readonly kind: "int16" }
  | { readonly kind: "int32" }
  | { readonly kind: "int64" }
  | { readonly kind: "uint8" }
  | { readonly kind: "uint16" }
  | { readonly kind: "uint32" }
  | { readonly kind: "uint64" }
  | { readonly kind: "float32" }
  | { readonly kind: "float64" }
  | { readonly kind: "text" }
  | { readonly kind: "data" }
  | { readonly kind: "list"; readonly elementType: SchemaType }
  | { readonly kind: "enum"; readonly typeId: bigint; readonly brand: Brand }
  | { readonly kind: "struct"; readonly typeId: bigint; readonly brand: Brand }
  | { readonly kind: "interface"; readonly typeId: bigint; readonly brand: Brand }
  | { readonly kind: "anyPointer"; readonly anyPointer: AnyPointerType };

export type SchemaValue =
  | { readonly kind: "void" }
  | { readonly kind: "bool"; readonly value: boolean }
  | { readonly kind: "int8"; readonly value: number }
  | { readonly kind: "int16"; readonly value: number }
  | { readonly kind: "int32"; readonly value: number }
  | { readonly kind: "int64"; readonly value: bigint }
  | { readonly kind: "uint8"; readonly value: number }
  | { readonly kind: "uint16"; readonly value: number }
  | { readonly kind: "uint32"; readonly value: number }
  | { readonly kind: "uint64"; readonly value: bigint }
  | { readonly kind: "float32"; readonly value: number }
  | { readonly kind: "float64"; readonly value: number }
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "data"; readonly value: Uint8Array }
  | { readonly kind: "list"; readonly frame: Uint8Array | undefined }
  | { readonly kind: "enum"; readonly value: number }
  | { readonly kind: "struct"; readonly frame: Uint8Array | undefined }
  | { readonly kind: "interface" }
  | { readonly kind: "anyPointer"; readonly frame: Uint8Array | undefined };

export interface SchemaAnnotation {
  readonly id: bigint;
  readonly brand: Brand;
  readonly value: SchemaValue;
}

export type FieldOrdinal =
  | { readonly kind: "implicit" }
  | { readonly kind: "explicit"; readonly value: number };

export interface FieldBase {
  readonly name: string;
  readonly codeOrder: number;
  readonly annotations: readonly SchemaAnnotation[];
  readonly discriminantValue: number;
  readonly ordinal: FieldOrdinal;
}

export interface SlotField extends FieldBase {
  readonly kind: "slot";
  readonly offset: number;
  readonly type: SchemaType;
  readonly defaultValue: SchemaValue;
  readonly hadExplicitDefault: boolean;
}

export interface GroupField extends FieldBase {
  readonly kind: "group";
  readonly typeId: bigint;
}

export type SchemaField = SlotField | GroupField;

export interface SchemaEnumerant {
  readonly name: string;
  readonly codeOrder: number;
  readonly annotations: readonly SchemaAnnotation[];
}

export interface SchemaSuperclass {
  readonly id: bigint;
  readonly brand: Brand;
}

export interface SchemaMethod {
  readonly name: string;
  readonly codeOrder: number;
  readonly implicitParameters: readonly NodeParameter[];
  readonly paramStructType: bigint;
  readonly paramBrand: Brand;
  readonly resultStructType: bigint;
  readonly resultBrand: Brand;
  readonly annotations: readonly SchemaAnnotation[];
}

export interface NodeBase {
  readonly id: bigint;
  readonly displayName: string;
  readonly displayNamePrefixLength: number;
  readonly scopeId: bigint;
  readonly parameters: readonly NodeParameter[];
  readonly isGeneric: boolean;
  readonly nestedNodes: readonly NestedNode[];
  readonly annotations: readonly SchemaAnnotation[];
  readonly startByte: number;
  readonly endByte: number;
}

export interface FileNode extends NodeBase {
  readonly kind: "file";
}

export interface StructNode extends NodeBase {
  readonly kind: "struct";
  readonly dataWordCount: number;
  readonly pointerCount: number;
  readonly preferredListEncoding: SchemaElementSize;
  readonly isGroup: boolean;
  readonly discriminantCount: number;
  readonly discriminantOffset: number;
  readonly fields: readonly SchemaField[];
}

export interface EnumNode extends NodeBase {
  readonly kind: "enum";
  readonly enumerants: readonly SchemaEnumerant[];
}

export interface InterfaceNode extends NodeBase {
  readonly kind: "interface";
  readonly methods: readonly SchemaMethod[];
  readonly superclasses: readonly SchemaSuperclass[];
}

export interface ConstNode extends NodeBase {
  readonly kind: "const";
  readonly type: SchemaType;
  readonly value: SchemaValue;
}

export interface AnnotationNode extends NodeBase {
  readonly kind: "annotation";
  readonly type: SchemaType;
  readonly targetsFile: boolean;
  readonly targetsConst: boolean;
  readonly targetsEnum: boolean;
  readonly targetsEnumerant: boolean;
  readonly targetsStruct: boolean;
  readonly targetsField: boolean;
  readonly targetsUnion: boolean;
  readonly targetsGroup: boolean;
  readonly targetsInterface: boolean;
  readonly targetsMethod: boolean;
  readonly targetsParam: boolean;
  readonly targetsAnnotation: boolean;
}

export type SchemaNode =
  | FileNode
  | StructNode
  | EnumNode
  | InterfaceNode
  | ConstNode
  | AnnotationNode;

export interface NodeSourceMember {
  readonly docComment: string;
}

export interface NodeSourceInfo {
  readonly id: bigint;
  readonly docComment: string;
  readonly members: readonly NodeSourceMember[];
  readonly startByte: number;
  readonly endByte: number;
}

export interface RequestedFileImport {
  readonly id: bigint;
  readonly name: string;
}

export type FileSourceIdentifier =
  | { readonly startByte: number; readonly endByte: number; readonly kind: "typeId"; readonly typeId: bigint }
  | {
    readonly startByte: number;
    readonly endByte: number;
    readonly kind: "member";
    readonly parentTypeId: bigint;
    readonly ordinal: number;
  };

export interface FileSourceInfo {
  readonly identifiers: readonly FileSourceIdentifier[];
}

export interface RequestedFile {
  readonly id: bigint;
  readonly filename: string;
  readonly imports: readonly RequestedFileImport[];
  readonly fileSourceInfo: FileSourceInfo;
}

export interface CodeGeneratorRequest {
  readonly capnpVersion: CapnpVersion | undefined;
  readonly nodes: readonly SchemaNode[];
  readonly sourceInfo: readonly NodeSourceInfo[];
  readonly requestedFiles: readonly RequestedFile[];
}

const SIZE_CODE_GENERATOR_REQUEST = ObjectSize.fromWords(0, 4);
const SIZE_CAPNP_VERSION = ObjectSize.fromWords(1, 0);
const SIZE_REQUESTED_FILE = ObjectSize.fromWords(1, 3);
const SIZE_IMPORT = ObjectSize.fromWords(1, 1);
const SIZE_NODE = ObjectSize.fromWords(6, 6);
const SIZE_NODE_PARAMETER = ObjectSize.fromWords(0, 1);
const SIZE_NESTED_NODE = ObjectSize.fromWords(1, 1);
const SIZE_FIELD = ObjectSize.fromWords(3, 4);
const SIZE_ENUMERANT = ObjectSize.fromWords(1, 2);
const SIZE_SUPERCLASS = ObjectSize.fromWords(1, 1);
const SIZE_METHOD = ObjectSize.fromWords(3, 5);
const SIZE_TYPE = ObjectSize.fromWords(3, 1);
const SIZE_VALUE = ObjectSize.fromWords(2, 1);
const SIZE_ANNOTATION = ObjectSize.fromWords(1, 2);
const SIZE_BRAND = ObjectSize.fromWords(0, 1);
const SIZE_BRAND_SCOPE = ObjectSize.fromWords(2, 1);
const SIZE_BRAND_BINDING = ObjectSize.fromWords(1, 1);

function toSchemaElementSize(raw: number): SchemaElementSize {
  switch (raw) {
    case 0:
      return SchemaElementSize.EMPTY;
    case 1:
      return SchemaElementSize.BIT;
    case 2:
      return SchemaElementSize.BYTE;
    case 3:
      return SchemaElementSize.TWO_BYTES;
    case 4:
      return SchemaElementSize.FOUR_BYTES;
    case 5:
      return SchemaElementSize.EIGHT_BYTES;
    case 6:
      return SchemaElementSize.POINTER;
    case 7:
      return SchemaElementSize.INLINE_COMPOSITE;
    default:
      throw new CapnpWireError("invalid-pointer", `Unknown schema ElementSize value ${raw}.`);
  }
}

function readParameters(s: Struct, ptrIndex: number): NodeParameter[] {
  const out: NodeParameter[] = [];
  if (!s.hasPointer(ptrIndex)) return out;
  const list = s.getList(ptrIndex);
  for (let i = 0; i < list.length; i++) {
    out.push({ name: list.getStruct(i).getText(0) });
  }
  return out;
}

export function readBrand(s: Struct): Brand {
  const scopes: BrandScope[] = [];
  if (!s.hasPointer(0)) return { scopes };
  const list = s.getList(0);
  for (let i = 0; i < list.length; i++) {
    const sc = list.getStruct(i);
    const scopeId = sc.getUint64(0);
    const which = sc.getUint16(8);
    if (which === 0) {
      const bindings: BrandBinding[] = [];
      if (sc.hasPointer(0)) {
        const bList = sc.getList(0);
        for (let j = 0; j < bList.length; j++) {
          const b = bList.getStruct(j);
          const bWhich = b.getUint16(0);
          if (bWhich === 0) {
            bindings.push({ kind: "unbound" });
          } else if (bWhich === 1) {
            bindings.push({ kind: "type", type: readSchemaType(b.getStruct(0)) });
          } else {
            throw new CapnpWireError("invalid-pointer", `Unknown Brand.Binding discriminant ${bWhich}.`);
          }
        }
      }
      scopes.push({ scopeId, kind: "bind", bindings });
    } else if (which === 1) {
      scopes.push({ scopeId, kind: "inherit" });
    } else {
      throw new CapnpWireError("invalid-pointer", `Unknown Brand.Scope discriminant ${which}.`);
    }
  }
  return { scopes };
}

export function readSchemaType(s: Struct): SchemaType {
  const which = s.getUint16(0);
  switch (which) {
    case 0:
      return { kind: "void" };
    case 1:
      return { kind: "bool" };
    case 2:
      return { kind: "int8" };
    case 3:
      return { kind: "int16" };
    case 4:
      return { kind: "int32" };
    case 5:
      return { kind: "int64" };
    case 6:
      return { kind: "uint8" };
    case 7:
      return { kind: "uint16" };
    case 8:
      return { kind: "uint32" };
    case 9:
      return { kind: "uint64" };
    case 10:
      return { kind: "float32" };
    case 11:
      return { kind: "float64" };
    case 12:
      return { kind: "text" };
    case 13:
      return { kind: "data" };
    case 14:
      return { kind: "list", elementType: readSchemaType(s.getStruct(0)) };
    case 15:
      return { kind: "enum", typeId: s.getUint64(8), brand: readBrand(s.getStruct(0)) };
    case 16:
      return { kind: "struct", typeId: s.getUint64(8), brand: readBrand(s.getStruct(0)) };
    case 17:
      return { kind: "interface", typeId: s.getUint64(8), brand: readBrand(s.getStruct(0)) };
    case 18: {
      const apWhich = s.getUint16(8);
      if (apWhich === 0) {
        const uWhich = s.getUint16(10);
        const constraint: AnyPointerUnconstrainedKind = uWhich === 0
          ? "anyKind"
          : uWhich === 1
            ? "struct"
            : uWhich === 2
              ? "list"
              : uWhich === 3
                ? "capability"
                : (() => {
                  throw new CapnpWireError("invalid-pointer", `Unknown Type.anyPointer.unconstrained discriminant ${uWhich}.`);
                })();
        return { kind: "anyPointer", anyPointer: { kind: "unconstrained", constraint } };
      }
      if (apWhich === 1) {
        return {
          kind: "anyPointer",
          anyPointer: {
            kind: "parameter",
            scopeId: s.getUint64(16),
            parameterIndex: s.getUint16(10),
          },
        };
      }
      if (apWhich === 2) {
        return {
          kind: "anyPointer",
          anyPointer: {
            kind: "implicitMethodParameter",
            parameterIndex: s.getUint16(10),
          },
        };
      }
      throw new CapnpWireError("invalid-pointer", `Unknown Type.anyPointer discriminant ${apWhich}.`);
    }
    default:
      throw new CapnpWireError("invalid-pointer", `Unknown schema Type discriminant ${which}.`);
  }
}

export function readSchemaValue(s: Struct): SchemaValue {
  const which = s.getUint16(0);
  switch (which) {
    case 0:
      return { kind: "void" };
    case 1:
      return { kind: "bool", value: s.getBool(16) };
    case 2:
      return { kind: "int8", value: s.getInt8(2) };
    case 3:
      return { kind: "int16", value: s.getInt16(2) };
    case 4:
      return { kind: "int32", value: s.getInt32(4) };
    case 5:
      return { kind: "int64", value: s.getInt64(8) };
    case 6:
      return { kind: "uint8", value: s.getUint8(2) };
    case 7:
      return { kind: "uint16", value: s.getUint16(2) };
    case 8:
      return { kind: "uint32", value: s.getUint32(4) };
    case 9:
      return { kind: "uint64", value: s.getUint64(8) };
    case 10:
      return { kind: "float32", value: s.getFloat32(4) };
    case 11:
      return { kind: "float64", value: s.getFloat64(8) };
    case 12:
      return { kind: "text", value: s.getText(0) };
    case 13:
      return { kind: "data", value: s.getData(0) };
    case 14:
      return { kind: "list", frame: extractPointerFrame(s.getPointer(0)) };
    case 15:
      return { kind: "enum", value: s.getUint16(2) };
    case 16:
      return { kind: "struct", frame: extractPointerFrame(s.getPointer(0)) };
    case 17:
      return { kind: "interface" };
    case 18:
      return { kind: "anyPointer", frame: extractPointerFrame(s.getPointer(0)) };
    default:
      throw new CapnpWireError("invalid-pointer", `Unknown schema Value discriminant ${which}.`);
  }
}

export function readAnnotations(s: Struct, ptrIndex: number): SchemaAnnotation[] {
  const out: SchemaAnnotation[] = [];
  if (!s.hasPointer(ptrIndex)) return out;
  const list = s.getList(ptrIndex);
  for (let i = 0; i < list.length; i++) {
    const a = list.getStruct(i);
    out.push({
      id: a.getUint64(0),
      value: readSchemaValue(a.getStruct(0)),
      brand: readBrand(a.getStruct(1)),
    });
  }
  return out;
}

export function readSchemaField(s: Struct): SchemaField {
  const name = s.getText(0);
  const codeOrder = s.getUint16(0);
  const annotations = readAnnotations(s, 1);
  const discriminantValue = s.getUint16(2, FIELD_NO_DISCRIMINANT);
  const ordinalWhich = s.getUint16(10);
  const ordinal: FieldOrdinal = ordinalWhich === 0
    ? { kind: "implicit" }
    : ordinalWhich === 1
      ? { kind: "explicit", value: s.getUint16(12) }
      : (() => {
        throw new CapnpWireError("invalid-pointer", `Unknown Field.ordinal discriminant ${ordinalWhich}.`);
      })();

  const which = s.getUint16(8);
  if (which === 0) {
    return {
      kind: "slot",
      name,
      codeOrder,
      annotations,
      discriminantValue,
      ordinal,
      offset: s.getUint32(4),
      type: readSchemaType(s.getStruct(2)),
      defaultValue: readSchemaValue(s.getStruct(3)),
      hadExplicitDefault: s.getBool(128),
    };
  }
  if (which === 1) {
    return {
      kind: "group",
      name,
      codeOrder,
      annotations,
      discriminantValue,
      ordinal,
      typeId: s.getUint64(16),
    };
  }
  throw new CapnpWireError("invalid-pointer", `Unknown Field discriminant ${which}.`);
}

export function readSchemaNode(s: Struct): SchemaNode {
  const id = s.getUint64(0);
  const displayName = s.getText(0);
  const displayNamePrefixLength = s.getUint32(8);
  const scopeId = s.getUint64(16);
  const nestedNodes: NestedNode[] = [];
  if (s.hasPointer(1)) {
    const nnList = s.getList(1);
    for (let i = 0; i < nnList.length; i++) {
      const nn = nnList.getStruct(i);
      nestedNodes.push({ name: nn.getText(0), id: nn.getUint64(0) });
    }
  }
  const annotations = readAnnotations(s, 2);
  const parameters = readParameters(s, 5);
  const isGeneric = s.getBool(288);
  const startByte = s.getUint32(40);
  const endByte = s.getUint32(44);
  const base: NodeBase = {
    id,
    displayName,
    displayNamePrefixLength,
    scopeId,
    parameters,
    isGeneric,
    nestedNodes,
    annotations,
    startByte,
    endByte,
  };

  const which = s.getUint16(12);
  switch (which) {
    case 0:
      return { ...base, kind: "file" };
    case 1: {
      const fields: SchemaField[] = [];
      if (s.hasPointer(3)) {
        const fList = s.getList(3);
        for (let i = 0; i < fList.length; i++) {
          fields.push(readSchemaField(fList.getStruct(i)));
        }
      }
      return {
        ...base,
        kind: "struct",
        dataWordCount: s.getUint16(14),
        pointerCount: s.getUint16(24),
        preferredListEncoding: toSchemaElementSize(s.getEnum(26)),
        isGroup: s.getBool(224),
        discriminantCount: s.getUint16(30),
        discriminantOffset: s.getUint32(32),
        fields,
      };
    }
    case 2: {
      const enumerants: SchemaEnumerant[] = [];
      if (s.hasPointer(3)) {
        const eList = s.getList(3);
        for (let i = 0; i < eList.length; i++) {
          const e = eList.getStruct(i);
          enumerants.push({
            name: e.getText(0),
            codeOrder: e.getUint16(0),
            annotations: readAnnotations(e, 1),
          });
        }
      }
      return { ...base, kind: "enum", enumerants };
    }
    case 3: {
      const methods: SchemaMethod[] = [];
      if (s.hasPointer(3)) {
        const mList = s.getList(3);
        for (let i = 0; i < mList.length; i++) {
          const m = mList.getStruct(i);
          methods.push({
            name: m.getText(0),
            codeOrder: m.getUint16(0),
            paramStructType: m.getUint64(8),
            resultStructType: m.getUint64(16),
            annotations: readAnnotations(m, 1),
            paramBrand: readBrand(m.getStruct(2)),
            resultBrand: readBrand(m.getStruct(3)),
            implicitParameters: readParameters(m, 4),
          });
        }
      }
      const superclasses: SchemaSuperclass[] = [];
      if (s.hasPointer(4)) {
        const scList = s.getList(4);
        for (let i = 0; i < scList.length; i++) {
          const sc = scList.getStruct(i);
          superclasses.push({
            id: sc.getUint64(0),
            brand: readBrand(sc.getStruct(0)),
          });
        }
      }
      return { ...base, kind: "interface", methods, superclasses };
    }
    case 4:
      return {
        ...base,
        kind: "const",
        type: readSchemaType(s.getStruct(3)),
        value: readSchemaValue(s.getStruct(4)),
      };
    case 5:
      return {
        ...base,
        kind: "annotation",
        type: readSchemaType(s.getStruct(3)),
        targetsFile: s.getBool(112),
        targetsConst: s.getBool(113),
        targetsEnum: s.getBool(114),
        targetsEnumerant: s.getBool(115),
        targetsStruct: s.getBool(116),
        targetsField: s.getBool(117),
        targetsUnion: s.getBool(118),
        targetsGroup: s.getBool(119),
        targetsInterface: s.getBool(120),
        targetsMethod: s.getBool(121),
        targetsParam: s.getBool(122),
        targetsAnnotation: s.getBool(123),
      };
    default:
      throw new CapnpWireError("invalid-pointer", `Unknown schema Node discriminant ${which}.`);
  }
}

function readNodeSourceInfo(s: Struct): NodeSourceInfo {
  const members: NodeSourceMember[] = [];
  if (s.hasPointer(1)) {
    const mList = s.getList(1);
    for (let i = 0; i < mList.length; i++) {
      members.push({ docComment: mList.getStruct(i).getText(0) });
    }
  }
  return {
    id: s.getUint64(0),
    docComment: s.getText(0),
    members,
    startByte: s.getUint32(8),
    endByte: s.getUint32(12),
  };
}

function readFileSourceInfo(s: Struct): FileSourceInfo {
  const identifiers: FileSourceIdentifier[] = [];
  if (s.hasPointer(0)) {
    const idList = s.getList(0);
    for (let i = 0; i < idList.length; i++) {
      const item = idList.getStruct(i);
      const startByte = item.getUint32(0);
      const endByte = item.getUint32(4);
      const which = item.getUint16(16);
      if (which === 0) {
        identifiers.push({ startByte, endByte, kind: "typeId", typeId: item.getUint64(8) });
      } else if (which === 1) {
        identifiers.push({
          startByte,
          endByte,
          kind: "member",
          parentTypeId: item.getUint64(8),
          ordinal: item.getUint16(18),
        });
      } else {
        throw new CapnpWireError("invalid-pointer", `Unknown FileSourceInfo.Identifier discriminant ${which}.`);
      }
    }
  }
  return { identifiers };
}

export function readCodeGeneratorRequest(root: Struct): CodeGeneratorRequest {
  const nodes: SchemaNode[] = [];
  if (root.hasPointer(0)) {
    const nList = root.getList(0);
    for (let i = 0; i < nList.length; i++) {
      nodes.push(readSchemaNode(nList.getStruct(i)));
    }
  }

  const requestedFiles: RequestedFile[] = [];
  if (root.hasPointer(1)) {
    const fList = root.getList(1);
    for (let i = 0; i < fList.length; i++) {
      const rf = fList.getStruct(i);
      const imports: RequestedFileImport[] = [];
      if (rf.hasPointer(1)) {
        const iList = rf.getList(1);
        for (let j = 0; j < iList.length; j++) {
          const imp = iList.getStruct(j);
          imports.push({ id: imp.getUint64(0), name: imp.getText(0) });
        }
      }
      requestedFiles.push({
        id: rf.getUint64(0),
        filename: rf.getText(0),
        imports,
        fileSourceInfo: readFileSourceInfo(rf.getStruct(2)),
      });
    }
  }

  let capnpVersion: CapnpVersion | undefined;
  if (root.hasPointer(2)) {
    const v = root.getStruct(2);
    capnpVersion = {
      major: v.getUint16(0),
      minor: v.getUint8(2),
      micro: v.getUint8(3),
    };
  }

  const sourceInfo: NodeSourceInfo[] = [];
  if (root.hasPointer(3)) {
    const siList = root.getList(3);
    for (let i = 0; i < siList.length; i++) {
      sourceInfo.push(readNodeSourceInfo(siList.getStruct(i)));
    }
  }

  return { capnpVersion, nodes, sourceInfo, requestedFiles };
}

export function decodeCodeGeneratorRequest(bytes: Uint8Array, limits?: WireLimits): CodeGeneratorRequest {
  const message = Message.fromBytes(bytes, limits);
  return readCodeGeneratorRequest(message.getRootStruct());
}

function writeBrand(ptr: Pointer, brand: Brand): void {
  const s = ptr.initStruct(SIZE_BRAND);
  if (brand.scopes.length === 0) return;
  const list = s.initCompositeList(0, brand.scopes.length, SIZE_BRAND_SCOPE);
  for (let i = 0; i < brand.scopes.length; i++) {
    const sc = brand.scopes[i];
    if (sc === undefined) continue;
    const dst = list.getStruct(i);
    dst.setUint64(0, sc.scopeId);
    if (sc.kind === "bind") {
      dst.setUint16(8, 0);
      if (sc.bindings.length > 0) {
        const bList = dst.initCompositeList(0, sc.bindings.length, SIZE_BRAND_BINDING);
        for (let j = 0; j < sc.bindings.length; j++) {
          const b = sc.bindings[j];
          if (b === undefined) continue;
          const bDst = bList.getStruct(j);
          if (b.kind === "unbound") {
            bDst.setUint16(0, 0);
          } else {
            bDst.setUint16(0, 1);
            writeSchemaType(bDst.getPointer(0), b.type);
          }
        }
      }
    } else {
      dst.setUint16(8, 1);
    }
  }
}

export function writeSchemaType(ptr: Pointer, type: SchemaType): void {
  const s = ptr.initStruct(SIZE_TYPE);
  switch (type.kind) {
    case "void":
      s.setUint16(0, 0);
      return;
    case "bool":
      s.setUint16(0, 1);
      return;
    case "int8":
      s.setUint16(0, 2);
      return;
    case "int16":
      s.setUint16(0, 3);
      return;
    case "int32":
      s.setUint16(0, 4);
      return;
    case "int64":
      s.setUint16(0, 5);
      return;
    case "uint8":
      s.setUint16(0, 6);
      return;
    case "uint16":
      s.setUint16(0, 7);
      return;
    case "uint32":
      s.setUint16(0, 8);
      return;
    case "uint64":
      s.setUint16(0, 9);
      return;
    case "float32":
      s.setUint16(0, 10);
      return;
    case "float64":
      s.setUint16(0, 11);
      return;
    case "text":
      s.setUint16(0, 12);
      return;
    case "data":
      s.setUint16(0, 13);
      return;
    case "list":
      s.setUint16(0, 14);
      writeSchemaType(s.getPointer(0), type.elementType);
      return;
    case "enum":
      s.setUint16(0, 15);
      s.setUint64(8, type.typeId);
      writeBrand(s.getPointer(0), type.brand);
      return;
    case "struct":
      s.setUint16(0, 16);
      s.setUint64(8, type.typeId);
      writeBrand(s.getPointer(0), type.brand);
      return;
    case "interface":
      s.setUint16(0, 17);
      s.setUint64(8, type.typeId);
      writeBrand(s.getPointer(0), type.brand);
      return;
    case "anyPointer":
      s.setUint16(0, 18);
      if (type.anyPointer.kind === "unconstrained") {
        s.setUint16(8, 0);
        const c = type.anyPointer.constraint;
        s.setUint16(10, c === "anyKind" ? 0 : c === "struct" ? 1 : c === "list" ? 2 : 3);
      } else if (type.anyPointer.kind === "parameter") {
        s.setUint16(8, 1);
        s.setUint64(16, type.anyPointer.scopeId);
        s.setUint16(10, type.anyPointer.parameterIndex);
      } else {
        s.setUint16(8, 2);
        s.setUint16(10, type.anyPointer.parameterIndex);
      }
  }
}

export function writeSchemaValue(ptr: Pointer, value: SchemaValue): void {
  const s = ptr.initStruct(SIZE_VALUE);
  switch (value.kind) {
    case "void":
      s.setUint16(0, 0);
      return;
    case "bool":
      s.setUint16(0, 1);
      s.setBool(16, value.value);
      return;
    case "int8":
      s.setUint16(0, 2);
      s.setInt8(2, value.value);
      return;
    case "int16":
      s.setUint16(0, 3);
      s.setInt16(2, value.value);
      return;
    case "int32":
      s.setUint16(0, 4);
      s.setInt32(4, value.value);
      return;
    case "int64":
      s.setUint16(0, 5);
      s.setInt64(8, value.value);
      return;
    case "uint8":
      s.setUint16(0, 6);
      s.setUint8(2, value.value);
      return;
    case "uint16":
      s.setUint16(0, 7);
      s.setUint16(2, value.value);
      return;
    case "uint32":
      s.setUint16(0, 8);
      s.setUint32(4, value.value);
      return;
    case "uint64":
      s.setUint16(0, 9);
      s.setUint64(8, value.value);
      return;
    case "float32":
      s.setUint16(0, 10);
      s.setFloat32(4, value.value);
      return;
    case "float64":
      s.setUint16(0, 11);
      s.setFloat64(8, value.value);
      return;
    case "text":
      s.setUint16(0, 12);
      s.setText(0, value.value);
      return;
    case "data":
      s.setUint16(0, 13);
      s.setData(0, value.value);
      return;
    case "list":
      s.setUint16(0, 14);
      embedFrameAtPointer(value.frame, s.getPointer(0));
      return;
    case "enum":
      s.setUint16(0, 15);
      s.setUint16(2, value.value);
      return;
    case "struct":
      s.setUint16(0, 16);
      embedFrameAtPointer(value.frame, s.getPointer(0));
      return;
    case "interface":
      s.setUint16(0, 17);
      return;
    case "anyPointer":
      s.setUint16(0, 18);
      embedFrameAtPointer(value.frame, s.getPointer(0));
  }
}

function writeAnnotations(s: Struct, ptrIndex: number, annotations: readonly SchemaAnnotation[]): void {
  if (annotations.length === 0) return;
  const list = s.initCompositeList(ptrIndex, annotations.length, SIZE_ANNOTATION);
  for (let i = 0; i < annotations.length; i++) {
    const a = annotations[i];
    if (a === undefined) continue;
    const dst = list.getStruct(i);
    dst.setUint64(0, a.id);
    writeSchemaValue(dst.getPointer(0), a.value);
    writeBrand(dst.getPointer(1), a.brand);
  }
}

function writeParameters(s: Struct, ptrIndex: number, params: readonly NodeParameter[]): void {
  if (params.length === 0) return;
  const list = s.initCompositeList(ptrIndex, params.length, SIZE_NODE_PARAMETER);
  for (let i = 0; i < params.length; i++) {
    const p = params[i];
    if (p !== undefined) list.getStruct(i).setText(0, p.name);
  }
}

function writeSchemaField(dst: Struct, field: SchemaField): void {
  dst.setText(0, field.name);
  dst.setUint16(0, field.codeOrder);
  writeAnnotations(dst, 1, field.annotations);
  dst.setUint16(2, field.discriminantValue, FIELD_NO_DISCRIMINANT);
  if (field.ordinal.kind === "implicit") {
    dst.setUint16(10, 0);
  } else {
    dst.setUint16(10, 1);
    dst.setUint16(12, field.ordinal.value);
  }
  if (field.kind === "slot") {
    dst.setUint16(8, 0);
    dst.setUint32(4, field.offset);
    writeSchemaType(dst.getPointer(2), field.type);
    writeSchemaValue(dst.getPointer(3), field.defaultValue);
    dst.setBool(128, field.hadExplicitDefault);
  } else {
    dst.setUint16(8, 1);
    dst.setUint64(16, field.typeId);
  }
}

function writeSchemaNode(dst: Struct, node: SchemaNode): void {
  dst.setUint64(0, node.id);
  dst.setText(0, node.displayName);
  dst.setUint32(8, node.displayNamePrefixLength);
  dst.setUint64(16, node.scopeId);
  if (node.nestedNodes.length > 0) {
    const nnList = dst.initCompositeList(1, node.nestedNodes.length, SIZE_NESTED_NODE);
    for (let i = 0; i < node.nestedNodes.length; i++) {
      const nn = node.nestedNodes[i];
      if (nn === undefined) continue;
      const e = nnList.getStruct(i);
      e.setText(0, nn.name);
      e.setUint64(0, nn.id);
    }
  }
  writeAnnotations(dst, 2, node.annotations);
  writeParameters(dst, 5, node.parameters);
  dst.setBool(288, node.isGeneric);
  dst.setUint32(40, node.startByte);
  dst.setUint32(44, node.endByte);

  switch (node.kind) {
    case "file":
      dst.setUint16(12, 0);
      return;
    case "struct": {
      dst.setUint16(12, 1);
      dst.setUint16(14, node.dataWordCount);
      dst.setUint16(24, node.pointerCount);
      dst.setEnum(26, node.preferredListEncoding);
      dst.setBool(224, node.isGroup);
      dst.setUint16(30, node.discriminantCount);
      dst.setUint32(32, node.discriminantOffset);
      if (node.fields.length > 0) {
        const fList = dst.initCompositeList(3, node.fields.length, SIZE_FIELD);
        for (let i = 0; i < node.fields.length; i++) {
          const f = node.fields[i];
          if (f !== undefined) writeSchemaField(fList.getStruct(i), f);
        }
      }
      return;
    }
    case "enum": {
      dst.setUint16(12, 2);
      if (node.enumerants.length > 0) {
        const eList = dst.initCompositeList(3, node.enumerants.length, SIZE_ENUMERANT);
        for (let i = 0; i < node.enumerants.length; i++) {
          const e = node.enumerants[i];
          if (e === undefined) continue;
          const es = eList.getStruct(i);
          es.setText(0, e.name);
          es.setUint16(0, e.codeOrder);
          writeAnnotations(es, 1, e.annotations);
        }
      }
      return;
    }
    case "interface": {
      dst.setUint16(12, 3);
      if (node.methods.length > 0) {
        const mList = dst.initCompositeList(3, node.methods.length, SIZE_METHOD);
        for (let i = 0; i < node.methods.length; i++) {
          const m = node.methods[i];
          if (m === undefined) continue;
          const ms = mList.getStruct(i);
          ms.setText(0, m.name);
          ms.setUint16(0, m.codeOrder);
          ms.setUint64(8, m.paramStructType);
          ms.setUint64(16, m.resultStructType);
          writeAnnotations(ms, 1, m.annotations);
          writeBrand(ms.getPointer(2), m.paramBrand);
          writeBrand(ms.getPointer(3), m.resultBrand);
          writeParameters(ms, 4, m.implicitParameters);
        }
      }
      if (node.superclasses.length > 0) {
        const scList = dst.initCompositeList(4, node.superclasses.length, SIZE_SUPERCLASS);
        for (let i = 0; i < node.superclasses.length; i++) {
          const sc = node.superclasses[i];
          if (sc === undefined) continue;
          const ss = scList.getStruct(i);
          ss.setUint64(0, sc.id);
          writeBrand(ss.getPointer(0), sc.brand);
        }
      }
      return;
    }
    case "const":
      dst.setUint16(12, 4);
      writeSchemaType(dst.getPointer(3), node.type);
      writeSchemaValue(dst.getPointer(4), node.value);
      return;
    case "annotation":
      dst.setUint16(12, 5);
      writeSchemaType(dst.getPointer(3), node.type);
      dst.setBool(112, node.targetsFile);
      dst.setBool(113, node.targetsConst);
      dst.setBool(114, node.targetsEnum);
      dst.setBool(115, node.targetsEnumerant);
      dst.setBool(116, node.targetsStruct);
      dst.setBool(117, node.targetsField);
      dst.setBool(118, node.targetsUnion);
      dst.setBool(119, node.targetsGroup);
      dst.setBool(120, node.targetsInterface);
      dst.setBool(121, node.targetsMethod);
      dst.setBool(122, node.targetsParam);
      dst.setBool(123, node.targetsAnnotation);
  }
}

export function encodeCodeGeneratorRequest(request: CodeGeneratorRequest): Uint8Array {
  const msg = new Message();
  const root = msg.initRootStruct(SIZE_CODE_GENERATOR_REQUEST);
  if (request.nodes.length > 0) {
    const nList = root.initCompositeList(0, request.nodes.length, SIZE_NODE);
    for (let i = 0; i < request.nodes.length; i++) {
      const node = request.nodes[i];
      if (node !== undefined) writeSchemaNode(nList.getStruct(i), node);
    }
  }
  if (request.requestedFiles.length > 0) {
    const fList = root.initCompositeList(1, request.requestedFiles.length, SIZE_REQUESTED_FILE);
    for (let i = 0; i < request.requestedFiles.length; i++) {
      const rf = request.requestedFiles[i];
      if (rf === undefined) continue;
      const fs = fList.getStruct(i);
      fs.setUint64(0, rf.id);
      fs.setText(0, rf.filename);
      if (rf.imports.length > 0) {
        const iList = fs.initCompositeList(1, rf.imports.length, SIZE_IMPORT);
        for (let j = 0; j < rf.imports.length; j++) {
          const imp = rf.imports[j];
          if (imp === undefined) continue;
          const is = iList.getStruct(j);
          is.setUint64(0, imp.id);
          is.setText(0, imp.name);
        }
      }
    }
  }
  if (request.capnpVersion !== undefined) {
    const v = root.initStruct(2, SIZE_CAPNP_VERSION);
    v.setUint16(0, request.capnpVersion.major);
    v.setUint8(2, request.capnpVersion.minor);
    v.setUint8(3, request.capnpVersion.micro);
  }
  if (request.sourceInfo.length > 0) {
    const siList = root.initCompositeList(3, request.sourceInfo.length, ObjectSize.fromWords(2, 2));
    for (let i = 0; i < request.sourceInfo.length; i++) {
      const si = request.sourceInfo[i];
      if (si === undefined) continue;
      const sis = siList.getStruct(i);
      sis.setUint64(0, si.id);
      sis.setText(0, si.docComment);
      sis.setUint32(8, si.startByte);
      sis.setUint32(12, si.endByte);
      if (si.members.length > 0) {
        const mList = sis.initCompositeList(1, si.members.length, ObjectSize.fromWords(0, 1));
        for (let j = 0; j < si.members.length; j++) {
          const m = si.members[j];
          if (m !== undefined && m.docComment.length > 0) {
            mList.getStruct(j).setText(0, m.docComment);
          }
        }
      }
    }
  }
  return msg.toBytes();
}
