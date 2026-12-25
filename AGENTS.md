# Agent instructions for this repository

## Source of truth
- **Single source of truth over ADRs:** Code, tests, C++ `capnp` wire/schema/RPC interop fixtures (`testdata/`), `AGENTS.md`, and `README.md` own what `capnp-typescript` does. Never duplicate them in an ADR.
- **Keep docs and skills in sync:** Any change that adds, removes, or alters wire serialization, canonicalization, schema compilation, RPC semantics, or transport APIs updates `README.md`, `site/`, and `AGENTS.md` in the same change set.
- **Anti-ADR-slop rules (`context/decisions/NNNN-title.md`):**
  - **Never create an ADR unasked.** Offer an ADR in chat when a decision is hard to reverse and resolves a real trade-off, and write nothing until the owner approves.
  - **Owner-reviewed only on `main`.** Unreviewed AI-written ADRs, session diaries, commit logs, and WIP status notes never go on `main`.

## Architecture
- **Core package (`capnp-typescript`):** Pure TypeScript, zero runtime dependencies, ESM-only, `"sideEffects": false`, zero Node.js built-ins in core entries. Runs in browsers, Cloudflare Workers, Deno, Bun, and Node.js.
  - Wire serialization & framing: multi-segment `Message`, `Struct`, typed/pointer/composite lists, far pointers, canonicalization, unpacked and packed stream framing, strict `maxMessageBytes` / `traversalLimitWords` / `nestingLimit` enforcement, WHATWG WebSocket binary transport, and in-memory transport pairs.
  - Standard schemas: built-in `schema.capnp`, `rpc.capnp`, `rpc-twoparty.capnp`, and `persistent.capnp` codecs.
  - Schema compiler (`capnp-typescript/compiler` + `capnpc-ts` / `capnp-typescript` bin): compiles `CodeGeneratorRequest` into strict zero-dependency ESM TypeScript (structs, unions, groups, enums, constants, generics, flattened interface inheritance, and typed RPC `Client` / `Server` with `RemotePromise` pipelining).
  - RPC Levels 1–4 (`capnp-typescript/rpc`):
    - Level 1: two-party `RpcConnection` (`Bootstrap`, `Call`, `Return`, `Finish` with `AbortSignal` cancellation and `releaseResultCaps`, `Release`, `Resolve`, `Disembargo` E-order embargoes, `Abort`, `Unimplemented`, 1-RTT multi-hop promise pipelining, `-> stream` backpressure, cross-connection capability proxying, `FinalizationRegistry` leak cleanup).
    - Level 2: `Persistent` capability interface and `SturdyRef` save/restore helpers.
    - Level 3: pluggable `VatNetwork` and multi-vat `Vat` orchestrator (`Provide`, `Accept`, `ThirdPartyCapDescriptor` / `thirdPartyHosted`, direct 3-vat handoff and disembargo).
    - Level 4: multi-party `Join` capability equivalence (`Join`, `JoinKeyPart`, `JoinResult`).
- **Node.js entry (`capnp-typescript/node`):** Optional `Duplex` stream adapter (`streamCapnpTransport`, supporting unpacked, packed, and custom `StreamFraming` codecs) and structural `ws` WebSocket adapter (`nodeWebSocketCapnpTransport`) without forcing `ws` on non-Node consumers.
- **Correctness bar:** Zero uncaught exceptions on malformed, truncated, cyclic, or hostile inputs; strict pre-allocation size checks; strict type-aware `oxlint` (no `any`, no type assertions except `as const`, no non-null assertions, no `@ts-ignore` / `oxlint-disable`); byte-for-byte wire, packing, canonicalization, and schema-decoding parity hill-climbed against the C++ `capnp` CLI (`capnp encode`, `capnp decode`, `capnp compile -o-`).

## Toolchain
- **proto installs tools (`.prototools`); Moon runs every check and test (`moon run <task>`).** Never install dev toolchains outside proto.
- **Write repository scripts in TypeScript (`node scripts/<name>.ts`) instead of bash whenever possible**, and run every script through Moon.
- TypeScript must pass `moon run lint` and `moon run typecheck` with zero warnings and zero errors. Never silence or weaken a lint or type rule.

## Worktrees and branches
- Every session works in its own worktree (`.worktrees/<branch>`) on its own branch.
- The main worktree (`/home/heb/GitHub/capnp-typescript`) always stays clean.

## Branches and pull requests
- Repository: `Hebilicious/capnp-typescript` (public). Never work directly on `main`: every change reaches `main` through a squash-merged pull request with a semantic title (`type(scope): subject`).
- **One issue = one branch and one pull request.** Stack dependent layers with `gh stack`.
- Push the branch and open a pull request before handoff; its body states the evidence and ends with `Refs: <issue id>`.
- Merge only after the owner accepts the work, or when the owner's current message says to merge without review.
- **"Merge" is atomic:** merge the pull request, pull `main` (`git -C /home/heb/GitHub/capnp-typescript pull --ff-only origin main`), verify CI is green on `main`, and remove the worktree.

## Releases
- Releases are managed by **Kazix** (`kazix.pkl`, hosted `kazix-app` webhook mode) and published to npm via `.github/workflows/release-npm.yml` using **Trusted Publishing** with SLSA provenance (zero npm tokens in CI).
- Never edit `version` in `package.json` or `CHANGELOG.md` by hand; merge the Kazix release pull request (`kazix-release/main`).

## Projects
- Keep `README.md` focused on what a user needs: install, examples, public API, Level 1–4 RPC scope, resource limits, and entry commands. Never mirror `moon.yml` or enumerate every source file in `README.md`.

## Conventions
- Check changes against `.agents/skills/` guidance (`hillclimb`, `implement`, `integrate`, `pr`, `gh-stack`, `testing`, `code-review`, `razor`, `no-comments`, `writing-for-agents`, `unslop`).

## Temporary files
- Put scratch files in `.tmp/` at the repository root (git-ignored) and delete only the paths you created when done.

We use Quadratique for issues: every task is an issue there. Use the `quadratique` skill (`.agents/skills/quadratique/SKILL.md`) for anything about tasks.
