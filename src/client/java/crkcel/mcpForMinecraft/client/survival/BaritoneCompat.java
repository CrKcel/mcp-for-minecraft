package crkcel.mcpForMinecraft.client.survival;

import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.core.BlockPos;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.lang.reflect.Constructor;
import java.lang.reflect.Method;

/**
 * Optional Baritone integration, purely reflective: the mod never needs a compile-time
 * artifact, so it keeps building and running whether or not Baritone (fabric mod id
 * "baritone") is installed. When present it provides long-distance A* pathing for
 * walk_to/follow; the native steering walk is used otherwise.
 */
public final class BaritoneCompat {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/baritone");

    private static volatile boolean resolved;
    private static Class<?> apiClass;
    private static Object provider;

    private BaritoneCompat() {
    }

    /** Baritone is installed and its API entrypoint resolved. */
    public static boolean available() {
        return FabricLoader.getInstance().isModLoaded("baritone") && resolve();
    }

    /** Paths to a block position via GoalBlock; false when Baritone is unusable. */
    public static boolean pathTo(int x, int y, int z) {
        return setGoal("baritone.api.pathing.goals.GoalBlock",
                new Class<?>[]{int.class, int.class, int.class}, x, y, z);
    }

    /** Paths near a position via GoalNear; tries both constructor shapes. */
    public static boolean pathNear(int x, int y, int z, int range) {
        return setGoal("baritone.api.pathing.goals.GoalNear",
                        new Class<?>[]{int.class, int.class, int.class, int.class}, x, y, z, range)
                || setGoal("baritone.api.pathing.goals.GoalNear",
                        new Class<?>[]{BlockPos.class, int.class}, new BlockPos(x, y, z), range);
    }

    /** Cancels every Baritone process; reports whether anything was actually invoked. */
    public static boolean stop() {
        Object baritone = primaryBaritone();
        if (baritone == null) {
            return false;
        }
        boolean acted = false;
        acted |= cancelQuietly(baritone, "getPathingBehavior", "cancelEverything");
        acted |= cancelQuietly(baritone, "getCustomGoalProcess", "setGoal", new Object[]{null});
        acted |= cancelQuietly(baritone, "getCustomGoalProcess", "cancel");
        acted |= cancelQuietly(baritone, "getBuilderProcess", "clearAll");
        acted |= cancelQuietly(baritone, "getFollowProcess", "cancel");
        return acted;
    }

    /** Whether Baritone currently has an active pathing process (best effort). */
    public static boolean pathing() {
        Object baritone = primaryBaritone();
        if (baritone == null) {
            return false;
        }
        Object behavior = getter(baritone, "getPathingBehavior");
        if (behavior != null && Boolean.TRUE.equals(invoke(behavior, "isPathing"))) {
            return true;
        }
        Object process = getter(baritone, "getCustomGoalProcess");
        return process != null && Boolean.TRUE.equals(invoke(process, "isActive"));
    }

    private static boolean setGoal(String goalClassName, Class<?>[] parameterTypes, Object... args) {
        Object baritone = primaryBaritone();
        if (baritone == null) {
            return false;
        }
        Object process = getter(baritone, "getCustomGoalProcess");
        if (process == null) {
            return false;
        }
        Object goal = constructGoal(goalClassName, parameterTypes, args);
        if (goal == null) {
            return false;
        }
        return invoke(process, "setGoalAndPath", goal) != null
                || invoke(process, "setAndAdjustGoal", goal) != null;
    }

    private static Object constructGoal(String goalClassName, Class<?>[] parameterTypes, Object... args) {
        try {
            Class<?> goalClass = Class.forName(goalClassName);
            Constructor<?> ctor = goalClass.getDeclaredConstructor(parameterTypes);
            return ctor.newInstance(args);
        } catch (ReflectiveOperationException | RuntimeException e) {
            LOGGER.debug("could not construct {}", goalClassName, e);
            return null;
        }
    }

    private static boolean cancelQuietly(Object baritone, String getterName, String method, Object... args) {
        Object target = getter(baritone, getterName);
        return target != null && invoke(target, method, args) != null;
    }

    /** Finds and calls a no-arg getter regardless of the declaring interface. */
    private static Object getter(Object target, String name) {
        if (target == null) {
            return null;
        }
        for (Method method : target.getClass().getMethods()) {
            if (method.getParameterCount() == 0 && method.getName().equals(name)) {
                try {
                    return method.invoke(target);
                } catch (ReflectiveOperationException | RuntimeException e) {
                    LOGGER.debug("{}#{} failed", target.getClass().getSimpleName(), name, e);
                    return null;
                }
            }
        }
        return null;
    }

    /**
     * Invokes the first method with the given name whose parameters accept the args.
     * Returns VOID when a matching method ran and returned null, and null when nothing
     * matched, so callers can distinguish "invoked" from "not found".
     */
    private static final Object VOID = new Object();

    private static Object invoke(Object target, String name, Object... args) {
        if (target == null) {
            return null;
        }
        for (Method method : target.getClass().getMethods()) {
            if (!method.getName().equals(name) || method.getParameterCount() != args.length) {
                continue;
            }
            if (!parametersAccept(method.getParameterTypes(), args)) {
                continue;
            }
            try {
                method.setAccessible(true);
                Object result = method.invoke(target, args);
                return result == null ? VOID : result;
            } catch (ReflectiveOperationException | RuntimeException e) {
                LOGGER.debug("{}#{} failed", target.getClass().getSimpleName(), name, e);
            }
        }
        return null;
    }

    private static boolean parametersAccept(Class<?>[] parameters, Object[] args) {
        for (int i = 0; i < parameters.length; i++) {
            Object arg = args[i];
            if (arg == null) {
                continue;
            }
            Class<?> parameter = parameters[i];
            if (parameter.isPrimitive()) {
                parameter = box(parameter);
            }
            if (!parameter.isAssignableFrom(arg.getClass()) && parameter != Object.class) {
                return false;
            }
        }
        return true;
    }

    private static Class<?> box(Class<?> primitive) {
        if (primitive == int.class) {
            return Integer.class;
        }
        if (primitive == long.class) {
            return Long.class;
        }
        if (primitive == double.class) {
            return Double.class;
        }
        if (primitive == float.class) {
            return Float.class;
        }
        if (primitive == boolean.class) {
            return Boolean.class;
        }
        return primitive;
    }

    private static synchronized boolean resolve() {
        if (resolved) {
            return apiClass != null;
        }
        resolved = true;
        try {
            apiClass = Class.forName("baritone.api.BaritoneAPI");
            provider = apiClass.getMethod("getProvider").invoke(null);
            LOGGER.info("Baritone API loaded; long-distance pathing is available");
        } catch (ReflectiveOperationException | RuntimeException e) {
            LOGGER.warn("Baritone is installed but its API could not be loaded: {}", e.toString());
            apiClass = null;
            provider = null;
        }
        return apiClass != null;
    }

    private static Object primaryBaritone() {
        if (!available()) {
            return null;
        }
        try {
            return apiClass.getMethod("getPrimaryBaritone").invoke(provider);
        } catch (ReflectiveOperationException | RuntimeException e) {
            LOGGER.debug("getPrimaryBaritone failed", e);
            return null;
        }
    }
}
