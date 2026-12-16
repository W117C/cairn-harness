---
name: office-pptx
description: Create, inspect, and validate editable 16:9 PowerPoint (.pptx) decks with text shapes, speaker notes, and layout checks.
---

# Office PPTX Workflow

Use the `office-pptx` MCP tools (`mcp_activate` on `office-pptx/pptx`) when producing or auditing `.pptx` slide decks:

1. **Inspect prior decks**: Run `pptx_inspect` on existing `.pptx` files before revising so prior facts and structure are preserved.
2. **Non-overwrite discipline**: Never overwrite an existing `.pptx` unless `overwrite: true` is explicitly passed; write revised decks to a distinct path.
3. **Editable 16:9 design**:
   - Always produce 16:9 widescreen slides with native editable XML text shapes (`addText` / `rect` / `roundRect`) — never image-only slides.
   - Keep layouts clean and non-overlapping with concise text that fits inside shape bounds.
   - Write source citations and talking points into slide speaker notes (`notes`).
   - Cross-check all metrics against audited tables so zero invented or mismatched numbers appear.
4. **Validate before handoff**: Run `pptx_validate` to confirm 16:9 aspect ratio, slide count, editable text shapes, speaker notes, and zero bounding-box overlaps or text overflows.
