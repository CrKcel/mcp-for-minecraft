/**
 * Assembly point for the capability toolkits: tool registration plus the
 * progressive-disclosure controller. Lives at the capabilities level (not inside
 * build/) because it wires the session, build, perception, survival, chat and
 * event domains together.
 */
export { describeWorldTools, registerWorldTools, type RegisteredWorldTools } from "./register.js";
export { registerStatusTool } from "./perception/statusTool.js";
export { DisclosureController } from "./disclosure.js";
