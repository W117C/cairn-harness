---
name: office-xlsx
description: Create, inspect, and formula-verify editable Excel (.xlsx) workbooks with zero overwrite risk.
---

# Office XLSX Workflow

Use the `office-xlsx` MCP tools (`mcp_activate` on `office-xlsx/xlsx`) when producing or auditing `.xlsx` spreadsheets:

1. **Inspect before editing**: Run `xlsx_inspect` on existing `.xlsx` inputs or `read_doc` on CSV/XLSX sources to preserve every row, sheet structure, and anomaly.
2. **Non-overwrite discipline**: Never overwrite an existing source `.xlsx` unless explicitly authorized (`overwrite: true`). Always write new deliverables to a distinct output path.
3. **Preserve real formulas & missing values**:
   - Use `{ "formula": "SUM(clean!D2:D11)", "value": 450 }` for calculated cells rather than hardcoded totals.
   - Keep missing numeric values as `null` — never coerce missing cells to `0`.
   - Separate raw data, cleaned/deduplicated data, and summary/reconciliation sheets when auditing or cleaning tables.
4. **Verify formulas**: Run `xlsx_recalc_and_verify` after writing a workbook to verify formula syntax, detect `#REF!`/`#DIV/0!`/`#VALUE!`/`#NAME?`/`#N/A` errors, and confirm cached values match independent JS recalculation.
