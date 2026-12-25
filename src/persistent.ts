import {
  Message,
  ObjectSize,
  copyPointer,
  embedFrameAtPointer,
} from "./wire.ts";
import type { Pointer, Struct, WireLimits } from "./wire.ts";

export const PERSISTENT_FILE_ID = 0xb8630836983feed7n;
export const PERSISTENT_INTERFACE_ID = 0xc8cb212fcd9f5691n;
export const PERSISTENT_SAVE_METHOD_ID = 0;
export const PERSISTENT_ANNOTATION_ID = 0xf622595091cafb67n;

export const REALM_GATEWAY_INTERFACE_ID = 0x84ff286cd00a3ed4n;
export const REALM_GATEWAY_IMPORT_METHOD_ID = 0;
export const REALM_GATEWAY_EXPORT_METHOD_ID = 1;

export type PersistentPointerInput = Pointer | Uint8Array | ((ptr: Pointer) => void) | undefined;

export interface SaveParams {
  readonly sealFor: Pointer;
}

export interface SaveParamsInput {
  readonly sealFor?: PersistentPointerInput;
}

export interface SaveResults {
  readonly sturdyRef: Pointer;
}

export interface SaveResultsInput {
  readonly sturdyRef?: PersistentPointerInput;
}

export interface RealmGatewayParams {
  readonly capIndex: number | undefined;
  readonly params: SaveParams;
}

export interface RealmGatewayParamsInput {
  readonly capIndex?: number | undefined;
  readonly params?: SaveParamsInput | undefined;
}

export interface DecodedSaveParams {
  readonly message: Message;
  readonly value: SaveParams;
}

export interface DecodedSaveResults {
  readonly message: Message;
  readonly value: SaveResults;
}

export interface DecodedRealmGatewayParams {
  readonly message: Message;
  readonly value: RealmGatewayParams;
}

const SIZE_SAVE_PARAMS = ObjectSize.fromWords(0, 1);
const SIZE_SAVE_RESULTS = ObjectSize.fromWords(0, 1);
const SIZE_REALM_GATEWAY_PARAMS = ObjectSize.fromWords(0, 2);

function writePointerInput(target: Pointer, input: PersistentPointerInput): void {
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

export function readSaveParams(s: Struct): SaveParams {
  return { sealFor: s.getPointer(0) };
}

export function writeSaveParams(ptr: Pointer, input?: SaveParamsInput): void {
  const s = ptr.initStruct(SIZE_SAVE_PARAMS);
  if (input !== undefined) {
    writePointerInput(s.getPointer(0), input.sealFor);
  }
}

export function encodeSaveParams(input?: SaveParamsInput): Uint8Array {
  const message = new Message();
  writeSaveParams(message.rootPointer(), input);
  return message.toBytes();
}

export function decodeSaveParams(frame: Uint8Array, limits?: WireLimits): DecodedSaveParams {
  const message = Message.fromBytes(frame, limits);
  return { message, value: readSaveParams(message.getRootStruct()) };
}

export function readSaveResults(s: Struct): SaveResults {
  return { sturdyRef: s.getPointer(0) };
}

export function writeSaveResults(ptr: Pointer, input?: SaveResultsInput): void {
  const s = ptr.initStruct(SIZE_SAVE_RESULTS);
  if (input !== undefined) {
    writePointerInput(s.getPointer(0), input.sturdyRef);
  }
}

export function encodeSaveResults(input?: SaveResultsInput): Uint8Array {
  const message = new Message();
  writeSaveResults(message.rootPointer(), input);
  return message.toBytes();
}

export function decodeSaveResults(frame: Uint8Array, limits?: WireLimits): DecodedSaveResults {
  const message = Message.fromBytes(frame, limits);
  return { message, value: readSaveResults(message.getRootStruct()) };
}

export function readImportParams(s: Struct): RealmGatewayParams {
  return {
    capIndex: s.getCapabilityIndex(0),
    params: readSaveParams(s.getStruct(1)),
  };
}

export function writeImportParams(ptr: Pointer, input?: RealmGatewayParamsInput): void {
  const s = ptr.initStruct(SIZE_REALM_GATEWAY_PARAMS);
  if (input?.capIndex !== undefined) {
    s.setCapabilityIndex(0, input.capIndex);
  }
  if (input?.params !== undefined) {
    writeSaveParams(s.getPointer(1), input.params);
  }
}

export function encodeImportParams(input?: RealmGatewayParamsInput): Uint8Array {
  const message = new Message();
  writeImportParams(message.rootPointer(), input);
  return message.toBytes();
}

export function decodeImportParams(frame: Uint8Array, limits?: WireLimits): DecodedRealmGatewayParams {
  const message = Message.fromBytes(frame, limits);
  return { message, value: readImportParams(message.getRootStruct()) };
}

export function readExportParams(s: Struct): RealmGatewayParams {
  return readImportParams(s);
}

export function writeExportParams(ptr: Pointer, input?: RealmGatewayParamsInput): void {
  writeImportParams(ptr, input);
}

export function encodeExportParams(input?: RealmGatewayParamsInput): Uint8Array {
  return encodeImportParams(input);
}

export function decodeExportParams(frame: Uint8Array, limits?: WireLimits): DecodedRealmGatewayParams {
  return decodeImportParams(frame, limits);
}
