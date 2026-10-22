package crkcel.mcpForMinecraft.client.jobs;

public final class SkipReason {
    public static final String NOOP = "noop";
    public static final String OUT_OF_WORLD = "out_of_world";
    public static final String NOT_IN_WORLD = "not_in_world";
    public static final String REJECTED = "rejected";
    public static final String NO_BLOCK_ENTITY = "no_block_entity";
    public static final String NBT_INVALID = "nbt_invalid";
    public static final String INVALID_ENTITY = "invalid_entity";
    public static final String ENTITY_NOT_ALLOWED = "entity_not_allowed";
    public static final String ENTITY_UNSUPPORTED_COMMAND = "entity_unsupported_command";
    public static final String BE_RESTORE_FAILED = "be_restore_failed";

    private SkipReason() {
    }
}
