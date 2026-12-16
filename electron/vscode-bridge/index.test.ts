import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  BRIDGE_ID,
  BRIDGE_VERSION,
  bridgeReloadUrl,
  buildBridgeVsix,
  codeCliCandidates,
  codexLockState,
  installedBridgeToken,
  reloadVsCodeWindow,
  type VsCodeCli,
} from "./index";
import { EXTENSION_JS } from "./vsix";

let dir: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "relay-vscode-bridge-")));
});

afterEach(() => rm(dir, { recursive: true, force: true }));

it("packs a valid VSIX archive with the bridge manifest, code, and token", () => {
  const vsix = buildBridgeVsix("deadbeef1234");
  const files = unzipSync(vsix);
  expect(Object.keys(files).sort()).toEqual([
    "[Content_Types].xml",
    "extension.vsixmanifest",
    "extension/extension.js",
    "extension/package.json",
    "extension/token.txt",
  ]);
  const pkg = JSON.parse(strFromU8(files["extension/package.json"]!));
  expect(`${pkg.publisher}.${pkg.name}`).toBe(BRIDGE_ID);
  expect(pkg.version).toBe(BRIDGE_VERSION);
  expect(pkg.activationEvents).toEqual(["onUri"]);
  expect(strFromU8(files["extension/token.txt"]!).trim()).toBe("deadbeef1234");
});

it("only reloads VS Code when the path, token, and workspace folder all match", async () => {
  const extDir = join(dir, "ext");
  const repo = join(dir, "repo");
  const alias = join(dir, "repo-link");
  const other = join(dir, "other");
  await mkdir(extDir);
  await mkdir(repo);
  await mkdir(other);
  await symlink(repo, alias);
  await writeFile(join(extDir, "token.txt"), "secret-token\n");

  const executeCommand = vi.fn(async () => {});
  let handler:
    ((uri: { path: string; query: string }) => Promise<void>) | undefined;
  const fakeVscode = {
    workspace: { workspaceFolders: [{ uri: { fsPath: repo } }] },
    window: {
      registerUriHandler: (h: {
        handleUri: (uri: { path: string; query: string }) => Promise<void>;
      }) => {
        handler = h.handleUri;
        return { dispose() {} };
      },
    },
    commands: { executeCommand },
  };
  const mod: { exports: { activate?: (ctx: unknown) => void } } = {
    exports: {},
  };
  const load = new Function("require", "module", "exports", EXTENSION_JS);
  load(
    (id: string) => (id === "vscode" ? fakeVscode : require(id)),
    mod,
    mod.exports,
  );
  mod.exports.activate!({ extensionPath: extDir, subscriptions: [] });
  expect(handler).toBeDefined();

  // Wrong path, wrong token, or wrong folder must never reload the window.
  await handler!({
    path: "/other",
    query: new URLSearchParams({
      folder: repo,
      token: "secret-token",
    }).toString(),
  });
  await handler!({
    path: "/reload",
    query: new URLSearchParams({
      folder: repo,
      token: "wrong-token",
    }).toString(),
  });
  await handler!({
    path: "/reload",
    query: new URLSearchParams({
      folder: other,
      token: "secret-token",
    }).toString(),
  });
  expect(executeCommand).not.toHaveBeenCalled();

  // Exact folder and symlinked alias both match and trigger reloadWindow.
  await handler!({
    path: "/reload",
    query: new URLSearchParams({
      folder: repo,
      token: "secret-token",
    }).toString(),
  });
  await handler!({
    path: "/reload",
    query: new URLSearchParams({
      folder: alias,
      token: "secret-token",
    }).toString(),
  });
  expect(executeCommand).toHaveBeenCalledTimes(2);
  expect(executeCommand).toHaveBeenCalledWith("workbench.action.reloadWindow");
});

