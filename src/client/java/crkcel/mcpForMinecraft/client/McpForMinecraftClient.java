package crkcel.mcpForMinecraft.client;

import crkcel.mcpForMinecraft.client.camera.FreecamController;
import crkcel.mcpForMinecraft.client.camera.ScreenshotService;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.net.MessageRouter;
import crkcel.mcpForMinecraft.client.palette.PaletteService;
import crkcel.mcpForMinecraft.client.util.GamePauseGuard;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientLifecycleEvents;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.networking.v1.ClientPlayConnectionEvents;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.Minecraft;

import java.nio.file.Path;

public class McpForMinecraftClient implements ClientModInitializer {
    @Override
    public void onInitializeClient() {
        Minecraft mc = Minecraft.getInstance();
        Path configDir = FabricLoader.getInstance().getConfigDir().resolve("mcp-for-minecraft");

        McpWebSocketServer server = new McpWebSocketServer();
        PaletteService palette = new PaletteService(mc, configDir);
        GamePauseGuard pauseGuard = new GamePauseGuard(mc);
        ScreenshotService screenshots = new ScreenshotService(mc, server, pauseGuard, configDir);
        MessageRouter router = new MessageRouter(mc, server, palette, screenshots, pauseGuard);
        server.setRouter(router);
        server.start();

        ClientTickEvents.END_CLIENT_TICK.register(client -> router.tick());
        ClientPlayConnectionEvents.JOIN.register((handler, sender, client) -> {
            palette.reset();
            palette.startIfNeeded();
        });
        ClientPlayConnectionEvents.DISCONNECT.register((handler, client) -> router.onGameDisconnect());
        ClientLifecycleEvents.CLIENT_STOPPING.register(client -> {
            screenshots.abort();
            router.onGameDisconnect();
            FreecamController.setActive(false);
            pauseGuard.forceRelease();
            palette.shutdown();
            try {
                server.stop(1000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
    }
}
