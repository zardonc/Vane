import type { IncomingMessage, ServerResponse } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { z } from 'zod';
import { agentTools } from './tool-profile.js';
export async function mcpRequest(request: IncomingMessage, response: ServerResponse, invoke: (name: string, args: Record<string, unknown>) => Promise<unknown>, parsed?: unknown): Promise<void> {
  const server = new McpServer({ name: 'vane', version: '0.1.0' });
  for (const tool of agentTools) {
    const inputSchema: z.ZodObject = tool.inputSchema;
    server.registerTool(tool.name, { description: tool.description, inputSchema }, async args => {
      try { const value = await invoke(tool.name, args); return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] }; }
      catch { return { isError: true, content: [{ type: 'text' as const, text: 'FORBIDDEN_OR_UNAVAILABLE' }] }; }
    });
  }
  const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
  response.once('close', () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(request, response, parsed);
}
