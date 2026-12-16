import { networkInterfaces } from "node:os";
import { z } from "zod";
import type { Store } from "../app/store";
import type { RemoteSettings } from "../app/store-types";
import type { ProjectChatsEvent } from "../../shared/events";
import { toBase64Url } from "../../shared/remote-crypto";
import type { DraftChange } from "../../shared/drafts";
import type { NewsItem } from "../../shared/thread-news";
import {
  computerMethods,
  defaultRemotePort,
  draftsBridge,
  newsBridge,
  pairingUrl,
  type PhoneAppearance,
  type PhonePairing,
  type PhoneRemoteState,
  type RemoteMethod,
  updateMethods,
} from "../../shared/remote";
import { maxHosts } from "../../shared/remote-routes";
import { RemoteBridge } from "./bridge";
import type { RemoteHost } from "./remote-host";
import { RemoteDevices } from "./devices";
import { PhoneDictations } from "./phone-dictation";
import { PhoneReadings } from "./phone-read-aloud";
import { PhonePush } from "./phone-push";
import { lanAddresses } from "./lan";
import { RemoteServer } from "./server";
import { tailnetProbe, type TailnetProbe } from "./tailscale";
import { BatteryWatch } from "../platform/battery";
import { computerName } from "../platform/computer-name";
import { listSites, Tunnel, TunnelPorts } from "../tunnel";
import { errorMessage } from "../../shared/error-message";
import {
  appReportSchema,
  dictationSchema,
  portSchema,
  pushSchema,
  readAloudSchema,
} from "./phone-call-args";

const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const paletteSchema = z
  .object({
    kind: z.enum(["light", "dark"]),
    sidebar: color,
    surface: color,
    toolbar: color,
    inbox: color,
    text: color,
    muted: color,
    border: color,
    hover: color,
    selected: color,
    accent: color,
    accentSoft: color,
    onAccent: color,
    send: color.optional(),
    onSend: color.optional(),
    diffAddition: color,
    diffDeletion: color,
  })
  .strict();
export const phoneAppearanceSchema = z
  .object({
    mode: z.enum(["system", "light", "dark"]),
    light: paletteSchema,
    dark: paletteSchema,
  })
  .strict();

/**
 * Phone access: off until the user turns it on, and only reachable while on.
 * It listens on this computer's tailnet address alone, so a phone has to be
 * on the same tailnet, unless the local network is allowed too: then it
 * listens everywhere and lets in the tailnet and private addresses. Either
 * way a device needs the pinned key and its token to get anything.
 */
const loopback = "127.0.0.1";
const everyAddress = "0.0.0.0";

export class PhoneRemote {
  readonly devices: RemoteDevices;
  private bridge: RemoteBridge;
  private server: RemoteServer;
  private dictations?: PhoneDictations;
  private readings?: PhoneReadings;
  private error?: string;
  private watch?: NodeJS.Timeout;
  private syncing = Promise.resolve();
  /** Where devices reach this computer now: local addresses, then Tailscale's. */
  private hosts: string[] = [];
  /** Listening only for `relay pipe`, on a free loopback port. */
  private pipesOnly = false;
  private tunnelPorts: TunnelPorts;
  /** Read once up front, so the first phone to sign in hears it. */
  private battery = new BatteryWatch();

  private push = new PhonePush({
    on: () => !!this.devices.settings.enabled,
    phones: () =>
      this.devices
        .list()
        .flatMap((d) =>
          d.push && d.kind !== "computer" ? [{ id: d.id, push: d.push }] : [],
        ),
    onScreen: () => this.server.onScreen(),
    present: () => this.host.present?.() ?? false,
    chat: (projectId, chatId) =>
      this.host.chats(projectId).find((c) => c.id === chatId),
    forget: (phoneId, token) =>
      void this.devices
        .forgetPush(phoneId, token)
        .catch((e) => console.warn("Phone push: couldn't forget a token:", e)),
  });

