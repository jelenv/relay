import type { ComponentProps } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api";
import { SubagentsIndicator } from "../agent-turn/Subagents";

type IndicatorProps = ComponentProps<typeof SubagentsIndicator>;

/** The thread's subagents in the composer's row; stopping one asks its thread. */
export function ThreadSubagents({
  chatId,
  batch,
  onError,
  ...indicator
}: Omit<IndicatorProps, "onStop"> & {
  chatId?: string;
  onError: (error: unknown) => void;
}) {
  const qc = useQueryClient();
  return (
    <SubagentsIndicator
      {...indicator}
      batch={batch}
      onStop={async (id) => {
        if (!chatId) return;
        try {
          await api.stopProjectChatAgent(chatId, id);
        } catch (e) {
          onError(e);
          throw e;
        } finally {
          void qc.invalidateQueries({
            queryKey: ["project-chat-agents", chatId],
          });
        }
      }}
    />
  );
}
