import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  providerUsageSchema,
  SESSION_MS,
  WEEK_MS,
} from "../../../shared/provider-usage";
import {
  ANTIGRAVITY_USAGE_MIN_VERSION,
  antigravityUsageEnv,
  createAntigravityUsageReader,
  mapAntigravityUsage,
  runAntigravityUsage,
  type RunUsageCommand,
} from "./usage";

const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length)
    await rm(dirs.pop()!, { recursive: true, force: true }).catch(() => {});
});

async function makeProfile(
  options: {
    token?: unknown;
    authType?: string;
  } = {},
) {
  const dir = await mkdtemp(join(tmpdir(), "relay-agy-usage-test-"));
  dirs.push(dir);
  const acp = join(dir, "antigravity-acp");
  await mkdir(acp, { recursive: true });
  if (options.authType) {
    await writeFile(
      join(acp, "settings.json"),
      JSON.stringify({ auth: { type: options.authType } }),
    );
  }
  if (options.token !== undefined) {
    await writeFile(
      join(acp, "antigravity-oauth-token"),
      JSON.stringify(options.token),
    );
  }
  return dir;
}

const savedToken = (refresh = "refresh-a") => ({
  token: {
    access_token: "access-a",
    refresh_token: refresh,
    expiry: "2099-01-01T00:00:00Z",
  },
});

// Recorded from `agy usage --json` 1.5.25 (descriptions trimmed).
const SAMPLE_OUTPUT = {
  conversation_id: "",
  status: "SUCCESS",
  response: "",
  command: {
    name: "usage",
    data: {
      groups: [
        {
          name: "Claude and GPT models",
          buckets: [
            {
              id: "3p-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 1,
              reset_time: "1970-01-01T00:00:00Z",
            },
            {
              id: "3p-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0.9,
              reset_time: "2026-12-07T12:16:43Z",
            },
          ],
        },
        {
          name: "Gemini Models",
          buckets: [
            {
              id: "gemini-weekly",
              name: "Weekly Limit Remaining",
              window: "weekly",
              remaining_fraction: 0.43,
              reset_time: "2026-12-12T21:56:28Z",
            },
            {
              id: "gemini-5h",
              name: "Five Hour Limit Remaining",
              window: "5h",
              remaining_fraction: 0,
              reset_time: "2026-12-07T12:16:43Z",
            },
          ],
        },
      ],
    },
  },
};

describe("mapAntigravityUsage", () => {
  it("groups Gemini ahead of Claude & GPT, shortest cadence first, and drops epoch resets", () => {
    const windows = mapAntigravityUsage(JSON.stringify(SAMPLE_OUTPUT));
    expect(windows).toEqual([
      {
        id: "gemini-5h",
        label: "Gemini · 5h",
        kind: "session",
        usedPercent: 100,
        resetsAt: Date.parse("2026-12-07T12:16:43Z"),
        periodMs: SESSION_MS,
      },
      {
        id: "gemini-weekly",
        label: "Gemini · Weekly",
        kind: "weekly",
        usedPercent: expect.closeTo(57, 5),
        resetsAt: Date.parse("2026-12-12T21:56:28Z"),
        periodMs: WEEK_MS,
      },
      {
        id: "3p-5h",
        label: "Claude & GPT · 5h",
        kind: "session",
        usedPercent: expect.closeTo(10, 5),
        resetsAt: Date.parse("2026-12-07T12:16:43Z"),
        periodMs: SESSION_MS,
      },
      {
        id: "3p-weekly",
        label: "Claude & GPT · Weekly",
        kind: "weekly",
        usedPercent: 0,
        resetsAt: null,
        periodMs: WEEK_MS,
      },
    ]);
  });

  it("drops disabled buckets, unknown windows, rolling resets on untouched pools, and invalid payloads", () => {
    const payload = {
      status: "SUCCESS",
      command: {
        name: "usage",
        data: {
          groups: [
            {
              name: "Gemini Models",
              buckets: [
                {
                  id: "gemini-5h",
                  window: "5h",
                  remaining_fraction: 1,
                  reset_time: "2026-12-07T17:00:00Z",
                },
                {
                  id: "gemini-disabled",
                  window: "weekly",
                  disabled: true,
                  remaining_fraction: 0.5,
                },
                {
                  id: "gemini-other",
                  window: "daily",
                  remaining_fraction: 0.5,
                },
              ],
            },
          ],
        },
      },
    };
    expect(mapAntigravityUsage(JSON.stringify(payload))).toEqual([
      {
        id: "gemini-5h",
        label: "Gemini · 5h",
        kind: "session",
        usedPercent: 0,
        resetsAt: null,
        periodMs: SESSION_MS,
      },
    ]);
    expect(mapAntigravityUsage("not json")).toBeNull();
    expect(
      mapAntigravityUsage(
        JSON.stringify({
          status: "ERROR",
          command: { name: "usage", data: { groups: [] } },
        }),
      ),
    ).toBeNull();
  });
});

