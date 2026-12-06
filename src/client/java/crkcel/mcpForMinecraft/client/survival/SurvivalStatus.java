package crkcel.mcpForMinecraft.client.survival;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import crkcel.mcpForMinecraft.client.util.Format;
import net.minecraft.client.Minecraft;
import net.minecraft.client.player.LocalPlayer;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.world.effect.MobEffectInstance;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.phys.Vec3;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Objects;

/**
 * Survival read-models: the player vitals report (state) and the nearby-entity
 * scan. Pure queries — no input injection.
 */
public final class SurvivalStatus {
    private static final int MAX_SCAN_RADIUS = 96;
    private static final int MAX_SCAN_RESULTS = 100;

    private final Minecraft mc;

    /** The service's currently running sustained action, or null when idle. */
    public interface ActiveAction {
        String op();

        long startedTick();

        String describe();
    }

    public SurvivalStatus(Minecraft mc) {
        this.mc = mc;
    }

    public JsonObject stateResult(String requestId, ActiveAction action, long ticks, JsonObject openMenu) {
        LocalPlayer player = mc.player;
        var gameMode = mc.gameMode;
        if (player == null || gameMode == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        JsonObject json = new JsonObject();
        json.addProperty("type", "survivalStateResult");
        if (requestId != null) {
            json.addProperty("requestId", requestId);
        }
        json.addProperty("health", Format.round(player.getHealth(), 2));
        json.addProperty("maxHealth", player.getMaxHealth());
        json.addProperty("food", player.getFoodData().getFoodLevel());
        json.addProperty("saturation", Format.round(player.getFoodData().getSaturationLevel(), 2));
        json.addProperty("air", player.getAirSupply());
        json.addProperty("maxAir", player.getMaxAirSupply());
        json.addProperty("xpLevel", player.experienceLevel);
        json.addProperty("xpProgress", Format.round(player.experienceProgress, 2));
        json.addProperty("gameMode", gameMode.getPlayerMode().getName());
        json.addProperty("armor", player.getArmorValue());
        json.addProperty("selectedSlot", player.getInventory().getSelectedSlot());
        json.add("held", InventoryAdapter.itemJson(player.getInventory().getSelectedItem()));
        Vec3 velocity = player.getDeltaMovement();
        JsonObject motion = new JsonObject();
        motion.addProperty("x", Format.round(velocity.x, 2));
        motion.addProperty("y", Format.round(velocity.y, 2));
        motion.addProperty("z", Format.round(velocity.z, 2));
        json.add("velocity", motion);
        json.addProperty("onGround", player.onGround());
        json.addProperty("inWater", player.isInWater());
        json.addProperty("onFire", player.isOnFire());
        JsonArray effects = new JsonArray();
        for (MobEffectInstance effect : player.getActiveEffects()) {
            JsonObject entry = new JsonObject();
            entry.addProperty("id", effect.getEffect().unwrapKey()
                    .map(key -> key.identifier().toString()).orElse("unknown"));
            entry.addProperty("amplifier", effect.getAmplifier());
            entry.addProperty("duration", effect.getDuration());
            entry.addProperty("ambient", effect.isAmbient());
            effects.add(entry);
        }
        json.add("effects", effects);
        if (action != null) {
            JsonObject entry = new JsonObject();
            entry.addProperty("op", action.op());
            entry.addProperty("ticksActive", ticks - action.startedTick());
            if (action.describe() != null) {
                entry.addProperty("detail", action.describe());
            }
            json.add("action", entry);
        } else {
            json.add("action", JsonNull.INSTANCE);
        }
        JsonObject baritone = new JsonObject();
        baritone.addProperty("available", BaritoneCompat.available());
        if (BaritoneCompat.available()) {
            baritone.addProperty("pathing", BaritoneCompat.pathing());
        }
        json.add("baritone", baritone);
        json.add("openMenu", Objects.requireNonNullElse(openMenu, JsonNull.INSTANCE));
        return json;
    }

    public JsonObject scanResult(String requestId, JsonObject message) {
        LocalPlayer player = mc.player;
        var level = mc.level;
        if (player == null || level == null) {
            throw new SurvivalError("no_world", "no world is loaded");
        }
        int radius = JsonArgs.intOr(message, "radius", 32);
        if (radius < 4 || radius > MAX_SCAN_RADIUS) {
            throw new IllegalArgumentException("radius must be 4-" + MAX_SCAN_RADIUS);
        }
        int limit = JsonArgs.intOr(message, "limit", 30);
        if (limit < 1 || limit > MAX_SCAN_RESULTS) {
            throw new IllegalArgumentException("limit must be 1-" + MAX_SCAN_RESULTS);
        }
        boolean includePlayers = !message.has("includePlayers")
                || message.get("includePlayers").getAsBoolean();
        String typeFilter = JsonArgs.string(message, "type");
        List<Entity> matches = new ArrayList<>();
        for (Entity entity : level.entitiesForRendering()) {
            if (entity == player) {
                continue;
            }
            if (entity instanceof Player && !includePlayers) {
                continue;
            }
            if (!(entity instanceof LivingEntity)) {
                continue;
            }
            if (player.distanceTo(entity) > radius) {
                continue;
            }
            if (typeFilter != null && !SurvivalActions.matchesFilter(entity, typeFilter)) {
                continue;
            }
            matches.add(entity);
        }
        matches.sort(Comparator.comparingDouble(player::distanceTo));
        JsonObject json = new JsonObject();
        json.addProperty("type", "survivalScanResult");
        if (requestId != null) {
            json.addProperty("requestId", requestId);
        }
        JsonArray found = new JsonArray();
        for (Entity entity : matches) {
            if (found.size() >= limit) {
                break;
            }
            LivingEntity living = (LivingEntity) entity;
            JsonObject entry = new JsonObject();
            entry.addProperty("uuid", entity.getUUID().toString());
            entry.addProperty("type", BuiltInRegistries.ENTITY_TYPE.getKey(entity.getType()).toString());
            entry.addProperty("name", entity.getName().getString());
            entry.addProperty("x", Format.round(entity.getX(), 2));
            entry.addProperty("y", Format.round(entity.getY(), 2));
            entry.addProperty("z", Format.round(entity.getZ(), 2));
            entry.addProperty("distance", Format.round(player.distanceTo(entity), 2));
            entry.addProperty("health", Format.round(living.getHealth(), 2));
            entry.addProperty("maxHealth", Format.round(living.getMaxHealth(), 2));
            entry.addProperty("hostile", living instanceof Enemy);
            found.add(entry);
        }
        json.addProperty("count", found.size());
        json.add("entities", found);
        return json;
    }
}
