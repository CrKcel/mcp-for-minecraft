package crkcel.mcpForMinecraft.client.camera;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.mojang.blaze3d.platform.NativeImage;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.util.Blocks;
import crkcel.mcpForMinecraft.client.util.GamePauseGuard;
import net.minecraft.client.Minecraft;
import net.minecraft.client.Screenshot;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.Vec3;
import org.java_websocket.WebSocket;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.List;

/**
 * Renders one frame through a detached camera and returns it as PNG without
 * moving the player or their view.
 */
public final class ScreenshotService {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/screenshot");
    private static final int MIN_MAX_WIDTH = 64;
    private static final int MAX_MAX_WIDTH = 8192;
    private static final int MIN_FOV = 30;
    private static final int MAX_FOV = 110;

    private final Minecraft mc;
    private final McpWebSocketServer server;
    private final GamePauseGuard pauseGuard;
    private final Path tempDir;
    private Pending pending;

    public ScreenshotService(Minecraft mc, McpWebSocketServer server, GamePauseGuard pauseGuard, Path configDir) {
        this.mc = mc;
        this.server = server;
        this.pauseGuard = pauseGuard;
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
            boolean wasPaused = mc.isPaused();
            boolean windowActive = mc.isWindowActive();
            boolean serverPaused = isServerPaused();
            int settleTicks = wasPaused ? 8 : 4;
            if (message.has("settleTicks")) {
                try {
                    settleTicks = Math.max(1, Math.min(20, message.get("settleTicks").getAsInt()));
                } catch (RuntimeException ignored) {
                    // keep the default
                }
            }
            int maxWidth = 0;
            if (message.has("maxWidth")) {
                try {
                    maxWidth = message.get("maxWidth").getAsInt();
                    if (maxWidth > 0) {
                        maxWidth = Math.max(MIN_MAX_WIDTH, Math.min(MAX_MAX_WIDTH, maxWidth));
                    } else {
                        maxWidth = 0;
                    }
                } catch (RuntimeException ignored) {
                    maxWidth = 0;
                }
            }

            Vec3 position = player.getEyePosition();
            float yaw = player.getYRot();
            float pitch = player.getXRot();
            try {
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
            } catch (RuntimeException e) {
                server.send(connection, error(requestId, "invalid camera arguments: " + e.getMessage()));
                return;
            }

            int previousFov = mc.options.fov().get();
            int appliedFov = previousFov;
            boolean fovChanged = false;
            if (message.has("fov")) {
                try {
                    int requested = Math.max(MIN_FOV, Math.min(MAX_FOV, message.get("fov").getAsInt()));
                    appliedFov = requested;
                    if (requested != previousFov) {
                        mc.options.fov().set(requested);
                        fovChanged = true;
                    }
                } catch (RuntimeException ignored) {
                    // keep the current FOV
                }
            }

            CameraSafety camera;
            try {
                camera = checkCamera(position);
            } catch (RuntimeException e) {
                if (fovChanged) {
                    mc.options.fov().set(previousFov);
                }
                server.send(connection, error(requestId, "camera check failed: " + e.getMessage()));
                return;
            }

            pauseGuard.acquire();
            try {
                Screen previousScreen = mc.gui.screen();
                if (previousScreen != null) {
                    mc.gui.setScreen(null);
                }
                pending = new Pending(
                        connection,
                        requestId,
                        position,
                        yaw,
                        pitch,
                        settleTicks,
                        maxWidth,
                        appliedFov,
                        previousFov,
                        fovChanged,
                        previousScreen,
                        wasPaused,
                        windowActive,
                        serverPaused,
                        camera);
            } catch (RuntimeException e) {
                if (fovChanged) {
                    mc.options.fov().set(previousFov);
                }
                pauseGuard.release();
                server.send(connection, error(requestId, "failed to start capture: " + e.getMessage()));
            }
        });
    }

    public void tick() {
        Pending current = pending;
        if (current == null || current.capturing) {
            return;
        }
        if (current.wasPaused && mc.isPaused()) {
            current.repaused = true;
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

    public void abort() {
        Pending current = pending;
        if (current == null) {
            return;
        }
        pending = null;
        restore(current);
    }

    private void onImage(Pending request, NativeImage image) {
        NativeImage resized = null;
        try {
            NativeImage output = image;
            int originalWidth = image.getWidth();
            int originalHeight = image.getHeight();
            if (request.maxWidth > 0 && request.maxWidth < originalWidth) {
                int targetWidth = request.maxWidth;
                int targetHeight = Math.max(1, (int) Math.round(originalHeight * (double) targetWidth / originalWidth));
                resized = new NativeImage(targetWidth, targetHeight, false);
                image.resizeSubRectTo(0, 0, originalWidth, originalHeight, resized);
                output = resized;
            }

            Path file = tempDir.resolve("capture-" + System.nanoTime() + ".png");
            Files.createDirectories(tempDir);
            try {
                output.writeToFile(file);
                byte[] png = Files.readAllBytes(file);
                JsonObject result = new JsonObject();
                result.addProperty("type", "screenshotResult");
                result.addProperty("requestId", request.requestId);
                result.addProperty("pngBase64", Base64.getEncoder().encodeToString(png));
                result.addProperty("originalWidth", originalWidth);
                result.addProperty("originalHeight", originalHeight);
                result.addProperty("width", output.getWidth());
                result.addProperty("height", output.getHeight());
                result.addProperty("scale", (double) output.getWidth() / originalWidth);
                result.addProperty("fov", request.appliedFov);
                result.addProperty("maxWidth", request.maxWidth);
                result.addProperty("wasPaused", request.wasPaused);
                result.addProperty("windowActive", mc.isWindowActive());
                result.addProperty("serverPaused", isServerPaused());
                result.addProperty("pauseSuppressed", pauseGuard.isSuppressed());
                result.addProperty("settleTicks", request.settleTicks);
                result.addProperty("repaused", request.repaused);
                boolean stalePossible = request.repaused || (!request.windowActive && !pauseGuard.isSuppressed());
                result.addProperty("stalePossible", stalePossible);

                JsonObject camera = new JsonObject();
                camera.addProperty("chunkLoaded", request.camera.chunkLoaded);
                camera.addProperty("inSolid", request.camera.inSolid);
                camera.addProperty("inFluid", request.camera.inFluid);
                if (request.camera.block != null) {
                    camera.addProperty("block", request.camera.block);
                }
                result.add("camera", camera);

                JsonArray cameraWarnings = new JsonArray();
                request.camera.warnings.forEach(cameraWarnings::add);
                result.add("cameraWarnings", cameraWarnings);

                List<String> warnings = new ArrayList<>();
                if (request.wasPaused) {
                    warnings.add("The game was paused when this view was requested; it was resumed for the capture. "
                            + "If recent block changes are missing, focus the game window and retry.");
                } else if (!request.windowActive) {
                    warnings.add("The game window was not focused; rendering may be throttled and the view may lag behind.");
                }
                warnings.addAll(request.camera.warnings);
                if (!warnings.isEmpty()) {
                    result.addProperty("warning", String.join(" ", warnings));
                }
                server.send(request.connection, result);
            } finally {
                Files.deleteIfExists(file);
            }
        } catch (Throwable t) {
            LOGGER.error("failed to encode screenshot", t);
            server.send(request.connection, error(request.requestId, "screenshot encoding failed: " + t.getMessage()));
        } finally {
            if (resized != null) {
                resized.close();
            }
            image.close();
            finish(request);
        }
    }

    private void finish(Pending request) {
        if (pending != request) {
            return;
        }
        pending = null;
        restore(request);
    }

    private void restore(Pending request) {
        if (request.fovChanged) {
            mc.options.fov().set(request.previousFov);
        }
        FreecamController.setActive(request.previousActive);
        if (request.previousActive) {
            FreecamController.setPose(request.previousPosition, request.previousYaw, request.previousPitch);
        }
        if (request.previousScreen != null && mc.gui.screen() == null) {
            mc.gui.setScreen(request.previousScreen);
        }
        pauseGuard.release();
    }

    private CameraSafety checkCamera(Vec3 position) {
        BlockPos pos = BlockPos.containing(position);
        if (mc.level == null) {
            return new CameraSafety(false, false, false, null, List.of("No world is loaded."));
        }
        List<String> warnings = new ArrayList<>();
        boolean loaded = mc.level.getChunkSource().getChunkNow(pos.getX() >> 4, pos.getZ() >> 4) != null;
        if (!mc.level.isInWorldBounds(pos)) {
            warnings.add("The camera is outside the world bounds.");
            return new CameraSafety(false, false, false, null, List.copyOf(warnings));
        }
        if (!loaded) {
            warnings.add("The camera is in an unloaded chunk; the view may be incomplete.");
            return new CameraSafety(false, false, false, null, List.copyOf(warnings));
        }
        BlockState state = mc.level.getBlockState(pos);
        boolean inSolid = !state.getCollisionShape(mc.level, pos).isEmpty();
        boolean inFluid = !mc.level.getFluidState(pos).isEmpty();
        if (inSolid) {
            warnings.add("The camera is inside a solid block.");
        }
        if (inFluid) {
            warnings.add("The camera is inside a fluid.");
        }
        return new CameraSafety(loaded, inSolid, inFluid, Blocks.stringify(state), List.copyOf(warnings));
    }

    private boolean isServerPaused() {
        return mc.getSingleplayerServer() != null && mc.getSingleplayerServer().isPaused();
    }

    private static JsonObject error(String requestId, String message) {
        JsonObject error = new JsonObject();
        error.addProperty("type", "screenshotError");
        error.addProperty("requestId", requestId);
        error.addProperty("message", message);
        return error;
    }

    private record CameraSafety(
            boolean chunkLoaded,
            boolean inSolid,
            boolean inFluid,
            String block,
            List<String> warnings) {
    }

    private final class Pending {
        final WebSocket connection;
        final String requestId;
        final Vec3 position;
        final float yaw;
        final float pitch;
        final int settleTicks;
        final int maxWidth;
        final int appliedFov;
        final int previousFov;
        final boolean fovChanged;
        final boolean previousActive;
        final Vec3 previousPosition;
        final float previousYaw;
        final float previousPitch;
        final boolean wasPaused;
        final boolean windowActive;
        final boolean serverPaused;
        final CameraSafety camera;
        int ticks;
        boolean capturing;
        boolean repaused;
        final Screen previousScreen;

        Pending(
                WebSocket connection,
                String requestId,
                Vec3 position,
                float yaw,
                float pitch,
                int ticks,
                int maxWidth,
                int appliedFov,
                int previousFov,
                boolean fovChanged,
                Screen previousScreen,
                boolean wasPaused,
                boolean windowActive,
                boolean serverPaused,
                CameraSafety camera) {
            this.connection = connection;
            this.requestId = requestId;
            this.position = position;
            this.yaw = yaw;
            this.pitch = pitch;
            this.ticks = ticks;
            this.settleTicks = ticks;
            this.maxWidth = maxWidth;
            this.appliedFov = appliedFov;
            this.previousFov = previousFov;
            this.fovChanged = fovChanged;
            this.previousScreen = previousScreen;
            this.wasPaused = wasPaused;
            this.windowActive = windowActive;
            this.serverPaused = serverPaused;
            this.camera = camera;
            this.previousActive = FreecamController.isActive();
            this.previousPosition = FreecamController.position();
            this.previousYaw = FreecamController.yaw();
            this.previousPitch = FreecamController.pitch();
            FreecamController.setPose(position, yaw, pitch);
            FreecamController.setActive(true);
        }
    }
}
