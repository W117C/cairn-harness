# Research Report Draft: Local-First Desktop Agent Harnesses

## 1. Executive Summary

Local-first desktop agent harnesses run directly on the user's workstation rather than delegating workspace state to remote multi-tenant sandboxes. This architecture offers three decisive advantages for engineering, research, and office productivity workflows: deterministic access to local repositories and files, verifiable append-only audit logs, and strict client-side enforcement of credential and outbound boundaries [1]. At the same time, running on consumer hardware introduces distinct engineering challenges around prompt prefix stability, tool catalog scaling, memory hygiene across multi-session tasks, and native document interoperability.

This report synthesizes our comparative analysis across four core subsystems: event-sourced execution logs, hierarchical session memory, dynamic tool discovery, and structured office document generation. Across all four subsystems, the unifying design principle is **explicit state over implicit inference**—failures, truncations, permission boundaries, and verification gaps must be surfaced as structured signals rather than silently coerced into apparent success [2].

## 2. Event-Sourced Execution and Replay Determinism

Traditional agent loops mutate an in-memory message array in place, making post-hoc debugging, session rewinding, and crash recovery brittle. By contrast, an append-only JSONL event log preserves every user message, tool call, tool result, and verification verdict verbatim with 1-based line identifiers [1]. Projections such as `projectContext()` reconstruct provider-specific message sequences—for example, restoring tool-call and tool-result adjacency or filtering historical reasoning tokens—without altering the underlying log.

Maintaining verbatim replay ensures that session forks remain lightweight pointers (`{ parent, boundary }`) rather than expensive event copies. When subagents participate in parallel execution, separating raw worker completion (`done`) from independent delivery acceptance (`verified`, `failed`, `stale`, `absent`) prevents unverified or conflicting edits from entering the main workspace undetected [3].

## 3. Hierarchical Memory and Multi-Session Constraints

Long-lived projects span multiple sessions where user instructions evolve. A persistent memory store that treats all rules uniformly suffers from two failure modes: temporary one-off exceptions leak permanently into future sessions, and newer corrections fail to supersede stale preferences. Separating memory into explicit tiers—ephemeral intra-session exceptions (`lifetime: "session"`), explicit same-scope overrides (`op: "override"`), personal preferences, and statistical lessons—resolves both failure modes while preserving provenance timestamps [2].

Strict canonical workspace keying guarantees that preferences learned in one project never bleed into unrelated repositories. Pause, revoke, and delete controls must filter injection surfaces immediately so revoked rules never influence subsequent turns.

## 4. Tool Catalog Scaling and Office Interoperability

As plugin ecosystems grow beyond a few dozen tools, injecting every JSON schema directly into the initial system prompt inflates input token cost and degrades KV-cache hit rates. Lazy MCP plugin activation (`ADR 0006`) keeps the base tool surface compact while allowing `tool_search` to scan catalogs of 1,000+ entries using token and CJK bigram matching [4].

For office deliverables (`.xlsx`, `.docx`, `.pptx`), visual screenshots or plain-text dumps destroy editability and hide calculation errors. Real OOXML archives with live spreadsheet formulas, editable PowerPoint text shapes and speaker notes, and structured Word headings, tables of contents, and page numbers allow human reviewers to inspect, modify, and re-save deliverables without friction. Furthermore, paginated readers like `read_doc` must surface explicit continuation cursors beyond 500 rows so tail records are never silently dropped [4].

## 5. Summary Conclusions Table

| Dimension | Recommended Mechanism | Verified Benefit |
|---|---|---|
| Audit & Replay | Append-only JSONL log + pure `projectContext` projection | Byte-identical replay and deterministic crash recovery [1][3] |
| Multi-Session Memory | Session-scoped exceptions + `op: "override"` + workspace keying | Zero cross-project leak and clean rule precedence [2] |
| Office & Tool Scale | Lazy MCP activation + real OOXML + 500-row pagination cursors | Zero idle schema overhead and full document editability [4] |

## 6. References

[1] Cairn Architecture Decision Record ADR-0005: Log-Structural Records and Verbatim Replay (2026).
[2] Cairn Stage 0 Architecture Review & Implementation Plan, §3–§4 Memory and Permission Boundaries (2026).
[3] Subagent Delivery Acceptance Specification: 4-State Verification Contract (2026).
[4] Cairn Architecture Decision Record ADR-0006: Lazy Office MCP Activation and Document Pagination (2026).
