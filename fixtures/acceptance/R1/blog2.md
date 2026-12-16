# Blog Post: Building Your First Tool Adapter

- Author: Indie AI Notes (non-normative tutorial)
- Published: `2025-05-03`
- URL: `https://indie-notes.local/first-mcp-adapter`

## Practical Suggestions

In quick prototypes, people often return `{ ok: false, message: "..." }` inside plain text without setting any error flag, or treat every error as `-32603`. For cleaner UX, consider logging stack traces locally and returning concise retry hints to the user.
