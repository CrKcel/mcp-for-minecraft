/**
 * Barrel for the world-tool modules. Importers get the same public surface the
 * former monolithic tools.ts exposed.
 */
export {
  buildTerraformScript,
  computeTerraformRegion,
  type TerraformSampleRegion,
} from "./terraform.js";
export { describeWorldTools, registerWorldTools, type RegisteredWorldTools } from "./register.js";
export { registerStatusTool } from "../perception/statusTool.js";
