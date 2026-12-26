export const repository = "https://github.com/Hebilicious/capnp-typescript";
export const npmPackage = "https://www.npmjs.com/package/capnp-typescript";

export interface DocNavLink {
  readonly path: string;
  readonly title: string;
  readonly shortTitle: string;
}

export const docs: readonly DocNavLink[] = [
  { path: "/docs/", title: "Getting started", shortTitle: "Getting started" },
  { path: "/docs/wire/", title: "Wire, packing & canonicalization", shortTitle: "Wire & packing" },
  { path: "/docs/compiler/", title: "Schema compiler", shortTitle: "Schema compiler" },
  { path: "/docs/rpc/", title: "RPC Levels 1–4", shortTitle: "RPC Levels 1–4" },
  { path: "/docs/reference/", title: "Limits, safety & interop", shortTitle: "Limits & interop" },
] as const;
