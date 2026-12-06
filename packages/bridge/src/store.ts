import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  Vassal,
  VillageL0,
  type AddonEvent,
  type BridgeCommand,
  type ChatLine,
  type CommandResult,
  type VillageId,
} from "@throne/shared";

export interface SessionRow {
  serverId: string;
  /** Highest add-on seq ingested. -1 = none. */
  lastAddonSeq: number;
  /** Last seq the bridge used in a response. */
  bridgeSeq: number;
  updatedAtMs: number;
}

export interface OutboxRow {
  command: BridgeCommand;
  status: "pending" | "sent" | "acked" | "expired";
  sentInSeq: number | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS villages (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS vassals (
  id TEXT PRIMARY KEY,
  village_id TEXT NOT NULL,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_vassals_village ON vassals(village_id);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  tick INTEGER NOT NULL,
  payload TEXT NOT NULL,
  received_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  server_id TEXT PRIMARY KEY,
  last_addon_seq INTEGER NOT NULL,
  bridge_seq INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS outbox (
  id TEXT PRIMARY KEY,
  server_id TEXT NOT NULL,
  payload TEXT NOT NULL,
  status TEXT NOT NULL,
  sent_in_seq INTEGER,
  expires_at INTEGER NOT NULL,
  result TEXT,
  created_at INTEGER NOT NULL,
  n INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS chat_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at_ms INTEGER NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_outbox_open ON outbox(server_id, status);
`;

/** Thin typed wrapper over node:sqlite. All methods are synchronous (single writer process). */
export class Store {
  readonly db: DatabaseSync;
  private outboxCounter = 0;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;");
    this.db.exec(SCHEMA);
    const row = this.db.prepare("SELECT COALESCE(MAX(n), 0) AS n FROM outbox").get() as { n: number };
    this.outboxCounter = row.n;
  }

  close(): void {
    this.db.close();
  }

  /** Run `fn` atomically. */
  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  // ---- villages ---------------------------------------------------------

  countVillages(): number {
    return (this.db.prepare("SELECT COUNT(*) AS c FROM villages").get() as { c: number }).c;
  }

  getVillage(id: VillageId): VillageL0 | undefined {
    const row = this.db.prepare("SELECT data FROM villages WHERE id = ?").get(id) as
      | { data: string }
      | undefined;
    return row ? VillageL0.parse(JSON.parse(row.data)) : undefined;
  }

  listVillages(): VillageL0[] {
    const rows = this.db.prepare("SELECT data FROM villages ORDER BY id").all() as { data: string }[];
    return rows.map((r) => VillageL0.parse(JSON.parse(r.data)));
  }

  putVillage(v: VillageL0, nowMs: number): void {
    this.db
      .prepare(
        "INSERT INTO villages (id, data, updated_at) VALUES (?, ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET data = excluded.data, updated_at = excluded.updated_at",
      )
      .run(v.id, JSON.stringify(v), nowMs);
  }

  /** Read-modify-write a village; no-op if it does not exist. */
  updateVillage(id: VillageId, fn: (v: VillageL0) => VillageL0, nowMs: number): VillageL0 | undefined {
    const cur = this.getVillage(id);
    if (!cur) return undefined;
    const next = fn(cur);
    this.putVillage(next, nowMs);
    return next;
  }

  // ---- vassals ----------------------------------------------------------

  countVassals(villageId?: VillageId): number {
    const row = villageId
      ? this.db.prepare("SELECT COUNT(*) AS c FROM vassals WHERE village_id = ?").get(villageId)
      : this.db.prepare("SELECT COUNT(*) AS c FROM vassals").get();
    return (row as { c: number }).c;
  }

  getVassal(id: string): Vassal | undefined {
    const row = this.db.prepare("SELECT data FROM vassals WHERE id = ?").get(id) as
      | { data: string }
      | undefined;
    return row ? Vassal.parse(JSON.parse(row.data)) : undefined;
  }

  listVassals(villageId: VillageId): Vassal[] {
    const rows = this.db.prepare("SELECT data FROM vassals WHERE village_id = ? ORDER BY id").all(villageId) as {
      data: string;
    }[];
    return rows.map((r) => Vassal.parse(JSON.parse(r.data)));
  }

  deleteVassal(id: string): boolean {
    return Number(this.db.prepare("DELETE FROM vassals WHERE id = ?").run(id).changes) > 0;
  }

  putVassal(v: Vassal, nowMs: number): void {
    this.db
      .prepare(
        "INSERT INTO vassals (id, village_id, data, updated_at) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET village_id = excluded.village_id, data = excluded.data, updated_at = excluded.updated_at",
      )
      .run(v.id, v.villageId, JSON.stringify(v), nowMs);
  }

  // ---- chat log (the village chronicle shown in the web client) ----------

  appendChat(line: Omit<ChatLine, "id">): ChatLine {
    const r = this.db.prepare("INSERT INTO chat_log (at_ms, data) VALUES (?, ?)").run(line.atMs, JSON.stringify(line));
    this.db.exec("DELETE FROM chat_log WHERE id < (SELECT MAX(id) FROM chat_log) - 2000");
    return { ...line, id: Number(r.lastInsertRowid) };
  }

  chatLine(id: number): ChatLine | null {
    const r = this.db.prepare("SELECT id, data FROM chat_log WHERE id = ?").get(id) as { id: number; data: string } | undefined;
    return r ? { ...(JSON.parse(r.data) as Omit<ChatLine, "id">), id: r.id } : null;
  }

  /** Newest `limit` lines, oldest first. */
  recentChat(limit: number): ChatLine[] {
    const rows = this.db
      .prepare("SELECT id, data FROM chat_log ORDER BY id DESC LIMIT ?")
      .all(Math.max(1, Math.min(500, limit))) as { id: number; data: string }[];
    return rows.reverse().map((r) => ({ ...(JSON.parse(r.data) as Omit<ChatLine, "id">), id: r.id }));
  }

  // ---- events (dedupe by event id) -------------------------------------

  /** Returns true if the event is new (and was stored), false if it was already seen. */
  insertEventIfNew(e: AddonEvent, nowMs: number): boolean {
    const r = this.db
      .prepare("INSERT OR IGNORE INTO events (id, type, tick, payload, received_at) VALUES (?, ?, ?, ?, ?)")
      .run(e.id, e.type, e.tick, JSON.stringify(e), nowMs);
    return Number(r.changes) > 0;
  }

  countEvents(): number {
    return (this.db.prepare("SELECT COUNT(*) AS c FROM events").get() as { c: number }).c;
  }

  // ---- sessions ---------------------------------------------------------

  getSession(serverId: string): SessionRow | undefined {
    const r = this.db
      .prepare("SELECT server_id, last_addon_seq, bridge_seq, updated_at FROM sessions WHERE server_id = ?")
      .get(serverId) as
      | { server_id: string; last_addon_seq: number; bridge_seq: number; updated_at: number }
      | undefined;
    return r
      ? { serverId: r.server_id, lastAddonSeq: r.last_addon_seq, bridgeSeq: r.bridge_seq, updatedAtMs: r.updated_at }
      : undefined;
  }

  putSession(s: SessionRow): void {
    this.db
      .prepare(
        "INSERT INTO sessions (server_id, last_addon_seq, bridge_seq, updated_at) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(server_id) DO UPDATE SET last_addon_seq = excluded.last_addon_seq, " +
          "bridge_seq = excluded.bridge_seq, updated_at = excluded.updated_at",
      )
      .run(s.serverId, s.lastAddonSeq, s.bridgeSeq, s.updatedAtMs);
  }

  // ---- outbox (commands bridge -> add-on) -------------------------------

  enqueueCommand(serverId: string, cmd: BridgeCommand, nowMs: number): void {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO outbox (id, server_id, payload, status, sent_in_seq, expires_at, created_at, n) " +
          "VALUES (?, ?, ?, 'pending', NULL, ?, ?, ?)",
      )
      .run(cmd.id, serverId, JSON.stringify(cmd), cmd.issuedAtMs + cmd.ttlMs, nowMs, ++this.outboxCounter);
  }

  /** Commands sent in a bridge seq <= ackSeq were fully processed by the add-on. */
  ackCommands(serverId: string, ackSeq: number): void {
    this.db
      .prepare("UPDATE outbox SET status = 'acked' WHERE server_id = ? AND status = 'sent' AND sent_in_seq <= ?")
      .run(serverId, ackSeq);
  }

  expireCommands(serverId: string, nowMs: number): void {
    this.db
      .prepare("UPDATE outbox SET status = 'expired' WHERE server_id = ? AND status IN ('pending','sent') AND expires_at < ?")
      .run(serverId, nowMs);
  }

  /** Re-queue everything unacked (add-on restarted and lost its state). */
  requeueUnacked(serverId: string): void {
    this.db
      .prepare("UPDATE outbox SET status = 'pending', sent_in_seq = NULL WHERE server_id = ? AND status = 'sent'")
      .run(serverId);
  }

  /** Open commands (pending + sent-but-unacked), oldest first, and mark them sent in `bridgeSeq`. */
  takeOpenCommands(serverId: string, bridgeSeq: number, limit: number): BridgeCommand[] {
    const rows = this.db
      .prepare(
        "SELECT id, payload FROM outbox WHERE server_id = ? AND status IN ('pending','sent') ORDER BY n LIMIT ?",
      )
      .all(serverId, limit) as { id: string; payload: string }[];
    const mark = this.db.prepare("UPDATE outbox SET status = 'sent', sent_in_seq = ? WHERE id = ?");
    for (const r of rows) mark.run(bridgeSeq, r.id);
    return rows.map((r) => JSON.parse(r.payload) as BridgeCommand);
  }

  /** True if a command of this type for this village is still pending/in flight. */
  hasOpenCommand(serverId: string, type: BridgeCommand["type"], villageId: VillageId): boolean {
    const row = this.db
      .prepare(
        "SELECT 1 AS x FROM outbox WHERE server_id = ? AND status IN ('pending','sent') " +
          "AND json_extract(payload, '$.type') = ? AND json_extract(payload, '$.villageId') = ? LIMIT 1",
      )
      .get(serverId, type, villageId);
    return row !== undefined;
  }

  recordCommandResult(res: CommandResult): void {
    this.db.prepare("UPDATE outbox SET result = ? WHERE id = ?").run(JSON.stringify(res), res.commandId);
  }

  outboxCounts(): Record<string, number> {
    const rows = this.db.prepare("SELECT status, COUNT(*) AS c FROM outbox GROUP BY status").all() as {
      status: string;
      c: number;
    }[];
    return Object.fromEntries(rows.map((r) => [r.status, r.c]));
  }
}