it("lists platform-appropriate VS Code CLI candidates for macOS, Windows, and Linux", () => {
  expect(
    codeCliCandidates("darwin", { PATH: "/usr/local/bin" }, "/Users/a"),
  ).toEqual(
    expect.arrayContaining([
      "/usr/local/bin/code",
      "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
      "/Users/a/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
    ]),
  );
  expect(
    codeCliCandidates(
      "win32",
      {
        PATH: "C:\\tools",
        LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local",
        ProgramFiles: "C:\\Program Files",
      },
      "C:\\Users\\a",
    ),
  ).toEqual(
    expect.arrayContaining([
      "C:\\tools\\code.cmd",
      "C:\\Users\\a\\AppData\\Local\\Programs\\Microsoft VS Code\\bin\\code.cmd",
      "C:\\Program Files\\Microsoft VS Code\\bin\\code.cmd",
    ]),
  );
  expect(codeCliCandidates("linux", { PATH: "/opt/bin" }, "/home/a")).toEqual(
    expect.arrayContaining([
      "/opt/bin/code",
      "/usr/bin/code",
      "/snap/bin/code",
    ]),
  );
});

it("distinguishes held, clear, and unknown Codex writer-lock states", async () => {
  const codexHome = join(dir, "codex");
  await mkdir(codexHome);
  expect(await codexLockState([codexHome], "t-1")).toBe("unknown");

  const locks = join(codexHome, "thread-writer-locks");
  await mkdir(locks);
  expect(await codexLockState([codexHome], "t-1")).toBe("clear");

  await writeFile(join(locks, "t-1.lock"), "");
  expect(await codexLockState([codexHome], "t-1")).toBe("held");
});

it("installs the bridge once, reuses its token, focuses the folder, and detects lock release", async () => {
  const extDir = join(dir, "vscode-ext");
  const codexHome = join(dir, "codex");
  const locks = join(codexHome, "thread-writer-locks");
  await mkdir(extDir);
  await mkdir(locks, { recursive: true });
  const lockFile = join(locks, "codex-1.lock");
  await writeFile(lockFile, "");

  const cli: VsCodeCli = { command: "/usr/bin/code", prefixArgs: [] };
  const cliCalls: string[][] = [];
  const runCli = vi.fn(async (_c: VsCodeCli, args: string[]) => {
    cliCalls.push(args);
    if (args[0] === "--install-extension") {
      // Simulate VS Code unpacking the VSIX into extensionsDir.
      const vsixFiles = unzipSync(
        await import("node:fs/promises").then((fs) => fs.readFile(args[1]!)),
      );
      const installed = join(extDir, `${BRIDGE_ID}-${BRIDGE_VERSION}`);
      await mkdir(installed);
      await writeFile(
        join(installed, "token.txt"),
        strFromU8(vsixFiles["extension/token.txt"]!),
      );
    }
    return "";
  });
  const opened: string[] = [];
  const openExternal = vi.fn(async (url: string) => {
    opened.push(url);
    // Simulate VS Code reloading and dropping the Codex writer lock.
    await rm(lockFile, { force: true });
  });

  const first = await reloadVsCodeWindow("/work/app", "codex-1", {
    findCli: async () => cli,
    runCli,
    openExternal,
    extensionsDir: extDir,
    codexHomes: async () => [codexHome],
    delay: async () => {},
    waitForLockMs: 500,
  });
  expect(first).toEqual({ installed: true, lockReleased: true });
  const token = await installedBridgeToken(extDir);
  expect(token).toBeTruthy();
  expect(cliCalls[0]?.[0]).toBe("--install-extension");
  expect(cliCalls[1]).toEqual(["/work/app"]);
  expect(opened[0]).toBe(bridgeReloadUrl("/work/app", token!));

  // Second call skips installation and reuses the saved token.
  cliCalls.length = 0;
  const second = await reloadVsCodeWindow("/work/app", "codex-1", {
    findCli: async () => cli,
    runCli,
    openExternal,
    extensionsDir: extDir,
    codexHomes: async () => [codexHome],
    delay: async () => {},
    waitForLockMs: 500,
  });
  expect(second).toEqual({ installed: false, lockReleased: true });
  expect(cliCalls).toEqual([["/work/app"]]);
});

it("explains the manual fallback when VS Code's code CLI is not installed", async () => {
  await expect(
    reloadVsCodeWindow("/work/app", "codex-1", {
      findCli: async () => undefined,
      openExternal: vi.fn(),
    }),
  ).rejects.toThrow("Developer: Reload Window");
});
