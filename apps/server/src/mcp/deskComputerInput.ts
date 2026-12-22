import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import * as SchemaRepresentation from "effect/SchemaRepresentation";

import inputSchema from "./deskComputer.schema.json" with { type: "json" };

const MAX_COMPUTER_PAYLOAD_CHARS = 6000;
const MAX_TEXT_UTF16_CHARS = inputSchema.properties.text.maxLength;
const COMPUTER_INPUT_PROPERTIES = inputSchema.properties;

// Use the same schema as the published tool. Schema.is ignores undeclared properties and
// counts Unicode scalars for maxLength, so the pipe's stricter checks are still necessary.
const matchesComputerInputSchema = Schema.is(
  SchemaRepresentation.fromJsonSchemaDocument(JsonSchema.fromSchemaDraft2020_12(inputSchema)),
);

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Mirrors Swift's `controlCharacters.union(.newlines)` plus Unicode `.format` category check.
const DISALLOWED_TEXT_CHAR_PATTERN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

// Matches `ComputerActionRequest.parse` in divano/macos/ComputerAction.swift.
// Native remains the final authority for app regex, key allowlist, and live window state.
const ACTION_REQUIRED_FIELDS: Readonly<Record<string, ReadonlyArray<string>>> = {
  apps: [],
  open: ["app"],
  inspect: ["app"],
  screenshot: ["app"],
  press: ["observation", "element"],
  click: ["observation", "x", "y"],
  double_click: ["observation", "x", "y"],
  right_click: ["observation", "x", "y"],
  move: ["observation", "x", "y"],
  drag: ["observation", "x", "y", "toX", "toY"],
  scroll: ["observation", "x", "y", "delta"],
  type: ["observation", "text"],
  key: ["observation", "key"],
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

const hasValidActionFields = (action: string, sanitized: Record<string, unknown>): boolean => {
  const required = ACTION_REQUIRED_FIELDS[action];
  if (required === undefined) return false;
  if (Object.keys(sanitized).length !== required.length + 1) return false;
  for (const field of required) {
    if (!Object.hasOwn(sanitized, field)) return false;
  }
  if (required.includes("observation")) {
    if (typeof sanitized.observation !== "string" || !UUID_PATTERN.test(sanitized.observation)) {
      return false;
    }
  }
  if (required.includes("app")) {
    if (
      typeof sanitized.app !== "string" ||
      !/^[\p{L}\p{M}\p{N}][- ._+\p{L}\p{M}\p{N}]*$/u.test(sanitized.app)
    )
      return false;
  }
  if (action === "scroll" && sanitized.delta === 0) return false;
  if (action === "key") {
    if (typeof sanitized.key !== "string" || sanitized.key.trim().length === 0) return false;
  }
  if (action === "type") {
    const text = sanitized.text;
    if (typeof text !== "string" || text.length === 0 || DISALLOWED_TEXT_CHAR_PATTERN.test(text)) {
      return false;
    }
  }
  return true;
};

// Snapshot only known scalar fields. The display-only summary counts towards the wire
// budget but must never become part of a native action or approval.
export const validateComputerArguments = (input: unknown): Record<string, unknown> | undefined => {
  if (!isPlainRecord(input)) return undefined;
  const checked: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    if (key !== "toolSummary" && !Object.hasOwn(COMPUTER_INPUT_PROPERTIES, key)) return undefined;
    const value: unknown = Object.getOwnPropertyDescriptor(input, key)?.value;
    if (typeof value === "string") {
      const limit = key === "text" ? MAX_TEXT_UTF16_CHARS : MAX_COMPUTER_PAYLOAD_CHARS;
      if (value.length > limit || !value.isWellFormed()) return undefined;
    } else if (key === "toolSummary" || typeof value !== "number") {
      return undefined;
    }
    checked[key] = value;
  }
  const { toolSummary: _summary, ...sanitized } = checked;
  const action = sanitized.action;
  if (typeof action !== "string" || !Object.hasOwn(ACTION_REQUIRED_FIELDS, action))
    return undefined;
  if (!matchesComputerInputSchema(sanitized) || !hasValidActionFields(action, sanitized))
    return undefined;
  if (JSON.stringify(checked).length > MAX_COMPUTER_PAYLOAD_CHARS) return undefined;
  return sanitized;
};
