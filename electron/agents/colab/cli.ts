import { access } from "node:fs/promises";
import { constants } from "node:fs";
import type { ColabInstaller, ColabUsage } from "../../../shared/colab-gpu";
import { parseVersion } from "../../../shared/agent-updates";
import { findExecutable } from "../../platform/executables";

const INSTALLERS: readonly {
  name: ColabInstaller;
  args: readonly string[];
  label: string;
}[] = [
  {
    name: "uv",
    args: ["tool", "install", "google-colab-cli"],
    label: "uv tool install google-colab-cli",
  },
  {
    name: "pipx",
    args: ["install", "google-colab-cli"],
    label: "pipx install google-colab-cli",
  },
  {
    name: "pip3",
    args: ["install", "--user", "google-colab-cli"],
    label: "pip3 install --user google-colab-cli",
  },
  {
    name: "pip",
    args: ["install", "--user", "google-colab-cli"],
    label: "pip install --user google-colab-cli",
  },
];

export interface FoundInstaller {
  name: ColabInstaller;
  path: string;
  args: string[];
  command: string;
}

/** Finds `colab`, honoring `COLAB_BIN` when explicitly configured. */
export async function findColabCli(): Promise<string | undefined> {
  const override = process.env.COLAB_BIN?.trim();
  if (override) {
    const usable = await access(override, constants.X_OK)
      .then(() => true)
      .catch(() => false);
    if (usable) return override;
  }
  return findExecutable("colab").catch(() => undefined);
}

/** Picks the cleanest available package tool to install `google-colab-cli`. */
export async function findColabInstaller(): Promise<
  FoundInstaller | undefined
> {
  for (const candidate of INSTALLERS) {
    const path = await findExecutable(candidate.name).catch(() => undefined);
    if (path) {
      return {
        name: candidate.name,
        path,
        args: [...candidate.args],
        command: candidate.label,
      };
    }
  }
  return undefined;
}

/** Parses `colab usage`'s three labeled lines into numbers. */
export function parseColabUsage(output: string): ColabUsage | undefined {
  const balanceMatch = /Current balance:\s*([0-9]+(?:\.[0-9]+)?)/i.exec(output);
  const rateMatch = /Usage rate:\s*([0-9]+(?:\.[0-9]+)?)\s*\/\s*hr/i.exec(
    output,
  );
  const activeMatch = /Active assignments:\s*([0-9]+)/i.exec(output);
  if (!balanceMatch || !rateMatch || !activeMatch) return undefined;
  return {
    balance: Number(balanceMatch[1]),
    ratePerHour: Number(rateMatch[1]),
    activeAssignments: Number(activeMatch[1]),
  };
}

/** Extracts the version string printed by `colab version`. */
export function parseColabVersion(output: string): string | undefined {
  return parseVersion(output);
}

/** Finds Google's OAuth authorization URL in `colab`'s remote login prompt. */
export function extractColabAuthUrl(output: string): string | undefined {
  const match = /https:\/\/accounts\.google\.com\/[^\s"'<>]+/i.exec(output);
  if (!match) return undefined;
  try {
    const parsed = new URL(match[0]);
    return parsed.protocol === "https:" ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

/** Whether `colab` output indicates the user is not signed in (rather than a network or server error). */
export function outputLooksSignedOut(output: string): boolean {
  return (
    /To authorize colab-cli/i.test(output) ||
    /Enter the authorization code/i.test(output) ||
    /No valid default credentials found/i.test(output) ||
    /EOF when reading a line/i.test(output) ||
    Boolean(extractColabAuthUrl(output))
  );
}
