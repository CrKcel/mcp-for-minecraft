import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

/**
 * Tool framework leaf module. Lives apart from the tool implementations so that
 * tool modules (world/session/survival toolkits) and the registration code can
 * depend on it without any import cycle between the toolkits themselves.
 */

interface ToolDefinitionBase {
  name: string;
  title: string;
  /** One-line summary returned by get_status instead of the full definition. */
  summary: string;
  description: string;
  inputSchema: z.ZodRawShape;
  handler: (args: any, context?: ToolCallContext) => Promise<CallToolResult>;
}

/** Per-call context handed to tool handlers (SDK extra, reduced to what tools use). */
export interface ToolCallContext {
  /** Aborted when the MCP client cancels the request. */
  signal?: AbortSignal;
}

export interface ToolDefinition extends ToolDefinitionBase {
  /**
   * When the tool is disclosed: "always" (default) for the shared building/query
   * toolkit available while a world is loaded, "survival" for tools that only
   * make sense in a survival-family game mode (survival or adventure), "menu"
   * for the world-session toolkit that acts while NO world is loaded (title
   * screen).
   */
  audience?: "always" | "survival" | "menu";
}

export interface ToolSummary {
  name: string;
  title: string;
  summary: string;
}

export function defineTool<S extends z.ZodRawShape>(definition: {
  name: string;
  title: string;
  summary: string;
  description: string;
  inputSchema: S;
  handler: (args: z.infer<z.ZodObject<S>>, context?: ToolCallContext) => Promise<CallToolResult>;
} & Partial<Pick<ToolDefinition, "audience">>): ToolDefinition {
  return definition as ToolDefinition;
}
