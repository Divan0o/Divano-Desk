import { describe, expect, it } from "vite-plus/test";
import {
  businessError,
  businessNotice,
  isBusinessError,
  legacyMemoryNotices,
} from "./businessIssue.ts";
import { copyThinking } from "./effort.ts";
import { copyAssistants } from "./profiles.ts";
import { templateCopy } from "./playbooks.ts";

describe("local business notices", () => {
  it("keeps a caller's detailed error separate from the fixed desktop notice", () => {
    const detail = "private assistant name";
    const error = businessError("EMPTY_TASK", detail);
    const notice = businessNotice(error);
    expect(error.message).toBe(detail);
    expect(notice).toBeTruthy();
    expect(notice).not.toContain(detail);
    expect(notice).toBe(businessNotice(businessError("EMPTY_TASK")));
    expect(businessNotice(new Error(detail))).toBeUndefined();
  });

  it("keeps the legacy exception limited to memory notices", () => {
    expect(Object.isFrozen(legacyMemoryNotices)).toBe(true);
    expect(legacyMemoryNotices).toContain(businessNotice(businessError("INVALID_MEMORY_TEXT")));
    expect(legacyMemoryNotices).not.toContain(businessNotice(businessError("INVALID_EFFORT")));
    expect(legacyMemoryNotices).not.toContain(businessNotice(businessError("INVALID_ASSISTANT")));
  });

  it.each([
    ["INVALID_EFFORT", () => copyThinking({ effort: "bad space" })],
    ["INVALID_ASSISTANT_LIST", () => copyAssistants(null)],
  ] as const)("identifies %s independently of displayed text", (code, validate) => {
    expect.assertions(4);
    try {
      validate();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const text = error.message;
      error.message = "private diagnostics";
      expect(businessNotice(error)).toBe(text);
      expect(isBusinessError(error, code)).toBe(true);
      expect(isBusinessError(error, "UNCONFIRMED_DELIVERY_EXPORT")).toBe(false);
      expect(isBusinessError(new Error(text), code)).toBe(false);
    }
  });

  it("identifies real validation errors without matching mutable strings", () => {
    const expected = businessNotice(businessError("INVALID_PLAYBOOK"));
    expect.assertions(3);
    try {
      templateCopy({ name: "unpublished", steps: [] });
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      expect(businessNotice(error)).toBe(expected);
      expect(businessNotice(new Error(error.message))).toBeUndefined();
      error.message = "private diagnostic";
      expect(businessNotice(error)).toBe(expected);
    }
  });
});
