// Derived from T3 Code (MIT License, see LICENSES/T3-Code-MIT.txt).
// Build-time client identity override for the bundled local Sine service.
import packageJson from "../package.json" with { type: "json" };

export const clientTitle: string = "Sine";
export const clientVersion: string = packageJson.version;
export const acpClientName: string = "sine";
