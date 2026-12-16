import { appDataDir } from "./account";
import type { InstalledAntigravity } from "./install";

/**
 * What every Antigravity process Relay starts runs with. The CLI reads only
 * "true" here: with "1", `agy usage` still starts its self-updater.
 */
export const antigravityEnv = {
  // Relay updates it; one updating itself would swap the binary under live sessions.
  AGY_CLI_DISABLE_AUTO_UPDATE: "true",
  // Otherwise every profile shares one Keychain item, and processes that
  // start together on an expired token lose it renewing it at once.
  AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
};

/** The command line for Google's Antigravity CLI, with its folders under `home`. */
export function antigravityCommand(cli: InstalledAntigravity, home: string) {
  return {
    command: cli.command,
    args: [
      ...cli.args,
      "acp",
      "--gemini-dir",
      home,
      "--app-data-dir",
      appDataDir,
    ],
    env: { ...antigravityEnv },
  };
}
