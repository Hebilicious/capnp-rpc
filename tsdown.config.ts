import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    framing: "src/framing.ts",
    rpc: "src/rpc.ts",
    vat: "src/vat.ts",
    node: "src/node.ts",
    wire: "src/wire.ts",
    schema: "src/schema.ts",
    "rpc-schema": "src/rpc-schema.ts",
    "rpc-types": "src/rpc-types.ts",
    persistent: "src/persistent.ts",
    compiler: "src/compiler.ts",
    cli: "src/cli.ts",
  },
  format: ["esm"],
  target: "node22",
  dts: true,
  clean: true,
  deps: {
    onlyBundle: false,
  },
  outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
});
