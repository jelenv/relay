import { z } from "zod";
import { withTimeout } from "../../util/timeout";
import { AcpRequestError, type AcpConnection } from "./connection";
import type { AcpProfile } from "./profiles";
import { ACP_VERSION, initializeResultSchema, signsInItself } from "./protocol";

/** What Relay reads off an agent's `initialize`. */
export const capsSchema = z.object({
  image: z.boolean(),
  audio: z.boolean().optional(),
  http: z.boolean(),
  load: z.boolean(),
  resume: z.boolean(),
  /** The sign-ins it does itself, without the user. */
  auth: z.array(z.string()),
  /** Answers ACP's `logout`. */
  logout: z.boolean().optional(),
});

export type AcpCaps = z.infer<typeof capsSchema>;

const startTimeout = 60_000;

/** An error reply's message, with the reasons a bare "Internal error" leaves out. */
function detailOf(error: AcpRequestError) {
  const reasons = Array.isArray(error.data)
    ? error.data.flatMap((d) =>
        d && typeof d.message === "string"
          ? [`${(d.path ?? []).join(".")}: ${d.message}`]
          : [],
      )
    : [];
  return [error.message, ...reasons].join("\n");
}

export async function initialize(
  connection: AcpConnection,
  profile: AcpProfile,
): Promise<AcpCaps> {
  const reply = await withTimeout(
    connection.request("initialize", {
      protocolVersion: ACP_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        // Without it OpenCode cancels its question tool before anyone sees it.
        elicitation: { form: {} },
      },
      clientInfo: {
        name: "relay",
        title: "Relay",
        version: "0.1.0",
      },
    }),
    startTimeout,
    `${profile.name} didn't start in time.`,
  ).catch((error: Error) => {
    // It answered, so it's installed: what it said is the problem.
    if (error instanceof AcpRequestError)
      throw new Error(
        `${profile.name} wouldn't start a session for Relay: ${detailOf(error)}`,
      );
    throw new Error(
      `${profile.name} couldn't start its ACP server. ${profile.install}\n\n${error.message}`,
    );
  });
  const init = initializeResultSchema.parse(reply);
  if (init.protocolVersion !== ACP_VERSION)
    throw new Error(
      `${profile.name} speaks ACP version ${init.protocolVersion}; Relay speaks ${ACP_VERSION}. Update ${profile.name}.`,
    );
  const caps = init.agentCapabilities;
  return {
    image: !!caps?.promptCapabilities?.image,
    audio: !!caps?.promptCapabilities?.audio,
    http: !!caps?.mcpCapabilities?.http || !!profile.takesHttpMcp,
    load: !!caps?.loadSession,
    resume: caps?.sessionCapabilities?.resume != null,
    auth: (init.authMethods ?? []).filter(signsInItself).map((m) => m.id),
    logout: caps?.auth?.logout != null,
  };
}
