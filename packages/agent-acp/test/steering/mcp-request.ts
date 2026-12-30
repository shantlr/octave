import type { Frame } from "./listen.ts";

/** One request to a server of tools that an adapter opened for its agent, as both agents send it. */
export async function requestTools(url: string, headers: Record<string, string> = {}, method: string, params: Frame = {}, meta: Frame = {}) {
  const version = "2026-07-28";
  const response = await fetch(url, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": version, "Mcp-Method": method, ...(typeof params["name"] === "string" && { "Mcp-Name": params["name"] }) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientCapabilities": {}, ...meta } } }),
  });
  return response.text();
}
