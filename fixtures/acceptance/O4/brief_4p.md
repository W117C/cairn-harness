# Q3 Platform Upgrade Brief (4-Page Source Material)

## Page 1: Executive Overview
Project Horizon upgrades our local desktop runtime to support unified coding, research, and office workflows. Target completion window is Q3 2026 with zero disruption to existing CLI and desktop users. Key baseline targets: 19 static core tools, <= 2s cold startup, and full offline replayability.

## Page 2: Architecture & Core Deliverables
1. Kernel Delivery Gate: Separate worker execution status from independent verification status.
2. Hierarchical Memory: Support session-only exceptions and explicit user rule overrides with project isolation.
3. Office MCP Trio: Deliver native `.xlsx`, `.docx`, and `.pptx` generation via lazy stdio MCP plugins.

## Page 3: Risks & Operational Controls
- Risk A (Data Loss / Unverified Edits): Mitigated by blocking write-worker merge when verification is failed or stale.
- Risk B (Silent Spreadsheet Truncation): Mitigated by 500-row pagination cursors in `read_doc`.
- Risk C (Secret Exfiltration & Unconfirmed Sends): Mitigated by 4-tier network permissions and per-call outbound confirmation.

## Page 4: Milestones & Ownership
- Phase 1 (Weeks 1–2): Acceptance baseline and kernel convergence.
- Phase 2 (Weeks 3–4): Statistical activation gate, incremental impact graph, and Office plugins.
- Phase 3 (Weeks 5–6): Native Bot/Team registry, macOS `.dmg` packaging, and final release verification.
