import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  extractColabAuthUrl,
  outputLooksSignedOut,
  parseColabUsage,
} from "./cli";
import { colabSetupStatus, colabSignIn, colabSignOut } from "./setup";

let root: string;
let savedColabBin: string | undefined;

async function writeFakeColab(script: string): Promise<string> {
  const file = join(root, "fake-colab");
  await writeFile(file, `#!/usr/bin/env node\n${script}\n`, "utf8");
  await chmod(file, 0o755);
  process.env.COLAB_BIN = file;
  return file;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "relay-colab-test-"));
  savedColabBin = process.env.COLAB_BIN;
});

afterEach(async () => {
  if (savedColabBin === undefined) delete process.env.COLAB_BIN;
  else process.env.COLAB_BIN = savedColabBin;
  await rm(root, { recursive: true, force: true });
});

describe("colab CLI parsers", () => {
  it("parses balance, hourly rate, and active assignments from colab usage", () => {
    const out = [
      "Current balance: 94.20 compute units",
      "Usage rate: 10.05/hr",
      "Active assignments: 1",
    ].join("\n");
    expect(parseColabUsage(out)).toEqual({
      balance: 94.2,
      ratePerHour: 10.05,
      activeAssignments: 1,
    });
  });

  it("extracts the Google OAuth URL from remote auth output", () => {
    const out = [
      "To authorize colab-cli, visit this URL in any browser:",
      "",
      "  https://accounts.google.com/o/oauth2/auth?client_id=123&token_usage=remote",
      "",
      "Enter the authorization code: ",
    ].join("\n");
    expect(extractColabAuthUrl(out)).toBe(
      "https://accounts.google.com/o/oauth2/auth?client_id=123&token_usage=remote",
    );
    expect(outputLooksSignedOut(out)).toBe(true);
  });

  it("does not treat network or backend failures as signed out", () => {
    const out = "[colab] Warning: failed to fetch compute-unit info: 503 Service Unavailable";
    expect(outputLooksSignedOut(out)).toBe(false);
    expect(parseColabUsage(out)).toBeUndefined();
  });
});

