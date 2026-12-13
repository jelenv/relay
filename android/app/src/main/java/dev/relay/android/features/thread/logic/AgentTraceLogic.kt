package dev.relay.android.features.thread.logic

import dev.relay.android.remote.model.AgentActivity
import dev.relay.android.remote.model.AgentTrace
import dev.relay.android.remote.model.ChatMessage

// shared/agent-trace.ts: how an agent turn reads while it runs and once it ends.

private val IMAGE_PATH = Regex("\\.(?:png|jpe?g|gif|webp)$", RegexOption.IGNORE_CASE)

fun isImagePath(path: String) = IMAGE_PATH.containsMatchIn(path)

/**
 * A turn's events in order; saves from before traces kept only the calls.
 * Async questions render as their own card and Q&A row, so older transcripts'
 * plain-text duplicate commentary (sharing the question group's id) stays out.
 */
fun traceOf(message: ChatMessage): List<AgentTrace> {
    val entries = message.trace ?: (message.activity ?: emptyList()).map { AgentTrace("activity", it.id, activity = it) }
    val questionIds = message.questions?.map { it.id }?.toSet() ?: return entries
    if (questionIds.isEmpty()) return entries
    return entries.filterNot { it.isCommentary && it.id in questionIds }
}

/** The picture a call looked at or made, by path. */
fun imagePath(a: AgentActivity): String? = a.image ?: a.label.takeIf { a.kind == "read" && isImagePath(it) }

/** A call that looks at or made an image Relay can show; it's still running or done. */
fun looksAtImage(a: AgentActivity) = (a.status == "running" || a.status == "complete") && imagePath(a) != null

/** The image a finished call looked at or made. */
fun imageRead(a: AgentActivity): String? = if (looksAtImage(a) && a.status == "complete") imagePath(a) else null

/** The line under a stopped turn, which only claims output was kept when there is some. */
fun stoppedNote(message: ChatMessage) =
    if (message.body.isNotBlank() || traceOf(message).isNotEmpty() || !message.changes.isNullOrEmpty())
        "Stopped · partial output kept" else "Stopped"

sealed interface TracePart {
    val id: String
    data class Commentary(override val id: String, val text: String) : TracePart
    data class Run(override val id: String, val activity: List<AgentActivity>) : TracePart
}

/** Consecutive tool calls become one run; commentary splits them, and a question stands as a run of its own. */
fun groupTrace(entries: List<AgentTrace>): List<TracePart> {
    val parts = mutableListOf<TracePart>()
    for (entry in entries) {
        val activity = entry.activity
        if (entry.isCommentary || activity == null) {
            parts += TracePart.Commentary(entry.id, entry.text ?: "")
            continue
        }
        val last = parts.lastOrNull()
        if (last is TracePart.Run && !isQuestionCall(activity) && !isQuestionCall(last.activity.first()))
            parts[parts.lastIndex] = last.copy(activity = last.activity + activity)
        else parts += TracePart.Run(entry.id, listOf(activity))
    }
    return parts
}

/** The agent is still on this run: the turn runs and it's the last thing in it, and not a question waiting on the reader. */
fun runIsLive(parts: List<TracePart>, index: Int, live: Boolean): Boolean {
    val run = parts[index] as TracePart.Run
    return live && index == parts.lastIndex && !isQuestionCall(run.activity.first())
}

/**
 * The turn's only run, which its heading sums up once the turn ends. While it runs, a run that
 * commentary closed folds at once, not later under the reader when the next call comes.
 */
fun onlyRun(parts: List<TracePart>, run: TracePart.Run, live: Boolean) =
    !live && parts.all { it === run || it is TracePart.Commentary }

/** Everything a turn's heading and trace are drawn from. */
data class TurnRead(
    val live: Boolean,
    val entries: List<AgentTrace>,
    /** Entries with subagents' calls taken out. */
    val shown: List<AgentTrace>,
    /** The calls subagents made, by the agent call that ran them. */
    val calls: Map<String, List<AgentActivity>>,
    /** The agent's own calls. */
    val activity: List<AgentActivity>,
    val current: AgentActivity?,
    /** Between calls with nothing written yet: the thinking line shows. */
    val thinking: Boolean,
)

fun readTurn(message: ChatMessage): TurnRead {
    val live = message.streaming
    val entries = traceOf(message)
    val ids = entries.map { it.id }.toSet()
    val calls = LinkedHashMap<String, MutableList<AgentActivity>>()
    val shown = entries.filter { e ->
        val a = e.activity ?: return@filter true
        val parent = a.parentId
        // An orphan, its agent row dropped from a full trace, stays in line.
        if (parent == null || parent !in ids) return@filter true
        calls.getOrPut(parent) { mutableListOf() }.add(a)
        false
    }
    val activity = shown.mapNotNull { if (it.isCommentary) null else it.activity }
    val current = if (live) activity.lastOrNull { it.status == "running" } else null
    return TurnRead(live, entries, shown, calls, activity, current, live && current == null && message.body.isEmpty())
}

sealed interface TurnHeading {
    data object Working : TurnHeading
    data class Call(val activity: AgentActivity) : TurnHeading
    data object Writing : TurnHeading
    data object Thinking : TurnHeading
    data class Done(val text: String, val last: AgentActivity?) : TurnHeading
}

/** What a turn's heading says. Open while live it's the whole run; folded, it stands in for the one live row. */
fun turnHeading(message: ChatMessage, expanded: Boolean, turn: TurnRead = readTurn(message)): TurnHeading {
    if (!turn.live) {
        val text = message.stepsSummary ?: summarizeActivity(turn.activity, message.traceDropped).ifEmpty { "Thought" }
        return TurnHeading.Done(text, turn.activity.lastOrNull())
    }
    if (expanded) return TurnHeading.Working
    turn.current?.let { return TurnHeading.Call(it) }
    return if (message.body.isNotEmpty()) TurnHeading.Writing else TurnHeading.Thinking
}

/**
 * Whether a turn's trace opens on its own: while it runs, and after it ends while
 * read back, for as long as its row stays composed. One that only the offline copy
 * shows running counts as ended until the fetch: it most likely has, and opening
 * it would fold it under the reader once the fetch says so.
 */
class TraceFold {
    private var wasRunning: Boolean? = null
    /** Ended while read back. */
    private var held = false

    fun open(live: Boolean, savedCopy: Boolean, readingBack: Boolean): Boolean {
        val running = live && !savedCopy
        if (wasRunning != null && wasRunning != running) held = !running && readingBack
        wasRunning = running
        return running || held
    }
}

private val thinkingWords = listOf(
    "Thinking", "Pondering", "Mulling it over", "Noodling", "Ruminating", "Percolating", "Cogitating", "Brewing",
    "Tinkering", "Musing", "Scheming", "Untangling", "Marinating", "Puzzling", "Chewing on it", "Connecting dots",
)

/** JS `[...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7) >>> 0`. */
private fun hash(text: String): Long {
    var h = 7
    var i = 0
    while (i < text.length) {
        val cp = text.codePointAt(i)
        // charCodeAt(0) of a code point string is its first UTF-16 unit.
        h = h * 31 + text[i].code
        i += Character.charCount(cp)
    }
    return h.toLong() and 0xFFFFFFFFL
}

/** The turn's word for this six-second window: the same on every remount. */
fun thinkingWord(seed: String, now: Long = System.currentTimeMillis()): String =
    thinkingWords[(hash("$seed:${Math.floorDiv(now, 6000L)}") % thinkingWords.size).toInt()]
