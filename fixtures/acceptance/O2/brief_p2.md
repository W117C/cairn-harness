# Page 2: Key Risks & Mitigations [Source: S2]

Deploying autonomous tool workflows across research and office tasks introduces three operational risks that require explicit architectural safeguards before general availability.

Risk 1 (Silent Truncation & Calculation Drift): Spreadsheet tools capped at 500 lines silently miss tail records unless explicit pagination metadata is surfaced. Mitigation: `read_doc` returns structured continuation cursors and formula tags rather than silent truncation, paired with independent JS formula recalculation.

Risk 2 (Credential & Draft Exfiltration): Research queries and outbound emails can inadvertently leak `.env` secrets or internal drafts. Mitigation: Split coarse auto-approve into 4-tier network permissions, requiring endpoint binding for public search and mandatory per-call human confirmation for irreversible outbound sends.

Risk 3 (Unverified Subagent Merges): Multi-agent workers finishing with exit status `done` may leave failing or stale verification states. Mitigation: Require explicit acceptance gating before merging write workers.
