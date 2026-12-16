import { z } from "zod";

export type ColabInstaller = "uv" | "pipx" | "pip3" | "pip";

export const colabTiers = ["2.51", "3.05", "4.05"] as const;
export type ColabTier = (typeof colabTiers)[number];

export const colabContexts = [131072, 262144] as const;
export type ColabContext = (typeof colabContexts)[number];

export const colabIdleMinutes = [0, 30, 60] as const;
export type ColabIdleMinutes = (typeof colabIdleMinutes)[number];
export const DEFAULT_COLAB_IDLE_MINUTES: ColabIdleMinutes = 30;

export const colabIdleMinutesSchema = z.union([
  z.literal(0),
  z.literal(30),
  z.literal(60),
]);

export interface ColabTierInfo {
  tier: ColabTier;
  label: string;
  speed: string;
  size: string;
  coldStart: string;
  hfRepo: string;
  modelDir: string;
  specMinP: string;
  modelName: string;
}

/** Pinned GLM-5.3-Flash Uncensored EXL3 tiers for Google Colab G4 (RTX PRO 6000 96GB). */
export const COLAB_TIERS: Record<ColabTier, ColabTierInfo> = {
  "2.51": {
    tier: "2.51",
    label: "2.51 bpw · Fast",
    speed: "~102 tok/s",
    size: "98GB",
    coldStart: "10–12min",
    hfRepo: "MikeRoz/GLM-5.3-Flash-Uncensored-2.51bpw-h6-exl3",
    modelDir: "MikeRoz-2.51bpw-uncensored",
    specMinP: "0.95",
    modelName: "glm-5.3-flash-uncensored-2.51bpw",
  },
  "3.05": {
    tier: "3.05",
    label: "3.05 bpw · Balanced",
    speed: "~93 tok/s",
    size: "118GB",
    coldStart: "12–13min",
    hfRepo: "MikeRoz/GLM-5.3-Flash-Uncensored-3.05bpw-h6-exl3",
    modelDir: "MikeRoz-3.05bpw-uncensored",
    specMinP: "0.90",
    modelName: "glm-5.3-flash-uncensored-3.05bpw",
  },
  "4.05": {
    tier: "4.05",
    label: "4.05 bpw · Quality",
    speed: "~72 tok/s",
    size: "154GB",
    coldStart: "18–20min",
    hfRepo: "MikeRoz/GLM-5.3-Flash-Uncensored-4.05bpw-h6-exl3",
    modelDir: "MikeRoz-4.05bpw-uncensored",
    specMinP: "0.95",
    modelName: "glm-5.3-flash-uncensored-4.05bpw",
  },
};

export const COLAB_G4_BURN_RATE = 10.05;
export const DEFAULT_COLAB_PORT = 18100;
export const DEFAULT_COLAB_SESSION = "glm53";
export const COLAB_OPENCODE_PROVIDER_ID = "colab-g4";

export function colabOpenCodeModelId(modelName: string): string {
  return `${COLAB_OPENCODE_PROVIDER_ID}/${modelName}`;
}

export function isColabOpenCodeModel(modelId: string | undefined): boolean {
  return Boolean(
    modelId && modelId.startsWith(`${COLAB_OPENCODE_PROVIDER_ID}/`),
  );
}

export function tierFromColabModel(modelId: string | undefined): ColabTier {
  if (!modelId) return "2.51";
  for (const tier of colabTiers) {
    if (modelId.includes(tier)) return tier;
  }
  return "2.51";
}

/** Compute-unit reading reported by `colab usage`. */
export interface ColabUsage {
  balance: number;
  ratePerHour: number;
  activeAssignments: number;
}

/** Whether `google-colab-cli` is installed and signed in on this computer. */
export type ColabSetupState =
  | {
      status: "missing-cli";
      installer?: ColabInstaller;
      installCommand?: string;
    }
  | {
      status: "signed-out";
      cliPath: string;
      version?: string;
    }
  | {
      status: "ready";
      cliPath: string;
      version?: string;
      usage: ColabUsage;
    }
  | {
      status: "error";
      cliPath?: string;
      version?: string;
      message: string;
    };

export interface ColabSignInAttempt {
  attemptId: string;
  url: string;
}

