import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ModClient } from "../core/modClient.js";
import { sessionToolDefinitions } from "./session/sessionTools.js";
import { survivalToolDefinitions } from "./survival/survivalTools.js";
import type { ToolDefinition, ToolSummary } from "../shared/toolkit.js";
import { buildToolDefinitions } from "./build/buildTool.js";
import { captureToolDefinitions } from "./perception/captureTool.js";
import { chatToolDefinitions } from "./chat/chatTools.js";
import { eventToolDefinitions } from "./events/eventTools.js";
import { guideToolDefinitions } from "./build/guide.js";
import { jobControlToolDefinitions, jobHistoryToolDefinitions } from "./build/jobTools.js";
import { paletteToolDefinitions } from "./perception/paletteTool.js";
import { playerToolDefinitions } from "./perception/playerTool.js";
import { queryToolDefinitions } from "./perception/queryTools.js";
import { terrainToolDefinitions } from "./build/terrainTool.js";

/** All world tools in their original registration order (session → build/query → survival). */
function worldToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    // World-session toolkit (title screen: save list, create/open/connect; leave_world is in-world)
    ...sessionToolDefinitions(mod),
    ...buildToolDefinitions(mod),
    ...terrainToolDefinitions(mod),
    ...guideToolDefinitions(mod),
    ...jobHistoryToolDefinitions(mod),
    ...queryToolDefinitions(mod),
    ...paletteToolDefinitions(mod),
    ...playerToolDefinitions(mod),
    ...captureToolDefinitions(mod),
    ...jobControlToolDefinitions(mod),
    // Reactive toolkit (chat and game events; in-world, every game mode)
    ...chatToolDefinitions(mod),
    ...eventToolDefinitions(mod),
    // Survival-mode toolkit (movement, combat, inventory, digging, item use)
    ...survivalToolDefinitions(mod),
  ];
}

/** World tools split by disclosure audience: menu, shared in-world, creative build, and survival. */
export interface RegisteredWorldTools {
  menu: RegisteredTool[];
  world: RegisteredTool[];
  creative: RegisteredTool[];
  survival: RegisteredTool[];
}

export function registerWorldTools(server: McpServer, mod: ModClient): RegisteredWorldTools {
  const registered: RegisteredWorldTools = { menu: [], world: [], creative: [], survival: [] };
  for (const tool of worldToolDefinitions(mod)) {
    const handle = server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.inputSchema },
      (args, extra) => tool.handler(args, { signal: extra?.signal }),
    );
    if (tool.audience === "menu") {
      registered.menu.push(handle);
    } else if (tool.audience === "creative") {
      registered.creative.push(handle);
    } else if (tool.audience === "survival") {
      registered.survival.push(handle);
    } else {
      registered.world.push(handle);
    }
  }
  return registered;
}

/**
 * One-line summaries of the world tools filtered by audience group.
 */
export function describeWorldTools(
  mod: ModClient,
  options: { creative?: boolean; survival?: boolean; menuOnly?: boolean } = {},
): ToolSummary[] {
  const includeCreative = options.creative ?? true;
  const includeSurvival = options.survival ?? true;
  return worldToolDefinitions(mod)
    .filter((tool) => {
      if (options.menuOnly) {
        return tool.audience === "menu";
      }
      if (tool.audience === "menu") {
        return false;
      }
      if (tool.audience === "creative" && !includeCreative) {
        return false;
      }
      if (tool.audience === "survival" && !includeSurvival) {
        return false;
      }
      return true;
    })
    .map((tool) => ({
      name: tool.name,
      title: tool.title,
      summary: tool.summary,
    }));
}
