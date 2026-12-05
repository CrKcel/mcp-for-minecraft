package crkcel.mcpForMinecraft.client.camera;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.mojang.blaze3d.GpuFormat;
import com.mojang.blaze3d.pipeline.TextureTarget;
import com.mojang.blaze3d.platform.NativeImage;
import com.mojang.blaze3d.systems.RenderSystem;
import com.mojang.blaze3d.textures.GpuTexture;
import crkcel.mcpForMinecraft.client.net.McpWebSocketServer;
import crkcel.mcpForMinecraft.client.util.Blocks;
import crkcel.mcpForMinecraft.client.util.GamePauseGuard;
import crkcel.mcpForMinecraft.mixin.client.SectionOcclusionGraphAccessor;
import net.minecraft.client.DeltaTracker;
import net.minecraft.client.Minecraft;
import net.minecraft.client.Screenshot;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.BlockPos;
import net.minecraft.util.Util;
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
import java.util.concurrent.ExecutionException;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import crkcel.mcpForMinecraft.client.util.ClientState;

/**
 * Renders one frame through a detached camera and returns it as PNG without
 * moving the player or presenting the free camera view to the screen.
 * <p>
 * The capture follows vanilla's panorama screenshot approach: temporarily
 * override the logical framebuffer size and resize the main render target,
 * render a few frames synchronously, grab the target, then restore everything.
 * Frames rendered this way are never presented, so the player's view stays put
 * and the output resolution is independent of the game window size.
 */
public final class ScreenshotService {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/screenshot");
    private static final int MIN_SIZE = 64;
    private static final int MAX_SIZE = 8192;
    private static final int MIN_FOV = 30;
    private static final int MAX_FOV = 110;
    private static final int DEFAULT_WIDTH = 1280;
    private static final int DEFAULT_HEIGHT = 720;
    private static final int MIN_CAPTURE_FRAMES = 3;
    private static final int MAX_CAPTURE_FRAMES = 20;
    private static final long SECTION_POLL_MS = 10L;
    private static final long CAPTURE_DEADLINE_MS = 4000L;
    private static final long OCCLUSION_TIMEOUT_MS = 1500L;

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
            boolean serverPaused = ClientState.serverPaused(mc);
            int settleTicks = readInt(message, "settleTicks", wasPaused ? 8 : 4, 1, MAX_CAPTURE_FRAMES);
            int width = readInt(message, "width", DEFAULT_WIDTH, MIN_SIZE, MAX_SIZE);
            int height = readInt(message, "height", DEFAULT_HEIGHT, MIN_SIZE, MAX_SIZE);
            int maxWidth = 0;
            if (message.has("maxWidth")) {
                maxWidth = readInt(message, "maxWidth", 0, 0, MAX_SIZE);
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
                if (message.has("lookAt") && !message.get("lookAt").isJsonNull()) {
                    // Unified look-at path: derived from the final camera position, so
                    // direct ModClient callers do not have to convert angles themselves.
                    JsonArray lookAt = message.getAsJsonArray("lookAt");
                    Vec3 target = new Vec3(
                            lookAt.get(0).getAsDouble(),
                            lookAt.get(1).getAsDouble(),
                            lookAt.get(2).getAsDouble());
                    Vec3 delta = target.subtract(position);
                    yaw = (float) Math.toDegrees(Math.atan2(-delta.x, delta.z));
                    pitch = (float) (-Math.toDegrees(Math.atan2(delta.y,
                            Math.sqrt(delta.x * delta.x + delta.z * delta.z))));
                }
            } catch (RuntimeException e) {
                server.send(connection, error(requestId, "invalid camera arguments: " + e.getMessage()));
                return;
            }

            int previousFov = mc.options.fov().get();
            int appliedFov = previousFov;
            if (message.has("fov")) {
                appliedFov = readInt(message, "fov", previousFov, MIN_FOV, MAX_FOV);
            }

            CameraSafety camera;
            try {
                camera = checkCamera(position);
            } catch (RuntimeException e) {
                server.send(connection, error(requestId, "camera check failed: " + e.getMessage()));
                return;
            }