describe("antigravityUsageEnv", () => {
  it("isolates HOME/USERPROFILE, strips ambient Google credentials, and pins file storage", () => {
    const env = antigravityUsageEnv("/tmp/isolated-home", {
      PATH: "/usr/bin",
      HOME: "/real/home",
      USERPROFILE: "C:\\Users\\real",
      GEMINI_HOME: "/custom/gemini",
      GEMINI_API_KEY: "secret",
      google_api_key: "secret-lower",
      AGY_CLI_DISABLE_AUTO_UPDATE: "1",
    });
    expect(env.HOME).toBe("/tmp/isolated-home");
    expect(env.USERPROFILE).toBe("/tmp/isolated-home");
    expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1");
    expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe("true");
    expect(env.PATH).toBe("/usr/bin");
    expect(env.GEMINI_HOME).toBeUndefined();
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.google_api_key).toBeUndefined();
  });
});

describe("createAntigravityUsageReader", () => {
  const cli = {
    version: ANTIGRAVITY_USAGE_MIN_VERSION,
    command: "/bin/agy",
    args: [],
  };

  it("copies the profile token into a temporary home, parses limits, and removes the temp home", async () => {
    const home = await makeProfile({
      token: savedToken(),
      authType: "oauth-personal",
    });
    let seenHome = "";
    let seenToken = "";
    const run: RunUsageCommand = async (_cli, usageHome, env) => {
      seenHome = usageHome;
      expect(env.HOME).toBe(usageHome);
      expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe("1");
      seenToken = await readFile(
        join(
          usageHome,
          ".gemini",
          "antigravity-cli",
          "antigravity-oauth-token",
        ),
        "utf8",
      );
      return {
        code: 0,
        stdout: JSON.stringify(SAMPLE_OUTPUT),
        stderr: "",
        timedOut: false,
      };
    };

    const result = await createAntigravityUsageReader(home, {
      installed: async () => cli,
      run,
    })();

    expect(providerUsageSchema.parse(result).windows).toHaveLength(4);
    expect(result.message).toBeNull();
    expect(JSON.parse(seenToken)).toEqual(savedToken());
    await expect(stat(seenHome)).rejects.toThrow();
    // Original profile token stays untouched.
    expect(
      JSON.parse(
        await readFile(
          join(home, "antigravity-acp", "antigravity-oauth-token"),
          "utf8",
        ),
      ),
    ).toEqual(savedToken());
  });

  it("skips spawning for non-Google auth, older CLI versions, missing CLI, and signed-out profiles", async () => {
    let calls = 0;
    const run: RunUsageCommand = async () => {
      calls++;
      return { code: 0, stdout: "", stderr: "", timedOut: false };
    };

    const apiKeyHome = await makeProfile({
      authType: "gemini-api-key",
      token: savedToken(),
    });
    expect(
      (
        await createAntigravityUsageReader(apiKeyHome, {
          installed: async () => cli,
          run,
        })()
      ).message,
    ).toContain("Google sign-in");

    const signedOutHome = await makeProfile({ authType: "oauth-personal" });
    expect(
      (
        await createAntigravityUsageReader(signedOutHome, {
          installed: async () => cli,
          run,
        })()
      ).message,
    ).toContain("Sign in");

    const signedInHome = await makeProfile({
      authType: "oauth-personal",
      token: savedToken(),
    });
    expect(
      (
        await createAntigravityUsageReader(signedInHome, {
          installed: async () => undefined,
          run,
        })()
      ).message,
    ).toContain("Settings → Agents");

    expect(
      (
        await createAntigravityUsageReader(signedInHome, {
          installed: async () => ({ ...cli, version: "1.5.21" }),
          run,
        })()
      ).message,
    ).toContain("1.5.22");

    expect(calls).toBe(0);
  });

  it("classifies CLI errors without touching saved credentials", async () => {
    const home = await makeProfile({ token: savedToken() });
    const probeWith = (
      result: Partial<{
        code: number | null;
        stdout: string;
        stderr: string;
        timedOut: boolean;
      }>,
    ) =>
      createAntigravityUsageReader(home, {
        installed: async () => cli,
        run: async () => ({
          code: 1,
          stdout: "",
          stderr: "",
          timedOut: false,
          ...result,
        }),
      })();

    expect(
      (
        await probeWith({
          stderr: "Error: Please sign in to view account usage.",
        })
      ).message,
    ).toContain("Sign in");
    expect(
      (await probeWith({ stderr: 'Error: unexpected argument "usage".' }))
        .message,
    ).toContain("1.5.22");
    expect((await probeWith({ timedOut: true })).message).toContain("Refresh");
    expect((await probeWith({ code: 0, stdout: "bad" })).message).toContain(
      "Refresh",
    );
    await expect(
      stat(join(home, "antigravity-acp", "antigravity-oauth-token")),
    ).resolves.toBeDefined();
  });

  it("discards a stale read when the profile signs out or switches accounts mid-read", async () => {
    const home = await makeProfile({ token: savedToken("first") });
    const tokenPath = join(home, "antigravity-acp", "antigravity-oauth-token");

    // Sign out during the read -> must report signed out, not stale windows.
    const afterSignOut = await createAntigravityUsageReader(home, {
      installed: async () => cli,
      run: async () => {
        await rm(tokenPath);
        return {
          code: 0,
          stdout: JSON.stringify(SAMPLE_OUTPUT),
          stderr: "",
          timedOut: false,
        };
      },
    })();
    expect(afterSignOut.windows).toEqual([]);
    expect(afterSignOut.message).toContain("Sign in");

    // Switch account during the first read -> retries once and returns the new account's limits.
    await writeFile(tokenPath, JSON.stringify(savedToken("first")));
    let attempt = 0;
    const afterSwitch = await createAntigravityUsageReader(home, {
      installed: async () => cli,
      run: async () => {
        attempt++;
        if (attempt === 1) {
          await writeFile(tokenPath, JSON.stringify(savedToken("second")));
          return {
            code: 0,
            stdout: JSON.stringify(SAMPLE_OUTPUT),
            stderr: "",
            timedOut: false,
          };
        }
        return {
          code: 0,
          stdout: JSON.stringify({
            status: "SUCCESS",
            command: {
              name: "usage",
              data: {
                groups: [
                  {
                    name: "Gemini Models",
                    buckets: [
                      {
                        id: "gemini-5h",
                        window: "5h",
                        remaining_fraction: 0.75,
                        reset_time: "2026-12-07T15:00:00Z",
                      },
                    ],
                  },
                ],
              },
            },
          }),
          stderr: "",
          timedOut: false,
        };
      },
    })();
    expect(attempt).toBe(2);
    expect(afterSwitch.windows).toHaveLength(1);
    expect(afterSwitch.windows[0]!.usedPercent).toBeCloseTo(25, 5);
  });

  it.skipIf(process.platform === "win32")(
    "spawns a real executable, passes isolated HOME, and kills on timeout",
    async () => {
      const binDir = await mkdtemp(join(tmpdir(), "relay-agy-bin-"));
      dirs.push(binDir);
      const script = join(binDir, "agy");
      await writeFile(
        script,
        [
          "#!/bin/sh",
          '[ "$1 $2" = "usage --json" ] || exit 9',
          '[ "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" = "1" ] || exit 8',
          '[ "$AGY_CLI_DISABLE_AUTO_UPDATE" = "true" ] || exit 7',
          'test -f "$HOME/.gemini/antigravity-cli/antigravity-oauth-token" || exit 6',
          `printf '%s' '${JSON.stringify(SAMPLE_OUTPUT)}'`,
        ].join("\n"),
      );
      await chmod(script, 0o755);

      const home = await makeProfile({ token: savedToken() });
      const result = await createAntigravityUsageReader(home, {
        installed: async () => ({
          version: ANTIGRAVITY_USAGE_MIN_VERSION,
          command: script,
          args: [],
        }),
      })();
      expect(result.windows).toHaveLength(4);

      const hang = join(binDir, "agy-hang");
      await writeFile(hang, "#!/bin/sh\nsleep 30\n");
      await chmod(hang, 0o755);
      const timed = await runAntigravityUsage(
        { version: ANTIGRAVITY_USAGE_MIN_VERSION, command: hang, args: [] },
        binDir,
        antigravityUsageEnv(binDir),
        150,
      );
      expect(timed.timedOut).toBe(true);
    },
  );
});
