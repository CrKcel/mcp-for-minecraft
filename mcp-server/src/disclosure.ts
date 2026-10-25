import type { McpServer, RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ModClient } from "./modClient.js";
import type { PlayerState } from "./types.js";
import { registerWorldTools, type RegisteredWorldTools } from "./tools.js";
import { survivalToolkitActive } from "./survivalTools.js";

/**
 * Progressive-disclosure controller for the world tools. Tools are registered once on
 * first unlock and then enabled/disabled as the game state changes:
 *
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
    this.setGroup(this.tools.build, true);
    this.setGroup(this.tools.survival, true);
  }

  /** get_status reports a reachable game with a loaded world; re-applies disclosure. */
  onStatusUnlocked(player: PlayerState): void {
    this.unlocked = true;
    this.apply(player);
  }

  onDisconnect(): void {
    if (!this.eager) {
      this.apply(null);
    }
  }

  onReconnect(): void {
    if (this.eager || !this.unlocked) {
      return;
    }
    // The bridge is back; re-check the world and game mode before restoring tools.
    this.mod
      .getPlayerState()
      .then((player) => {
        if (player.inWorld) {
          this.apply(player);
        }
      })
      .catch(() => {
        // stay hidden; the next get_status re-evaluates
      });
  }

  private apply(player: PlayerState | null): void {
    if (!this.tools) {
      if (!player) {
        return;
      }
      this.tools = registerWorldTools(this.server, this.mod);
    }
    this.setGroup(this.tools.build, player !== null || this.eager);
    this.setGroup(
      this.tools.survival,
      this.eager || (player !== null && survivalToolkitActive(player)),
    );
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
