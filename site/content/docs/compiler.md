---
title: "Schema compiler"
description: "Compile Cap'n Proto schemas into strict zero-dependency ESM TypeScript with capnpc-ts and compileCodeGeneratorRequest."
---

# Schema compiler

`capnp-typescript/compiler` compiles binary Cap'n Proto `CodeGeneratorRequest` payloads into strict, zero-dependency ESM TypeScript. It ships both a CLI plugin (`capnpc-ts` / `capnp-typescript`) and a programmatic API.

## CLI usage

Run as a `capnp compile` plugin:

```sh
capnp compile -o capnpc-ts:src/generated schema/gallery.capnp
```

Or pipe a `CodeGeneratorRequest` directly on stdin:

```sh
capnp compile -o- schema/gallery.capnp | pnpm exec capnpc-ts --out-dir src/generated
```

### CLI flags

| Flag | Default | Description |
| --- | --- | --- |
| `-o, --out-dir <dir>` | `.` | Directory for emitted `*.capnp.ts` files |
| `--input <file>` | stdin | Read binary `CodeGeneratorRequest` from a file |
| `--runtime-import <specifier>` | `capnp-typescript/wire` | Wire runtime module specifier in emitted files |
| `--rpc-types-import <specifier>` | derived / `capnp-typescript/rpc-types` | RPC types module specifier in emitted files |
| `--import-extension <ext>` | `.js` | Extension appended to cross-file `.capnp` imports |
| `--stdout` | `false` | Print emitted TypeScript to stdout instead of writing files |

## Programmatic API

Use `compileCodeGeneratorRequest` in build scripts, Vite plugins, or browser playgrounds without spawning a subprocess:

```ts
import { readFileSync } from "node:fs";
import { compileCodeGeneratorRequest } from "capnp-typescript/compiler";

const requestBytes = readFileSync("gallery.cgr");
const files = compileCodeGeneratorRequest(requestBytes, {
  runtimeImport: "capnp-typescript/wire",
  rpcTypesImport: "capnp-typescript/rpc-types",
  importExtension: ".js",
});

for (const file of files) {
  console.log(file.outputFilename, file.content.length);
}
```

## What the compiler generates

Each `.capnp` schema emits one strict `.capnp.ts` module that passes `tsc --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes` and `oxlint --type-aware`:

- **Structs & groups:** Typed `Struct` subclasses with getters/setters, default-value XOR handling, `has*`/`init*`/`disown*`/`adopt*` pointer accessors, and zero-overhead inline group views.
- **Unions:** Typed discriminant enums, `which()` helpers, and safe union arm setters that write the discriminant tag atomically.
- **Enums & constants:** `const` objects with narrow literal union types and embedded struct/list constants decoded lazily from base64 frames.
- **Generics:** Generic struct classes and parameterized interface factories bound to runtime `PointerCodec` descriptors.
- **RPC clients & servers:** Flattened interface inheritance, typed `Server` dispatch wrappers, and typed `Client` classes returning `RemotePromise<T>` handles with typed `.pipeline` getters for 1-RTT pipelining.
- **Annotations:** Runtime metadata tables for schema annotations.
