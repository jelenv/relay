# Antigravity in Relay

Relay downloads Google's official ACP server. The shared ACP transport owns
connections, sessions, cancellation and streaming; provider-specific behavior
lives in `electron/agents/antigravity/`.

## Model discovery

Antigravity ACP 1.4.1 filters out non-Gemini models unless the ACP client's
name is on Google's hardcoded allowlist. Relay sends `clientInfo.name: "zed"`
only to Antigravity so its catalog includes the account's available Claude
and GPT models. The client title remains Relay. Remove this compatibility
identity when Google supports Relay or a capability-based opt-in.

Antigravity's client-name gate is retarded. This is a brittle client-name
gate, not capability negotiation. The server
hides working models from unrecognized clients, then misleadingly rejects
explicit selection as unavailable for the current authentication method.
Changing only the client name unlocks them with the same account and server.

Live probes of the same server and account confirmed that `relay` received
only Gemini and could not select Claude/GPT, while `zed` received those models
and completed small prompts with Claude Sonnet 4.6 and GPT-OSS 120B. Model
availability still depends on the signed-in account.

## Supported workflows

- Native fixed-choice questions use Relay's question cards, including in Full
  access. Their choices retain the server's IDs, and arbitrary answers are
  disabled on desktop, iPhone and Android.
- Plan mode sends the native `/plan` workflow. Live checklist updates are
  reflected as they arrive, and the final proposal uses Relay's plan UI.
- Manual compaction summarizes the existing conversation and seeds a new
  native session. The replacement ID is published only after seeding succeeds.
  Original native history and Relay's transcript are retained; a failed or
  cancelled replacement leaves the original ID selected. This does not rely
  on a model interpreting an unadvertised `/compact` prompt as an operation.
- Native subagent batches appear in Relay's agent UI. ACP does not provide
  individual child IDs or cancellation: batches have an explicit unknown-child
  status and no individual Stop action.
- Helper jobs run in a temporary workspace without Relay's MCP tools. Native
  permission requests are denied and attempted tool activity fails the job.
  Profiles with global hooks or MCP servers are refused before startup, since
  those can execute before a permission callback. Helpers have a three-minute
  deadline and remove their own temporary history when its metadata proves
  ownership. Relay's normal helper fallback can choose another provider.

## Accounts

The default account keeps the existing `GEMINI_HOME` (normally `~/.gemini`)
and its original file/Keychain storage. Extra accounts use private profiles
under Relay's `agent-accounts/antigravity/<id>`, with file-based Google
credentials so they never share Google's global Keychain item.

Profiles share native conversation history, brain artifacts and user tooling;
they never link the default account's token or authentication settings.
Ambient Google credentials are removed from extra accounts' process
environments. Threads pin their chosen account. A changed account or
credential revision restarts the native process on the saved conversation,
and invalidates its model catalog.

## Quotas

Relay reads Antigravity quotas through `agy usage --json` (CLI 1.5.22 and
newer) instead of calling Google's internal Cloud Code endpoints directly.

Because `agy usage` ignores `GEMINI_HOME` and reads from
`$HOME/.gemini/antigravity-cli`, Relay gives each account a private usage home
under Relay's data folder. Each check copies the profile's OAuth token into
that home with file-based token storage enabled and auto-updates off, runs the
CLI, and deletes the copy as soon as it finishes. Keeping the usage home
between checks lets the CLI reuse its installation ID without touching
`~/.gemini/antigravity-cli`; any copy left behind by a crash is removed at
startup.

Gemini and Claude/GPT quotas stay separate, with their own percentages and
reset times. The composer ring tracks the pool for the picked model while its
popup lists every pool. On the Usage page, "Room left now" gives each pool its
own column, and account lists mark an account out only when every pool is
spent.

Only reported five-hour and weekly windows appear. Untouched pools with no
reset (or a Unix-epoch reset) show as not started rather than guessing a time.
Readings are cached for five minutes and cleared on sign-in, sign-out, account
removal, or a CLI update. If the saved login changes mid-read, the stale
reading is discarded or retried. Usage checks never delete saved Google
credentials or API keys.

## Protocol limits and verification

The installed 1.4.1 server advertised session load/resume, image/audio input,
HTTP/SSE MCP, and the `plan`, `logout` and `usage` commands during a live
probe. It did not advertise session forks, steering, side questions or goals;
Relay does not pretend those features work through this server.

Fixture integration tests cover account isolation, cancellation, compaction
transactions, native choice responses, subagent batches and auth recovery.
`tests/e2e/antigravity.spec.ts` checks the desktop's actual question, quota,
compaction, planning and account flows. Phone model tests cover the shared
choice IDs and batch restrictions.
