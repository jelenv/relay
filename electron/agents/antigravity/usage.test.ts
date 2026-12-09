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
  mapAntigravityUsage,
  probeAntigravityUsage,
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
  options: { token?: unknown; authType?: string } = {},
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

const usagePayload = (groups: unknown[]) => ({
  status: "SUCCESS",
  command: { name: "usage", data: { groups } },
});

// Recorded from `agy usage --json` 1.5.25, plus disabled/unknown/rolling edge buckets.
const SAMPLE_OUTPUT = usagePayload([
  {
    name: "Claude and GPT models",
    buckets: [
      {
        id: "3p-weekly",
        window: "weekly",
        remaining_fraction: 1,
        reset_time: "1970-01-01T00:00:00Z",
      },
      {
        id: "3p-5h",
        window: "5h",
        remaining_fraction: 1,
        reset_time: "2026-12-07T17:00:00Z",
      },
    ],
  },
  {
    name: "Gemini Models",
    buckets: [
      {
        id: "gemini-weekly",
        window: "weekly",
        remaining_fraction: 0.43,
        reset_time: "2026-12-12T21:56:28Z",
      },
      {
        id: "gemini-5h",
        window: "5h",
        remaining_fraction: 0,
        reset_time: "2026-12-07T12:16:43Z",
      },
      {
        id: "gemini-disabled",
        window: "weekly",
        disabled: true,
        remaining_fraction: 0.5,
      },
      { id: "gemini-other", window: "daily", remaining_fraction: 0.5 },
    ],
  },
]);

/** Cross-platform fake `agy` script executed through Node. */
async function makeFakeAgy(body: string, version = "1.5.22") {
  const dir = await makeTempDir("relay-agy-bin-");
  const script = join(dir, "fake-agy.mjs");
  await writeFile(script, body);
  return { version, command: process.execPath, args: [script] };
}

