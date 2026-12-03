import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ModClient } from "./modClient.js";
import type { PlayerState } from "./types.js";
import { registerWorldTools, type RegisteredWorldTools } from "../capabilities/build/index.js";
import { survivalToolkitActive } from "../capabilities/survival/survivalTools.js";

/**
 * Progressive-disclosure controller for the world tools. Tools are registered once on
 * first unlock and then enabled/disabled as the game state changes:
 *
 * - the world-session toolkit follows title-screen state (unlocked while the game is
 *   connected but no world is loaded, so the agent can list/create/open/connect by
 *   itself); it swaps out for the other groups once a world is joined;
 * - the build/query toolkit follows world presence (unlocked while a world is loaded);
 * - the survival toolkit additionally requires a survival-family game mode — creative
 *   and spectator hide it, since synthetic-input survival play is meaningless there
 *   (stop_actions stays reachable in every mode so running actions can always stop);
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
    if (!this.eager) {
      this.applyState(undefined, false);
    }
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