            Pending capture = new Pending(
                    connection,
                    requestId,
                    position,
                    yaw,
                    pitch,
                    appliedFov,
                    previousFov,
                    width,
                    height,
                    maxWidth,
                    settleTicks,
                    wasPaused,
                    windowActive,
                    serverPaused,
                    camera);
            pending = capture;
            try {
                capture.run();
            } catch (Throwable t) {
                if (pending == capture) {
                    pending = null;
                }
                LOGGER.error("screenshot failed", t);
                server.send(connection, error(requestId, "screenshot failed: " + t.getMessage()));
            }
        });
    }

    public void tick() {
        // Captures are rendered synchronously; nothing to advance per tick.
    }

    /** Lifecycle reset for the freecam pose; ScreenshotService is the sole writer of FreecamController. */
    public void resetFreecam() {
        FreecamController.setActive(false);
    }

    public void abort() {
        pending = null;
    }

    private void onImage(Pending request, NativeImage image) {
        if (pending != request) {
            image.close();
            if (request.captureTarget != null) {
                request.captureTarget.destroyBuffers();
                request.captureTarget = null;
            }
            return;
        }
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
                result.addProperty("windowActive", request.windowActive);
                result.addProperty("serverPaused", request.serverPaused);
                result.addProperty("pauseSuppressed", request.pauseSuppressed);
                result.addProperty("settleTicks", request.framesBudget);
                result.addProperty("framesRendered", request.framesRendered);
                result.addProperty("allSectionsRendered", request.allSectionsRendered);
                result.addProperty("repaused", false);
                result.addProperty("stalePossible", request.wasPaused);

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

                List<String> warnings = collectWarnings(request);
                if (!warnings.isEmpty()) {
                    result.addProperty("warning", String.join(" ", warnings));
                }
                pending = null;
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
            if (request.captureTarget != null) {
                request.captureTarget.destroyBuffers();
                request.captureTarget = null;
            }
            if (pending == request) {
                pending = null;
            }
        }
    }

    private static List<String> collectWarnings(Pending request) {
        List<String> warnings = new ArrayList<>();
        if (request.wasPaused) {
            warnings.add("The game was paused when this view was requested; it was resumed for the capture. "
                    + "If recent block changes are missing, focus the game window and retry.");
        } else if (!request.windowActive) {
            warnings.add("The game window was not focused during the capture; rendering may have been throttled.");
        }
        if (!request.allSectionsRendered) {
            warnings.add("Some chunk sections were still compiling when the frame was grabbed; "
                    + "retry with a larger settleTicks if the image contains gaps.");
        }
        warnings.addAll(request.camera.warnings);
        return warnings;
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
        return new CameraSafety(true, inSolid, inFluid, Blocks.stringify(state), List.copyOf(warnings));
    }

    private static int readInt(JsonObject message, String key, int fallback, int min, int max) {
        if (!message.has(key)) {
            return fallback;
        }
        try {
            return Math.clamp(message.get(key).getAsInt(), min, max);
        } catch (RuntimeException ignored) {
            return fallback;
        }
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
        final int appliedFov;
        final int previousFov;
        final int width;
        final int height;
        final int maxWidth;
        final int framesBudget;
        final boolean wasPaused;
        final boolean windowActive;
        final boolean serverPaused;
        final CameraSafety camera;
        int framesRendered;
        boolean allSectionsRendered;
        boolean pauseSuppressed;
        TextureTarget captureTarget;
        boolean scheduled;

        Pending(
                WebSocket connection,
                String requestId,
                Vec3 position,
                float yaw,
                float pitch,
                int appliedFov,
                int previousFov,
                int width,
                int height,
                int maxWidth,
                int framesBudget,
                boolean wasPaused,
                boolean windowActive,
                boolean serverPaused,
                CameraSafety camera) {
            this.connection = connection;
            this.requestId = requestId;
            this.position = position;
            this.yaw = yaw;
            this.pitch = pitch;
            this.appliedFov = appliedFov;
            this.previousFov = previousFov;
            this.width = width;
            this.height = height;
            this.maxWidth = maxWidth;
            this.framesBudget = Math.clamp(framesBudget, MIN_CAPTURE_FRAMES, MAX_CAPTURE_FRAMES);
            this.wasPaused = wasPaused;
            this.windowActive = windowActive;
            this.serverPaused = serverPaused;
            this.camera = camera;
        }

        private void awaitSectionOcclusionUpdate() {
            Future<?> task = ((SectionOcclusionGraphAccessor) mc.levelRenderer.sectionOcclusionGraph())
                    .mcpForMinecraft$fullUpdateTask();
            if (task == null) {
                return;
            }
            try {
                task.get(OCCLUSION_TIMEOUT_MS, TimeUnit.MILLISECONDS);
            } catch (TimeoutException e) {
                LOGGER.warn("timed out waiting for the freecam section-visibility rebuild");
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            } catch (ExecutionException e) {
                LOGGER.warn("freecam section-visibility rebuild failed", e.getCause());
            }
        }

        void run() {
            Screen previousScreen = mc.gui.screen();
            boolean previousActive = FreecamController.isActive();
            Vec3 previousPosition = FreecamController.position();
            float previousYaw = FreecamController.yaw();
            float previousPitch = FreecamController.pitch();
            int windowWidth = mc.getWindow().getWidth();
            int windowHeight = mc.getWindow().getHeight();
            boolean fovChanged = appliedFov != previousFov;

            pauseGuard.acquire();
            try {
                if (previousScreen != null) {
                    mc.gui.setScreen(null);
                }
                if (fovChanged) {
                    mc.options.fov().set(appliedFov);
                }
                FreecamController.setPose(position, yaw, pitch);
                FreecamController.setActive(true);

                mc.getWindow().setWidth(width);
                mc.getWindow().setHeight(height);
                mc.gameRenderer.mainRenderTarget().resize(width, height);

                GpuTexture mainColorTexture = mc.gameRenderer.mainRenderTarget().getColorTexture();
                if (mainColorTexture == null) {
                    throw new IllegalStateException("main render target has no color texture");
                }
                GpuFormat format = mainColorTexture.getFormat();
                captureTarget = new TextureTarget("mcp-screenshot", width, height, false, format);

                // Force the chunk-visibility graph to rebuild around the freecam; otherwise
                // sections only visible from the requested pose are culled and the shot
                // shows holes / the player's surroundings.
                mc.levelRenderer.sectionOcclusionGraph().invalidate();

                long deadline = Util.getMillis() + CAPTURE_DEADLINE_MS;
                for (int frame = 0; frame < framesBudget; frame++) {
                    mc.gameRenderer.update(DeltaTracker.ONE);
                    mc.gameRenderer.extract(DeltaTracker.ONE, true);
                    ((GlobalSettingsAccess) mc.gameRenderer).mcpForMinecraft$updateGlobalSettings(DeltaTracker.ONE);
                    mc.gameRenderer.renderLevel(DeltaTracker.ONE);
                    framesRendered++;
                    if (frame == 0) {
                        awaitSectionOcclusionUpdate();
                        // The first frame only scheduled the rebuild; render again with the new graph.
                        mc.gameRenderer.renderLevel(DeltaTracker.ONE);
                        framesRendered++;
                    }
                    allSectionsRendered = mc.levelRenderer.hasRenderedAllSections();
                    if (framesRendered >= MIN_CAPTURE_FRAMES && allSectionsRendered) {
                        break;
                    }
                    if (Util.getMillis() >= deadline) {
                        break;
                    }
                    try {
                        Thread.sleep(SECTION_POLL_MS);
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        break;
                    }
                }
                pauseSuppressed = pauseGuard.isSuppressed();

                GpuTexture sourceTexture = mc.gameRenderer.mainRenderTarget().getColorTexture();
                GpuTexture targetTexture = captureTarget.getColorTexture();
                if (sourceTexture == null || targetTexture == null) {
                    throw new IllegalStateException("screenshot color texture is unavailable");
                }
                RenderSystem.getDevice().createCommandEncoder().copyTextureToTexture(
                        sourceTexture,
                        targetTexture,
                        0,
                        0,
                        0,
                        0,
                        0,
                        width,
                        height);
                Screenshot.takeScreenshot(captureTarget, image -> onImage(this, image));
                scheduled = true;
            } finally {
                mc.getWindow().setWidth(windowWidth);
                mc.getWindow().setHeight(windowHeight);
                mc.gameRenderer.mainRenderTarget().resize(windowWidth, windowHeight);
                if (fovChanged) {
                    mc.options.fov().set(previousFov);
                }
                FreecamController.setActive(previousActive);
                if (previousActive) {
                    FreecamController.setPose(previousPosition, previousYaw, previousPitch);
                }
                if (previousScreen != null && mc.gui.screen() == null) {
                    mc.gui.setScreen(previousScreen);
                }
                pauseGuard.release();
                if (!scheduled && captureTarget != null) {
                    captureTarget.destroyBuffers();
                }
            }
        }
    }
}
