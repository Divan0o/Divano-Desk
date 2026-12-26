export function guardNetwork(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  config?: unknown,
): void;
export function guardSettings(home: string): Record<string, unknown>;