  constructor(
    store: Store,
    seal: (value: string) => Promise<string | null>,
    unseal: (value: string) => Promise<string>,
    private host: Omit<RemoteHost, "name">,
    port = defaultRemotePort,
    private tailnet: TailnetProbe = tailnetProbe(),
    private lan: () => string[] = () => lanAddresses(networkInterfaces()),
  ) {
    this.devices = new RemoteDevices(store, seal, unseal);
    this.battery.current();
    this.tunnelPorts = new TunnelPorts(() =>
      listSites(host, [this.server.port]),
    );
    const name = computerName;
    this.bridge = new RemoteBridge(
      { ...host, name, appearance: () => this.devices.settings.appearance },
      // Phones before drafts take any other event for a thread's message.
      (event) =>
        this.server.broadcast(
          event,
          (id, bridge) =>
            !this.isComputer(id) &&
            (event.kind !== "presence" || bridge >= draftsBridge),
        ),
    );
    if (host.dictation) this.dictations = new PhoneDictations(host.dictation);
    if (host.readAloud) this.readings = new PhoneReadings(host.readAloud);
    this.server = new RemoteServer({
      devices: this.devices,
      port,
      name,
      hosts: () => this.hosts,
      power: () => this.battery.current(),
      handle: (method, args, deviceId) => this.handle(method, args, deviceId),
      tunnel: (deviceId, send) =>
        this.isComputer(deviceId)
          ? undefined
          : new Tunnel(send, {
              refused: () => [this.server.port],
              allowed: (port) => this.tunnelPorts.allowed(deviceId, port),
            }),
      // Thread states are watched for phones; computers ask for theirs.
      onPresence: () =>
        this.bridge.setWatching(
          [...this.server.online()].some((id) => !this.isComputer(id)),
        ),
      screenLost: (deviceId) => this.push.screenLost(deviceId),
    });
    host.handoffs?.connect?.({
      send: (deviceId, event) =>
        this.server.broadcast(event, (id) => id === deviceId),
    });
  }

  /** A call from a paired phone, or a computer's handoff call. */
  private async handle(
    method: RemoteMethod,
    args: unknown[],
    deviceId: string,
  ) {
    const device = this.devices.list().find((d) => d.id === deviceId);
    const computer = device?.kind === "computer";
    if ((computerMethods as readonly string[]).includes(method)) {
      const either = (updateMethods as readonly string[]).includes(method);
      if (!(computer || either) || !device || !this.host.handoffs)
        throw new Error("Only a paired computer can do that.");
      return this.host.handoffs.handle(
        method as (typeof computerMethods)[number],
        args,
        device,
      );
    }
    // A computer handing a thread over brings the files its messages name.
    if (computer && method !== "uploadFile")
      throw new Error("Computers can't do that.");
    if (method === "reportApp")
      return this.devices.setApp(deviceId, appReportSchema.parse(args[0]));
    if (method === "setPush")
      return this.devices.setPush(deviceId, pushSchema.parse(args[0]));
    if (method === "dictate") {
      if (!this.dictations)
        throw new Error("Dictation isn't available on this computer.");
      return this.dictations.handle(deviceId, dictationSchema.parse(args[0]));
    }
    if (method === "readAloud") {
      if (!this.readings)
        throw new Error("Read aloud isn't available on this computer.");
      return this.readings.handle(deviceId, readAloudSchema.parse(args[0]));
    }
    if (method === "sites") return this.tunnelPorts.sites();
    if (method === "tunnelAllow")
      return this.tunnelPorts.type(deviceId, portSchema.parse(args[0]));
    return this.bridge.handle(method, args, deviceId);
  }

  private isComputer(deviceId: string) {
    return (
      this.devices.list().find((d) => d.id === deviceId)?.kind === "computer"
    );
  }

  /** Resumes listening if phone access was on when Relay last quit, or pipes were. */
  async start(defaultEnabled = false) {
    if (defaultEnabled && this.devices.settings.enabled === undefined)
      await this.devices.setEnabled(true);
    if (this.devices.settings.enabled) await this.follow();
    else await this.sync();
  }

