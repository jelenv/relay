// Agents that speak the Agent Client Protocol: one runtime, a profile each.
import type { AgentRuntime } from "../types";
import { acpCatalog } from "./catalog";
import type { AgentProvider, RegistryProvider } from "../../../shared/agents";
import { runAccount } from "../accounts";
import {
  antigravitySubagents,
  antigravityCredentialRevision,
} from "../antigravity";
import { acpProfiles, antigravityProfile, type AcpProfile } from "./profiles";
import { runAcp } from "./run";
import {
  assertAcpCanMove,
  cancelAcpTurn,
  closeAcpSession,
  detachAcp,
  disposeAcp,
  reattachAcp,
} from "./sessions";
import type { SdkIo } from "../agent-updates";
import {
  currentAntigravity,
  newestAntigravity,
  updateAntigravity,
} from "../antigravity";
import { signInAcp, signOutAcp } from "./sign-in";
import { clearProviderUsage } from "../provider-usage";
import { AcpRegistry, acpRegistry, registryProfile } from "./registry";

export type { AcpProvider } from "./profiles";
export {
  configureAntigravity,
  sweepAntigravityUsageTokens,
} from "../antigravity";
export { AcpRegistry, acpRegistry, configureAcpRegistry } from "./registry";
export { workspaceMoveStop } from "./sessions";

export function assertAntigravityCanMove(keys: readonly string[]) {
  assertAcpCanMove(acpProfiles.antigravity, keys);
}

export function cancelAntigravityTurn(key: string) {
  cancelAcpTurn(acpProfiles.antigravity, key);
}

/** Who `provider` is signed in as, for an ACP agent Relay signs in; undefined when it can't tell. */
export const acpAccount = async (provider: AgentProvider) =>
  (acpProfiles as Partial<Record<AgentProvider, AcpProfile>>)[
    provider
  ]?.account?.();

/** The runtime for one of Relay's own ACP agents. */
export const acpRuntime = (provider: keyof typeof acpProfiles) =>
  profileRuntime(acpProfiles[provider]);

/** The runtime for an agent installed from the ACP registry. */
export function registryRuntime(provider: RegistryProvider): AgentRuntime {
  const registry = () => acpRegistry();
  return profileRuntime(
    registryProfile(provider, {
      installed: () => registry().current(provider),
      ensure: () => registry().ensure(provider),
    }),
  );
}

function profileRuntime(profile: AcpProfile): AgentRuntime {
  const catalogs = new Map<string, ReturnType<typeof acpCatalog>>();
  const revisions = new Map<string, string | undefined>();
  const selected = async (account?: string) => {
    if (profile.provider !== "antigravity") return profile;
    const who = await runAccount("antigravity", account);
    const bound = antigravityProfile(who.env, who.id);
    return {
      ...bound,
      credentialsRevision: await antigravityCredentialRevision(bound.home!),
    };
  };
  const catalog = async () => {
    const current = await selected();
    const key = current.accountKey ?? "default";
    let found = catalogs.get(key);
    // A different login or auth setting under the same account invalidates its catalog too.
    const revision = current.credentialsRevision;
    if (!found || revisions.get(key) !== revision) {
      catalogs.set(key, (found = acpCatalog(current)));
      revisions.set(key, revision);
    }
    return found;
  };
  const forget = () => {
    catalogs.clear();
    revisions.clear();
  };
  return {
    run: async (options) => runAcp(await selected(options.account), options),
    closeSession: (key, options) => {
      if (profile.provider === "antigravity" && !options?.waitForExit)
        antigravitySubagents.drop(key);
      return closeAcpSession(profile, key, options?.waitForExit);
    },
    ...(profile.provider === "antigravity"
      ? { subagents: (key: string) => antigravitySubagents.get(key) }
      : {}),
    ...(profile.authMethod && {
      signIn: async () => {
        await signInAcp(await selected());
        clearProviderUsage(profile.provider);
        forget();
      },
      signOut: async () => {
        await signOutAcp(await selected());
        clearProviderUsage(profile.provider);
        forget();
      },
    }),
    models: async () => (await catalog()).models(),
    // Asks a fresh session again; ACP has no call to refresh the list itself.
    reloadModels: async () => forget(),
    defaults: async () => (await catalog()).defaults(),
    commands: async (root) => (await catalog()).commands(root),
    knownCommands: async (root) => (await catalog()).knownCommands(root),
    dispose: async () => disposeAcp(profile),
    detach: () => detachAcp(profile),
    reattach: (owns) => reattachAcp(profile, owns),
  };
}

/** What Settings' agent rows ask of Antigravity: the server Relay downloaded, and whether it's signed in. */
export const antigravityIo: SdkIo = {
  source: "Google",
  installed: async () => (await currentAntigravity())?.version,
  newest: newestAntigravity,
  install: async (version) => {
    await updateAntigravity(version);
    clearProviderUsage("antigravity");
  },
  account: async () => {
    const who = await runAccount("antigravity");
    return antigravityProfile(who.env, who.id).account?.();
  },
};

/** The registry agents for Settings' agent cards. */
export const registryUpdatesIo = (registry: AcpRegistry) => ({
  providers: () => registry.state.installed.map((agent) => agent.provider),
  sdk: (provider: RegistryProvider) => registry.sdkIo(provider),
});
