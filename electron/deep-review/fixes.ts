// Where a deep review's fixes land: on the reviewed branch, wherever it's
// checked out now, and only for findings about the code the thread works on.
import type { ProjectChat, ProjectChatSend } from "../../shared/projects";
import {
  reviewedElsewhere,
  workingReview,
  type DeepReviewState,
} from "../../shared/deep-review";
import { threadWorktree } from "../../shared/projects";
import { noteWorkspaceMove } from "../../shared/workspace-moves";
import { followReviewedBranch } from "./checkout";
import { holdsReviewed, readFromGit } from "./fix-here";
import { fixesFit, roundsOfFindings } from "./rounds";

export interface FixesHost {
  root(projectId: string): Promise<string>;
  worktrees: string;
  close(chatId: string): void;
  touch(chat: ProjectChat, messageId: string): Promise<void>;
}

/** Resuming Antigravity in another folder keeps the old command directory. */
function dropAntigravitySessions(chat: ProjectChat) {
  delete chat.sessions?.antigravity;
  for (const sessions of Object.values(chat.replySessions ?? {}))
    delete sessions.antigravity;
}

export async function followFixes(
  host: FixesHost,
  chat: ProjectChat,
  input: ProjectChatSend,
) {
  const state = workingReview(chat);
  const fixing = !!input.fixes?.length;
  if (fixing) await fixesHere(host, chat, input.fixes!, state);
  const checkout = state?.scope.checkout;
  // Uncommitted changes read where a branch is checked out have no head;
  // the branch is what the review follows there.
  const head = state?.scope.head ?? checkout?.branch;
  if (!head || !checkout) return;
  const next = await followReviewedBranch(
    await host.root(chat.projectId),
    checkout,
    {
      head,
      dir: host.worktrees,
      chatId: chat.id,
      fixing,
    },
  ).catch((e: unknown) => {
    console.warn("Could not follow the reviewed branch:", e);
    if (!fixing) return checkout;
    const branch = checkout.branch ?? checkout.pr?.head;
    throw new Error(
      `Relay couldn't check out ${branch ?? "the reviewed branch"} for the fix. Check it out in a folder of your own and ask again; the review follows it there.`,
    );
  });
  if (next === checkout) return;
  state.scope.checkout = next;
  if (next.path !== checkout.path) {
    noteWorkspaceMove(chat, {
      how: "switched",
      to: next.path,
      ...(next.branch ? { branch: next.branch } : {}),
    });
    // The lead's session hears it too: its first turn wasn't one that
    // notes what it heard. A session not told of an earlier move yet
    // still works where that one started.
    const pending = chat.movedIn;
    chat.movedIn = {
      from: pending?.from ?? checkout.path,
      to: next.path,
      owed: [
        ...new Set([
          ...(pending?.owed ?? []),
          ...Object.keys(chat.scopeHeard ?? {}),
          `${state.lead.provider}:main`,
          ...(input.provider ? [`${input.provider}:main`] : []),
        ]),
      ],
      selected: true,
    };
    // Its session started in the old folder.
    dropAntigravitySessions(chat);
    host.close(chat.id);
  }
  await host.touch(chat, state.request);
}

/**
 * Refuses fixes that would land on other code than the findings are
 * about: the round's reviewers read it from Git, as it wasn't checked out
 * where the thread works, and it still isn't, or a later round moved the
 * thread on to other code, or the thread itself moved to another branch.
 */
async function fixesHere(
  host: FixesHost,
  chat: ProjectChat,
  ids: string[],
  working: DeepReviewState | undefined,
) {
  const rounds = roundsOfFindings(chat, ids);
  const folder =
    threadWorktree(chat)?.path ?? (await host.root(chat.projectId));
  // Checked out here since, as the refusal below offers to do.
  const nowHere = new Set<DeepReviewState>();
  for (const round of rounds.filter(readFromGit)) {
    if (!(await holdsReviewed(folder, round.scope)))
      throw new Error(reviewedElsewhere(round.scope.label));
    nowHere.add(round);
  }
  const elsewhere = rounds.find(
    (r) => !nowHere.has(r) && !fixesFit(chat, r, working),
  );
  if (elsewhere)
    throw new Error(
      `Those findings are from the review of ${elsewhere.scope.label}, and this thread works on ${working?.scope.label ?? chat.branch ?? "other code"} now. Review ${elsewhere.scope.label} again to fix them there.`,
    );
}
