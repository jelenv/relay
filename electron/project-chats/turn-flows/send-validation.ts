import { randomUUID } from "node:crypto";
import { agentName, type AgentProvider } from "../../../shared/agents";
import {
  sentBy,
  sentSettingsOf,
  type ChatMessage,
  type ProjectChat,
  type ProjectChatSend,
  type ResumeSettings,
} from "../../../shared/projects";
import { canReceiveAudio, type agentAsked } from "../../../shared/recipient";
import { parseGoalCommand } from "../../../shared/goal";

/** Checks a send's mention and `/goal` rules before anything is saved. */
export function validateSend(
  asked: ReturnType<typeof agentAsked>,
  input: ProjectChatSend,
  parent: ChatMessage | undefined,
) {
  if (asked && !asked.question && !input.images?.length && !input.audio?.length)
    throw new Error("Add a question after the agent mention.");
  if (asked && input.audio?.length && !canReceiveAudio(asked.provider))
    throw new Error(`${agentName(asked.provider)} can't listen to audio.`);
  const goal = asked && parseGoalCommand(asked.question);
  if (!goal) return;
  if (asked.provider !== "codex" && asked.provider !== "claude")
    throw new Error("Only Codex and Claude Code keep working toward a goal.");
  // Claude would take the word for a new objective.
  if (
    asked.provider === "claude" &&
    (goal.type === "pause" || goal.type === "resume")
  )
    throw new Error(
      "Claude Code can't pause or resume a goal. /goal clear ends it.",
    );
  if (parent) throw new Error("Set a goal in the thread's main conversation.");
}

/** The send that carries on a stopped or missed turn from its last input. */
export function resumedSend(
  lastInput: ProjectChatSend,
  provider: AgentProvider,
  missed: boolean,
  settings?: ResumeSettings,
): ProjectChatSend {
  return {
    ...lastInput,
    ...(settings && { contextWindow: undefined, advisor: undefined }),
    ...settings,
    id: randomUUID(),
    to: provider,
    body: missed
      ? `@${provider} Your previous response ended before you read what I wrote above. Check what has already been done before repeating any actions.`
      : `@${provider} Continue from where the previous response was stopped. Check what has already been done before repeating any actions.`,
    asyncQuestionAnswer: undefined,
    questionMessageId: undefined,
    pageAnswer: undefined,
    images: undefined,
    audio: undefined,
    selection: undefined,
    delivery: undefined,
  };
}

/** The user message recorded in `chat` for an outgoing send. */
export function sentUserMessage(
  chat: ProjectChat,
  input: ProjectChatSend,
  asked: ReturnType<typeof agentAsked>,
  resumed: boolean,
  attachments: Partial<Pick<ChatMessage, "images" | "audio">>,
): ChatMessage {
  return {
    id: input.id,
    role: "user",
    body: input.body,
    status: "complete",
    created: Date.now(),
    provider: asked?.provider ?? input.provider,
    version: 1,
    ...(resumed && { resumed: true }),
    ...(chat.handover?.kickoff === input.id && {
      handedOver: true as const,
    }),
    ...attachments,
    ...(input.parentId ? { parentId: input.parentId } : {}),
    ...sentBy(input),
    ...(asked ? { sentSettings: sentSettingsOf(input) } : {}),
  };
}
