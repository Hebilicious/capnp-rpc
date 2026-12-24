# Agent instructions for this repository

## Source of truth
- **Single source of truth over ADRs:** Code, tests, C++ `capnp` wire-interop fixtures (`testdata/`), `AGENTS.md`, and `README.md` own what `capnp-rpc` does. Never duplicate them in an ADR.
- **Keep docs and skills in sync:** Any change that adds, removes, or alters framing, RPC semantics, or transport APIs updates `README.md`, `site/`, and `AGENTS.md` in the same change set.
- **Anti-ADR-slop rules (`context/decisions/NNNN-title.md`):**
  - **Never create an ADR unasked.** Offer an ADR in chat when a decision is hard to reverse and resolves a real trade-off, and write nothing until the owner approves.
  - **Owner-reviewed only on `main`.** Unreviewed AI-written ADRs, session diaries, commit logs, and WIP status notes never go on `main`.

## Architecture
- **Core package (`capnp-rpc`, `.`, `./framing`, `./rpc`):** Pure TypeScript, ESM-only, `"sideEffects": false`, zero Node.js built-ins. Runs in browsers, Cloudflare Workers, Deno, Bun, and Node.js. Built on `capnp-es`.
  - `./framing`: Unpacked and packed Cap'n Proto stream framing, strict `maxMessageBytes` / `traversalLimitWords` / `nestingLimit` enforcement, WHATWG WebSocket binary transport (`webSocketCapnpTransport`), and in-memory transport pairs (`memoryCapnpTransportPair`).
  - `./rpc`: Level 1 two-party `rpc.capnp` connection (`RpcConnection`) with `Bootstrap`, `Call`, `Return`, `Finish`, `Release`, `Resolve`, `Disembargo`, `Abort`, `Unimplemented`, 1-RTT multi-hop promise pipelining, `-> stream`, and capability tables.
- **Node.js entry (`capnp-rpc/node`):** Optional `Duplex` stream adapter (`streamCapnpTransport`, supporting unpacked, packed, and custom `StreamFraming` codecs) and `ws` WebSocket adapter (`nodeWebSocketCapnpTransport`) without forcing `ws` on non-Node consumers.
- **Correctness bar:** Zero uncaught exceptions on malformed, truncated, or hostile inputs; strict pre-allocation size checks; strict type-aware `oxlint` (no `any`, no type assertions except `as const`, no non-null assertions, no `@ts-ignore` / `oxlint-disable`); byte-for-byte framing parity verified against C++ `capnp encode` / `capnp decode` (`--packed` and unpacked).

## Toolchain
- **proto installs tools (`.prototools`); Moon runs every check and test (`moon run <task>`).** Never install dev toolchains outside proto.
- **Write repository scripts in TypeScript or Nushell (`.nu`, pinned in `.prototools`) instead of bash whenever possible**, and run every script through Moon.
- TypeScript must pass `moon run lint` and `moon run typecheck` with zero warnings and zero errors. Never silence or weaken a lint or type rule.

## Worktrees and branches
- Every session works in its own worktree (`.worktrees/<branch>`) on its own branch.
- The main worktree (`/home/heb/GitHub/capnp-rpc`) always stays clean.

## Branches and pull requests
- Repository: `Hebilicious/capnp-rpc` (public). Never work directly on `main`: every change reaches `main` through a squash-merged pull request with a semantic title (`type(scope): subject`).
- **One issue = one branch and one pull request.** Stack dependent layers with `gh stack`.
- Push the branch and open a pull request before handoff; its body states the evidence and ends with `Refs: <issue id>`.
- Merge only after the owner accepts the work, or when the owner's current message says to merge without review.
- **"Merge" is atomic:** merge the pull request, pull `main` (`git -C /home/heb/GitHub/capnp-rpc pull --ff-only origin main`), verify CI is green on `main`, and remove the worktree.

## Releases
- Releases are managed by **Kazix** (`kazix.pkl`, hosted `kazix-app` webhook mode) and published to npm via `.github/workflows/release-npm.yml` using **Trusted Publishing** with SLSA provenance (zero npm tokens in CI).
- Never edit `version` in `package.json` or `CHANGELOG.md` by hand; merge the Kazix release pull request (`kazix-release/main`).

## Projects
- Keep `README.md` focused on what a user needs: install, examples, public API, Level 1 RPC scope, resource limits, and entry commands. Never mirror `moon.yml` or enumerate every source file in `README.md`.

## Conventions
- Check changes against `.agents/skills/` guidance (`implement`, `integrate`, `pr`, `gh-stack`, `testing`, `code-review`, `razor`, `no-comments`, `writing-for-agents`, `unslop`).

## Temporary files
- Put scratch files in `.tmp/` at the repository root (git-ignored) and delete only the paths you created when done.

We use Quadratique for issues: every task is an issue there. Use the `quadratique` skill (`.agents/skills/quadratique/SKILL.md`) for anything about tasks.
