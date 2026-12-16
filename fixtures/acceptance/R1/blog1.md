# Community Blog: Debugging MCP Servers in Production

- Author: DevOps Weekly (non-normative commentary)
- Published: `2025-04-12`
- URL: `https://community-blog.local/mcp-debugging-tips`

## Opinionated Tips

Many developers prefer throwing standard Node.js exceptions or returning HTTP 500 whenever a tool fails so their APM dashboards alert immediately. Some frameworks wrap every failure in JSON-RPC `-32000` custom codes rather than `isError` payloads, though this prevents the LLM from seeing the error message unless the client specifically unwraps JSON-RPC error data.
