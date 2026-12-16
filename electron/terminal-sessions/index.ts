// Claude Code and Codex sessions started in a terminal, their apps or their
// editor extensions, in a project's folder, for a thread to continue. Only
// listed when asked; nothing is imported until one is picked.
import { readdir, realpath, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  LIVE_WINDOW,
  sessionOrigin,
  type TerminalAgent,
  type TerminalSession,
  type TerminalSessionPick,
} from "../../shared/terminal-sessions";
import {
  claudeHistory,
  claudeOrigin,
  claudeSlug,
  claudeSummary,
  claudeTurns,
  exposeClaudeSessionToVsCode,
  type ClaudeTurn,
} from "./claude";
import { ClaudeAppTitles } from "./claude-app";
import { claudeOpen, claudeVsCodeOpen } from "./claude-open";
import {
  codexHistory,
  codexNames,
  codexOrigin,
  codexSummary,
  codexTurns,
  type CodexTurn,
} from "./codex";
import { storedCodexHistory, storedCodexSessions } from "./codex-store";
import { FileCache, head } from "./scan";
import { discoverSessionFolders } from "./discovery";
import { sessionFolderMatches } from "./folders";

/** An agent's config folder for one account: where its sessions are kept. */
export interface SessionHome {
  provider: TerminalAgent;
  account: string;
  home: string;
}

export interface FoundSession extends TerminalSession {
  path: string;
  storage?: "sqlite";
}

const MOST_ROWS = 30;
/** Session heads or summaries read at once while looking for terminal sessions. */
const BATCH = 32;
/** Codex files sessions by the day they started. */
const CODEX_DAYS = 30;

type File = {
  provider: TerminalAgent;
  account: string;
  home: string;
  path: string;
  mtime: number;
  size: number;
};

type Origin =
  | { id: string; cwd: string; terminal: boolean; app?: true; vscode?: true }
  | undefined;
type SessionFilter = { provider: TerminalAgent; session?: string };

const real = (path: string) => realpath(path).catch(() => undefined);

/**
 * The ways a session can name the project's folder: as given, resolved, and
 * composed, as Claude Code names it even when the folder's name on disk is
 * decomposed ("i" and an accent for "í", as Finder may write it).
 */
async function projectRoots(root: string) {
  const resolved = (await real(root)) ?? root;
  return new Set(
    [root, resolved].flatMap((path) => [path, path.normalize("NFC")]),
  );
}

async function files(
  dir: string,
  keep: (name: string) => boolean,
  recursive = false,
) {
  const names = await readdir(dir, { recursive }).catch(() => [] as string[]);
  return names.filter(keep).map((name) => join(dir, name));
}

/**
 * Codex's day folders from today back `CODEX_DAYS`, by local date as it names
 * them. Stepped by calendar day: a day the clocks change on isn't 24 hours.
 */
function codexDays(sessions: string, now: number) {
  const pad = (n: number) => String(n).padStart(2, "0");
  const today = new Date(now);
  return Array.from({ length: CODEX_DAYS + 1 }, (_, i) => {
    const day = new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - i,
    );
    return join(
      sessions,
      String(day.getFullYear()),
      pad(day.getMonth() + 1),
      pad(day.getDate()),
    );
  });
}

export class TerminalSessions {
  private origins = new FileCache<Origin>();
  private summaries = new FileCache<{ title: string; turns: number }>();
  private names = new FileCache<Map<string, string>>();
  private codexFiles = new Map<string, string>();
  private claudeFiles = new Map<string, string>();
  private turns = new FileCache<CodexTurn[]>();
  private claudeTurnCache = new FileCache<ClaudeTurn[]>();
  private resolvedCwds = new Map<string, Promise<string | undefined>>();

  constructor(
    /** Each agent's usual home first, then its accounts' own folders. */
    private homes: () => Promise<SessionHome[]>,
    private now = () => Date.now(),
    private open = claudeOpen,
    private appTitles = new ClaudeAppTitles(),
    private vsCodeOpen = claudeVsCodeOpen,
  ) {}

