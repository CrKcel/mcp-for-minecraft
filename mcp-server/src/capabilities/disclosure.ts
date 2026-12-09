import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ModClient } from "../core/modClient.js";
import type { PlayerState } from "../core/protocol.js";
import { registerWorldTools, type RegisteredWorldTools } from "./register.js";
import { survivalToolkitActive } from "./survival/survivalTools.js";

/** The player-state subset that decides which tool groups apply. */
type DisclosureState = Pick<PlayerState, "inWorld" | "gameMode" | "creative" | "spectator">;

/**
 * Game-mode-driven disclosure controller. Every world tool is registered once at
 * startup; no get_status call is needed to unlock anything, and nothing is
 * polled. The mod pushes `playerStateChanged` right after the handshake and
 * whenever world membership or the game mode changes; each push re-applies the
 * matching group(s):
 *
 * - menu: title-screen session tools (connected, not in a world);
 * - world: shared in-world tools (perception, player/command, capture, chat,
 *   events, leave_world, stop_actions);
 * - creative: command/creative building tools (run_build_script, edit_terrain,
 *   scripting guide, job tools, palette/validation), enabled only in creative;
 * - survival: survival/adventure tools, enabled in survival-family modes.
 *
 * Spectator mode exposes only the shared in-world set (`world`).
 *
 * Until the first push arrives (startup, game closed) the shared in-world set stays
 * exposed so calls return explicit connection errors. Eager mode (MCP_MC_EAGER=1)
 * enables everything at startup and never changes it.
 */
/**
 * Whether the creative/building toolkit fits the player's current game mode.
 * Uses the explicit gameMode string when the mod reports it; falls back to the
 * creative/spectator flags of older mods. Spectator mode does not receive
 * creative/building tools.
 */
export function creativeToolkitActive(
  player: Pick<PlayerState, "gameMode" | "creative" | "spectator">,
): boolean {
  if (player.gameMode) {
    return player.gameMode === "creative";
  }
  return player.creative === true && !player.spectator;
}

export class DisclosureController {
  private tools: RegisteredWorldTools | null = null;

  constructor(
    private readonly server: McpServer,
    private readonly mod: ModClient,
    private readonly eager = false,
  ) {}

  /**
   * Registers the full tool set, applies the default while the bridge state is
   * unknown, then follows the mod's state pushes. One connection attempt is made
   * so a running game reports its mode immediately; after that the bridge's own
   * reconnect loop keeps the channel alive, and any tool call can also connect
   * lazily.
   */
  start(): void {
    if (this.tools) {
      return;
    }
    this.tools = registerWorldTools(this.server, this.mod);
    this.applyState(undefined);
    if (this.eager) {
      return;
    }
    this.mod.onPlayerStateChanged((state) => {
      this.applyState(state.inWorld ? state : null);
    });
    void this.mod.ensureConnected().catch(() => {
      // Game not running yet: the default set stays exposed and the next tool
      // call (or the handshake push once a connection succeeds) takes over.
    });
  }

  /**
   * Re-sends `notifications/tools/list_changed` with the current enabled set. MCP
   * clients that cached a stale tool list (e.g. after a missed notification while the
   * game was paused) refetch tools/list on this notification.
   */
  resync(): boolean {
    if (!this.tools) {
      return false;
    }
    this.server.sendToolListChanged();
    return true;
  }

  private applyState(state: DisclosureState | null | undefined): void {
    const tools = this.tools;
    if (!tools) {
      return;
    }
    if (this.eager) {
      this.setGroup(tools.menu, true);
      this.setGroup(tools.world, true);
      this.setGroup(tools.creative, true);
      this.setGroup(tools.survival, true);
      return;
    }
    const inWorld = state != null && state.inWorld;
    const creative = inWorld && creativeToolkitActive(state);
    const survival = inWorld && survivalToolkitActive(state);
    // undefined = bridge state unknown: expose the shared set until the mod pushes.
    this.setGroup(tools.menu, state === null);
    this.setGroup(tools.world, inWorld || state === undefined);
    this.setGroup(tools.creative, creative);
    this.setGroup(tools.survival, survival);
  }

  private setGroup(tools: RegisteredTool[], enabled: boolean): void {
    for (const tool of tools) {
      if (tool.enabled === enabled) {
        continue;
      }
      if (enabled) {
        tool.enable();
      } else {
        tool.disable();
      }
    }
  }
}
