package crkcel.mcpForMinecraft.client.survival;

/**
 * A precondition failure with a stable protocol error code (see docs/V0.3-DESIGN.md
 * §3.5). {@link SurvivalService} turns it into the usual error envelope; business
 * outcomes (missing materials, out of stock, …) are normal results instead.
 */
public final class SurvivalError extends RuntimeException {
    private final String code;

    public SurvivalError(String code, String message) {
        super(message);
        this.code = code;
    }

    public String code() {
        return code;
    }
}