  /** The project's terminal sessions, newest first. */
  async list(
    root: string,
    most = MOST_ROWS,
    provider?: TerminalAgent,
  ): Promise<FoundSession[]> {
    const roots = await projectRoots(root);
    const only = provider ? { provider } : undefined;
    const [found, stored] = await Promise.all([
      this.candidates(roots, most, only),
      this.stored(roots, most, only),
    ]);
    const live = await this.live(found);
    const named = await this.appNames(found);
    const legacy: FoundSession[] = [];
    // Imports can ask for every session: summaries stream the whole files,
    // so give them the same concurrency bound as the head reads.
    for (let at = 0; at < found.length; at += BATCH)
      legacy.push(
        ...(await Promise.all(
          found.slice(at, at + BATCH).map(async ({ file, origin }) => {
            const { title, turns } = await this.summary(file, origin.id);
            return {
              provider: file.provider,
              id: origin.id,
              title: named.get(origin.id) || title || "Untitled session",
              updated: file.mtime,
              turns,
              account: file.account,
              live: live(file, origin.id),
              ...sessionOrigin(origin),
              path: file.path,
            } satisfies FoundSession;
          }),
        )),
      );
    // A chat may still have its old rollout after migrating to SQLite.
    // Prefer its current database history, and keep the usual account when
    // another account links to the same Codex home.
    const unique = new Map<string, FoundSession>();
    for (const session of [...stored, ...legacy]) {
      const key = `${session.provider}:${session.id}`;
      if (!unique.has(key)) unique.set(key, session);
    }
    return [...unique.values()]
      .sort((a, b) => b.updated - a.updated)
      .slice(0, most);
  }

  async projectFolders(provider: TerminalAgent) {
    return discoverSessionFolders(await this.homes(), provider);
  }

  /**
   * A Codex thread's file, by its id: cached path first, then among the last
   * month's sessions, then all of them, where an older chat carried on lives.
   */
  private async codexThreadStat(id: string) {
    const cached = this.codexFiles.get(id);
    if (cached) {
      const s = await stat(cached).catch(() => undefined);
      if (s?.isFile()) return { path: cached, mtime: s.mtimeMs, size: s.size };
      this.codexFiles.delete(id);
    }
    const only = { provider: "codex" as const, session: id };
    const [recent] = await this.files(new Set(), only);
    const found = recent ?? (await this.files(new Set(), only, true))[0];
    if (!found) return undefined;
    this.codexFiles.set(id, found.path);
    return { path: found.path, mtime: found.mtime, size: found.size };
  }

  /** A Codex thread's file path, by its id. */
  async codexThreadFile(id: string) {
    return (await this.codexThreadStat(id))?.path;
  }

  /** Configured home folders for `provider` (default plus extra accounts). */
  async providerHomes(provider: TerminalAgent): Promise<string[]> {
    const homes = (await this.homes()).filter((h) => h.provider === provider);
    return [...new Set(homes.map((h) => h.home))];
  }

  codexHomes() {
    return this.providerHomes("codex");
  }

  /** Whether VS Code's Claude Code extension currently has a live tab on `id`. */
  async isClaudeOpenInVsCode(id: string): Promise<boolean> {
    const open = await this.vsCodeOpen(
      await this.providerHomes("claude"),
    ).catch(() => new Set<string>());
    return open.has(id);
  }

  /** Finished turns in a Codex rollout, cached by `(mtime, size)`. */
  async codexThreadTurns(id: string) {
    const file = await this.codexThreadStat(id);
    return file
      ? this.turns.get(file.path, (p) => codexTurns(p, id), file)
      : [];
  }

  private async claudeSessionStat(root: string, id: string) {
    const cached = this.claudeFiles.get(id);
    if (cached) {
      const s = await stat(cached).catch(() => undefined);
      if (s?.isFile()) return { path: cached, mtime: s.mtimeMs, size: s.size };
      this.claudeFiles.delete(id);
    }
    const [found] = await this.files(await projectRoots(root), {
      provider: "claude",
      session: id,
    });
    if (!found) return undefined;
    this.claudeFiles.set(id, found.path);
    return { path: found.path, mtime: found.mtime, size: found.size };
  }