  /** Keeps the window's theme for phones, and hands a change to those online. */
  async setAppearance(appearance: PhoneAppearance) {
    if (
      JSON.stringify(appearance) ===
      JSON.stringify(this.devices.settings.appearance)
    )
      return;
    await this.devices.setAppearance(appearance);
    if (this.server.listening)
      this.server.broadcast(
        { kind: "appearance", appearance },
        (id) => !this.isComputer(id),
      );
  }

  /** Tells the phones that know drafts; older ones would take the event for a message. */
  draftChanged(change: DraftChange) {
    if (!this.server.listening) return;
    this.server.broadcast(
      { kind: "draft", change },
      (id, bridge) => !this.isComputer(id) && bridge >= draftsBridge,
    );
  }

  chatEvent(
    event: Parameters<RemoteBridge["chatEvent"]>[0] & { setup?: true },
  ) {
    // Phones don't show a thread's setup on another computer yet.
    if (!this.server.listening || event.setup) return;
    this.bridge.chatEvent(event);
    this.host.handoffs?.chatEvent?.(event);
  }

  /** News the computer decided; older phones read theirs off the thread lists. */
  news(item: NewsItem) {
    // Phones away hear through their push, whether or not this computer is reachable.
    this.push.news(item);
    if (!this.server.listening) return;
    this.server.broadcast(
      { kind: "news", item },
      (id, bridge) => !this.isComputer(id) && bridge >= newsBridge,
    );
    // A computer hears only of the threads it handed over live, and remaps them.
    this.host.handoffs?.news?.(item);
  }

  /** Someone may have come to the computer or left it. */
  presenceChanged() {
    this.push.presenceChanged();
    if (this.server.listening) this.bridge.presenceChanged();
  }

  chatsEvent(event: ProjectChatsEvent) {
    if (!this.server.listening) return;
    this.bridge.chatsChanged(event.projectId);
    this.host.handoffs?.chatsChanged?.(event.projectId);
  }

  async state(): Promise<PhoneRemoteState> {
    const tailnet = await this.tailnet(true);
    const online = this.server.online();
    return {
      enabled: !!this.devices.settings.enabled,
      lan: !!this.devices.settings.lan,
      listening: this.server.listening && this.hosts.length > 0,
      ...(this.error ? { error: this.error } : {}),
      port: this.server.port,
      ...(this.server.host ? { bound: this.server.host } : {}),
      tailnet,
      hosts: this.server.listening ? this.hosts : [],
      devices: this.devices.list().map((d) => ({
        id: d.id,
        name: d.name,
        ...(d.kind ? { kind: d.kind } : {}),
        created: d.created,
        lastSeen: d.lastSeen,
        online: online.has(d.id),
        ...(d.app ? { app: d.app } : {}),
      })),
    };
  }

  /**
   * Enables access using the saved network choice, including an explicit LAN
   * off. With `keepPipes`, computers already paired keep coming in through
   * `relay pipe` once it's off, as those that paired before pipes were their
   * own setting may.
   */
  async setEnabled(enabled: boolean, { keepPipes = false } = {}) {
    const computerPaired = this.devices
      .list()
      .some((d) => d.kind === "computer");
    if (!enabled && keepPipes && computerPaired)
      await this.devices.setPipes(true);
    await this.devices.setEnabled(enabled);
    if (enabled) await this.follow();
    else {
      clearInterval(this.watch);
      this.watch = undefined;
      await this.sync();
    }
    return this.state();
  }

  async setLan(lan: boolean) {
    await this.devices.setLan(lan);
    if (this.devices.settings.enabled) await this.follow();
    return this.state();
  }

  /** Lets computers paired through `relay pipe` in, whether phone access is on or off. */
  async setPipes(pipes: boolean) {
    await this.devices.setPipes(pipes);
    await this.sync();
    return this.state();
  }

  /** A paired phone or computer may call in, so this one shouldn't sleep on its own. */
  expectsCalls() {
    return this.server.listening && this.devices.list().length > 0;
  }

