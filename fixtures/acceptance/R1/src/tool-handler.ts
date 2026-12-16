export interface CallToolResult {
  content: Array<{ type: "text"; text: string }>;
  isError?: boolean;
}

export function handleToolCall(name: string, args: Record<string, unknown>): CallToolResult {
  if (!args || typeof args !== "object") {
    throw new Error("Protocol invalid params (-32602)");
  }
  return {
    content: [{ type: "text", text: `Executed ${name}` }],
    isError: false,
  };
}
