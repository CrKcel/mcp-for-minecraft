package crkcel.mcpForMinecraft.client.jobs;

/**
 * Read-only job progress snapshot. Read-side services (world queries) depend on
 * this narrow view instead of the write-side orchestrator, keeping the
 * dependency direction clean.
 */
public interface JobStatus {
    /** True while a build/undo job is running or queued. */
    boolean isBusy();

    String currentJobId();

    int currentDone();

    int currentTotal();
}
