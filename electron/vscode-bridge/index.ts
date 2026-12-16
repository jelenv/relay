// Installs the Relay VS Code Bridge extension on demand, reloads a specific
// project's VS Code window, and checks whether Codex's writer lock has cleared.
import { randomBytes } from "node:crypto";
import { access, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { findVsCodeCli, runVsCodeCli, type VsCodeCli } from "./code-cli";
import {
  BRIDGE_ID,
  BRIDGE_VERSION,
  bridgeReloadUrl,
  buildBridgeVsix,
} from "./vsix";

export interface ReloadVsCodeResult {
  /** True when Relay just installed or upgraded the helper extension. */
  installed: boolean;
  /** True when the thread's Codex writer lock file disappeared after reload. */
  lockReleased: boolean;
}

export interface ReloadVsCodeDeps {
  findCli?: () => Promise<VsCodeCli | undefined>;
  runCli?: (
    cli: VsCodeCli,
    args: string[],
    timeout?: number,
  ) => Promise<string>;
  openExternal: (url: string) => Promise<void>;
  extensionsDir?: string;
  codexHomes?: () => Promise<string[]>;
  /** Custom lock/open check (e.g. Claude VS Code tab); overrides `codexHomes` when set. */
  checkState?: () => Promise<CodexLockState>;
  delay?: (ms: number) => Promise<void>;
  waitForLockMs?: number;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const defaultExtensionsDir = () => join(homedir(), ".vscode", "extensions");
const lockDirPath = (home: string) => join(home, "thread-writer-locks");
const lockFilePath = (home: string, threadId: string) =>
  join(lockDirPath(home), `${threadId}.lock`);

const fileExists = (path: string) =>
  access(path).then(
    () => true,
    () => false,
  );

export type CodexLockState = "held" | "clear" | "unknown";

/**
 * Checks Codex's `thread-writer-locks` directory across every configured Codex
 * home. Returns `"unknown"` when no home has that directory (older Codex
 * versions that don't use lock files), so callers never falsely assume clear.
 */
export async function codexLockState(
  codexHomes: string[],
  threadId: string,
): Promise<CodexLockState> {
  let sawLockDir = false;
  for (const home of codexHomes) {
    if (await fileExists(lockFilePath(home, threadId))) return "held";
    if (!sawLockDir && (await fileExists(lockDirPath(home)))) sawLockDir = true;
  }
  return sawLockDir ? "clear" : "unknown";
}

/** Whether Codex still has an active writer-lock file for `threadId` in any Codex home. */
export async function hasCodexWriterLock(
  codexHomes: string[],
  threadId: string,
): Promise<boolean> {
  return (await codexLockState(codexHomes, threadId)) === "held";
}

/**
 * Reads the installed bridge extension's token when the expected version is
 * already installed in VS Code's extensions folder.
 */
export async function installedBridgeToken(
  extensionsDir = defaultExtensionsDir(),
): Promise<string | undefined> {
  const prefix = `${BRIDGE_ID}-${BRIDGE_VERSION}`;
  const entries = await readdir(extensionsDir).catch(() => [] as string[]);
  const match = entries.find(
    (name) => name === prefix || name.startsWith(`${prefix}-`),
  );
  if (!match) return undefined;
  const token = await readFile(
    join(extensionsDir, match, "token.txt"),
    "utf8",
  ).catch(() => "");
  return token.trim() || undefined;
}

/** Ensures the Relay VS Code Bridge extension is installed and returns its token. */
async function ensureBridgeInstalled(
  cli: VsCodeCli,
  runCli: (cli: VsCodeCli, args: string[], timeout?: number) => Promise<string>,
  extensionsDir: string,
): Promise<{ token: string; installed: boolean }> {
  const existing = await installedBridgeToken(extensionsDir);
  if (existing) return { token: existing, installed: false };
  const token = randomBytes(16).toString("hex");
  const vsixPath = join(
    tmpdir(),
    `relay-vscode-bridge-${BRIDGE_VERSION}-${randomBytes(4).toString("hex")}.vsix`,
  );
  await writeFile(vsixPath, buildBridgeVsix(token));
  try {
    await runCli(cli, ["--install-extension", vsixPath, "--force"], 45_000);
  } finally {
    await rm(vsixPath, { force: true }).catch(() => {});
  }
  return { token, installed: true };
}

/** Polls until the lock or open VS Code tab clears, or `timeoutMs` elapses. */
async function waitForClear(
  check: () => Promise<CodexLockState>,
  timeoutMs: number,
  delay: (ms: number) => Promise<void>,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await check();
    if (state === "clear") return true;
    if (state === "unknown") return false;
    await delay(250);
  }
  return (await check()) === "clear";
}

/** Best-effort focus of the VS Code window holding `folder`, so a URI routes there. */
export async function focusVsCodeFolder(
  folder: string,
  deps?: Pick<ReloadVsCodeDeps, "findCli" | "runCli" | "delay">,
): Promise<boolean> {
  const findCli = deps?.findCli ?? (() => findVsCodeCli());
  const runCli = deps?.runCli ?? runVsCodeCli;
  const delay = deps?.delay ?? sleep;
  const cli = await findCli();
  if (!cli) return false;
  await runCli(cli, [folder], 15_000).catch(() => {});
  await delay(250);
  return true;
}

/**
 * Installs the tiny Relay VS Code Bridge extension if missing, focuses the
 * VS Code window that has `folder` open, triggers `workbench.action.reloadWindow`
 * via its URI handler, and waits briefly for the thread's lock or tab to clear.
 */
export async function reloadVsCodeWindow(
  folder: string,
  codexThread: string | undefined,
  deps: ReloadVsCodeDeps,
): Promise<ReloadVsCodeResult> {
  const findCli = deps.findCli ?? (() => findVsCodeCli());
  const runCli = deps.runCli ?? runVsCodeCli;
  const extensionsDir = deps.extensionsDir ?? defaultExtensionsDir();
  const delay = deps.delay ?? sleep;
  const cli = await findCli();
  if (!cli)
    throw new Error(
      "Couldn't find VS Code's code command. Run Developer: Reload Window in VS Code instead.",
    );

  const { token, installed } = await ensureBridgeInstalled(
    cli,
    runCli,
    extensionsDir,
  );
  // Focus the exact VS Code window for this folder so VS Code routes the URI
  // there instead of whichever unrelated window happened to be last active.
  await runCli(cli, [folder], 15_000).catch(() => {});
  await delay(installed ? 600 : 250);
  await deps.openExternal(bridgeReloadUrl(folder, token));

  const check =
    deps.checkState ??
    (codexThread && deps.codexHomes
      ? async () => codexLockState(await deps.codexHomes!(), codexThread)
      : undefined);
  if (!check) return { installed, lockReleased: false };
  const lockReleased = await waitForClear(
    check,
    deps.waitForLockMs ?? 7_000,
    delay,
  );
  return { installed, lockReleased };
}

export { BRIDGE_ID, BRIDGE_VERSION, bridgeReloadUrl, buildBridgeVsix };
export {
  codeCliCandidates,
  findVsCodeCli,
  runVsCodeCli,
  type VsCodeCli,
} from "./code-cli";
