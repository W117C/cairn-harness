# Model Context Protocol (MCP) Specification Snapshot — Tools & Error Handling

- Source URL: `https://modelcontextprotocol.io/specification/2025-03-26/server/tools#error-handling`
- Published: `2025-03-26`
- Scope: Normative MCP Server Tool Call Error Contract (`§5.2 Tool Execution Errors`)

## 5.2 Error Handling (Normative)

MCP distinguishes two categories of errors during `tools/call`:

1. **Protocol Errors (JSON-RPC `error` object)**:
   - Returned when the request itself is malformed, the tool name is unknown, arguments fail schema validation at the protocol layer, or an internal server transport failure occurs.
   - Uses standard JSON-RPC error codes such as `-32602` (Invalid params) or `-32603` (Internal error).
2. **Tool Execution Errors (`CallToolResult.isError: true`)**:
   - Returned when the tool was invoked validly at the protocol level, but execution failed (for example, external API timeout, invalid business input, or permission refusal).
   - The server MUST return a normal JSON-RPC `result` payload containing `isError: true` and human/LLM-readable diagnostic text inside `content` (e.g. `[{ "type": "text", "text": "..." }]`).
   - Returning execution errors via `isError: true` allows the model to inspect the failure and self-correct on subsequent turns instead of aborting the JSON-RPC session.
