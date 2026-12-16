import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  COLAB_OPENCODE_PROVIDER_ID,
  COLAB_TIERS,
  type ColabContext,
  type ColabTier,
} from "../../../shared/colab-gpu";

const DEFAULT_OUTPUT_LIMIT = 32_768;
const OPENCODE_SCHEMA_URL = "https://opencode.ai/config.json";

export interface OpenCodeConfigTarget {
  endpoint: string;
  tier: ColabTier;
  context: ColabContext;
  modelName: string;
}

export interface OpenCodeSyncResult {
  synced: boolean;
  configPath: string;
  note?: string;
}

/** Resolves OpenCode's user config file path across platforms. */
export function openCodeConfigPath(): string {
  const testOverride = process.env.COLAB_OPENCODE_CONFIG?.trim();
  if (testOverride) return testOverride;
  const envPath = process.env.OPENCODE_CONFIG?.trim();
  if (envPath) return envPath;
  const xdg = process.env.XDG_CONFIG_HOME?.trim();
  const base = xdg || join(homedir(), ".config");
  return join(base, "opencode", "opencode.json");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readExistingConfig(
  filePath: string,
): Promise<
  | { kind: "missing" }
  | { kind: "ok"; data: Record<string, unknown>; mode: number }
  | { kind: "invalid"; reason: string }
> {
  let raw: string;
  let mode = 0o600;
  try {
    const [text, info] = await Promise.all([
      readFile(filePath, "utf8"),
      stat(filePath),
    ]);
    raw = text;
    mode = info.mode & 0o777;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { kind: "missing" };
    }
    return {
      kind: "invalid",
      reason: err instanceof Error ? err.message : "Could not read config.",
    };
  }

  if (!raw.trim()) return { kind: "ok", data: {}, mode };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) {
      return {
        kind: "invalid",
        reason: "opencode.json is not a JSON object.",
      };
    }
    return { kind: "ok", data: parsed, mode };
  } catch {
    return {
      kind: "invalid",
      reason: "opencode.json contains comments or invalid JSON; left untouched.",
    };
  }
}

async function writeAtomicJson(
  filePath: string,
  data: Record<string, unknown>,
  mode: number,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.relay-tmp-${process.pid}-${Date.now()}`;
  const body = `${JSON.stringify(data, null, 2)}\n`;
  await writeFile(tempPath, body, { encoding: "utf8", mode });
  await rename(tempPath, filePath);
}

/**
 * Registers the local Colab G4 OpenAI-compatible server under `provider["colab-g4"]`
 * in OpenCode's config without disturbing any existing keys or providers.
 */
export async function registerColabInOpenCode(
  target: OpenCodeConfigTarget,
  filePath = openCodeConfigPath(),
): Promise<OpenCodeSyncResult> {
  const existing = await readExistingConfig(filePath);
  if (existing.kind === "invalid") {
    return { synced: false, configPath: filePath, note: existing.reason };
  }

  const next: Record<string, unknown> =
    existing.kind === "ok"
      ? { ...existing.data }
      : { $schema: OPENCODE_SCHEMA_URL };
  const providers = isPlainRecord(next.provider) ? { ...next.provider } : {};
  const tierInfo = COLAB_TIERS[target.tier];

  providers[COLAB_OPENCODE_PROVIDER_ID] = {
    npm: "@ai-sdk/openai-compatible",
    name: "Colab G4",
    options: {
      baseURL: target.endpoint,
      apiKey: "sk-local",
    },
    models: {
      [target.modelName]: {
        name: `GLM-5.3-Flash (${tierInfo.tier} bpw)`,
        limit: {
          context: target.context,
          output: DEFAULT_OUTPUT_LIMIT,
        },
      },
    },
  };
  next.provider = providers;

  const mode = existing.kind === "ok" ? existing.mode : 0o600;
  await writeAtomicJson(filePath, next, mode);
  return { synced: true, configPath: filePath };
}

/** Removes Relay's `provider["colab-g4"]` entry from OpenCode's config on stop. */
export async function unregisterColabFromOpenCode(
  filePath = openCodeConfigPath(),
): Promise<OpenCodeSyncResult> {
  const existing = await readExistingConfig(filePath);
  if (existing.kind === "missing") {
    return { synced: true, configPath: filePath };
  }
  if (existing.kind === "invalid") {
    return { synced: false, configPath: filePath, note: existing.reason };
  }
  if (
    !isPlainRecord(existing.data.provider) ||
    !(COLAB_OPENCODE_PROVIDER_ID in existing.data.provider)
  ) {
    return { synced: true, configPath: filePath };
  }

  const next = { ...existing.data };
  const providers = { ...existing.data.provider };
  delete providers[COLAB_OPENCODE_PROVIDER_ID];
  next.provider = providers;
  await writeAtomicJson(filePath, next, existing.mode);
  return { synced: true, configPath: filePath };
}
