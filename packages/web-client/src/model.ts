import type { ChatLine, VassalRole, WebPlayer, WebState, WebVassal, WsServerMessage } from "@throne/shared";

export type Connection = "connecting" | "online" | "offline" | "unauthorized";

export interface Filters {
  query: string;
  role: VassalRole | "all";
}

export interface AppState {
  connection: Connection;
  me: { name: string; slot: 1 | 2 | null } | null;
  world: WebState | null;
  players: WebPlayer[];
  lines: ChatLine[];
  selectedId: string | null;
  /** vassalId -> time (ms) of its last line, to float talkative vassals up and pulse them. */
  lastSpoke: Record<string, number>;
  filters: Filters;
  onlySelectedChat: boolean;
  /** Bumps when the game asks us to select a vassal, so the roster scrolls to it even if it was already selected. */
  focusSeq: number;
}

export const MAX_LINES = 400;

export function initialState(): AppState {
  return {
    connection: "connecting",
    me: null,
    world: null,
    players: [],
    lines: [],
    selectedId: null,
    lastSpoke: {},
    filters: { query: "", role: "all" },
    focusSeq: 0,
    onlySelectedChat: false,
  };
}

/** Merge lines by id (history + live can overlap), keep chronological order and a bounded size. */
export function mergeLines(existing: ChatLine[], incoming: ChatLine[]): ChatLine[] {
  const byId = new Map<number, ChatLine>();
  for (const l of existing) byId.set(l.id, l);
  for (const l of incoming) byId.set(l.id, l);
  const all = [...byId.values()].sort((a, b) => a.id - b.id);
  return all.length > MAX_LINES ? all.slice(all.length - MAX_LINES) : all;
}

function noteSpoke(spoke: Record<string, number>, lines: ChatLine[]): Record<string, number> {
  const next = { ...spoke };
  for (const l of lines) if (l.kind === "vassal" && l.vassalId) next[l.vassalId] = Math.max(next[l.vassalId] ?? 0, l.atMs);
  return next;
}

/** Pure reducer for everything the server pushes. */
export function reduce(state: AppState, msg: WsServerMessage): AppState {
  switch (msg.type) {
    case "hello":
      return { ...state, me: msg.me, connection: "online" };
    case "state": {
      const selectedId =
        state.selectedId && msg.state.vassals.some((v) => v.id === state.selectedId) ? state.selectedId : null;
      return { ...state, world: msg.state, selectedId };
    }
    case "history":
      return { ...state, lines: mergeLines(state.lines, msg.lines), lastSpoke: noteSpoke(state.lastSpoke, msg.lines) };
    case "line":
      return { ...state, lines: mergeLines(state.lines, [msg.line]), lastSpoke: noteSpoke(state.lastSpoke, [msg.line]) };
    case "presence": {
      const slot = state.me ? (msg.players.find((p) => p.name.toLowerCase() === state.me!.name.toLowerCase())?.slot ?? null) : null;
      return { ...state, players: msg.players, me: state.me ? { ...state.me, slot } : state.me };
    }
    case "focus": {
      // Right-click in Minecraft: select that vassal and clear filters that could hide it.
      if (!state.world?.vassals.some((v) => v.id === msg.vassalId)) return state;
      return { ...state, selectedId: msg.vassalId, filters: { query: "", role: "all" }, focusSeq: state.focusSeq + 1 };
    }
    case "error":
      return msg.error === "unauthorized" ? { ...state, connection: "unauthorized" } : state;
    default:
      return state;
  }
}

export function visibleVassals(state: AppState): WebVassal[] {
  if (!state.world) return [];
  const q = state.filters.query.trim().toLowerCase();
  const role = state.filters.role;
  const list = state.world.vassals.filter(
    (v) => (role === "all" || v.role === role) && (q === "" || v.name.toLowerCase().includes(q) || v.id.toLowerCase().includes(q)),
  );
  // Talkative first, then by name: whoever just spoke is easy to find.
  return list.sort((a, b) => (state.lastSpoke[b.id] ?? 0) - (state.lastSpoke[a.id] ?? 0) || a.name.localeCompare(b.name, "es"));
}

export function selectedVassal(state: AppState): WebVassal | null {
  return state.world?.vassals.find((v) => v.id === state.selectedId) ?? null;
}

export function visibleLines(state: AppState): ChatLine[] {
  return state.onlySelectedChat && state.selectedId ? state.lines.filter((l) => l.vassalId === state.selectedId) : state.lines;
}

export function canSpeak(state: AppState): boolean {
  return state.connection === "online" && state.me?.slot != null && state.selectedId !== null;
}

/** Why the composer is disabled (shown under it), or null if the king can talk. */
export function composerHint(state: AppState): string | null {
  if (state.connection !== "online") return "Reconectando con el trono…";
  if (state.me?.slot == null) return "Entra a Minecraft para hablar con tus vasallos.";
  if (!state.selectedId) return "Elige un vasallo de la lista.";
  return null;
}

export function countByRole(vassals: WebVassal[]): Record<VassalRole | "all", number> {
  const out = { all: vassals.length, civilian: 0, builder: 0, soldier: 0, guard: 0 };
  for (const v of vassals) out[v.role] += 1;
  return out;
}
