import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ModClient } from "../core/modClient.js";
import type { PlayerState } from "../core/protocol.js";
import { registerWorldTools, type RegisteredWorldTools } from "./register.js";
import { survivalToolkitActive } from "./survival/survivalTools.js";

/**
 * Progressive-disclosure controller for the world tools. Tools are registered once on
 * first unlock and then enabled/disabled as the game state changes across four groups:
 *
 * - menu: title-screen session tools (connected, not in a world);
 * - world: shared in-world tools (perception, player/command, capture, chat, events,
 *   leave_world, stop_actions), kept enabled across transient bridge drops;
 * - creative: command/creative building tools (run_build_script, edit_terrain,
 *   scripting guide, job tools, palette/validation), enabled in creative/spectator
 *   and hidden in survival/adventure;
 * - survival: survival/adventure tools, hidden in creative/spectator;
 * - eager mode (MCP_MC_EAGER=1) registers everything at startup and never disables it.
 */
export class DisclosureController {
  private tools: RegisteredWorldTools | null = null;
  private unlocked = false;

  constructor(
    private readonly server: McpServer,
    private readonly mod: ModClient,
    private readonly eager = false,
  ) {}

  /** Eager mode only: register the full tool list at startup, enabled and fixed. */
  startEager(): void {
    if (!this.eager || this.tools) {
      return;
    }
    this.unlocked = true;
    this.tools = registerWorldTools(this.server, this.mod);
    this.setGroup(this.tools.menu, true);
    this.setGroup(this.tools.world, true);
    this.setGroup(this.tools.creative, true);
    this.setGroup(this.tools.survival, true);
  }

  /**
   * get_status reports a reachable game: with a loaded world (player) the build/survival
   * toolkits follow it; with null (title screen) the world-session toolkit takes over.
   */
  onStatusUnlocked(player: PlayerState | null): void {
    this.unlocked = true;
    this.applyState(player, true);
  }

  onDisconnect(): void {
    if (this.eager || !this.tools) {
      return;
    }
    // Keep the build/query toolkit registered across transient bridge drops: dropping
    // it made every build tool disappear for clients that do not process the
    // tools/list_changed notification reliably, and a paused game may not reconnect
    // until the user focuses the window again.
    this.setGroup(this.tools.menu, false);
    this.setGroup(this.tools.survival, false);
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

  onReconnect(): void {
    if (this.eager || !this.unlocked) {
      return;
    }
    // The bridge is back; re-check the game state (title screen or world) before
    // restoring tools.
    this.mod
      .getPlayerState()
      .then((player) => {
        this.applyState(player.inWorld ? player : null, true);
      })
      .catch(() => {
        // stay hidden; the next get_status re-evaluates
      });
  }

  private applyState(player: PlayerState | null | undefined, connected: boolean): void {
    if (!this.tools) {
      if (!connected) {
        return;
      }
      this.tools = registerWorldTools(this.server, this.mod);
    }
    const inWorld = connected && player != null && player.inWorld;
    const survival = inWorld && player != null && survivalToolkitActive(player);
    const creative = inWorld && !survival;
    this.setGroup(this.tools.menu, this.eager || (connected && !inWorld));
    this.setGroup(this.tools.world, this.eager || inWorld);
    this.setGroup(this.tools.creative, this.eager || creative);
    this.setGroup(this.tools.survival, this.eager || survival);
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
