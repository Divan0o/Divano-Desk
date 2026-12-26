export const WORKSPACE_GIT_HARDENED_CONFIG_ARGS = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.untrackedCache=false",
] as const;

// The checkpoint driver owns a private index and a quarantine object store.
// Keep only those overrides. No user configuration, inherited Git options,
// credential helpers, hooks, shell or network transport in unattended tasks.
export function isolatedGit(args: readonly string[], env: NodeJS.ProcessEnv = {}) {
  const scratch: NodeJS.ProcessEnv = {};
  for (const key of [
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_QUARANTINE_PATH",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_AUTHOR_DATE",
    "GIT_COMMITTER_DATE",
  ]) {
    if (env[key] !== undefined) scratch[key] = env[key];
  }
  const config = [
    "core.hooksPath=/dev/null",
    "submodule.recurse=false",
    "protocol.allow=never",
    "commit.gpgSign=false",
    "gc.auto=0",
    "maintenance.auto=false",
    "user.name=Sine",
    "user.email=bot@localhost.invalid",
  ];
  return {
    command: "/usr/bin/git",
    args: [
      ...WORKSPACE_GIT_HARDENED_CONFIG_ARGS,
      ...config.flatMap((value) => ["-c", value]),
      ...args.map((arg, index) =>
        args[index - 1] === "-c" && /^core\.hookspath=/iu.test(arg)
          ? "core.hooksPath=/dev/null"
          : arg,
      ),
    ],
    env: {
      ...scratch,
      PATH: "/usr/bin:/bin",
      LC_ALL: "C",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_TERMINAL_PROMPT: "0",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_NO_LAZY_FETCH: "1",
      GIT_ALLOW_PROTOCOL: "",
      GIT_OPTIONAL_LOCKS: "0",
    },
  };
}
