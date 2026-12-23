import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// Traverse embedded dependencies once per bundle. The agent ships complete
// license texts; the service manifest may also carry package metadata.
export function collectThirdPartyLicenses(root, inputs, { requireText = false } = {}) {
  const licenses = new Map();
  for (const input of Object.keys(inputs)) {
    const posixInput = input.replaceAll("\\", "/");
    if (!posixInput.includes("node_modules/")) continue;
    let dir = NodePath.dirname(NodePath.resolve(root, input));
    while (dir !== NodePath.dirname(dir)) {
      const pkgPath = NodePath.join(dir, "package.json");
      if (NodeFS.existsSync(pkgPath)) {
        const pkg = JSON.parse(NodeFS.readFileSync(pkgPath, "utf8"));
        if (pkg.name && pkg.version) {
          const key = `${pkg.name}@${pkg.version}`;
          if (!licenses.has(key)) {
            const entries = NodeFS.readdirSync(dir);
            const licenseFile = entries.find((entry) =>
              /^(?:licen[sc]e|copying)(?:\.(?:md|txt))?$/iu.test(entry),
            );
            const noticeFile = entries.find((entry) => /^notice(?:\.(?:md|txt))?$/iu.test(entry));
            if (requireText && !licenseFile) {
              throw new Error("Missing license text for " + key);
            }
            const licenseText = licenseFile
              ? NodeFS.readFileSync(NodePath.join(dir, licenseFile), "utf8")
              : typeof pkg.license === "string"
                ? pkg.license
                : "";
            const noticeText = noticeFile
              ? NodeFS.readFileSync(NodePath.join(dir, noticeFile), "utf8")
              : undefined;
            if (!licenseText.trim()) {
              throw new Error(`Missing license metadata for ${key}`);
            }
            licenses.set(key, {
              name: pkg.name,
              version: pkg.version,
              ...(typeof pkg.license === "string" ? { license: pkg.license } : {}),
              ...(licenseText ? { text: licenseText } : {}),
              ...(noticeText ? { notice: noticeText } : {}),
            });
          }
          break;
        }
      }
      if (NodePath.basename(dir) === "node_modules") {
        throw new Error(`Missing package.json for bundled dependency input: ${posixInput}`);
      }
      dir = NodePath.dirname(dir);
    }
  }
  return Array.from(licenses.values()).sort((a, b) =>
    a.name === b.name ? a.version.localeCompare(b.version) : a.name.localeCompare(b.name),
  );
}