describe("colab setup and sign-in", () => {
  it("reports ready with version and usage when signed in", async () => {
    const cli = await writeFakeColab(`
      const cmd = process.argv[2];
      if (cmd === "version") {
        console.log("google-colab-cli 0.4.2");
      } else if (cmd === "usage") {
        console.log("Current balance: 88.50 compute units\\nUsage rate: 0.00/hr\\nActive assignments: 0");
      }
    `);

    const state = await colabSetupStatus();
    expect(state).toEqual({
      status: "ready",
      cliPath: cli,
      version: "0.4.2",
      usage: { balance: 88.5, ratePerHour: 0, activeAssignments: 0 },
    });
  });

  it("reports signed-out without hanging when colab prompts for an OAuth code", async () => {
    const cli = await writeFakeColab(`
      const cmd = process.argv[2];
      if (cmd === "version") {
        console.log("0.4.2");
      } else if (cmd === "usage") {
        console.error("To authorize colab-cli, visit this URL in any browser:\\n\\n  https://accounts.google.com/o/oauth2/auth?x=1\\n");
        console.error("Enter the authorization code: ");
        process.exit(1);
      }
    `);

    const state = await colabSetupStatus();
    expect(state).toEqual({
      status: "signed-out",
      cliPath: cli,
      version: "0.4.2",
    });
  });

  it("reports an error rather than signed-out on backend failures", async () => {
    const cli = await writeFakeColab(`
      if (process.argv[2] === "version") console.log("0.4.2");
      else {
        console.error("[colab] Warning: failed to fetch compute-unit info: 503 Service Unavailable");
        process.exit(1);
      }
    `);

    const state = await colabSetupStatus();
    expect(state).toEqual({
      status: "error",
      cliPath: cli,
      version: "0.4.2",
      message:
        "[colab] Warning: failed to fetch compute-unit info: 503 Service Unavailable",
    });
  });

  it("completes the copy-paste OAuth flow, saves credentials, and signs out", async () => {
    const tokenFile = join(root, "token.txt");
    const cli = await writeFakeColab(`
      const fs = require("node:fs");
      const tokenFile = ${JSON.stringify(tokenFile)};
      const cmd = process.argv[2];
      if (cmd === "version") {
        console.log("0.4.2");
        process.exit(0);
      }
      if (cmd === "logout") {
        fs.rmSync(tokenFile, { force: true });
        console.log("[colab] Logged out.");
        process.exit(0);
      }
      if (cmd === "usage") {
        if (fs.existsSync(tokenFile)) {
          console.log("Current balance: 100.00 compute units\\nUsage rate: 0.00/hr\\nActive assignments: 0");
          process.exit(0);
        }
        process.stderr.write("To authorize colab-cli, visit this URL in any browser:\\n  https://accounts.google.com/o/oauth2/auth?flow=test\\nEnter the authorization code: ");
        let buf = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", (chunk) => {
          buf += chunk;
          if (buf.includes("\\n")) {
            const code = buf.trim();
            if (code !== "secret-auth-code") {
              process.stderr.write("Invalid grant for " + code + "\\n");
              process.exit(1);
            }
            fs.writeFileSync(tokenFile, "ok");
            console.log("Current balance: 100.00 compute units\\nUsage rate: 0.00/hr\\nActive assignments: 0");
            process.exit(0);
          }
        });
        process.stdin.on("end", () => process.exit(1));
      }
    `);

    expect(await colabSetupStatus()).toEqual({
      status: "signed-out",
      cliPath: cli,
      version: "0.4.2",
    });

    // Wrong code must fail without echoing the submitted code back to the UI.
    const bad = await colabSignIn({ kind: "start" });
    expect(bad.kind).toBe("prompt");
    if (bad.kind !== "prompt") throw new Error("Expected prompt");
    expect(bad.attempt.url).toBe(
      "https://accounts.google.com/o/oauth2/auth?flow=test",
    );
    await expect(
      colabSignIn({
        kind: "complete",
        attemptId: bad.attempt.attemptId,
        code: "wrong-secret-code",
      }),
    ).rejects.toThrow(/rejected/i);

    // Valid code signs in and returns ready state with balance.
    const good = await colabSignIn({ kind: "start" });
    expect(good.kind).toBe("prompt");
    if (good.kind !== "prompt") throw new Error("Expected prompt");
    const done = await colabSignIn({
      kind: "complete",
      attemptId: good.attempt.attemptId,
      code: "secret-auth-code",
    });
    expect(done).toEqual({
      kind: "done",
      setup: {
        status: "ready",
        cliPath: cli,
        version: "0.4.2",
        usage: { balance: 100, ratePerHour: 0, activeAssignments: 0 },
      },
    });

    // Signing out clears token and returns signed-out.
    expect(await colabSignOut()).toEqual({
      status: "signed-out",
      cliPath: cli,
      version: "0.4.2",
    });
  });

  it("cancels an in-flight OAuth prompt cleanly", async () => {
    await writeFakeColab(`
      if (process.argv[2] === "version") {
        console.log("0.4.2");
        process.exit(0);
      }
      process.stderr.write("To authorize colab-cli, visit this URL in any browser:\\n  https://accounts.google.com/o/oauth2/auth?flow=cancel\\n");
      process.stdin.resume();
    `);

    const started = await colabSignIn({ kind: "start" });
    expect(started.kind).toBe("prompt");
    if (started.kind !== "prompt") throw new Error("Expected prompt");
    const cancelled = await colabSignIn({
      kind: "cancel",
      attemptId: started.attempt.attemptId,
    });
    expect(cancelled.kind).toBe("done");
    if (cancelled.kind === "done") {
      expect(cancelled.setup.status).toBe("signed-out");
    }
  });
});
