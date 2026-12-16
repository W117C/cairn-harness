---
name: office-docx
description: Create, inspect, and validate editable Word (.docx) reports with headings, TOC, tables, and footer page numbers.
---

# Office DOCX Workflow

Use the `office-docx` MCP tools (`mcp_activate` on `office-docx/docx`) when producing or auditing `.docx` documents:

1. **Inspect existing docs**: Run `docx_inspect` to read headings, tables, TOC status, and footer page numbers before revising.
2. **Non-overwrite discipline**: Never overwrite an existing `.docx` unless `overwrite: true` is explicitly passed; write deliverables to a new path.
3. **Structured OOXML output**:
   - Use real `heading` blocks (`level: 1 | 2 | 3`) rather than plain bold paragraphs so Word's outline and TOC resolve cleanly.
   - Include a `toc` block (`TableOfContents`) for reports and multi-section documents.
   - Use structured `table` blocks with header rows and preserve source citations (`[1]`, `[2]`, ...).
   - Keep `footerPageNumbers: true` so every document includes a `PAGE` field in the footer.
4. **Validate before handoff**: Run `docx_validate` to confirm ZIP/PK integrity, heading styles, TOC presence, table structure, and footer page numbering.
