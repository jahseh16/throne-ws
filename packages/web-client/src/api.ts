import type { WsClientMessage, WsServerMessage } from "@throne/shared";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`${status} ${code}`);
  }
}

async function call<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(res.status, body.error ?? "error");
  }
  return (await res.json()) as T;
}

/** Neural voice for a chronicle line. null when the bridge says to use the browser voice (204) or anything fails. */
async function ttsBlob(token: string, lineId: number): Promise<Blob | null> {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15_000);
  try {
    const res = await fetch(`/api/tts/${lineId}`, { headers: { authorization: `Bearer ${token}` }, signal: ctl.signal });
    if (res.status !== 200) return null;
    return await res.blob();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export const api = {
  tts: ttsBlob,
  say: (token: string, vassalId: string, text: string) =>
    call<{ ok: true }>(token, "/api/say", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ vassalId, text }) }),
  captain: (token: string, vassalId: string, captain: boolean) =>
    call<{ ok: true }>(token, "/api/captain", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ vassalId, captain }) }),
  stt: (token: string, audio: Blob) => call<{ text: string }>(token, "/api/stt", { method: "POST", headers: { "content-type": audio.type || "audio/webm" }, body: audio }),
};

/** Human text for the API errors the UI can hit. */
export function explain(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case "join_the_game_first":
        return "Entra a Minecraft primero.";
      case "slow_down":
        return "Más despacio, majestad.";
      case "unknown_vassal_or_busy":
        return "Ese vasallo no responde ahora mismo.";
      case "cannot_change_captain":
        return "Solo puedes nombrar Capitán a un vasallo de una aldea ya conquistada.";
      case "stt_unavailable":
        return "La transcripción de voz no está disponible.";
      case "stt_failed":
        return "No pude entender el audio. Prueba otra vez.";
      case "unauthorized":
        return "Clave de acceso no válida.";
      default:
        return `Error del servidor (${err.code}).`;
    }
  }
  return "Sin conexión con el servidor.";
}

/** WebSocket with automatic reconnection (exponential backoff, capped). */
export class Socket {
  private ws: WebSocket | null = null;
  private attempt = 0;
  private timer: number | undefined;
  private closed = false;

  constructor(
    private readonly token: string,
    private readonly handlers: {
      message: (m: WsServerMessage) => void;
      status: (s: "connecting" | "online" | "offline" | "unauthorized") => void;
    },
  ) {}

  start(): void {
    this.closed = false;
    this.open();
  }

  stop(): void {
    this.closed = true;
    window.clearTimeout(this.timer);
    this.ws?.close();
  }

  private open(): void {
    this.handlers.status("connecting");
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      const auth: WsClientMessage = { type: "auth", token: this.token };
      ws.send(JSON.stringify(auth));
    };
    ws.onmessage = (ev) => {
      let m: WsServerMessage;
      try {
        m = JSON.parse(String(ev.data)) as WsServerMessage;
      } catch {
        return;
      }
      if (m.type === "hello") this.attempt = 0;
      this.handlers.message(m);
    };
    ws.onclose = (ev) => {
      if (this.closed) return;
      if (ev.code === 4401) return this.handlers.status("unauthorized");
      this.handlers.status("offline");
      const delay = Math.min(15_000, 500 * 2 ** this.attempt++);
      this.timer = window.setTimeout(() => this.open(), delay);
    };
    // Keep Cloudflare from idling the socket out.
    const ping = window.setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "ping" } satisfies WsClientMessage));
      else window.clearInterval(ping);
    }, 25_000);
  }
}