export const colabSignInRequest = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("start") }),
  z.object({
    kind: z.literal("complete"),
    attemptId: z.string().min(1).max(120),
    code: z.string().trim().min(1).max(4096),
  }),
  z.object({
    kind: z.literal("cancel"),
    attemptId: z.string().min(1).max(120),
  }),
]);

export type ColabSignInRequest = z.infer<typeof colabSignInRequest>;

export type ColabSignInResult =
  | { kind: "prompt"; attempt: ColabSignInAttempt }
  | { kind: "done"; setup: ColabSetupState };

export const colabGpuStartOptions = z.object({
  tier: z.enum(colabTiers),
  context: z.union([z.literal(131072), z.literal(262144)]),
  idleStopMinutes: colabIdleMinutesSchema.optional(),
  port: z.number().int().min(1024).max(65535).optional(),
  session: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,31}$/)
    .optional(),
});

export type ColabGpuStartOptions = z.infer<typeof colabGpuStartOptions>;

export type ColabBootPhase =
  | "allocating"
  | "building"
  | "downloading"
  | "loading"
  | "tunneling";

/** Live lifecycle state of Relay's managed Google Colab G4 runtime. */
export type ColabGpuState =
  | { status: "idle" }
  | {
      status: "starting";
      session: string;
      tier: ColabTier;
      context: ColabContext;
      idleStopMinutes: ColabIdleMinutes;
      port: number;
      modelName: string;
      phase: ColabBootPhase;
      stepLabel: string;
      startedAt: number;
      logs: string[];
    }
  | {
      status: "running";
      session: string;
      tier: ColabTier;
      context: ColabContext;
      idleStopMinutes: ColabIdleMinutes;
      idleStopAt?: number;
      port: number;
      endpoint: string;
      modelName: string;
      openCodeModelId: string;
      openCodeSynced: boolean;
      openCodeNote?: string;
      startedAt: number;
      logs: string[];
    }
  | {
      status: "tunnel-dropped";
      session: string;
      tier: ColabTier;
      context: ColabContext;
      idleStopMinutes: ColabIdleMinutes;
      idleStopAt?: number;
      port: number;
      endpoint: string;
      modelName: string;
      openCodeModelId: string;
      startedAt: number;
      message: string;
      logs: string[];
    }
  | {
      status: "stopping";
      session: string;
      startedAt?: number;
      logs: string[];
    }
  | {
      status: "error";
      message: string;
      session?: string;
      billingActive?: boolean;
      logs: string[];
    };

export function isColabBilling(state: ColabGpuState): boolean {
  return (
    state.status === "starting" ||
    state.status === "running" ||
    state.status === "tunnel-dropped" ||
    (state.status === "error" && Boolean(state.billingActive))
  );
}

export interface ColabGpuApi {
  /** Checks whether `google-colab-cli` is installed, signed in, and what CU balance it reports. */
  colabSetupStatus(): Promise<ColabSetupState>;
  /** Installs `google-colab-cli` via `uv`, `pipx`, or `pip`, then rechecks status. */
  colabInstallCli(): Promise<ColabSetupState>;
  /** Drives `colab`'s copy-paste Google OAuth flow without a terminal. */
  colabSignIn(input: ColabSignInRequest): Promise<ColabSignInResult>;
  /** Clears `colab`'s local OAuth credentials via `colab logout`. */
  colabSignOut(): Promise<ColabSetupState>;
  /** Current runtime state of Relay's managed Colab G4 session. */
  colabGpuState(): Promise<ColabGpuState>;
  /** Provisions a Colab G4 VM, builds/loads GLM-5.3-Flash, and opens the local SSH tunnel. */
  colabStartGpu(options: ColabGpuStartOptions): Promise<ColabGpuState>;
  /** Tears down the local tunnel and calls `colab stop` to end compute-unit billing. */
  colabStopGpu(): Promise<ColabGpuState>;
  /** Reopens the SSH port-forward to an already running Colab G4 VM. */
  colabReconnectTunnel(): Promise<ColabGpuState>;
  /** Changes or disables the idle auto-stop timer on the active Colab G4 session. */
  colabSetIdleStop(minutes: ColabIdleMinutes): Promise<ColabGpuState>;
  onColabGpuState(callback: (state: ColabGpuState) => void): () => void;
}
