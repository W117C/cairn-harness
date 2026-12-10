# Cairn / DSH repository

## Documentation layers

- `AGENTS.md` (this file) — rules only: what you would get wrong this turn without them.
  Add rules; never append paragraphs that argue with the old ones.
- `STATE.md` — current state: what is in flight, what is undecided. **Rewritten wholesale,
  never appended.** No hand-copied measurements — point at `pnpm facts`.
- `PROGRESS.md` — ledger: one page per batch, append-only. Page numbers are the citation unit.
- `archive/` — conclusions no longer current. `docs/README.md` / `docs/CODE-WIKI.md` — entry
  points and symbol index (current-layer rules apply).

`docs-check` enforces: D-1 byte budget, D-2 no hand-copied measurements, D-4 no
append-to-refute, D-5 `STATE.md` names a real commit.

## Architecture

- The agent/core lives in `src/` and stays free of Electron and UI imports, including
  application services under `src/main/` used by the core runner.
- Desktop lives in `apps/desktop/` (main, preload, renderer, build chain). It may import `src/`;
  the reverse is forbidden. Shared IPC types: `src/main/ipc-protocol.ts`.
  `scripts/desktop-boundary-check.ts` enforces this.

## Working tree

- Inspect the relevant diff before editing. Preserve unrelated dirty changes from other
  sessions; do not reset or stash them, or include them in a commit for this task.
- Do not modify frozen judge files or fixtures, weaken assertions, or lower verification
  requirements to make a failing check pass.
- `outputs/` is the type-checked **evidence face** (`tsconfig.evidence.json`): never park source
  **copies** there — relative imports break ⇒ phantom dangerous codes ⇒
  `pnpm evidence-typecheck-check` (ratchet) red. History is the backup; keep records non-TS.

## Verification

Run commands from the repository root. Start with checks covering the changed behavior.

- Core suite: `pnpm test` (`tests/vitest.config.ts`) does not collect desktop tests. On an
  8 GB box the default worker count oversubscribes: the resulting timeouts are **load
  artifacts, not regressions** (each passes alone). Use `pnpm test:capped` (maxWorkers=2)
  and always state the concurrency next to a core count — a count without it is not reproducible.
- Desktop suite: `pnpm --filter cairn-desktop test` uses its own config and checks the boundary.
- Before handing off changes: `node --import tsx scripts/typecheck.ts`.
- Dependency changes: `pnpm desktop-boundary-check`. Rule/doc changes: `pnpm docs-check`.
- Full gates: `pnpm gates` (manifest `scripts/gate-manifest.ts`, includes desktop + HEAD checks).
  A core-only run does not prove the desktop passes.
- One-page verdict: `npx tsx scripts/verify-all.ts` → `outputs/verify-all/summary.json`
  (all gates above). Never-run = `missing`, not `pass`.

## Renderer layering

- Renderer layers: `apps/desktop/src/renderer/state/` (hooks) → `apps/desktop/src/renderer/derived/` (pure projections) → `apps/desktop/src/renderer/components/` + `apps/desktop/src/renderer/panes/`
  (props in, events out) → `App.tsx` (composition root), all under `apps/desktop/src/renderer/`.
  Machine face `pnpm renderer-layer-check` pins:
  - `apps/desktop/src/renderer/components/` and `apps/desktop/src/renderer/panes/` must not import `App.tsx`; `apps/desktop/src/renderer/state/` must not import `apps/desktop/src/renderer/components/`.
  - `apps/desktop/src/renderer/derived/` is pure: no IO, no clock, no randomness, no module-level mutable state.
  - Line caps: every renderer source file ≤ 1,200 lines, and `App.tsx` ≤ 900 lines. A cap only
    ratchets down. When a file must grow past its cap, split it first.
- A judge asserting on renderer **source text** must read the whole app surface
  (`apps/desktop/tests/helpers/app-surface.ts`), never one file: a single-file `not.toContain`
  passes vacuously the moment code moves, and a vacuous pass is a weakened assertion.

