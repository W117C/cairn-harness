# Official Documentation: Deterministic Sandbox Execution (v2.4)

- Source Type: Official Documentation (`official-docs.md`)
- URL: `https://docs.cairn.local/v2.4/sandbox-execution`
- Published: `2026-02-01`
- Normative Claims:
  - The workspace sandbox enforces a strict read-only boundary outside the declared project directory.
  - All write actions emit an append-only audit entry before modifying disk state.
  - Default execution timeout per command is 30 seconds.
