import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { labDistance, parseHex } from "./color.js";
import type { ModClient } from "./modClient.js";
import { runBuildScript } from "./sandbox.js";
import type { Palette, PaletteEntry, PlayerState } from "./types.js";

const SCRIPTING_GUIDE = `Write JavaScript. Globals: b (builder), palette, player, console.

Coordinates are absolute block integers. Start from b.origin() (player's block position) or b.at(x, y, z).
Vectors: b.at(x,y,z), .add(dx,dy,dz), .above(n), .below(n), .north/.south/.east/.west(n).

Builder:
  b.set(pos, block)
  b.box(from, to, block) / b.fill(from, to, block)   solid cuboid
  b.hollow(from, to, block)                          hollow shell
  b.walls(from, to, block)                           4 vertical walls
  b.line(from, to, block)                            3D line
  b.sphere(center, radius, block) or b.sphere({center, radius, block, hollow:true})
  b.cylinder({base, radius, height, block, axis:"y", hollow:false})
  b.replace(from, to, match, block)                  recolour already-recorded blocks in a region; match = block string, "prefix:*", array, or true
  b.clear(from, to)                                  fill with air
  b.count(); b.log("...")

Blocks: "oak_planks" or "minecraft:oak_planks"; properties allowed: "oak_stairs[facing=north,half=bottom]".

Palette (nearest colour uses CIELAB):
  palette.nearest("#c8b28a", {category:"planks"}) -> block id
  palette.find(hex, {k:8, category?, tag?}) -> [{id, hex, category, tags, distance}]
  palette.byTag("minecraft:wool"); palette.byCategory("concrete"); palette.categories(); palette.random({category:"wool"})

player: {x,y,z,eyeY,yaw,pitch,dimension,creative,opLevel,strategy,reach,block:{x,y,z}}
strategy: "direct" (singleplayer), "command" (op /fill), "emulated" (creative placement, only within reach).

Example:
  const o = b.origin();
  const wall = palette.nearest("#d8c8a8", {category:"planks"});
  b.box(o, o.add(11, 0, 11), "stone_bricks");
  b.walls(o.add(2,1,2), o.add(9,4,9), wall);
  b.clear(o.add(3,1,3), o.add(8,3,8));
  b.sphere(o.add(6,7,6), 2, "glass");`;

const textResult = (value: unknown): CallToolResult => ({
  content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }],
});

const errorResult = (message: string): CallToolResult => ({
  isError: true,
  content: [{ type: "text", text: message }],
});

function requireWorld(player: PlayerState): string | null {
  if (!player.inWorld) {
    return "Not in a world. Join a singleplayer world or a server first.";
  }
  if (!player.creative && (player.opLevel ?? 0) < 2) {
    return "This mod needs creative mode (or op level 2 for command placement) to build.";
  }
  return null;
}

function filterPalette(palette: Palette, category?: string, tag?: string): PaletteEntry[] {
  const normalizedTag = tag && !tag.includes(":") ? `minecraft:${tag}` : tag;
  return palette.blocks.filter(
    (entry) => (!category || entry.category === category) && (!normalizedTag || entry.tags.includes(normalizedTag)),
  );
}

