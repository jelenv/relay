import {
  accountIdSchema,
  accountLabelSchema,
  accountProviderSchema,
} from "../../shared/agent-accounts";
import { idSchema } from "../../shared/validation";
import { clearProviderUsage } from "../agents/provider-usage";
import { takes, type ApiContext, type Handlers } from "./context";

/** Agent accounts: Settings' list, and a thread's own pick. */
export function accountHandlers(ctx: ApiContext) {
  const { agentAccounts: accounts, agentUpdates, projectChats } = ctx;
  // Signing in to Antigravity downloads its CLI when it isn't here yet.
  accounts.onSignedIn((provider) => {
    clearProviderUsage(provider);
    if (provider === "antigravity")
      void agentUpdates.check(true).catch(() => {});
  });
  return {
    agentAccounts: () => accounts.state(),
    addAgentAccount: takes(
      [accountProviderSchema, accountLabelSchema],
      (provider, label) => accounts.add(provider, label),
    ),
    signInAgentAccount: takes(
      [accountProviderSchema, accountIdSchema],
      (provider, id) => accounts.signInAgain(provider, id),
    ),
    cancelAgentAccountSignIn: async () => accounts.cancelSignIn(),
    renameAgentAccount: takes(
      [accountProviderSchema, accountIdSchema, accountLabelSchema],
      (provider, id, label) => accounts.rename(provider, id, label),
    ),
    removeAgentAccount: takes(
      [accountProviderSchema, accountIdSchema],
      async (provider, id) => {
        await accounts.remove(provider, id);
        clearProviderUsage(provider, id);
      },
    ),
    useAgentAccount: takes(
      [accountProviderSchema, accountIdSchema],
      (provider, id) => accounts.use(provider, id),
    ),
    setThreadAccount: takes(
      [idSchema, accountProviderSchema, accountIdSchema],
      (chatId, provider, id) => projectChats.setAccount(chatId, provider, id),
    ),
  } satisfies Handlers;
}