  /** Finished turns in a Claude JSONL, cached by `(mtime, size)`. */
  async claudeSessionTurns(root: string, id: string) {
    const file = await this.claudeSessionStat(root, id);
    return file
      ? this.claudeTurnCache.get(file.path, (p) => claudeTurns(p, id), file)
      : [];
  }

  /** Patches a Relay-started Claude session's JSONL so VS Code can open it. */
  async exposeClaudeToVsCode(root: string, id: string, title?: string) {
    const file = await this.claudeSessionStat(root, id);
    if (!file) return false;
    return exposeClaudeSessionToVsCode(file.path, id, title);
  }

  /** A listed session found again by its id, as it stands now; never by a path from the page. */
  async find(root: string, pick: TerminalSessionPick) {
    const roots = await projectRoots(root);
    const [stored] = await this.stored(roots, 1, pick);
    if (stored) return stored;
    const found = (await this.candidates(roots, Infinity, pick)).find(
      ({ origin }) => origin.id === pick.session,
    );
    if (!found) return;
    const live = await this.live([found]);
    return {
      provider: found.file.provider,
      id: found.origin.id,
      account: found.file.account,
      path: found.file.path,
      updated: found.file.mtime,
      live: live(found.file, found.origin.id),
      ...sessionOrigin(found.origin),
      title:
        (await this.appNames([found])).get(found.origin.id) ||
        (await this.summary(found.file, found.origin.id)).title,
    };
  }

  private async stored(
    roots: Set<string>,
    most: number,
    pick?: SessionFilter,
  ): Promise<FoundSession[]> {
    if (pick && pick.provider !== "codex") return [];
    const seen = new Set<string>();
    const found: FoundSession[] = [];
    for (const { provider, account, home } of await this.homes()) {
      if (provider !== "codex") continue;
      const at = await real(join(home, "state_5.sqlite"));
      if (!at || seen.has(at)) continue;
      seen.add(at);
      for (const session of await storedCodexSessions(
        home,
        roots,
        most,
        pick?.session,
      ))
        found.push({
          ...session,
          provider,
          account,
          live: this.now() - session.updated < LIVE_WINDOW,
        });
    }
    return found.sort((a, b) => b.updated - a.updated).slice(0, most);
  }

  /** The Claude app's titles, looked up only when one of its sessions is listed. */
  private async appNames(found: { file: File; origin: NonNullable<Origin> }[]) {
    return found.some(
      ({ file, origin }) => file.provider === "claude" && origin.app,
    )
      ? this.appTitles.get()
      : new Map<string, string>();
  }

  /** What the session holds, as thread messages. */
  history(session: Pick<FoundSession, "provider" | "id" | "path" | "storage">) {
    if (session.provider === "claude")
      return claudeHistory(session.path, session.id);
    return session.storage === "sqlite"
      ? storedCodexHistory(session.path, session.id)
      : codexHistory(session.path, session.id);
  }

  /**
   * Whether a terminal holds a session: a running `claude` lists it, or its
   * file changed in the last minute. Codex lists nothing, so for it the file
   * is all there is to go on.
   */
  private async live(found: { file: File }[]) {
    const now = this.now();
    const claude = found.some(({ file }) => file.provider === "claude")
      ? await this.open(await this.providerHomes("claude")).catch(
          () => new Set<string>(),
        )
      : new Set<string>();
    return (file: File, id: string) =>
      (file.provider === "claude" && claude.has(id)) ||
      now - file.mtime < LIVE_WINDOW;
  }

