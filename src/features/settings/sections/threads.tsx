import { useEffect } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  defaultAutoCompact,
  type AutoCompact,
} from "../../../../shared/context-usage";
import { api } from "../../../lib/api";
import {
  autoCompactQuery,
  useAutoCompactSaved,
} from "../../agents/auto-compact";
import { setTipsShown, useTipsShown } from "../../tips/tip-memory";
import { Segmented, Switch } from "../../../ui/SettingsCard";
import {
  setVsCodeCodexChats,
  useVsCodeCodexChats,
  type ChatWay,
} from "../../continue-session/chat-way";
import {
  setCodexVsCodeLink,
  useCodexVsCodeLink,
} from "../../continue-session/OpenInVsCode";
import { ErrorBox } from "../../../ui/ui";
import { AutoSettleSelect, WorktreeCleanupSelect } from "../AutoSettleSettings";
import { RenderModeSetting } from "../RenderModeSetting";
import type { SettingEntry } from "../settings-search";
import { useSavedSetting } from "../useSavedSetting";

/**
 * Settings → Threads: what Relay does with a thread while it works, waits
 * and goes quiet, in that order.
 */
export function useThreadEntries(): SettingEntry[] {
  const tipsShown = useTipsShown();
  const vsCodeCodexChats = useVsCodeCodexChats();
  const codexLink = useCodexVsCodeLink();
  return [
    ...whileAgentsWork(tipsShown),
    ...chatsFromOtherApps(vsCodeCodexChats, codexLink),
    {
      id: "render-mode",
      category: "threads",
      section: "Answers",
      title: "Visualizations",
      description:
        "Charts, tables and mockups agents draw in their answers, at a thousand or more tokens each. When asked: only when you ask to see something. Off: never.",
      keywords:
        "visualization visualisation chart diagram table mockup html page show_html preview_html render tokens cost save cheap off",
      block: true,
      render: () => <RenderModeSetting />,
    },
    {
      id: "compact-idle",
      category: "threads",
      section: "While a thread waits",
      title: "Compact before the cache expires",
      description:
        "While a thread waits for you, compact it 5 min before its prompt cache goes cold, so coming back starts on a short summary. Threads over 120k tokens.",
      keywords:
        "compact compaction summary summarize idle cache prompt cold expire automatic auto tokens context window",
      render: () => <AutoCompactSwitch which="idle" />,
    },
    {
      id: "compact-cold",
      category: "threads",
      section: "While a thread waits",
      title: "Send compacts a cold thread first",
      description:
        "When the cache has expired, Send summarizes the thread before your message goes out. The button next to Send does the other thing for one message. Threads over 120k tokens.",
      keywords:
        "compact compaction summary summarize send cache prompt cold expire automatic auto tokens context window",
      render: () => <AutoCompactSwitch which="cold" />,
    },
    {
      id: "auto-settle",
      category: "threads",
      section: "Settling",
      title: "Auto-settle quiet threads",
      description:
        "Move a thread to Settled once it has been quiet this long, or once Relay sees its PR merged. New activity brings it back. Each project can override this through Project settings in its menu, and one thread can opt out from its right-click menu.",
      keywords:
        "settle settled auto automatic inactive quiet days merged pull request activity sidebar done",
      render: () => <AutoSettleSelect />,
    },
    {
      id: "worktree-cleanup",
      category: "threads",
      section: "Settling",
      title: "Remove settled threads' worktrees",
      description:
        "Free the disk a settled thread's worktree takes, once it has been settled this long. Its branch stays, and writing in the thread again checks the branch out in a new worktree. A worktree with uncommitted changes, or with something running in it, stays. Each project can override this through Project settings in its menu.",
      keywords:
        "worktree cleanup clean remove delete disk space settled branch folder prune",
      render: () => <WorktreeCleanupSelect />,
    },
  ];
}

/** How `/resume` carries on chats started in another app. */
function chatsFromOtherApps(
  vsCodeCodexChats: ChatWay,
  codexLink: boolean,
): SettingEntry[] {
  return [
    {
      id: "vscode-codex-chats",
      category: "threads",
      section: "Chats from other apps",
      title: "VS Code chats",
      description:
        vsCodeCodexChats === "copy"
          ? "/resume continues a copy named after the thread; the chat in VS Code stays as it was."
          : "/resume writes to the VS Code chat itself (Codex or Claude), so both show the same conversation. Codex holds a chat until VS Code reloads; Claude tabs stay in memory until closed or reloaded.",
      keywords:
        "vscode vs code codex claude chat resume copy original fork continue import mirror sync same conversation",
      render: () => (
        <Segmented<ChatWay>
          value={vsCodeCodexChats}
          options={[
            ["original", "Continue the original"],
            ["copy", "Continue a copy"],
          ]}
          onChange={setVsCodeCodexChats}
        />
      ),
    },
    {
      id: "codex-vscode-link",
      category: "threads",
      section: "Chats from other apps",
      title: "Open Relay threads in VS Code",
      description:
        "Every Codex and Claude thread shows Continue in VS Code above its composer. Relay lets go of the thread first so VS Code can carry on the conversation.",
      keywords:
        "vscode vs code codex claude open thread chat link button continue editor extension",
      render: () => (
        <Switch
          label="Open Relay threads in VS Code"
          checked={codexLink}
          onChange={setCodexVsCodeLink}
        />
      ),
    },
  ];
}

