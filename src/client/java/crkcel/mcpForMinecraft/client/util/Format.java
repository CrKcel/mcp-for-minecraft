package crkcel.mcpForMinecraft.client.util;

/** Small formatting helpers shared across services (formerly copy-pasted). */
public final class Format {
    private Format() {
    }

    /** Rounds to {@code decimals} places (SurvivalService uses 2, world queries 3). */
    public static double round(double value, int decimals) {
        double factor = Math.pow(10.0, decimals);
        return Math.round(value * factor) / factor;
    }

    /** One-line throwable description for error envelopes. */
    public static String describe(Throwable error) {
        return error.getMessage() == null ? error.getClass().getSimpleName() : error.getMessage();
    }

    /** Packs chunk coordinates into one long key for loaded/unloaded chunk sets. */
    public static long chunkKey(int cx, int cz) {
        return ((long) cx << 32) | (cz & 0xFFFFFFFFL);
    }
}
