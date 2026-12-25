import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    framing: "src/framing.ts",
    rpc: "src/rpc.ts",
    node: "src/node.ts",
    wire: "src/wire.ts",
    schema: "src/schema.ts",
    "rpc-schema": "src/rpc-schema.ts",
    persistent: "src/persistent.ts",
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