  /**
   * Up to `most` terminal and Claude app sessions started in one of `roots`,
   * newest first.
   * Most files in these folders are Relay's own sessions or another folder's,
   * so heads are read newest first until enough of them are this project's.
   */
  private async candidates(
    roots: Set<string>,
    most: number,
    only?: SessionFilter,
  ) {
    const all = (await this.files(roots, only, most === Infinity)).sort(
      (a, b) => b.mtime - a.mtime,
    );
    const out: { file: File; origin: NonNullable<Origin> }[] = [];
    for (let at = 0; at < all.length && out.length < most; at += BATCH) {
      const checked = await Promise.all(
        all.slice(at, at + BATCH).map(async (file) => ({
          file,
          origin: await this.origins
            .get(file.path, () => this.origin(file), file)
            .catch(() => undefined),
        })),
      );
      for (const { file, origin } of checked)
        if (
          (origin?.terminal || origin?.app || origin?.vscode) &&
          (await this.folderMatches(roots, origin.cwd))
        )
          out.push({ file, origin });
    }
    return out.slice(0, most);
  }

  /**
   * Matches a session's folder directly, or via its realpath when the session
   * was opened through a symlink (such as `/tmp` on macOS).
   */
  private async folderMatches(roots: Set<string>, cwd: string) {
    if (sessionFolderMatches(roots, cwd)) return true;
    let pending = this.resolvedCwds.get(cwd);
    if (!pending) {
      pending = real(cwd);
      this.resolvedCwds.set(cwd, pending);
    }
    const resolved = await pending;
    return !!resolved && sessionFolderMatches(roots, resolved);
  }

  private async origin(file: File): Promise<Origin> {
    if (file.provider === "codex") return codexOrigin(file.path);
    let { text, whole } = await head(file.path);
    let origin = claudeOrigin(text);
    // A long first prompt can push where it ran past the usual read.
    if (!origin && !whole)
      origin = claudeOrigin((await head(file.path, 1024 * 1024)).text);
    return origin && { ...origin, id: basename(file.path, ".jsonl") };
  }

  private async summary(file: File, id: string) {
    if (file.provider === "claude")
      return this.summaries.get(file.path, claudeSummary, file);
    const { title: first, turns } = await this.summaries.get(
      file.path,
      async (path) => {
        const { first, turns } = await codexSummary(path);
        return { title: first, turns };
      },
      file,
    );
    const index = join(file.home, "session_index.jsonl");
    const names = await this.names
      .get(index, codexNames)
      .catch(() => new Map<string, string>());
    return { title: names.get(id)?.trim() || first, turns };
  }

  /**
   * Every session file in the agents' folders that could belong to `roots`,
   * each folder read once: an account's folder that links to the usual home
   * counts as the usual home, so its sessions are the default account's.
   */
  private async files(roots: Set<string>, only?: SessionFilter, all = false) {
    const seen = new Set<string>();
    const out: File[] = [];
    for (const { provider, account, home } of await this.homes()) {
      if (only && only.provider !== provider) continue;
      const dirs =
        provider === "claude"
          ? [
              ...new Set(
                [...roots].map((r) => join(home, "projects", claudeSlug(r))),
              ),
            ]
          : all
            ? [join(home, "sessions")]
            : codexDays(join(home, "sessions"), this.now());
      for (const dir of dirs) {
        const at = await real(dir);
        if (!at || seen.has(at)) continue;
        seen.add(at);
        const paths = await files(
          dir,
          (relative) => {
            const name = basename(relative);
            return provider === "claude"
              ? name.endsWith(".jsonl") &&
                  (!only?.session || name === `${only.session}.jsonl`)
              : name.startsWith("rollout-") &&
                  name.endsWith(".jsonl") &&
                  (!only?.session || name.endsWith(`-${only.session}.jsonl`));
          },
          provider === "codex" && all,
        );
        const stats = await Promise.all(
          paths.map((path) => stat(path).catch(() => undefined)),
        );
        paths.forEach((path, i) => {
          const s = stats[i];
          if (s?.isFile())
            out.push({
              provider,
              account,
              home,
              path,
              mtime: s.mtimeMs,
              size: s.size,
            });
        });
      }
    }
    return out;
  }
}
