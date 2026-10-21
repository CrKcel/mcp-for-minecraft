package crkcel.mcpForMinecraft.client;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.security.SecureRandom;
import java.util.HexFormat;

public final class McpConfig {
    private static final Logger LOGGER = LoggerFactory.getLogger("mcp-for-minecraft/config");

    private McpConfig() {
    }

    /** Token shared with the local MCP server; stored with owner-only permissions. */
    public static String loadOrCreateToken(Path configDir) {
        Path tokenFile = configDir.resolve("token");
        try {
            Files.createDirectories(configDir);
            if (Files.exists(tokenFile)) {
                String existing = Files.readString(tokenFile).trim();
                if (existing.length() >= 32) {
                    return existing;
                }
            }
            byte[] bytes = new byte[32];
            new SecureRandom().nextBytes(bytes);
            String token = HexFormat.of().formatHex(bytes);
            Files.writeString(tokenFile, token);
            try {
                Files.setPosixFilePermissions(tokenFile, PosixFilePermissions.fromString("rw-------"));
            } catch (UnsupportedOperationException | IOException ignored) {
                // non-POSIX filesystem
            }
            return token;
        } catch (IOException e) {
            LOGGER.error("could not persist bridge token, using a session-only one", e);
            byte[] bytes = new byte[32];
            new SecureRandom().nextBytes(bytes);
            return HexFormat.of().formatHex(bytes);
        }
    }
}
