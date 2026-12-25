import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { build } from "esbuild";

const root = path.resolve(import.meta.dirname, "..");
const rawManifest: unknown = JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8"));
const pkgName = typeof rawManifest === "object"
  && rawManifest !== null
  && "name" in rawManifest
  && typeof rawManifest.name === "string"
  ? rawManifest.name
  : "capnp-typescript";

const browserEntries = [
  "dist/index.js",
  "dist/framing.js",
  "dist/rpc.js",
  "dist/wire.js",
  "dist/schema.js",
  "dist/rpc-schema.js",
  "dist/rpc-types.js",
  "dist/persistent.js",
  "dist/compiler.js",
] as const;

const zeroDepEntries = new Set<string>([
  "dist/wire.js",
  "dist/schema.js",
  "dist/rpc-schema.js",
  "dist/rpc-types.js",
  "dist/persistent.js",
  "dist/compiler.js",
]);

for (const entry of browserEntries) {
  const result = await build({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    format: "esm",
    platform: "browser",
    write: false,
    metafile: true,
  });
  for (const input of Object.keys(result.metafile.inputs)) {
    if (input.startsWith("node:") || input.includes("/ws/")) {
      throw new Error(`Browser entry ${entry} unexpectedly bundled ${input}`);
    }
    if (zeroDepEntries.has(entry) && input.includes("capnp-es")) {
      throw new Error(`Zero-dep entry ${entry} unexpectedly bundled ${input}`);
    }
  }
}