describe("probeAntigravityUsage", () => {
  it("isolates HOME/USERPROFILE, strips ambient Google vars, maps and sorts pools, keeps persistent state, and deletes copied token", async () => {
    const home = await makeProfile({
      token: savedToken(),
      authType: "oauth-personal",
    });
    const usageHome = await makeTempDir("relay-agy-usage-home-");
    const capturePath = join(usageHome, "captured.json");
    const cli = await makeFakeAgy(`
      import { readFileSync, writeFileSync } from "node:fs";
      import { join } from "node:path";
      const cliDir = join(process.env.HOME, ".gemini", "antigravity-cli");
      writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({
        argv: process.argv.slice(2),
        home: process.env.HOME,
        userProfile: process.env.USERPROFILE,
        forceFile: process.env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE,
        disableUpdate: process.env.AGY_CLI_DISABLE_AUTO_UPDATE,
        envKeys: Object.keys(process.env),
        token: JSON.parse(readFileSync(join(cliDir, "antigravity-oauth-token"), "utf8")),
      }));
      writeFileSync(join(cliDir, "installation_id"), "stable-id");
      process.stdout.write(${JSON.stringify(JSON.stringify(SAMPLE_OUTPUT))});
    `);

    const result = await probeAntigravityUsage(home, {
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
    });

    expect(providerUsageSchema.parse(result)).toEqual({
      provider: "antigravity",
      message: null,
      windows: [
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
          usedPercent: 0,
          resetsAt: null,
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
      ],
    });

    const captured = JSON.parse(await readFile(capturePath, "utf8"));
    expect(captured).toMatchObject({
      argv: ["usage", "--json"],
      home: usageHome,
      userProfile: usageHome,
      forceFile: "1",
      disableUpdate: "true",
      token: savedToken(),
    });
    const upperKeys = new Set(
      captured.envKeys.map((k: string) => k.toUpperCase()),
    );
    for (const stripped of ["GEMINI_HOME", "GEMINI_API_KEY", "GOOGLE_API_KEY"])
      expect(upperKeys.has(stripped)).toBe(false);
    expect(
      captured.envKeys.filter((k: string) => k.toUpperCase() === "USERPROFILE"),
    ).toEqual(["USERPROFILE"]);
    expect(
      captured.envKeys.filter((k: string) => k.toUpperCase() === "HOME"),
    ).toEqual(["HOME"]);

    const cliDir = join(usageHome, ".gemini", "antigravity-cli");
    await expect(
      stat(join(cliDir, "antigravity-oauth-token")),
    ).rejects.toThrow();
    expect(await readFile(join(cliDir, "installation_id"), "utf8")).toBe(
      "stable-id",
    );
    expect(
      JSON.parse(
        await readFile(
          join(home, "antigravity-acp", "antigravity-oauth-token"),
          "utf8",
        ),
      ),
    ).toEqual(savedToken());
  });

  it("skips spawning for non-Google auth, signed-out profiles, missing CLI, and CLI older than 1.5.22", async () => {
    const marker = join(await makeTempDir("relay-agy-nospawn-"), "ran");
    const cli = await makeFakeAgy(
      `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "ran");`,
    );
    const cases = [
      {
        home: await makeProfile({
          authType: "gemini-api-key",
          token: savedToken(),
        }),
        installed: cli,
        expected: "Google sign-in",
      },
      {
        home: await makeProfile({ authType: "oauth-personal" }),
        installed: cli,
        expected: "Sign in",
      },
      {
        home: await makeProfile({
          authType: "oauth-personal",
          token: savedToken(),
        }),
        installed: undefined,
        expected: "Settings → Agents",
      },
      {
        home: await makeProfile({
          authType: "oauth-personal",
          token: savedToken(),
        }),
        installed: { ...cli, version: "1.5.21" },
        expected: "1.5.22",
      },
    ];
    for (const c of cases) {
      const res = await probeAntigravityUsage(c.home, {
        installed: async () => c.installed,
      });
      expect(res.message).toContain(c.expected);
    }
    await expect(stat(marker)).rejects.toThrow();
  });

  it("classifies CLI errors and timeouts without touching saved credentials", async () => {
    const home = await makeProfile({ token: savedToken() });
    const usageHome = await makeTempDir("relay-agy-errors-");
    const cases = [
      {
        body: `process.stderr.write("Error: Please sign in to view account usage.\\n"); process.exit(1);`,
        expected: "Sign in",
      },
      {
        body: `process.stderr.write('Error: unexpected argument "usage".\\n'); process.exit(1);`,
        version: "custom-dev",
        expected: "1.5.22",
      },
      {
        body: `process.stdout.write("not json");`,
        expected: "Refresh",
      },
      {
        body: `process.stdout.write('{"status":"ERROR","command":{"name":"usage","data":{"groups":[]}}}');`,
        expected: "Refresh",
      },
      {
        body: `setTimeout(() => {}, 30000);`,
        timeoutMs: 150,
        expected: "Refresh",
      },
    ];
    for (const c of cases) {
      const cli = await makeFakeAgy(c.body, c.version);
      const res = await probeAntigravityUsage(home, {
        installed: async () => cli,
        usageHome,
        timeoutMs: c.timeoutMs,
      });
      expect(res.message).toContain(c.expected);
    }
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

  it("discards a stale read on mid-read sign-out and retries once on account switch", async () => {
    const home = await makeProfile({ token: savedToken("first") });
    const tokenPath = join(home, "antigravity-acp", "antigravity-oauth-token");

    const signOutCli = await makeFakeAgy(`
      import { rmSync } from "node:fs";
      rmSync(${JSON.stringify(tokenPath)});
      process.stdout.write(${JSON.stringify(JSON.stringify(SAMPLE_OUTPUT))});
    `);
    const afterSignOut = await probeAntigravityUsage(home, {
      installed: async () => signOutCli,
    });
    expect(afterSignOut.windows).toEqual([]);
    expect(afterSignOut.message).toContain("Sign in");

    await writeFile(tokenPath, JSON.stringify(savedToken("first")));
    const countFile = join(home, "attempts.txt");
    const secondPayload = usagePayload([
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
    ]);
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
    const afterSwitch = await probeAntigravityUsage(home, {
      installed: async () => switchCli,
    });
    expect(await readFile(countFile, "utf8")).toBe("2");
    expect(afterSwitch.windows.map((w) => w.usedPercent)).toEqual([25]);
  });

  it("lets overlapping reads on one usage home each keep their token", async () => {
    const home = await makeProfile({
      token: savedToken(),
      authType: "oauth-personal",
    });
    const usageHome = await makeTempDir("relay-agy-usage-home-");
    const cli = await makeFakeAgy(`
      import { readFileSync } from "node:fs";
      import { join } from "node:path";
      await new Promise((resolve) => setTimeout(resolve, 300));
      try {
        readFileSync(join(process.env.HOME, ".gemini", "antigravity-cli", "antigravity-oauth-token"));
      } catch {
        process.stderr.write("Please sign in");
        process.exit(1);
      }
      process.stdout.write(${JSON.stringify(JSON.stringify(SAMPLE_OUTPUT))});
    `);
    const read = () =>
      probeAntigravityUsage(home, { installed: async () => cli, usageHome });

    const first = read();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const results = await Promise.all([first, read()]);

    expect(results.map((r) => r.message)).toEqual([null, null]);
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

describe("mapAntigravityUsage", () => {
  it("shows a 5h bucket turned off by a spent week as spent until the week resets", () => {
    const weekReset = "2026-12-12T21:56:28Z";
    const windows = mapAntigravityUsage(
      JSON.stringify(
        usagePayload([
          {
            name: "Gemini Models",
            buckets: [
              {
                id: "gemini-weekly",
                window: "weekly",
                remaining_fraction: 0,
                reset_time: weekReset,
              },
              {
                id: "gemini-5h",
                window: "5h",
                disabled: true,
                remaining_fraction: 0.8,
                reset_time: "1970-01-01T00:00:00Z",
              },
            ],
          },
        ]),
      ),
    );

    expect(windows?.find((w) => w.id === "gemini-5h")).toMatchObject({
      usedPercent: 100,
      resetsAt: Date.parse(weekReset),
    });
  });
});
