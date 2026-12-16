// Finds and runs VS Code's `code` CLI across macOS, Windows, and Linux.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, posix, win32 } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

export interface VsCodeCli {
  command: string;
  prefixArgs: string[];
  env?: NodeJS.ProcessEnv;
}

const exists = (path: string, mode = constants.F_OK) =>
  access(path, mode).then(
    () => true,
    () => false,
  );

/**
 * On Windows, VS Code's `bin/code.cmd` launches `../Code.exe ../resources/app/out/cli.js`
 * with `ELECTRON_RUN_AS_NODE=1`. Running `Code.exe` directly avoids `cmd.exe`
 * argument-quoting quirks and works reliably with spaces or symbols in paths.
 */
async function windowsDirectCli(cmdPath: string): Promise<VsCodeCli | null> {
  const root = dirname(dirname(cmdPath));
  const exe = join(root, "Code.exe");
  const cliJs = join(root, "resources", "app", "out", "cli.js");
  if ((await exists(exe)) && (await exists(cliJs))) {
    return {
      command: exe,
      prefixArgs: [cliJs],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    };
  }
  return null;
}

/** Candidate `code` binary locations on this OS, PATH first then default installs. */
export function codeCliCandidates(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string[] {
  const p = platform === "win32" ? win32 : posix;
  const pathDirs = (env.PATH ?? "").split(p.delimiter).filter(Boolean);
  if (platform === "win32") {
    const fromPath = pathDirs.flatMap((dir) => [
      p.join(dir, "code.cmd"),
      p.join(dir, "code.exe"),
    ]);
    const defaults = [
      env.LOCALAPPDATA &&
        p.join(
          env.LOCALAPPDATA,
          "Programs",
          "Microsoft VS Code",
          "bin",
          "code.cmd",
        ),
      env.ProgramFiles &&
        p.join(env.ProgramFiles, "Microsoft VS Code", "bin", "code.cmd"),
      env["ProgramFiles(x86)"] &&
        p.join(
          env["ProgramFiles(x86)"],
          "Microsoft VS Code",
          "bin",
          "code.cmd",
        ),
    ].filter((entry): entry is string => !!entry);
    return [...new Set([...fromPath, ...defaults])];
  }
  const fromPath = pathDirs.map((dir) => p.join(dir, "code"));
  if (platform === "darwin") {
    return [
      ...new Set([
        ...fromPath,
        "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code",
        p.join(
          home,
          "Applications",
          "Visual Studio Code.app",
          "Contents",
          "Resources",
          "app",
          "bin",
          "code",
        ),
      ]),
    ];
  }
  return [
    ...new Set([
      ...fromPath,
      "/usr/bin/code",
      "/usr/local/bin/code",
      "/snap/bin/code",
    ]),
  ];
}

/** Locates VS Code's `code` CLI, returning undefined when not installed. */
export async function findVsCodeCli(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): Promise<VsCodeCli | undefined> {
  const mode = platform === "win32" ? constants.F_OK : constants.X_OK;
  for (const candidate of codeCliCandidates(platform, env, home)) {
    if (!(await exists(candidate, mode))) continue;
    if (platform === "win32" && /\.cmd$/i.test(candidate)) {
      const direct = await windowsDirectCli(candidate);
      if (direct) return direct;
      return {
        command: env.ComSpec || "cmd.exe",
        prefixArgs: ["/d", "/s", "/c", candidate],
      };
    }
    return { command: candidate, prefixArgs: [] };
  }
  return undefined;
}

/** Runs VS Code's CLI with `args` and throws a concise error on failure. */
export async function runVsCodeCli(
  cli: VsCodeCli,
  args: string[],
  timeout = 30_000,
): Promise<string> {
  try {
    const { stdout } = await exec(cli.command, [...cli.prefixArgs, ...args], {
      timeout,
      windowsHide: true,
      env: cli.env,
    });
    return stdout;
  } catch (error) {
    const detail =
      (error as { stderr?: string }).stderr?.trim() ||
      (error instanceof Error ? error.message : String(error));
    throw new Error(`VS Code CLI failed: ${detail}`);
  }
}