/** What Relay does while agents work: keep the computer up, tip, drive threads. */
function whileAgentsWork(tipsShown: boolean): SettingEntry[] {
  return [
    {
      id: "keep-awake",
      category: "threads",
      section: "While agents work",
      title: "Keep this computer awake",
      description:
        "So agents keep working and a phone can still reach it after you walk away. Plugged in, it never idles to sleep while Relay runs; on battery, only while an agent works or a phone is paired, and not under 20%. The screen still turns off and locks, and closing the lid still sleeps it.",
      keywords:
        "sleep awake caffeinate idle power battery plugged lid screen lock reachable phone",
      render: () => <KeepAwakeSwitch />,
    },
    {
      id: "tips",
      category: "threads",
      section: "While agents work",
      title: "Tips from Clip",
      description:
        "When an agent has been working a while, Clip peeks up at the right of its thinking line with one thing Relay can do that you haven't set up. Right-click him to turn tips off.",
      keywords:
        "tips clip paperclip clippy hints suggestions peek eyes working onboarding",
      render: () => (
        <Switch label="Show tips" checked={tipsShown} onChange={setTipsShown} />
      ),
    },
    {
      id: "drive-threads",
      category: "threads",
      section: "While agents work",
      title: "Let agents drive other threads",
      description:
        "Any thread's agent may start, message, steer, stop and settle other threads, in any project, without asking. Off, Relay asks first, unless a full-access thread drives threads it started itself. Answering Always to one of those questions turns this on.",
      keywords:
        "drive threads message send steer stop settle start approve approval permission always ask agents lead",
      render: () => <DrivesThreadsSwitch />,
    },
  ];
}

function KeepAwakeSwitch() {
  const keepAwake = useSavedSetting(
    { queryKey: ["keep-awake"], queryFn: () => api.keepAwake() },
    (enabled) => api.saveKeepAwake(enabled),
    ["keep-awake"],
  );
  return (
    <>
      <Switch
        label="Keep this computer awake"
        checked={keepAwake.value ?? true}
        disabled={!keepAwake.loaded || keepAwake.saving}
        onChange={(enabled) => keepAwake.set(enabled)}
      />
      {keepAwake.error && <ErrorBox error={keepAwake.error} />}
    </>
  );
}

function DrivesThreadsSwitch() {
  const qc = useQueryClient();
  const drives = useSavedSetting(
    { queryKey: ["drives-threads"], queryFn: () => api.threadDriving() },
    (enabled) => api.saveThreadDriving(enabled),
    ["drives-threads"],
  );
  // An Always in a thread's own window turns it on while this page is open.
  useEffect(
    () =>
      api.onThreadDriving((enabled) =>
        qc.setQueryData(["drives-threads"], enabled),
      ),
    [qc],
  );
  return (
    <>
      <Switch
        label="Let agents drive other threads"
        checked={drives.value ?? false}
        disabled={!drives.loaded || drives.saving}
        onChange={(enabled) => drives.set(enabled)}
      />
      {drives.error && <ErrorBox error={drives.error} />}
    </>
  );
}

function AutoCompactSwitch({ which }: { which: keyof AutoCompact }) {
  const qc = useQueryClient();
  const saved = useAutoCompactSaved();
  const { queryKey } = autoCompactQuery;
  // The two switches save one object: each change goes over what the other
  // just set, shown at once, and only the last answer back is kept.
  const save = useMutation({
    mutationKey: queryKey,
    mutationFn: (value: AutoCompact) => api.saveAutoCompact(value),
    onMutate: (value) => qc.setQueryData(queryKey, value),
    onSuccess: (value) => {
      if (qc.isMutating({ mutationKey: queryKey }) <= 1)
        qc.setQueryData(queryKey, value);
    },
    onError: () => void qc.invalidateQueries({ queryKey }),
  });
  const value = saved ?? defaultAutoCompact;
  return (
    <>
      <Switch
        label={
          which === "idle"
            ? "Compact before the cache expires"
            : "Send compacts a cold thread first"
        }
        checked={value[which]}
        disabled={saved === undefined}
        onChange={(on) =>
          save.mutate({
            ...(qc.getQueryData<AutoCompact>(queryKey) ?? value),
            [which]: on,
          })
        }
      />
      {save.error && <ErrorBox error={save.error} />}
    </>
  );
}