## Event log

- A new event kind is only allowed for a **log-structural control record** (a record about the log
  itself — a rewind pointer, a metadata patch). Anything that describes **what the agent did** goes
  through an existing event's optional field. See `docs/adr/0005-log-structural-records.md`.
- `replay()` stays verbatim (control records included); interpreting them is a projection's job.
  That keeps "JSONL replays byte-identically" and "event id = 1-based line number" both true.
- A session fork is a **pointer, not a copy**: it records `{parent, boundary}`, does not copy the
  parent's events, and does not inherit the parent's in-flight state.
- Cursors are opaque and **fail closed**: unsupported kind, malformed, session mismatch, and
  out-of-range are all rejected. Never substitute a different cursor for a bad one.
- A provider/tool submission carries a `requestId` idempotency key: resubmitting the same
  `requestId` returns the existing submission and does not execute the work a second time.

## Design-system parity

- `apps/desktop/src/renderer/vendor/cds-official/tokens.css` is Claude's @ant/cds sheet vendored **byte-for-byte**
  (source + sha256 in `UPSTREAM.json`). Never hand-edit — re-extract;
  `apps/desktop/tests/cds-parity.test.ts` fails on digest or name-count drift.
- `cds-adapter.css` **maps, never copies**: every right side is `var(--official)` or
  `from var(--official) h s l`. A literal there silently decouples us from upstream.
- Never write `--x: var(--x)` — a CSS self-reference is a cycle: the declaration is dropped and the
  consumer gets an empty value. When both sides define the same name, let the official one win.
- Cairn colours are HSL triplets; CDS emits whole colours. Bridge with relative colour,
  do not rewrite the ~900 call sites.
- CDS dark mode is scoped by `[data-mode="dark"]`, Cairn's theme writes `data-theme`. Write both
  (`themeKeysOf`) or dark silently falls back to light.
- Acceptance is a **measured** `getComputedStyle` read from the real renderer
  (`apps/desktop/scripts/cds-values-probe.cjs`), not CSS text. Without the evidence file the judge
  skips — skipped is not passed.

## HEAD verification

- `pnpm mutate-verify` measures **HEAD, not the working tree**, in a disposable worktree.
  The change must be committed before this command can verify it. Never run mutation
  tests in the main checkout or bypass the script's isolation guard.
- `pnpm head-cert-check` also checks a commit. Record the measured commit and confirm it
  contains the change before citing either command as evidence for this task.
- Report the checks actually run, real assertion/test counts, failures, skipped or
  unverified items, and whether the evidence covers the working tree or a commit. Split
  verified / unverified / at-risk; correct misjudgements in docs and comments too, not just in chat.
- Report to the owner in Chinese.

## Conversation rail

- One rail, one gap: left rail + 24px gaps pinned by `apps/desktop/tests/conversation-rail.test.ts`;
  the byline strip is an overlay taking no pointer when hidden (`docs/adr/0008-conversation-rail.md`).

## UI polish loop

- Scope: UI / styles / copy only; no business logic, data shapes or IPC unless the task says so.
- Root cause first; one problem per commit; re-shoot, diff `baseline-seed`, explain every delta.
- Pre-commit `pnpm --dir apps/desktop verify` (typecheck + token gate + desktop suite): structure,
  judge anchors and sidebar contracts are invisible to typecheck. Report added / fixed / persisting
  failures vs the true baseline — never a tag already containing this round.
- Judge edits: no deleted cases, per-file `expect` count must not drop, no strict-to-loose rewrites.
  Flag what you cannot prove is not a weakening.
- Read settled values only — a `transition` start value lies. Baselines are `--dev`, never `dist`.
- `DESIGN.md` is the design authority. If an instruction conflicts with a ruling that still meets the
  intent, follow the ruling and say so; stop only when options differ materially. Read its §9
  corrections and §5.5 open items first.
- Never unasked: dark theme, sweeping refactors, deleting unconfirmed directories.
