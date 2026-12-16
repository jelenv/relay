package dev.relay.android.remote.client

import dev.relay.android.remote.Bridge
import dev.relay.android.remote.RouteKind
import dev.relay.android.remote.Routes
import dev.relay.android.remote.crypto.Channel
import dev.relay.android.remote.crypto.Base64Url
import dev.relay.android.remote.wire.MessageBatches
import dev.relay.android.remote.model.RemoteCredentials
import dev.relay.android.remote.model.RemoteEvent
import dev.relay.android.remote.model.ServerFrame
import dev.relay.android.remote.tunnel.TunnelFrame
import dev.relay.android.remote.tunnel.TunnelStreams
import dev.relay.android.remote.validHost
import dev.relay.android.remote.wire.sealFrame
import dev.relay.android.remote.wire.frameFits
import dev.relay.android.remote.wire.sealTunnel
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put


/**
 * The phone's connection to the desktop bridge, a port of shared/remote-client.
 * Everything mutable lives on [dispatcher], one task at a time; socket
 * callbacks and the public methods hop onto it.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class RemoteClient(
    start: RemoteStart,
    private val listener: RemoteClientListener = object : RemoteClientListener {},
    private val sockets: SocketFactory = OkHttpSockets(),
    private val options: RemoteClientOptions = RemoteClientOptions(),
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default.limitedParallelism(1),
    private val now: () -> Long = System::currentTimeMillis,
    private val warn: (String, Throwable?) -> Unit = { message, error -> System.err.println("$message $error") },
) {
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)

    @Volatile private var target: RemoteStart = start
    @Volatile private var host: String? = null
    @Volatile private var bridgeVersion: Int? = null

    private val _status = MutableStateFlow(RemoteStatus(LinkState.Offline))
    val status: StateFlow<RemoteStatus> = _status.asStateFlow()
    private val _events = MutableSharedFlow<RemoteEvent>(extraBufferCapacity = 1024)
    /** Events with patches already applied; [RemoteClientListener.onEvent] hears them first. */
    val events: SharedFlow<RemoteEvent> = _events.asSharedFlow()

    private var current: Dial? = null
    private var channel: Channel? = null
    private val calls = Calls(scope) { name }
    private var closed = true
    private var retry = 0
    private var retryTimer: Job? = null
    private var watchdog: Job? = null
    private var heard = 0L
    private var background = false
    private var networkUp = true
    /** When the app last came back from the background. */
    private var backAt = 0L
    private var attempt = 0
    private var betterTimer: Job? = null
    private val worse = HashMap<String, Long>()
    private val wireEvents = ConnectionEvents()

    private val owner = object : DialOwner {
        override val scope get() = this@RemoteClient.scope
        override val sockets get() = this@RemoteClient.sockets
        override val timeoutMs get() = options.timeoutMs
        override val name get() = this@RemoteClient.name
        override fun post(block: () -> Unit) = this@RemoteClient.post(block)
        override fun signInFrame() = signInFrameOf(target)
        override fun isCurrent(dial: Dial) = current === dial
        override fun heard(dial: Dial) = keepAlive(dial)
        override fun lost() = this@RemoteClient.lost()
        override fun tunnelFrame(frame: TunnelFrame) = this@RemoteClient.tunnelFrame(frame)
        override fun receive(frame: ServerFrame) = this@RemoteClient.receive(frame)
        override fun warn(message: String, error: Throwable?) = this@RemoteClient.warn(message, error)
    }
    private val racer = RouteRacer(owner, options.staggerMs)

    /** Raw TCP to the desktop's own loopback over this link, from Bridge.TUNNEL. */
    val tunnel = TunnelStreams(::post, ::sendTunnel, { channel != null && supports(Bridge.TUNNEL) }, { name }, warn = { warn(it, null) })

    /** The desktop's name, from the link or the saved credentials. */
    val name: String
        get() = when (val t = target) {
            is RemoteStart.Pair -> t.link.name
            is RemoteStart.Saved -> t.credentials.name
        }

    /** The connected desktop's bridge version; null while offline or for desktops that don't say. */
    val bridge: Int? get() = bridgeVersion

    /** Whether the connected desktop speaks a bridge feature, e.g. `supports(Bridge.DRAFTS)`. */
    fun supports(feature: Int) = (bridgeVersion ?: 0) >= feature

    val credentials: RemoteCredentials? get() = (target as? RemoteStart.Saved)?.credentials

    /** Which way the link runs now. */
    val route: RemoteRoute?
        get() {
            val h = host
            return if (_status.value.state == LinkState.Online && h != null) RemoteRoute(h, Routes.kind(h)) else null
        }

    val routes: List<RouteKind>
        get() = (target as? RemoteStart.Saved)?.credentials?.routes ?: Routes.default

    fun start() = post {
        if (!closed) return@post
        closed = false
        if (networkUp) connect() else setStatus(LinkState.Offline, NO_NETWORK, phoneOffline = true)
    }

    fun close() = post {
        closed = true
        retryTimer?.cancel()
        racer.cancelAll()
        drop("Disconnected.")
        setStatus(LinkState.Offline)
    }

    /** A new order: kept with the credentials, and the link moves if an earlier route answers. */
    fun setRoutes(routes: List<RouteKind>) = post {
        val t = target as? RemoteStart.Saved ?: return@post
        target = RemoteStart.Saved(t.credentials.copy(routes = routes))
        listener.onCredentials(t.credentials.copy(routes = routes))
        worse.clear()
        tryBetter()
    }

    /**
     * Reconnects now instead of waiting out the backoff, e.g. back in the
     * foreground. A link quiet for more than half the stale time is likely
     * dead (Android drops sockets in the background), so it reconnects.
     */
    fun wake() = post {
        val state = _status.value.state
        if (closed || state == LinkState.Denied || !networkUp) return@post
        // Back from the background, a desktop that ticked once a minute is asked for a tick instead.
        val probing = supports(Bridge.BACKGROUND) && heard < backAt
        val quiet = state == LinkState.Online && !probing && now() - heard > options.staleMs / 2
        if (state == LinkState.Offline || quiet) {
            if (quiet) drop("Connection lost.")
            retryTimer?.cancel()
            retry = 0
            connect()
        } else if (state == LinkState.Online) {
            worse.clear()
            tryBetter()
        }
    }

    /**
     * Whether the phone has a network at all. Without one the backoff stops,
     * so a phone in flight mode isn't dialling every minute; when one comes
     * back it tries at once.
     */
    fun setNetwork(up: Boolean) = post {
        if (networkUp == up) return@post
        networkUp = up
        if (closed || _status.value.state == LinkState.Denied) return@post
        when {
            up -> if (_status.value.state == LinkState.Offline) {
                retry = 0
                connect()
            }
            // A live link stays until it fails: a switch from Wi-Fi to cellular passes through no network.
            _status.value.state != LinkState.Online -> {
                retryTimer?.cancel()
                attempt++
                racer.cancelAll()
                setStatus(LinkState.Offline, NO_NETWORK, phoneOffline = true)
            }
        }
    }

    /**
     * The app went to the background or came back. A desktop from Bridge.BACKGROUND then batches
     * its events and ticks once a minute, so the radio sleeps between; back, it ticks at once.
     */
    fun setBackground(on: Boolean) = post {
        if (background == on) return@post
        background = on
        sendBackground()
        // A dial still connecting gets its watchdog once it's online.
        val dial = current?.takeIf { _status.value.state == LinkState.Online } ?: return@post
        if (on) {
            betterTimer?.cancel()
            betterTimer = null
            watch(dial, options.backgroundStaleMs - (now() - heard))
        } else {
            backAt = now()
            watchRoutes()
            watch(dial, if (supports(Bridge.BACKGROUND)) options.backProbeMs else options.staleMs - (now() - heard))
        }
    }

    /** One bridge call. Throws [NotConnected], [Unanswered] or [Rejected]. Nulls go as JSON null. */
    suspend fun call(method: String, args: List<JsonElement?> = emptyList(), timeoutMs: Long? = null): JsonElement {
        val wait = timeoutMs ?: if (method in Bridge.slowRemoteMethods) options.slowTimeoutMs else options.timeoutMs
        return withContext(dispatcher) { request(method, JsonArray(args.map { it ?: JsonNull }), wait) }
    }

    /**
     * One of the desktop's own calls on the phone's allowlist. A null argument is
     * left out, [JsonNull] is a null the desktop gets; see [desktopArgs].
     */
    suspend fun desktop(method: String, args: List<JsonElement?> = emptyList()): JsonElement {
        val wait = if (method in Bridge.slowPhoneMethods) options.slowTimeoutMs else options.timeoutMs
        val sent = desktopArgs(method, args, bridgeVersion)
        return withContext(dispatcher) { request("desktop", JsonArray(listOf(JsonPrimitive(method), sent)), wait) }
    }

    private var nextBatch = 1L
    private var uploads = 0

    private suspend fun request(method: String, args: JsonArray, timeoutMs: Long): JsonElement {
        if (_status.value.state != LinkState.Online || channel == null) throw NotConnected("Not connected to $name.")
        val frame = buildJsonObject {
            put("t", "call")
            // Reserve enough bytes for any call number when checking the budget.
            put("id", 9_007_199_254_740_991L)
            put("method", method)
            put("args", args)
        }
        val json = frame.toString()
        if (!frameFits(json, (bridgeVersion ?: 0) >= Bridge.COMPACT)) {
            if (!MessageBatches.allows(method, args)) throw Rejected("This request is too large to send.")
            if (!supports(Bridge.MESSAGE_BATCHES)) throw Rejected("Update Relay on your computer to send this many attachments.")
            val bytes = json.toByteArray(Charsets.UTF_8)
            if (bytes.size > MessageBatches.MAX_BYTES) throw Rejected("This message is too large to send. Remove some attachments and try again.")
            val uploading = channel
            val batch = nextBatch++
            var result: JsonElement = JsonNull
            var offset = 0
            var n = 0
            uploads++
            try {
                while (offset < bytes.size) {
                    currentCoroutineContext().ensureActive()
                    if (channel !== uploading || _status.value.state != LinkState.Online)
                        throw Unanswered("The connection changed while uploading. Send the message again.")
                    val end = minOf(offset + MessageBatches.CHUNK_BYTES, bytes.size)
                    result = exchange(buildJsonObject {
                        put("t", "batch")
                        put("batch", batch)
                        put("n", n++)
                        put("data", Base64Url.encode(bytes.copyOfRange(offset, end)))
                        put("last", end == bytes.size)
                    }, timeoutMs).await()
                    offset = end
                }
                return result
            } catch (error: Exception) {
                if (channel === uploading) sendFrame(buildJsonObject {
                    put("t", "batchCancel")
                    put("batch", batch)
                })
                throw error
            } finally {
                uploads--
            }
        }
        return exchange(frame, timeoutMs).await()
    }

    private fun exchange(frame: JsonObject, timeoutMs: Long): CompletableDeferred<JsonElement> =
        calls.open(timeoutMs) { id -> sendFrame(JsonObject(frame + ("id" to JsonPrimitive(id)))) }

    private fun post(block: () -> Unit) {
        scope.launch { block() }
    }

    private fun setStatus(state: LinkState, detail: String? = null, phoneOffline: Boolean = false) {
        val status = RemoteStatus(state, detail, phoneOffline)
        _status.value = status
        listener.onStatus(status)
    }

    private val endpoint: Endpoint
        get() = when (val t = target) {
            is RemoteStart.Pair -> Endpoint(t.link.hosts, t.link.port, t.link.key)
            is RemoteStart.Saved -> Endpoint(t.credentials.hosts, t.credentials.port, t.credentials.key)
        }

    private fun connect() {
        val mine = ++attempt
        racer.cancelAll()
        setStatus(LinkState.Connecting)
        val order = Routes.order(endpoint.hosts, routes)
        var reason = "Can't reach $name."
        racer.race(endpoint, target is RemoteStart.Pair, order, object : Race {
            override fun stale() = closed || mine != attempt
            override fun claim(link: Link): Boolean {
                attach(link)
                return true
            }
            override fun failed(error: Exception) {
                if (error is Denied) {
                    closed = true
                    setStatus(LinkState.Denied, error.message)
                    return
                }
                reason = error.message?.ifEmpty { null } ?: reason
            }
            override fun done() {
                if (networkUp) setStatus(LinkState.Offline, reason)
                else setStatus(LinkState.Offline, NO_NETWORK, phoneOffline = true)
                scheduleRetry()
            }
        })
    }

    private fun scheduleRetry() {
        retryTimer?.cancel()
        // setNetwork tries again when a network comes.
        if (!networkUp) return
        val wait = minOf(if (background) options.backgroundRetryMs else 15_000L, 1000L shl minOf(retry++, 14))
        retryTimer = scope.launch {
            delay(wait)
            connect()
        }
    }

    /** Takes a signed-in link as the connection, the desktop's word on its addresses with it. */
    private fun attach(link: Link) {
        current = link.dial
        channel = link.channel
        host = link.host
        bridgeVersion = link.frame.bridge
        wireEvents.reset()
        // Streams belong to the socket they opened on.
        tunnel.reset("Relay moved to another route.")
        listener.onPower(link.frame.power)
        val fresh = link.frame.hosts?.filter(::validHost)
        val t = target
        if (link.frame.t == "paired" && t is RemoteStart.Pair) {
            val credentials = RemoteCredentials(
                hosts = if (!fresh.isNullOrEmpty()) Routes.learn(fresh, link.host) else t.link.hosts,
                port = t.link.port,
                key = t.link.key,
                name = link.frame.name ?: t.link.name,
                deviceId = link.frame.deviceId.orEmpty(),
                token = link.frame.token.orEmpty(),
            )
            target = RemoteStart.Saved(credentials)
            listener.onPaired(credentials)
        } else if (t is RemoteStart.Saved) {
            val was = t.credentials
            val hosts = if (!fresh.isNullOrEmpty()) Routes.learn(fresh, link.host) else was.hosts
            val name = link.frame.name ?: was.name
            val changed = hosts != was.hosts || name != was.name
            val next = was.copy(name = name, hosts = hosts)
            target = RemoteStart.Saved(next)
            if (changed) listener.onCredentials(next)
        }
        retry = 0
        if (background) sendBackground()
        keepAlive(link.dial)
        watchRoutes()
        setStatus(LinkState.Online)
    }

    /** While the link runs over a later route than it could, looks for an earlier one now and then. */
    private fun watchRoutes() {
        betterTimer?.cancel()
        betterTimer = null
        if (background || better().isEmpty()) return
        betterTimer = scope.launch {
            while (true) {
                delay(options.betterRouteMs)
                tryBetter()
            }
        }
    }

    /** Hosts ahead of the current one in the order, but not those that just lost to it. */
    private fun better(): List<String> {
        val order = Routes.order(endpoint.hosts, routes)
        val at = host?.let(order::indexOf) ?: -1
        val cooled = now() - options.worseCooldownMs
        return (if (at < 0) emptyList() else order.subList(0, at)).filter { h -> worse[h]?.let { it < cooled } ?: true }
    }

    /**
     * Signs in over an earlier route beside the running link and swaps to it
     * once it's in, so nothing shows as offline. Only between calls: an
     * answer on its way comes back on the socket it went out on.
     */
    private fun tryBetter() {
        if (_status.value.state != LinkState.Online || racer.dialing) return
        val hosts = better()
        if (hosts.isEmpty()) return watchRoutes()
        val was = current
        var busy = false
        racer.race(endpoint, target is RemoteStart.Pair, hosts, object : Race {
            override fun stale() = closed || current !== was
            override fun claim(link: Link): Boolean {
                // A move would cut open pages' connections, Vite's live reload among them.
                if (calls.waiting || uploads > 0 || tunnel.active > 0) {
                    busy = true
                    return false
                }
                current?.quit()
                watchdog?.cancel()
                attach(link)
                return true
            }
            override fun done() {
                if (!busy) for (h in hosts) worse[h] = now()
                watchRoutes()
            }
        })
    }

    private fun receive(frame: ServerFrame) {
        when (frame.t) {
            "tick" -> {
                listener.onPower(frame.power)
                val t = target
                val h = host
                if (frame.hosts == null || t !is RemoteStart.Saved || h == null) return
                // A network can change without dropping the listener or Tailscale; keep the next connect's routes current.
                val hosts = Routes.learn(frame.hosts.filter(::validHost), h)
                if (hosts == t.credentials.hosts) return
                val next = t.credentials.copy(hosts = hosts)
                target = RemoteStart.Saved(next)
                listener.onCredentials(next)
                worse.clear()
                watchRoutes()
                tryBetter()
            }
            "result" -> calls.answer(frame)
            "event" -> {
                frame.s?.let { s ->
                    sendFrame(buildJsonObject {
                        put("t", "got")
                        put("s", s)
                    })
                }
                val event = frame.event as? JsonObject ?: return
                val rebuilt = wireEvents.rebuild(event) ?: return
                listener.onEvent(rebuilt)
                _events.tryEmit(rebuilt)
            }
            "denied" -> {
                closed = true
                drop(frame.reason ?: "Relay said no.")
                setStatus(LinkState.Denied, frame.reason)
            }
        }
    }

    private fun lost() {
        drop("Connection lost.")
        if (closed || _status.value.state == LinkState.Denied) return
        if (networkUp) setStatus(LinkState.Offline, "Connection lost.")
        else setStatus(LinkState.Offline, NO_NETWORK, phoneOffline = true)
        scheduleRetry()
    }

    private fun keepAlive(dial: Dial) {
        heard = now()
        watch(dial, if (background) options.backgroundStaleMs else options.staleMs)
    }

    /** The link counts as dead after `ms` more of silence. */
    private fun watch(dial: Dial, ms: Long) {
        watchdog?.cancel()
        watchdog = scope.launch {
            delay(ms)
            if (current === dial) lost()
        }
    }

    private fun sendBackground() {
        if (supports(Bridge.BACKGROUND)) sendFrame(buildJsonObject {
            put("t", "background")
            put("on", background)
        })
    }

    private fun sendFrame(frame: JsonObject) {
        val open = channel ?: return
        val compact = (bridgeVersion ?: 0) >= Bridge.COMPACT
        current?.socket?.send(sealFrame(open, frame.toString(), compact))
    }

    private fun sendTunnel(frame: TunnelFrame) {
        val open = channel ?: return
        current?.socket?.send(sealTunnel(open, frame))
    }

    /** A tunnel frame's trouble is the tunnel's, not the link's. */
    private fun tunnelFrame(frame: TunnelFrame) {
        try {
            tunnel.receive(frame)
        } catch (e: Exception) {
            warn("Couldn't take in a tunnel frame:", e)
        }
    }

    private fun drop(reason: String) {
        watchdog?.cancel()
        betterTimer?.cancel()
        betterTimer = null
        val dial = current
        current = null
        channel = null
        host = null
        bridgeVersion = null
        wireEvents.reset()
        tunnel.reset(reason)
        dial?.quit()
        calls.failAll(reason)
    }
}

private const val NO_NETWORK = "This phone has no network."

/**
 * A desktop call's arguments as they go, as shared/remote-client sends them. Left-out
 * (null) ones at the end go: JSON would turn them into nulls, which an optional
 * parameter refuses. An explicit [JsonNull] stays, for a parameter that takes null,
 * such as `selectAgentWorktree`'s "the project folder". A send's `to` goes for
 * desktops that don't know it.
 */
internal fun desktopArgs(method: String, args: List<JsonElement?>, bridge: Int?): JsonArray {
    val sent = args.dropLastWhile { it == null }.toMutableList()
    if (method == "sendProjectChat" && (bridge ?: 0) < Bridge.RECIPIENT) {
        val send = sent.getOrNull(1) as? JsonObject
        if (send != null) sent[1] = JsonObject(send - "to")
    }
    return JsonArray(sent.map { it ?: JsonNull })
}
