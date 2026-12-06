import type { Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import { PROTOCOL_VERSION, WsClientMessage, type WsServerMessage } from "@throne/shared";
import type { Hub } from "../ai/hub.js";
import { authenticate } from "./auth.js";
import { buildPresence, buildState, slotOfUser } from "./state.js";
import type { WebDeps } from "./routes.js";

const AUTH_TIMEOUT_MS = 5_000;
const TICK_MS = 1_000;
const HEARTBEAT_MS = 25_000; // Cloudflare drops idle sockets after ~100 s
const MAX_CLIENTS = 20;
const HISTORY_ON_CONNECT = 60;

interface Client {
  ws: WebSocket;
  user: { name: string } | null;
  alive: boolean;
}

/** `/ws`: authenticated live feed (state changes, vassal lines, player presence). */
export function attachWebSocket(server: Server, deps: WebDeps, hub: Hub): { close: () => void; clients: () => number } {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096 });
  const clients = new Set<Client>();
  const send = (c: Client, m: WsServerMessage): void => {
    if (c.ws.readyState === c.ws.OPEN) c.ws.send(JSON.stringify(m));
  };
  const broadcast = (m: WsServerMessage): void => {
    for (const c of clients) if (c.user) send(c, m);
  };

  server.on("upgrade", (req, socket, head) => {
    const path = (req.url ?? "").split("?")[0];
    if (path !== "/ws") {
      socket.destroy();
      return;
    }
    if (clients.size >= MAX_CLIENTS) {
      socket.write("HTTP/1.1 503 Service Unavailable\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws));
  });

  wss.on("connection", (ws) => {
    const c: Client = { ws, user: null, alive: true };
    clients.add(c);
    const authTimer = setTimeout(() => {
      if (!c.user) ws.close(4401, "auth timeout");
    }, AUTH_TIMEOUT_MS);

    ws.on("pong", () => {
      c.alive = true;
    });
    ws.on("close", () => {
      clearTimeout(authTimer);
      clients.delete(c);
    });
    ws.on("error", () => ws.terminate());
    ws.on("message", (raw) => {
      let msg: WsClientMessage;
      try {
        msg = WsClientMessage.parse(JSON.parse(raw.toString()));
      } catch {
        send(c, { type: "error", error: "bad_message" });
        return;
      }
      if (msg.type === "ping") return send(c, { type: "pong" });
      if (msg.type === "auth" && !c.user) {
        const user = authenticate(deps.tokens, msg.token);
        if (!user) {
          send(c, { type: "error", error: "unauthorized" });
          ws.close(4401, "unauthorized");
          return;
        }
        c.user = user;
        clearTimeout(authTimer);
        send(c, {
          type: "hello",
          protocol: PROTOCOL_VERSION,
          me: { name: user.name, slot: slotOfUser(deps.live, user.name) },
          serverTtsEnabled: deps.tts?.available ?? false,
          serverTimeMs: deps.now(),
        });
        send(c, { type: "state", state: buildState(deps.store, deps.live, deps.ai, deps.now()) });
        send(c, { type: "history", lines: deps.store.recentChat(HISTORY_ON_CONNECT) });
        send(c, { type: "presence", players: buildPresence(deps.live) });
      }
    });
  });

  const unsubscribe = hub.subscribe((m) => {
    if (m.type === "focus") {
      // Only the king who right-clicked gets his screen moved.
      for (const c of clients) if (c.user && c.user.name.toLowerCase() === m.player.toLowerCase()) send(c, m);
      return;
    }
    broadcast(m);
  });

  // One shared loop: push state / presence only when they changed.
  let lastState = "";
  let lastPresence = "";
  const tick = setInterval(() => {
    if ([...clients].every((c) => !c.user)) return;
    const state = JSON.stringify(buildState(deps.store, deps.live, deps.ai, deps.now()));
    if (state !== lastState) {
      lastState = state;
      broadcast({ type: "state", state: JSON.parse(state) });
    }
    const presence = JSON.stringify(buildPresence(deps.live));
    if (presence !== lastPresence) {
      lastPresence = presence;
      broadcast({ type: "presence", players: JSON.parse(presence) });
    }
  }, TICK_MS);

  const heartbeat = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) {
        c.ws.terminate();
        continue;
      }
      c.alive = false;
      c.ws.ping();
    }
  }, HEARTBEAT_MS);

  tick.unref();
  heartbeat.unref();

  return {
    clients: () => clients.size,
    close: () => {
      clearInterval(tick);
      clearInterval(heartbeat);
      unsubscribe();
      for (const c of clients) c.ws.terminate();
      wss.close();
    },
  };
}
