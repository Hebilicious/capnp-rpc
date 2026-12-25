#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { compileCodeGeneratorRequest } from "./compiler.ts";
import type { CompileOptions } from "./compiler.ts";

interface CliArgs {
  readonly outDir: string;
  readonly inputPath: string | undefined;
  readonly stdout: boolean;
  readonly help: boolean;
  readonly options: CompileOptions;
}

const USAGE = `capnpc-ts / capnp-typescript — Cap'n Proto to TypeScript schema compiler

Usage:
  capnp compile -o capnpc-ts[:outDir] <schema.capnp>...
  capnp compile -o- <schema.capnp> | capnpc-ts [options]

Options:
  -o, --out-dir <dir>           Output directory for generated .capnp.ts files (default: .)
  --input <file>                Read binary CodeGeneratorRequest from a file instead of stdin
  --runtime-import <specifier>  Wire runtime import path (default: "capnp-typescript/wire")
  --rpc-types-import <spec>     RPC runtime types import path (default: derived or "capnp-typescript/rpc-types")
  --import-extension <ext>      Extension appended to cross-file .capnp imports (default: ".js")
  --stdout                      Write generated TypeScript to stdout instead of writing files
  -h, --help                    Show this help message
`;

function parseArgs(argv: readonly string[]): CliArgs {
  let outDir = ".";
  let inputPath: string | undefined;
  let runtimeImport: string | undefined;
  let rpcTypesImport: string | undefined;
  let importExtension: string | undefined;
  let stdout = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;
    switch (arg) {
      case "-h":
      case "--help":
        help = true;
        break;
      case "--stdout":
        stdout = true;
        break;
      case "-o":
      case "--out-dir": {
        const next = argv[++i];
        if (next === undefined) throw new Error(`Missing value for ${arg}.`);
        outDir = next;
        break;
      }
      case "--input": {
        const next = argv[++i];
        if (next === undefined) throw new Error("Missing value for --input.");
        inputPath = next;
        break;
      }
      case "--runtime-import": {
        const next = argv[++i];
        if (next === undefined) throw new Error("Missing value for --runtime-import.");
        runtimeImport = next;
        break;
      }
      case "--rpc-types-import": {
        const next = argv[++i];
        if (next === undefined) throw new Error("Missing value for --rpc-types-import.");
        rpcTypesImport = next;
        break;
      }
      case "--import-extension": {
        const next = argv[++i];
        if (next === undefined) throw new Error("Missing value for --import-extension.");
        importExtension = next;
        break;
      }
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  return {
    outDir,
    inputPath,
    stdout,
    help,
    options: {
      runtimeImport,
      rpcTypesImport,
      importExtension,
    },
  };
}

async function readStdinBytes(): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of process.stdin) {
    const bytes = chunk instanceof Uint8Array ? chunk : Buffer.from(String(chunk));
    chunks.push(bytes);
    total += bytes.byteLength;
  }
  const combined = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    combined.set(c, offset);
    offset += c.byteLength;
  }
  return combined;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }

  const rawBytes = args.inputPath !== undefined
    ? new Uint8Array(readFileSync(args.inputPath))
    : await readStdinBytes();

  if (rawBytes.byteLength === 0) {
    throw new Error("Expected binary CodeGeneratorRequest on stdin (or via --input).");
  }

  const compiled = compileCodeGeneratorRequest(rawBytes, args.options);
  if (args.stdout) {
    for (const file of compiled) {
      process.stdout.write(file.content);
    }
    return;
  }

  for (const file of compiled) {
    const targetPath = path.resolve(args.outDir, file.outputFilename);
    mkdirSync(path.dirname(targetPath), { recursive: true });
    writeFileSync(targetPath, file.content, "utf-8");
  }
}

try {
  await main();
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`capnpc-ts: ${message}\n`);
  process.exitCode = 1;
}
