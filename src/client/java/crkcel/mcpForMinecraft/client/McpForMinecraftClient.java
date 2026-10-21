package crkcel.mcpForMinecraft.client;

import crkcel.mcpForMinecraft.client.camera.FreecamController;
import crkcel.mcpForMinecraft.client.camera.ScreenshotService;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.net.MessageRouter;
import crkcel.mcpForMinecraft.client.palette.PaletteService;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientLifecycleEvents;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.networking.v1.ClientPlayConnectionEvents;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.Minecraft;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.nio.file.Path;

public class McpForMinecraftClient implements ClientModInitializer {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft");

    @Override
    public void onInitializeClient() {
        Minecraft mc = Minecraft.getInstance();
        Path configDir = FabricLoader.getInstance().getConfigDir().resolve("mcp-for-minecraft");

        String token = McpConfig.loadOrCreateToken(configDir);
        McpWebSocketServer server = new McpWebSocketServer(token);
        PaletteService palette = new PaletteService(mc, configDir);
        ScreenshotService screenshots = new ScreenshotService(mc, server, configDir);
        MessageRouter router = new MessageRouter(mc, server, palette, screenshots);
        server.setRouter(router);
        server.start();

        ClientTickEvents.END_CLIENT_TICK.register(client -> router.tick());
        ClientPlayConnectionEvents.JOIN.register((handler, sender, client) -> {
            palette.reset();
            palette.startIfNeeded();
        });
        ClientPlayConnectionEvents.DISCONNECT.register((handler, client) -> router.onDisconnect());
        ClientLifecycleEvents.CLIENT_STOPPING.register(client -> {
            FreecamController.setActive(false);
            palette.shutdown();
            try {
                server.stop(1000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        LOGGER.info("MCP bridge token: {}", configDir.resolve("token"));
    }
}
