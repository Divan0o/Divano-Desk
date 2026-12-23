import * as NodeAssert from "node:assert";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import { collectThirdPartyLicenses } from "./macos/Packaging/licenses.mjs";

const assert = NodeAssert.strict;
NodeTest.test("bundle licenses select regular files deterministically and ignore links", (t) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sine-license-"));
  t.after(() => NodeFS.rmSync(root, { recursive: true, force: true }));
  const folder = NodePath.join(root, "node_modules", "fixture");
  NodeFS.mkdirSync(folder, { recursive: true });
  const file = (name) => NodePath.join(folder, name);
  NodeFS.writeFileSync(
    file("package.json"),
    JSON.stringify({ name: "fixture", version: "1.0.0", license: "MIT" }),
  );
  NodeFS.mkdirSync(file("LICENSE"));
  NodeFS.writeFileSync(NodePath.join(root, "unrelated"), "outside");
  NodeFS.symlinkSync(NodePath.join(root, "unrelated"), file("NOTICE"));
  const scan = () =>
    collectThirdPartyLicenses(root, { "node_modules/fixture/index.js": {} }, { requireText: true });
  assert.throws(scan, /Missing license text/u);
  const entries = ["LICENSE.md", "LICENSE.txt", "NOTICE.txt"];
  const run = (names) => {
    for (const name of names) NodeFS.writeFileSync(file(name), name);
    const result = scan();
    for (const name of names) NodeFS.unlinkSync(file(name));
    return result;
  };
  const actual = run(entries);
  assert.deepEqual(actual, run(entries.toReversed()));
  assert.equal(actual[0].text, "LICENSE.md");
  assert.equal(actual[0].notice, "NOTICE.txt");
});
