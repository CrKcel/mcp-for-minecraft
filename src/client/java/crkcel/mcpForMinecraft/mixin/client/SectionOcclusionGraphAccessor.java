package crkcel.mcpForMinecraft.mixin.client;

import net.minecraft.client.renderer.SectionOcclusionGraph;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

import java.util.concurrent.Future;

/** Lets the screenshot pipeline wait for the freecam's visibility graph to settle. */
@Mixin(SectionOcclusionGraph.class)
public interface SectionOcclusionGraphAccessor {
    @Accessor("fullUpdateTask")
    Future<?> mcpForMinecraft$fullUpdateTask();
}
