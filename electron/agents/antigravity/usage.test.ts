import {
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
  createAntigravityUsageReader,
  mapAntigravityUsage,
  sweepAntigravityUsageTokens,
} from "./usage";

const dirs: string[] = [];

afterEach(async () => {
  while (dirs.length)
    await rm(dirs.pop()!, { recursive: true, force: true }).catch(() => {});
});

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

async function makeProfile(
  options: {
    token?: unknown;
    authType?: string;
  } = {},
) {
  const dir = await makeTempDir("relay-agy-usage-test-");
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

/** Writes a cross-platform Node script that plays the `agy` CLI. */
async function makeFakeAgy(body: string, version = "1.5.22") {
  const dir = await makeTempDir("relay-agy-bin-");
  const script = join(dir, "fake-agy.mjs");
  await writeFile(script, body);
  return { version, command: process.execPath, args: [script] };
}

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

describe("createAntigravityUsageReader", () => {
  it("isolates HOME/USERPROFILE, strips ambient Google vars, keeps persistent state, and deletes copied token", async () => {
    const home = await makeProfile({
      token: savedToken(),
      authType: "oauth-personal",
    });
    const usageHome = await makeTempDir("relay-agy-usage-home-");
    const capturePath = join(usageHome, "captured.json");
    const cli = await makeFakeAgy(`
      import { readFileSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      const tokenPath = join(process.env.HOME, ".gemini", "antigravity-cli", "antigravity-oauth-token");
      writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({
        argv: process.argv.slice(2),
        home: process.env.HOME,
        userProfile: process.env.USERPROFILE,
        forceFile: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
        disableUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
        envKeys: Object.keys(process.env),
        token: JSON.parse(readFileSync(tokenPath, "utf8")),
      }));
      // Simulate CLI persistent state that must survive across reads.
      writeFileSync(join(process.env.HOME, ".gemini", "antigravity-cli", "installation_id"), "stable-id");
      process.stdout.write(${JSON.stringify(JSON.stringify(SAMPLE_OUTPUT))});
    `);

    const result = await createAntigravityUsageReader(home, {
      installed: async () => cli,
      usageHome,
      baseEnv: {
        ...process.env,
        home: "/real/lower-home",
        UserProfile: "C:\\Users\\real",
        GEMINI_HOME: "/custom/gemini",
        GEMINI_API_KEY: "secret",
        google_api_key: "secret-lower",
        AGY_CLI_DISABLE_AUTO_UPDATE: "1",
      },
    })();

    expect(providerUsageSchema.parse(result).windows).toHaveLength(4);
    expect(result.message).toBeNull();

    const captured = JSON.parse(await readFile(capturePath, "utf8"));
    expect(captured.argv).toEqual(["usage", "--json"]);
    expect(captured.home).toBe(usageHome);
    expect(captured.userProfile).toBe(usageHome);
    expect(captured.forceFile).toBe("1");
    expect(captured.disableUpdate).toBe("true");
    expect(captured.token).toEqual(savedToken());
    // Stripped case-insensitively so Windows mixed-case keys cannot collide.
    const upperKeys = new Set(
      captured.envKeys.map((k: string) => k.toUpperCase()),
    );
    expect(upperKeys.has("GEMINI_HOME")).toBe(false);
    expect(upperKeys.has("GEMINI_API_KEY")).toBe(false);
    expect(upperKeys.has("GOOGLE_API_KEY")).toBe(false);
    expect(
      captured.envKeys.filter((k: string) => k.toUpperCase() === "USERPROFILE"),
    ).toEqual(["USERPROFILE"]);
    expect(
      captured.envKeys.filter((k: string) => k.toUpperCase() === "HOME"),
    ).toEqual(["HOME"]);

    // Copied token is deleted after the read; persistent CLI state stays; original token is untouched.
    await expect(
      stat(
        join(
          usageHome,
          ".gemini",
          "antigravity-cli",
          "antigravity-oauth-token",
        ),
      ),
    ).rejects.toThrow();
    expect(
      await readFile(
        join(usageHome, ".gemini", "antigravity-cli", "installation_id"),
        "utf8",
      ),
    ).toBe("stable-id");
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
    const markerDir = await makeTempDir("relay-agy-nospawn-");
    const marker = join(markerDir, "ran");
    const cli = await makeFakeAgy(`
      import { writeFileSync } from "node:fs";
      writeFileSync(${JSON.stringify(marker)}, "ran");
    `);

    const apiKeyHome = await makeProfile({
      authType: "gemini-api-key",
      token: savedToken(),
    });
    expect(
      (
        await createAntigravityUsageReader(apiKeyHome, {
          installed: async () => cli,
        })()
      ).message,
    ).toContain("Google sign-in");

    const signedOutHome = await makeProfile({ authType: "oauth-personal" });
    expect(
      (
        await createAntigravityUsageReader(signedOutHome, {
          installed: async () => cli,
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
        })()
      ).message,
    ).toContain("Settings → Agents");

    expect(
      (
        await createAntigravityUsageReader(signedInHome, {
          installed: async () => ({ ...cli, version: "1.5.21" }),
        })()
      ).message,
    ).toContain("1.5.22");

    await expect(stat(marker)).rejects.toThrow();
  });

  it("classifies CLI errors and timeouts without touching saved credentials", async () => {
    const home = await makeProfile({ token: savedToken() });
    const usageHome = await makeTempDir("relay-agy-errors-");

    const signedOutCli = await makeFakeAgy(
      `process.stderr.write("Error: Please sign in to view account usage.\\n"); process.exit(1);`,
    );
    expect(
      (
        await createAntigravityUsageReader(home, {
          installed: async () => signedOutCli,
          usageHome,
        })()
      ).message,
    ).toContain("Sign in");

    const oldCli = await makeFakeAgy(
      `process.stderr.write('Error: unexpected argument "usage".\\n'); process.exit(1);`,
      "custom-dev",
    );
    expect(
      (
        await createAntigravityUsageReader(home, {
          installed: async () => oldCli,
          usageHome,
        })()
      ).message,
    ).toContain("1.5.22");

    const badJsonCli = await makeFakeAgy(`process.stdout.write("not json");`);
    expect(
      (
        await createAntigravityUsageReader(home, {
          installed: async () => badJsonCli,
          usageHome,
        })()
      ).message,
    ).toContain("Refresh");

    const hangCli = await makeFakeAgy(`setTimeout(() => {}, 30000);`);
    expect(
      (
        await createAntigravityUsageReader(home, {
          installed: async () => hangCli,
          usageHome,
          timeoutMs: 150,
        })()
      ).message,
    ).toContain("Refresh");

    // Original token stays intact; copied token was removed after timeout too.
    await expect(
      stat(join(home, "antigravity-acp", "antigravity-oauth-token")),
    ).resolves.toBeDefined();
    await expect(
      stat(
        join(
          usageHome,
          ".gemini",
          "antigravity-cli",
          "antigravity-oauth-token",
        ),
      ),
    ).rejects.toThrow();
  });

  it("discards a stale read when the profile signs out or switches accounts mid-read", async () => {
    const home = await makeProfile({ token: savedToken("first") });
    const tokenPath = join(home, "antigravity-acp", "antigravity-oauth-token");

    // Sign out during the read -> must report signed out, not stale windows.
    const signOutCli = await makeFakeAgy(`
      import { rmSync } from "node:fs";
      rmSync(${JSON.stringify(tokenPath)});
      process.stdout.write(${JSON.stringify(JSON.stringify(SAMPLE_OUTPUT))});
    `);
    const afterSignOut = await createAntigravityUsageReader(home, {
      installed: async () => signOutCli,
    })();
    expect(afterSignOut.windows).toEqual([]);
    expect(afterSignOut.message).toContain("Sign in");

    // Switch account during the first read -> retries once and returns the new account's limits.
    await writeFile(tokenPath, JSON.stringify(savedToken("first")));
    const countFile = join(home, "attempts.txt");
    const secondPayload = {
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
    };
    const switchCli = await makeFakeAgy(`
      import { existsSync, readFileSync, writeFileSync } from "node:fs";
      const n = existsSync(${JSON.stringify(countFile)}) ? Number(readFileSync(${JSON.stringify(countFile)}, "utf8")) + 1 : 1;
      writeFileSync(${JSON.stringify(countFile)}, String(n));
      if (n === 1) {
        writeFileSync(${JSON.stringify(tokenPath)}, ${JSON.stringify(JSON.stringify(savedToken("second")))});
        process.stdout.write(${JSON.stringify(JSON.stringify(SAMPLE_OUTPUT))});
      } else {
        process.stdout.write(${JSON.stringify(JSON.stringify(secondPayload))});
      }
    `);
    const afterSwitch = await createAntigravityUsageReader(home, {
      installed: async () => switchCli,
    })();
    expect(await readFile(countFile, "utf8")).toBe("2");
    expect(afterSwitch.windows).toHaveLength(1);
    expect(afterSwitch.windows[0]!.usedPercent).toBeCloseTo(25, 5);
  });

  it("sweeps leftover copied usage tokens at startup without removing persistent CLI state", async () => {
    const root = await makeTempDir("relay-agy-sweep-");
    const cliDir = join(
      root,
      "usage-home",
      "work",
      ".gemini",
      "antigravity-cli",
    );
    await mkdir(cliDir, { recursive: true });
    const token = join(cliDir, "antigravity-oauth-token");
    const installId = join(cliDir, "installation_id");
    await writeFile(token, "leftover-token");
    await writeFile(installId, "keep-me");

    await sweepAntigravityUsageTokens(root);

    await expect(stat(token)).rejects.toThrow();
    expect(await readFile(installId, "utf8")).toBe("keep-me");
  });
});