  /** `pipe`: for a computer that reaches this one over SSH or wsl.exe, which needs no network. */
  async pairing({ pipe = false } = {}): Promise<PhonePairing> {
    // Listening failed, a taken port say, or nothing turned it on.
    if (!this.server.listening)
      throw new Error(this.error ?? "Turn on phone access first.");
    if (!this.hosts.length && !pipe)
      throw new Error("This computer isn't on a network a phone can reach.");
    // Listening on its loopback alone, it pairs over the pipe.
    const hosts = this.hosts.length ? this.hosts : [this.server.host!];
    const key = await this.devices.key();
    const { code, expiresAt } = this.devices.newPairing();
    return {
      url: pairingUrl({
        hosts,
        port: this.server.port,
        key: toBase64Url(key.public),
        code,
        name: computerName(),
      }),
      expiresAt,
    };
  }

  async revoke(deviceId: string) {
    const computer = this.isComputer(deviceId);
    await this.devices.revoke(deviceId);
    this.host.handoffs?.closeShells?.(deviceId);
    this.server.disconnect(
      deviceId,
      computer ? `${computerName()} removed this computer.` : undefined,
    );
    return this.state();
  }

  async close() {
    clearInterval(this.watch);
    this.watch = undefined;
    this.bridge.dispose();
    this.dictations?.dispose();
    this.readings?.dispose();
    this.host.handoffs?.closeShells?.();
    await this.server.close();
  }

  /** Listens now, and keeps up as Tailscale or the local network goes off, comes back or moves. */
  private async follow() {
    if (!this.watch) {
      // A failed look is logged in sync and tried again on the next tick.
      this.watch = setInterval(() => void this.sync().catch(() => {}), 10_000);
      this.watch.unref();
    }
    await this.sync();
  }

  /** Listens where `listenerFor` says, moving when that changes. */
  private sync() {
    const run = this.syncing.then(async () => {
      const settings = this.devices.settings;
      const tailnet = settings.enabled ? await this.tailnet() : undefined;
      const tail = tailnet?.status === "connected" ? tailnet.addresses : [];
      const listener = listenerFor(settings, tail);
      this.hosts = this.reachableHosts(listener, tail);
      const pipesOnly = !!listener?.pipesOnly;
      const sameListener =
        listener?.host === this.server.host && pipesOnly === this.pipesOnly;
      if (sameListener) return;
      await this.server.close();
      this.error = undefined;
      this.pipesOnly = pipesOnly;
      if (!listener) return;
      try {
        await this.server.listen(listener.host, {
          lan: listener.host === everyAddress,
          // `relay pipe` asks for the port, so it needn't be the usual one.
          anyPort: pipesOnly,
        });
      } catch (e) {
        this.error = errorMessage(e);
      }
    });
    // One failed look at the network mustn't stop every later one.
    this.syncing = run.catch((e) =>
      console.warn("Phone remote: following the network failed:", e),
    );
    return run;
  }

  /** Where devices reach it by an address: none when only pipes do. */
  private reachableHosts(listener: Listener | undefined, tail: string[]) {
    if (!listener || listener.pipesOnly) return [];
    if (listener.host === everyAddress)
      return [...this.lan(), ...tail].slice(0, maxHosts);
    return [listener.host];
  }
}

interface Listener {
  host: string;
  /** Only `relay pipe`, over SSH or wsl.exe, reaches it, on its loopback. */
  pipesOnly: boolean;
}

/**
 * Where it listens: with phone access on, on every address when the local
 * network is allowed, else on Tailscale's; on its loopback alone when no
 * device can reach it by an address, or when only computers paired through
 * `relay pipe` need it.
 */
function listenerFor(
  { enabled, lan, pipes }: RemoteSettings,
  tail: string[],
): Listener | undefined {
  if (enabled && lan) return { host: everyAddress, pipesOnly: false };
  if (enabled && tail[0]) return { host: tail[0], pipesOnly: false };
  if (enabled || pipes) return { host: loopback, pipesOnly: true };
  return undefined;
}
