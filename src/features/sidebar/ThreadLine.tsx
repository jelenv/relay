import { CodeXml } from "lucide-react";
import type { ChatSummary } from "../../../shared/projects";
import { ThreadRef } from "./ThreadRef";

/** What a thread carrying on a VS Code chat says about it: the chat itself, or a copy of it. */
function vsCodeMark(chat: ChatSummary) {
  const from = chat.fromTerminal;
  if (!from?.vscode) return undefined;
  if (from.how === "resumed")
    return {
      label: "VS Code",
      title:
        "Carries on your VS Code chat itself: VS Code shows the same conversation",
    };
  return {
    label: "VS Code copy",
    title: "A copy of a VS Code chat, which stays there as it was",
  };
}

/** A thread row's second line: its branch, and which VS Code chat it carries on, if any. */
export function ThreadLine({
  chat,
  showRef,
}: {
  chat: ChatSummary;
  showRef: boolean;
}) {
  const mark = vsCodeMark(chat);
  const ref = showRef && <ThreadRef chat={chat} branchIcon />;
  if (!mark) return ref || null;
  return (
    <span className="sb-thread-line">
      {ref}
      {ref && (
        <span className="sb-ref-separator" aria-hidden>
          ·
        </span>
      )}
      <span className="sb-thread-ref sb-vscode-mark" title={mark.title}>
        <CodeXml size={11} aria-hidden />
        {mark.label}
      </span>
    </span>
  );
}
