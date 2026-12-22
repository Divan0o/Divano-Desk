import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";

// Synthetic desktop only. Sends no events to a macOS application.
export function computerProbe(computerLog, reply, profile = "service") {
  if (profile !== "service" && profile !== "web") {
    throw new Error("Unknown computer probe profile: " + String(profile));
  }
  const attempts = new Map();
  const waitingForReceipt = new Set();
  let reviews = 0;
  let executes = 0;
  let receipts = 0;
  const fakeDesktop = (msg) => {
    if (msg.phase === "receipt") {
      NodeAssert.ok(waitingForReceipt.delete(msg.id));
      receipts++;
      return;
    }
    if (msg.phase === "cancel") {
      NodeAssert.ok(
        !waitingForReceipt.has(msg.id),
        "The operation ended without host acknowledgment",
      );
      attempts.delete(msg.id);
      return;
    }
    if (msg.phase === "review") {
      reviews++;
      NodeAssert.ok(["codex", "antigravity"].includes(msg.provider));
      NodeAssert.equal(Object.hasOwn(msg.payload, "toolSummary"), false);
      NodeAssert.deepEqual(
        Object.keys(msg.payload).sort(),
        msg.payload.action === "apps" ? ["action"] : ["action", "app"],
      );
      if (msg.payload.action === "apps") attempts.set(msg.id, msg.run);
      reply({
        type: "computerReply",
        id: msg.id,
        phase: msg.phase,
        ok: attempts.has(msg.id),
        text: "fixture-decline",
      });
    } else if (msg.phase === "execute") {
      executes++;
      NodeAssert.ok(attempts.delete(msg.id), "No execution without a matching approval");
      waitingForReceipt.add(msg.id);
      reply({
        type: "computerReply",
        id: msg.id,
        phase: msg.phase,
        ok: true,
        text: "fixture-only",
      });
    }
  };
  return {
    fakeDesktop,
    verify() {
      const markers = NodeFS.readFileSync(computerLog, "utf8").trim().split("\n").filter(Boolean);
      const requiredSteps = [
        "listed",
        "refused",
        "executed",
        "via-tool-call",
        "accepted-long-summary",
        "accepted-outer-summary",
        "rejected-invalid",
      ];
      if (profile === "service") {
        NodeAssert.equal(reviews, 12, "Expected exact desktop review count");
        NodeAssert.equal(executes, 10, "Expected exact desktop execute count");
        NodeAssert.equal(receipts, 10, "All native tool replies acknowledged");
        NodeAssert.equal(waitingForReceipt.size, 0, "No unacknowledged desktop executions");
        for (const name of ["codex", "antigravity"])
          for (const step of requiredSteps)
            NodeAssert.ok(markers.includes(name + " " + step), name + " " + step);
        return;
      }
      const matchesStep = (line, step) =>
        line === "codex " + step || line === "antigravity " + step;
      const listedCount = markers.filter((line) => matchesStep(line, "listed")).length;
      NodeAssert.ok(listedCount >= 2, "Expected both providers to list tools");
      for (const name of ["codex", "antigravity"]) {
        NodeAssert.ok(
          markers.includes(name + " listed"),
          "Expected " + name + " provider to be probed",
        );
      }
      for (const step of requiredSteps) {
        NodeAssert.equal(
          markers.filter((line) => matchesStep(line, step)).length,
          listedCount,
          "Expected " + step + " count to match listed entries",
        );
      }
      NodeAssert.equal(
        markers.length,
        listedCount * requiredSteps.length,
        "Unexpected extra or failure computer fixture markers",
      );
      NodeAssert.equal(reviews, listedCount * 6, "Expected desktop review count to match peers");
      NodeAssert.equal(executes, listedCount * 5, "Expected desktop execute count to match peers");
      NodeAssert.equal(receipts, listedCount * 5, "All native tool replies acknowledged");
      NodeAssert.equal(waitingForReceipt.size, 0, "No unacknowledged desktop executions");
    },
  };
}
