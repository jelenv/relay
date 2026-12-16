import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { COLAB_OPENCODE_PROVIDER_ID } from "../../../shared/colab-gpu";
import {
  registerColabInOpenCode,
  unregisterColabFromOpenCode,
} from "./opencode-config";

let root: string;
let configFile: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "relay-opencode-cfg-"));
  configFile = join(root, "opencode", "opencode.json");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("OpenCode Colab provider config sync", () => {
  it("creates opencode.json cleanly when absent", async () => {
    const res = await registerColabInOpenCode(
      {
        endpoint: "http://127.0.0.1:18100/v1",
        tier: "2.51",
        context: 131072,
        modelName: "glm-5.3-flash-uncensored-2.51bpw",
      },
      configFile,
    );

    expect(res.synced).toBe(true);
    const saved = JSON.parse(await readFile(configFile, "utf8")) as Record<
      string,
      unknown
    >;
    expect(saved.$schema).toBe("https://opencode.ai/config.json");
    expect(saved.provider).toEqual({
      [COLAB_OPENCODE_PROVIDER_ID]: {
        npm: "@ai-sdk/openai-compatible",
        name: "Colab G4",
        options: {
          baseURL: "http://127.0.0.1:18100/v1",
          apiKey: "sk-local",
        },
        models: {
          "glm-5.3-flash-uncensored-2.51bpw": {
            name: "GLM-5.3-Flash (2.51 bpw)",
            limit: { context: 131072, output: 32768 },
          },
        },
      },
    });
  });

  it("preserves existing providers and settings on register and unregister", async () => {
    await registerColabInOpenCode(
      {
        endpoint: "http://127.0.0.1:18100/v1",
        tier: "2.51",
        context: 131072,
        modelName: "glm-5.3-flash-uncensored-2.51bpw",
      },
      configFile,
    );

    const existing = {
      $schema: "https://opencode.ai/config.json",
      compaction: { auto: true },
      provider: {
        "llama.cpp": {
          npm: "@ai-sdk/openai-compatible",
          options: { baseURL: "http://127.0.0.1:8080/v1" },
        },
      },
    };
    await writeFile(configFile, JSON.stringify(existing, null, 2), "utf8");

    await registerColabInOpenCode(
      {
        endpoint: "http://127.0.0.1:18100/v1",
        tier: "3.05",
        context: 262144,
        modelName: "glm-5.3-flash-uncensored-3.05bpw",
      },
      configFile,
    );

    const afterAdd = JSON.parse(await readFile(configFile, "utf8")) as {
      compaction: { auto: boolean };
      provider: Record<string, unknown>;
    };
    expect(afterAdd.compaction).toEqual({ auto: true });
    expect(Object.keys(afterAdd.provider).sort()).toEqual([
      COLAB_OPENCODE_PROVIDER_ID,
      "llama.cpp",
    ]);

    const removed = await unregisterColabFromOpenCode(configFile);
    expect(removed.synced).toBe(true);
    const afterRemove = JSON.parse(await readFile(configFile, "utf8")) as {
      compaction: { auto: boolean };
      provider: Record<string, unknown>;
    };
    expect(afterRemove.compaction).toEqual({ auto: true });
    expect(afterRemove.provider).toEqual(existing.provider);
  });

  it("refuses to overwrite invalid JSON or JSONC files", async () => {
    await registerColabInOpenCode(
      {
        endpoint: "http://127.0.0.1:18100/v1",
        tier: "2.51",
        context: 131072,
        modelName: "glm-5.3-flash-uncensored-2.51bpw",
      },
      configFile,
    );
    const jsonc = '// user comment\n{"provider": {}}\n';
    await writeFile(configFile, jsonc, "utf8");

    const res = await registerColabInOpenCode(
      {
        endpoint: "http://127.0.0.1:18100/v1",
        tier: "2.51",
        context: 131072,
        modelName: "glm-5.3-flash-uncensored-2.51bpw",
      },
      configFile,
    );
    expect(res.synced).toBe(false);
    expect(res.note).toMatch(/untouched/i);
    expect(await readFile(configFile, "utf8")).toBe(jsonc);
  });
});
