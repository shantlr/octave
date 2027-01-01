import { MCP_PROTOCOL_VERSION, McpOverAcpProvider, McpProtocolError, type ClientContext, type McpRequestHandler } from "@agentclientprotocol/sdk/experimental/v2/unstable";
import type { AgentTool } from "@octave/core";
import { toolServer } from "./providers.ts";

const codes = { unknownMethod: -32601, invalidParams: -32602 };
/** Neither the tool nor its description changes while a session is open, and nobody else may keep them. */
const uncached = { ttlMs: 0, cacheScope: "private" };

/**
 * Serves Octave tools over the connection that a session has anyway. There is no program, no port of Octave and no setting of the
 * person involved. The connection belongs to one run, so nobody else can call it, and core scopes access to history.
 */
export class ToolServer {
  readonly #provider = new McpOverAcpProvider();
  readonly #tools: AgentTool[];
  /** The agent has just asked which tools there are. */
  onListed: (() => void) | undefined;

  constructor(...tools: AgentTool[]) {
    this.#tools = tools;
  }

  get handleRequest() {
    return this.#provider.handleRequest;
  }

  /** `sessionId` is not known before the session is open, and nothing can be called before that. */
  register(agent: ClientContext, sessionId: () => string | undefined) {
    return this.#provider.registerServer(agent, {
      name: toolServer,
      handler: this.#handle,
      admit: (request) => {
        // A subagent has a session of its own. It did not get the message of the person, so it cannot report about it.
        if (request.method === "tools/call" && request.requireSession() !== sessionId()) request.rejectSession();
      },
    }).declaration;
  }

  readonly #handle: McpRequestHandler = async ({ method, params }) => {
    switch (method) {
      case "server/discover":
        return { result: { resultType: "complete", ...uncached, supportedVersions: [MCP_PROTOCOL_VERSION], capabilities: { tools: {} } } };
      case "tools/list":
        for (const tool of this.#tools) tool.onOffered();
        this.onListed?.();
        // Codex asks the person first unless a tool says that it destroys nothing and stays on this computer.
        return { result: { resultType: "complete", ...uncached, tools: this.#tools.map(
          ({ name, title, description, inputSchema, readOnly }) => ({
            name, title, description, inputSchema,
            annotations: { readOnlyHint: readOnly ?? false, destructiveHint: false, idempotentHint: name !== "implementation_peers", openWorldHint: false },
          }),
        ) } };
      case "tools/call": {
        const tool = this.#tools.find(({ name }) => params?.["name"] === name);
        if (!tool || !params) throw new McpProtocolError(codes.invalidParams, "Unknown tool");
        // In the background process, the answer comes from Octave and can take a while.
        const { text, isError, image } = await tool.call(params["arguments"]);
        return { result: { resultType: "complete", content: [...(image ? [image] : []), { type: "text", text }], isError } };
      }
      default:
        throw new McpProtocolError(codes.unknownMethod, "Unknown method");
    }
  };
}
