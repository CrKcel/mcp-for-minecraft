package crkcel.mcpForMinecraft.client.survival.task;

import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.survival.menu.MenuSession;
import crkcel.mcpForMinecraft.client.survival.task.MovementKeys;
import net.minecraft.client.Minecraft;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.world.entity.Entity;

/**
 * What a sustained survival task needs from its owning service: the game, the
 * bridge, the synthetic movement keys, the shared tool menu and the shared
 * argument/entity helpers. Implemented by SurvivalService.
 */
public interface TaskContext {
    Minecraft mc();

    McpWebSocketServer ws();

    MovementKeys keys();

    MenuSession menu();

    long ticks();

    Entity resolveEntity(JsonObject message);

    Direction parseDirection(String name, BlockPos pos, boolean forPlacement);

    BlockPos blockPos(JsonObject message);

    Direction faceTowardPlayer(BlockPos pos);
}
