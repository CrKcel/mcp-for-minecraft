package crkcel.mcpForMinecraft.client.camera;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.mojang.blaze3d.platform.NativeImage;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import net.minecraft.client.Minecraft;
import net.minecraft.client.Screenshot;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.world.phys.Vec3;
import org.java_websocket.WebSocket;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;

/**
 * Renders one frame through a detached camera and returns it as PNG without
 * moving the player or their view.
 */
public final class ScreenshotService {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/screenshot");

    private final Minecraft mc;
    private final McpWebSocketServer server;
    private final Path tempDir;
    private Pending pending;

    public ScreenshotService(Minecraft mc, McpWebSocketServer server, Path configDir) {
        this.mc = mc;
        this.server = server;
        this.tempDir = configDir.resolve("tmp");
    }

    public void request(WebSocket connection, String requestId, JsonObject message) {
        mc.execute(() -> {
            if (pending != null) {
                server.send(connection, error(requestId, "a screenshot is already in progress"));
                return;
            }
            LocalPlayer player = mc.player;
            if (player == null || mc.level == null) {
                server.send(connection, error(requestId, "not in a world"));
                return;
            }
            Vec3 position = player.getEyePosition();
            float yaw = player.getYRot();
            float pitch = player.getXRot();
            if (message.has("pos")) {
                JsonArray pos = message.getAsJsonArray("pos");
                position = new Vec3(pos.get(0).getAsDouble(), pos.get(1).getAsDouble(), pos.get(2).getAsDouble());
            }
            if (message.has("yaw")) {
                yaw = message.get("yaw").getAsFloat();
            }
            if (message.has("pitch")) {
                pitch = message.get("pitch").getAsFloat();
            }
            Screen previousScreen = mc.gui.screen();
            if (previousScreen != null) {
                mc.gui.setScreen(null);
            }
            pending = new Pending(connection, requestId, position, yaw, pitch, 2, previousScreen);
        });
    }
    public void tick() {
        Pending current = pending;
        if (current == null || current.capturing) {
            return;
        }
        if (--current.ticks > 0) {
            return;
        }
        current.capturing = true;
        try {
            Screenshot.takeScreenshot(mc.gameRenderer.mainRenderTarget(), image -> onImage(current, image));
        } catch (Throwable t) {
            LOGGER.error("screenshot failed", t);
            finish(current);
            server.send(current.connection, error(current.requestId, "screenshot failed: " + t.getMessage()));
        }
    }

    private void onImage(Pending request, NativeImage image) {
        try {
            Path file = tempDir.resolve("capture-" + System.nanoTime() + ".png");
            Files.createDirectories(tempDir);
            try {
                image.writeToFile(file);
                byte[] png = Files.readAllBytes(file);
                JsonObject result = new JsonObject();
                result.addProperty("type", "screenshotResult");
                result.addProperty("requestId", request.requestId);
                result.addProperty("pngBase64", Base64.getEncoder().encodeToString(png));
                result.addProperty("width", image.getWidth());
                result.addProperty("height", image.getHeight());
                server.send(request.connection, result);
            } finally {
                Files.deleteIfExists(file);
            }
        } catch (Throwable t) {
            LOGGER.error("failed to encode screenshot", t);
            server.send(request.connection, error(request.requestId, "screenshot encoding failed: " + t.getMessage()));
        } finally {
            image.close();
            finish(request);
        }
    }

    private void finish(Pending request) {
        FreecamController.setActive(request.previousActive);
        if (request.previousActive) {
            FreecamController.setPose(request.previousPosition, request.previousYaw, request.previousPitch);
        }
        if (request.previousScreen != null && mc.gui.screen() == null) {
            mc.gui.setScreen(request.previousScreen);
        }
        pending = null;
    }

    private static JsonObject error(String requestId, String message) {
        JsonObject error = new JsonObject();
        error.addProperty("type", "screenshotError");
        error.addProperty("requestId", requestId);
        error.addProperty("message", message);
        return error;
    }

    private final class Pending {
        final WebSocket connection;
        final String requestId;
        final Vec3 position;
        final float yaw;
        final float pitch;
        final boolean previousActive;
        final Vec3 previousPosition;
        final float previousYaw;
        final float previousPitch;
        int ticks;
        boolean capturing;
        final Screen previousScreen;

        Pending(WebSocket connection, String requestId, Vec3 position, float yaw, float pitch, int ticks, Screen previousScreen) {
            this.connection = connection;
            this.requestId = requestId;
            this.position = position;
            this.yaw = yaw;
            this.pitch = pitch;
            this.ticks = ticks;
            this.previousScreen = previousScreen;
            this.previousActive = FreecamController.isActive();
            this.previousPosition = FreecamController.position();
            this.previousYaw = FreecamController.yaw();
            this.previousPitch = FreecamController.pitch();
            FreecamController.setPose(position, yaw, pitch);
            FreecamController.setActive(true);
        }
    }
}