const workDir = mkdtempSync(path.join(tmpdir(), "capnp-typescript-pack-"));
try {
  const packOut = execFileSync("pnpm", ["pack", "--pack-destination", workDir], {
    cwd: root,
    encoding: "utf-8",
  }).trim();
  const tarball = packOut.split("\n").map((line) => line.trim()).filter((line) => line.endsWith(".tgz")).at(-1);
  if (tarball === undefined) {
    throw new Error(`pnpm pack did not report a tarball path:\n${packOut}`);
  }

  const consumerDir = path.join(workDir, "consumer");
  mkdirSync(consumerDir, { recursive: true });
  writeFileSync(
    path.join(consumerDir, "package.json"),
    JSON.stringify(
      {
        name: "capnp-typescript-consumer-smoke",
        private: true,
        type: "module",
        dependencies: {
          [pkgName]: `file:${tarball}`,
          "capnp-es": "^0.0.17",
        },
      },
      null,
      2,
    ),
  );

  execFileSync("pnpm", ["install", "--no-frozen-lockfile", "--ignore-workspace"], {
    cwd: consumerDir,
    stdio: "inherit",
  });

  writeFileSync(
    path.join(consumerDir, "smoke.ts"),
    [
      'import assert from "node:assert/strict";',
      'import { PassThrough } from "node:stream";',
      'import { Message, ObjectSize, utils } from "capnp-es";',
      'import { RpcConnection, encodeCapnpFrame, initStructAtPtr, memoryCapnpTransportPair, packCapnpFrame, readRootStruct, unpackCapnpFrame } from "capnp-typescript";',
      'import { StreamFrameDecoder } from "capnp-typescript/framing";',
      'import type { RpcCapability } from "capnp-typescript/rpc";',
      'import { streamCapnpTransport } from "capnp-typescript/node";',
      'import { Message as WireMessage, ObjectSize as WireObjectSize, canonicalizeFrame } from "capnp-typescript/wire";',
      'import { encodeCodeGeneratorRequest, decodeCodeGeneratorRequest } from "capnp-typescript/schema";',
      'import { encodeRpcMessage, decodeRpcMessage } from "capnp-typescript/rpc-schema";',
      'import { PERSISTENT_INTERFACE_ID, encodeSaveResults, decodeSaveResults } from "capnp-typescript/persistent";',
      'import { compileCodeGeneratorRequest } from "capnp-typescript/compiler";',
      'import { RemotePromise, TypedClientBase, TypedServerBase, createLocalRpcClient } from "capnp-typescript/rpc-types";',
      "",
      "const [a, b] = memoryCapnpTransportPair();",
      "const cap: RpcCapability = {",
      "  call: (_iface, _method, params) => {",
      "    const text = utils.getText(0, readRootStruct(params));",
      "    return {",
      "      build: (root) => {",
      "        const s = initStructAtPtr(root, new ObjectSize(0, 1));",
      '        utils.setText(0, `ok:${text}`, s);',
      "      },",
      "    };",
      "  },",
      "};",
      "const server = new RpcConnection(b, { bootstrap: cap });",
      "const client = new RpcConnection(a);",
      "const boot = client.bootstrap();",
      "const call = boot.call(0x1n, 0, (root) => {",
      "  const s = initStructAtPtr(root, new ObjectSize(0, 1));",
      '  utils.setText(0, "tarball", s);',
      "});",
      "const res = await call.promise;",
      'assert.equal(utils.getText(0, readRootStruct(res.content)), "ok:tarball");',
      "res.release();",
      "boot.release();",
      "client.close();",
      "server.close();",
      "",
      "const decoder = new StreamFrameDecoder();",
      "const pt = new PassThrough();",
      "const tr = streamCapnpTransport(pt);",
      "tr.close();",
      "const m = new Message();",
      "const frame = encodeCapnpFrame(m);",
      "assert.deepEqual(unpackCapnpFrame(packCapnpFrame(frame)), frame);",
      "assert.equal(decoder.push(frame).length, 1);",
      "const wm = new WireMessage();",
      "const ws = wm.initRootStruct(WireObjectSize.fromWords(1, 1));",
      "ws.setUint32(0, 42);",
      'ws.setText(0, "zero-dep");',
      "const canon = canonicalizeFrame(wm.toBytes());",
      'assert.equal(WireMessage.fromBytes(canon).getRootStruct().getText(0), "zero-dep");',
      "const cgr = decodeCodeGeneratorRequest(encodeCodeGeneratorRequest({ capnpVersion: { major: 1, minor: 5, micro: 0 }, nodes: [], sourceInfo: [], requestedFiles: [] }));",
      "assert.equal(cgr.capnpVersion?.major, 1);",
      'const rpcDecoded = decodeRpcMessage(encodeRpcMessage({ kind: "bootstrap", bootstrap: { questionId: 7 } }));',
      'assert.equal(rpcDecoded.body.kind, "bootstrap");',
      "assert.equal(PERSISTENT_INTERFACE_ID, 0xc8cb212fcd9f5691n);",
      'const saved = decodeSaveResults(encodeSaveResults({ sturdyRef: (p) => p.setText("ref-1") }));',
      'assert.equal(saved.value.sturdyRef.getText(), "ref-1");',
      "const emptyFiles = compileCodeGeneratorRequest(encodeCodeGeneratorRequest({ capnpVersion: { major: 1, minor: 5, micro: 0 }, nodes: [], sourceInfo: [], requestedFiles: [] }));",
      "assert.equal(emptyFiles.length, 0);",
      "assert.equal(typeof RemotePromise, 'function');",
      "assert.equal(typeof TypedClientBase, 'function');",
      "assert.equal(typeof TypedServerBase, 'function');",
      "assert.equal(typeof createLocalRpcClient, 'function');",
      'console.log("tarball smoke ok");',
    ].join("\n"),
  );

  writeFileSync(
    path.join(consumerDir, "tsconfig.json"),
    JSON.stringify(
      {
        compilerOptions: {
          target: "esnext",
          module: "nodenext",
          moduleResolution: "nodenext",
          strict: true,
          noEmit: true,
          skipLibCheck: false,
          typeRoots: [path.join(root, "node_modules/@types")],
          types: ["node"],
        },
        include: ["smoke.ts"],
      },
      null,
      2,
    ),
  );

  execFileSync(path.join(root, "node_modules/.bin/tsc"), ["-p", path.join(consumerDir, "tsconfig.json")], {
    stdio: "inherit",
  });
  execFileSync("node", [path.join(consumerDir, "smoke.ts")], {
    cwd: consumerDir,
    stdio: "inherit",
  });
  const helpOut = execFileSync(path.join(consumerDir, "node_modules/.bin/capnp-typescript"), ["--help"], {
    cwd: consumerDir,
    encoding: "utf-8",
  });
  if (!helpOut.includes("capnpc-ts")) {
    throw new Error(`Unexpected capnp-typescript --help output:\n${helpOut}`);
  }
  const directBinPath = path.join(consumerDir, "node_modules", pkgName, "dist/cli.js");
  const directBinOut = execFileSync(directBinPath, ["--help"], {
    cwd: consumerDir,
    encoding: "utf-8",
  });
  if (!directBinOut.includes("capnpc-ts")) {
    throw new Error(`Unexpected dist/cli.js --help output:\n${directBinOut}`);
  }
  const pluginOutDir = path.join(consumerDir, "capnp-gen");
  mkdirSync(pluginOutDir, { recursive: true });
  execFileSync("capnp", ["compile", `-o${directBinPath}:${pluginOutDir}`, "testdata/addressbook.capnp"], {
    cwd: root,
  });
  const generatedAddr = readFileSync(path.join(pluginOutDir, "testdata/addressbook.capnp.ts"), "utf-8");
  if (!generatedAddr.includes("export class AddressBook")) {
    throw new Error("capnp compile -o dist/cli.js did not emit AddressBook");
  }
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
