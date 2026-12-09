/**
 * Wire constants shared with the Java mod. The protocol version is pinned to
 * `McpWebSocketServer.PROTOCOL` in the mod — bump both together and update the
 * README's protocol note.
 */

export const PROTOCOL = 19;

/** Max ops per streamed job frame. */
export const CHUNK_SIZE = 4000;