function categorySummary(palette: Palette): Array<{ name: string; count: number }> {
  const counts = new Map<string, number>();
  for (const entry of palette.blocks) {
    counts.set(entry.category, (counts.get(entry.category) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count);
}

interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: z.ZodRawShape;
  handler: (args: any) => Promise<CallToolResult>;
}

interface ToolSummary {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

function defineTool<S extends z.ZodRawShape>(definition: {
  name: string;
  title: string;
  description: string;
  inputSchema: S;
  handler: (args: z.infer<z.ZodObject<S>>) => Promise<CallToolResult>;
}): ToolDefinition {
  return definition as ToolDefinition;
}

function worldToolDefinitions(mod: ModClient): ToolDefinition[] {
  return [
    defineTool({
      name: "run_build_script",
      title: "Run building script",
      description:
        "Build in Minecraft by writing JavaScript. The script records blocks with the b builder and the game places them " +
        "(directly in singleplayer, /fill when opped, emulated creative placement otherwise). " +
        "Blocks outside the player's reach are skipped in emulated mode. Use capture_view afterwards to verify visually.\n\n" +
        SCRIPTING_GUIDE,
      inputSchema: {
        script: z.string().describe("JavaScript source using b, palette and player"),
        dryRun: z.boolean().optional().describe("Only execute the script and return statistics, do not place blocks"),
        scriptTimeoutSeconds: z.number().int().min(1).max(60).optional().describe("Sandbox execution limit (default 5)"),
        jobTimeoutSeconds: z.number().int().min(1).max(1800).optional().describe("How long to wait for placement (default 120)"),
        maxOps: z.number().int().min(1).max(2_000_000).optional().describe("Block operation cap (default 500000)"),
      },
      async handler(args) {
        try {
          await mod.ensureConnected();
          const player = await mod.getPlayerState();
          const worldError = requireWorld(player);
          if (worldError) {
            return errorResult(worldError);
          }
          const palette = await mod.getPalette();
          let result;
          try {
            result = runBuildScript(args.script, {
              player,
              palette,
              timeoutMs: (args.scriptTimeoutSeconds ?? 5) * 1000,
              maxOps: args.maxOps ?? 500_000,
            });
          } catch (error) {
            return errorResult(`Script failed: ${(error as Error).message}`);
          }
          if (result.ops.length === 0) {
            return textResult({ message: "The script produced no blocks.", logs: result.logs });
          }
          if (args.dryRun) {
            return textResult({
              dryRun: true,
              blocks: result.ops.length,
              strategy: player.strategy,
              sample: result.ops.slice(0, 10),
              logs: result.logs,
            });
          }
          const job = await mod.runJob(result.ops, (args.jobTimeoutSeconds ?? 120) * 1000);
          const response: Record<string, unknown> = {
            ...job,
            requestedBlocks: result.ops.length,
            logs: result.logs,
          };
          if (job.status === "running") {
            response.hint = "Placement continues in-game. Call get_status to follow progress; call cancel_job to stop.";
          } else if (job.strategy === "emulated" && (job.skipped ?? 0) > 0) {
            response.hint =
              "Emulated placement is limited to the player's reach; skipped blocks were too far away. " +
              "Move closer, or build in sections.";
          }
          return textResult(response);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "get_palette",
      title: "Get block palette",
      description:
        "Returns blocks with their average texture colour, category and tags, extracted at runtime from vanilla + installed mods + resource packs. " +
        "Use category/tag filters to keep the list small; use find_blocks_by_color for colour search.",
      inputSchema: {
        category: z.string().optional().describe("e.g. wool, concrete, planks, terracotta, stone, other"),
        tag: z.string().optional().describe("Block tag, e.g. minecraft:wool"),
        limit: z.number().int().min(1).max(1000).optional().describe("Max entries (default 100)"),
      },
      async handler(args) {
        try {
          const palette = await mod.getPalette();
          const filtered = filterPalette(palette, args.category, args.tag).sort((a, b) => a.id.localeCompare(b.id));
          return textResult({
            totalBlocks: palette.blocks.length,
            matched: filtered.length,
            categories: categorySummary(palette),
            blocks: filtered.slice(0, args.limit ?? 100),
          });
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "find_blocks_by_color",
      title: "Find blocks by color",
      description: "Finds the blocks whose average texture colour is closest to a hex colour (CIELAB distance).",
      inputSchema: {
        hex: z.string().describe("Target colour, e.g. #ff8800"),
        k: z.number().int().min(1).max(50).optional().describe("Number of results (default 8)"),
        category: z.string().optional(),
        tag: z.string().optional(),
      },
      async handler(args) {
        try {
          const target = parseHex(args.hex);
          const palette = await mod.getPalette();
          const scored = filterPalette(palette, args.category, args.tag)
            .map((entry) => ({ ...entry, distance: labDistance(target, parseHex(entry.hex)) }))
            .sort((a, b) => a.distance - b.distance)
            .slice(0, args.k ?? 8)
            .map((entry) => ({
              id: entry.id,
              hex: entry.hex,
              category: entry.category,
              distance: Number(entry.distance.toFixed(2)),
            }));
          return textResult({ target: args.hex, results: scored });
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "get_player_state",
      title: "Get player state",
      description: "Position, dimension, view angles, game mode, permission level and the active placement strategy.",
      inputSchema: {},
      async handler() {
        try {
          return textResult(await mod.getPlayerState());
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "capture_view",
      title: "Capture a view",
      description:
        "Takes a screenshot through a detached freecam (the player's position and view are NOT changed). " +
        "Defaults to the player's eye position and view. Provide lookAt to aim at a point, or pos+yaw/pitch explicitly. " +
        "Use this to visually verify a build.",
      inputSchema: {
        pos: z.tuple([z.number(), z.number(), z.number()]).optional().describe("Camera position [x,y,z]"),
        lookAt: z.tuple([z.number(), z.number(), z.number()]).optional().describe("Point to look at [x,y,z]"),
        yaw: z.number().optional().describe("Camera yaw in degrees (0 = +Z, 90 = -X)"),
        pitch: z.number().optional().describe("Camera pitch in degrees"),
      },
      async handler(args) {
        try {
          const player = await mod.getPlayerState();
          if (!player.inWorld) {
            return errorResult("Not in a world.");
          }
          const eye: [number, number, number] = args.pos ?? [player.x ?? 0, player.eyeY ?? (player.y ?? 0) + 1.6, player.z ?? 0];
          let yaw = args.yaw ?? player.yaw ?? 0;
          let pitch = args.pitch ?? player.pitch ?? 0;
          if (args.lookAt) {
            const dx = args.lookAt[0] - eye[0];
            const dy = args.lookAt[1] - eye[1];
            const dz = args.lookAt[2] - eye[2];
            const horizontal = Math.sqrt(dx * dx + dz * dz);
            yaw = (Math.atan2(-dx, dz) * 180) / Math.PI;
            pitch = (-Math.atan2(dy, horizontal) * 180) / Math.PI;
          }
          const shot = await mod.screenshot({ pos: eye, yaw, pitch });
          return {
            content: [
              { type: "image" as const, data: shot.pngBase64, mimeType: "image/png" },
              {
                type: "text" as const,
                text: JSON.stringify({
                  width: shot.width,
                  height: shot.height,
                  position: eye.map((value) => Number(value.toFixed(2))),
                  yaw: Number(yaw.toFixed(2)),
                  pitch: Number(pitch.toFixed(2)),
                }),
              },
            ],
          };
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "undo_last_job",
      title: "Undo last build",
      description:
        "Restores the block states captured before the most recent build job (best effort on servers; reach-limited in emulated mode).",
      inputSchema: {},
      async handler() {
        try {
          const result = await mod.undo(180000);
          return textResult(result);
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),

    defineTool({
      name: "cancel_job",
      title: "Cancel build job",
      description: "Stops the active build job (and clears queued jobs). Omit jobId to cancel whatever is running.",
      inputSchema: {
        jobId: z.string().optional(),
      },
      async handler(args) {
        try {
          const ok = await mod.cancel(args.jobId);
          return textResult({ cancelled: ok });
        } catch (error) {
          return errorResult((error as Error).message);
        }
      },
    }),
  ];
}

export function registerWorldTools(server: McpServer, mod: ModClient): RegisteredTool[] {
  return worldToolDefinitions(mod).map((tool) =>
    server.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.inputSchema },
      (args) => tool.handler(args),
    ),
  );
}

function describeWorldTools(mod: ModClient): ToolSummary[] {
  return worldToolDefinitions(mod).map((tool) => {
    const { $schema, ...inputSchema } = z.toJSONSchema(z.object(tool.inputSchema));
    return {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema: inputSchema as Record<string, unknown>,
    };
  });
}

const OFFLINE_HINT =
  "Minecraft is not reachable. Start the game with the mcp-for-minecraft mod, enter a world, " +
  "then call get_status again.";

export function registerStatusTool(
  server: McpServer,
  mod: ModClient,
  enableWorldTools: () => void,
  eagerTools = false,
): void {
  server.registerTool(
    "get_status",
    {
      title: "Get bridge status",
      description: eagerTools
        ? "Checks whether Minecraft is running and whether a world is loaded. " +
          "All tools are registered at startup, so no unlocking step is needed; this only reports readiness."
        : "Call this first. Checks whether Minecraft is running and whether a world is loaded. " +
          "Once both are true it enables the remaining tools and returns their full definitions. " +
          "Otherwise it says what the user needs to do; the other tools stay hidden until then.",
      inputSchema: {},
    },
    async () => {
      const status: Record<string, unknown> = {
        connected: false,
        inWorld: false,
        toolsEnabled: eagerTools,
        toolMode: eagerTools ? "eager" : "progressive",
      };
      try {
        await mod.ensureConnected();
        status.connected = true;
        status.bridge = mod.info;
        const player = await mod.getPlayerState();
        status.player = player;
        status.inWorld = player.inWorld;
        if (!player.inWorld) {
          status.hint =
            "Minecraft is running, but no world is loaded. Join a singleplayer world or a server, " +
            "then call get_status again.";
          return textResult(status);
        }
        enableWorldTools();
        status.toolsEnabled = true;
        if (!player.creative && (player.opLevel ?? 0) < 2) {
          status.warning = "Building requires creative mode or op level 2.";
        }
        status.tools = describeWorldTools(mod);
        status.hint = "The tools listed above are now enabled.";
        return textResult(status);
      } catch (error) {
        status.error = (error as Error).message;
        status.hint = OFFLINE_HINT;
        return textResult(status);
      }
    },
  );
}
