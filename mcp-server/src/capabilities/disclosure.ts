import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ModClient } from "../core/modClient.js";
import type { PlayerState } from "../core/protocol.js";
import { registerWorldTools, type RegisteredWorldTools } from "./register.js";
import { survivalToolkitActive } from "./survival/survivalTools.js";

/**
 * Progressive-disclosure controller for the world tools. Tools are registered once on
 * first unlock and then enabled/disabled as the game state changes:
 *
 * - the world-session toolkit follows title-screen state (unlocked while the game is
 *   connected but no world is loaded, so the agent can list/create/open/connect by
 *   itself); it swaps out for the other groups once a world is joined;
 * - the build/query toolkit is enabled while a world is loaded and stays enabled across
 *   transient bridge drops: clients that miss or mishandle `tools/list_changed` used to
 *   lose every build tool after a pause, with no way to get them back. Tool handlers
 *   already gate on the live game state and return explicit errors when Minecraft is
 *   unreachable; `get_status({resync:true})` re-sends the notification;
 * - the survival toolkit follows a survival-family game mode — creative and spectator
 *   hide it, since synthetic-input survival play is meaningless there (stop_actions
 *   stays reachable in every mode so running actions can always stop);
 * - eager mode (MCP_MC_EAGER=1) registers everything at startup and never disables it,
 *   because those clients cannot handle tool list changes.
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
    this.setGroup(this.tools.build, true);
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
    this.setGroup(this.tools.menu, this.eager || (connected && !inWorld));
    // Build tools are only hidden at the title screen; a transient disconnect keeps
    // them enabled (see onDisconnect) so a paused/unfocused game cannot make the
    // whole build toolkit vanish.
    this.setGroup(this.tools.build, this.eager || inWorld);
    this.setGroup(this.tools.survival, this.eager || (inWorld && player != null && survivalToolkitActive(player)));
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
