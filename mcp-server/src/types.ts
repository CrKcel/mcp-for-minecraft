/**
 * Barrel re-export kept for existing importers. New code should import from
 * domain.js (shared data model) or protocol.js (mod wire contract) directly so
 * the abstraction level of each dependency stays visible.
 */
export * from "./domain.js";
export * from "./protocol.js";
