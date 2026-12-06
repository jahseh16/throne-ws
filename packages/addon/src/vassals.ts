import { EntityDamageCause, system, world, type Dimension as McDimension, type Entity, type Player } from "@minecraft/server";
import type { BridgeCommand, VassalSpawnSpec, Vec3 } from "@throne/shared";
import { TAG, emit, finishCommand, type CommandHandler } from "./bridge.js";
import { playerRef } from "./players.js";
import { getVillage, putVillage } from "./villages.js";

export const VASSAL_TYPE = "throne:vassal";
export const LEADER_TAG = "throne_leader";
const P_ID = "throne:vassal_id";
const P_VILLAGE = "throne:village_id";
const P_OWNERS = "throne:owners";
const P_NAME = "throne:name";
const P_CAPTAIN = "throne:captain";
const OWNED_TAG = "throne_owned";
const ROLE_ES: Record<string, string> = { civilian: "Aldeano", builder: "Constructor", soldier: "Soldado", guard: "Guardia" };
const DIMENSIONS = ["overworld", "nether", "the_end"] as const;
const SPAWNS_PER_TICK = 6;

type Props = { role?: string; state?: string; emotion?: string; loyalty?: number; captain?: boolean };

// ---- lookup -----------------------------------------------------------------

export function allVassals(): Entity[] {
  const out: Entity[] = [];
  for (const d of DIMENSIONS) {
    try {
      out.push(...world.getDimension(d).getEntities({ type: VASSAL_TYPE }));
    } catch {
      /* dimension not loaded */
    }
  }
  return out;
}

function vassalId(e: Entity): string | undefined {
  try {
    const v = e.getDynamicProperty(P_ID);
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

export function villageOf(e: Entity): string | undefined {
  try {
    const v = e.getDynamicProperty(P_VILLAGE);
    return typeof v === "string" ? v : undefined;
  } catch {
    return undefined;
  }
}

export function vassalsOfVillage(villageId: string): Entity[] {
  return allVassals().filter((e) => villageOf(e) === villageId);
}

export function vassalCount(): number {
  return allVassals().length;
}

// ---- properties ---------------------------------------------------------------

/** Sets visible properties; kneeling freezes movement (component group `throne:locked`). */
export function applyProps(e: Entity, p: Props): void {
  if (p.role !== undefined) {
    e.setProperty("throne:role", p.role);
    syncSkin(e);
  }
  if (p.emotion !== undefined) e.setProperty("throne:emotion", p.emotion);
  if (p.loyalty !== undefined) e.setProperty("throne:loyalty", Math.max(0, Math.min(100, Math.round(p.loyalty))));
  if (p.captain !== undefined) e.setDynamicProperty(P_CAPTAIN, p.captain);
  if (p.state !== undefined) {
    const was = e.getProperty("throne:state");
    e.setProperty("throne:state", p.state);
    if (p.state === "kneeling" && was !== "kneeling") e.triggerEvent("throne:lock");
    else if (p.state !== "kneeling" && was === "kneeling") e.triggerEvent("throne:unlock");
  }
  refreshNameTag(e);
}

const SKINS = ["civilian", "builder", "soldier", "guard"];

/**
 * The client picks the skin from `minecraft:variant` (set through the throne:skin_* events), the standard Bedrock
 * mechanism, instead of comparing the enum property in Molang. Idempotent: only fires when it differs.
 */
export function syncSkin(e: Entity): void {
  try {
    const role = String(e.getProperty("throne:role"));
    const want = Math.max(0, SKINS.indexOf(role));
    const have = e.getComponent("minecraft:variant")?.value;
    if (have !== want) e.triggerEvent(`throne:skin_${SKINS[want]}`);
  } catch {
    /* entity vanished */
  }
}

/** The vassal's own name, without the role/loyalty lines of the floating tag. */
export function baseName(e: Entity): string {
  try {
    const v = e.getDynamicProperty(P_NAME);
    if (typeof v === "string" && v) return v;
  } catch {
    /* fall through */
  }
  return (e.nameTag.split("\n")[0] ?? "").replace(/§./g, "");
}

/**
 * Conquered vassals float "Name / Role · Loyalty" above their head (name tag, always shown by the entity
 * definition). Independent ones stay anonymous. Called whenever role/loyalty/ownership may have changed.
 */
export function refreshNameTag(e: Entity): void {
  try {
    if (!e.hasTag(OWNED_TAG)) {
      if (e.nameTag) e.nameTag = "";
      return;
    }
    const name = baseName(e);
    if (!name) return;
    const role = ROLE_ES[String(e.getProperty("throne:role"))] ?? "Vasallo";
    const loyalty = Number(e.getProperty("throne:loyalty") ?? 0);
    const color = loyalty >= 60 ? "§a" : loyalty >= 30 ? "§e" : "§c";
    const badge = e.getDynamicProperty(P_CAPTAIN) === true ? "§6[Capitán] " : "";
    const tag = `${badge}§f${name}\n§7${role} · ${color}Lealtad ${loyalty}`;
    if (e.nameTag !== tag) e.nameTag = tag;
  } catch {
    /* entity vanished */
  }
}

function setName(e: Entity, name: string): void {
  e.setDynamicProperty(P_NAME, name);
  refreshNameTag(e);
}

export function linkOwners(e: Entity, owners: { playerId: string }[]): void {
  e.setDynamicProperty(P_OWNERS, JSON.stringify(owners.map((o) => o.playerId)));
  if (owners.length > 0 && !e.hasTag(OWNED_TAG)) e.addTag(OWNED_TAG);
}

function dim(name: string): McDimension {
  return world.getDimension(name);
}

// ---- ground ---------------------------------------------------------------------

/** Walks down from the top block to a solid, non-liquid, non-foliage block. Returns the y to stand at. */
function groundY(d: McDimension, x: number, z: number): number | null {
  try {
    let b = d.getTopmostBlock({ x: Math.floor(x), z: Math.floor(z) });
    for (let i = 0; b && i < 24; i++) {
      const id = b.typeId;
      if (b.isLiquid) return null; // water/lava: don't spawn people into it
      const foliage = id.includes("leaves") || id.includes("log") || id.includes("vine") || id === "minecraft:snow_layer";
      if (!foliage && !b.isAir) return b.y + 1;
      b = b.below();
    }
  } catch {
    /* unloaded chunk */
  }
  return null;
}

// ---- materialization --------------------------------------------------------------

type Materialize = Extract<BridgeCommand, { type: "materialize_village" }>;

/**
 * Idempotent: existing vassals (found by their id property) only get their properties refreshed;
 * missing ones are spawned a few per tick so 120+ entities don't stall the server.
 */
export const materializeVillage: CommandHandler<"materialize_village"> = (cmd: Materialize) => {
  const d = dim(cmd.dimension);
  putVillage(cmd.villageId, {
    name: cmd.villageName,
    center: cmd.center,
    radius: cmd.radius,
    dimension: cmd.dimension,
    owners: cmd.owners,
  });

  const existing = new Map<string, Entity>();
  for (const e of vassalsOfVillage(cmd.villageId)) {
    const id = vassalId(e);
    if (id) existing.set(id, e);
  }

  let spawned = 0;
  let updated = 0;
  let failed = 0;

  system.runJob(
    (function* () {
      let sinceYield = 0;
      for (const spec of cmd.vassals) {
        const found = existing.get(spec.vassalId);
        try {
          if (found?.isValid) {
            applyProps(found, spec);
            linkOwners(found, cmd.owners);
            setName(found, spec.name);
            updated++;
          } else if (spawnVassal(d, spec, cmd.villageId, cmd.owners)) {
            spawned++;
          } else {
            failed++;
          }
        } catch (err) {
          failed++;
          if (failed <= 3) console.warn(`${TAG} vassal ${spec.vassalId}: ${String(err)}`);
        }
        if (++sinceYield >= SPAWNS_PER_TICK) {
          sinceYield = 0;
          yield;
        }
      }

      let leaderOk = true;
      if (cmd.leader) leaderOk = ensureLeader(d, cmd.villageId, cmd.leader.pos, cmd.leader.name);

      const total = vassalsOfVillage(cmd.villageId).length;
      console.warn(`${TAG} village ${cmd.villageId}: ${spawned} spawned, ${updated} updated, ${failed} failed (alive ${total})`);
      if (total > 0 || cmd.vassals.length === 0) {
        emit({ type: "village_materialized", villageId: cmd.villageId, vassalCount: total });
      }
      const ok = (spawned + updated > 0 || cmd.vassals.length === 0) && leaderOk;
      finishCommand({
        commandId: cmd.id,
        ok,
        error: ok ? undefined : spawned + updated === 0 ? "no_ground_or_chunks_unloaded" : "leader_not_spawned",
      });
    })(),
  );
  return null;
};

function spawnVassal(d: McDimension, spec: VassalSpawnSpec, villageId: string, owners: { playerId: string }[]): boolean {
  const y = groundY(d, spec.pos.x, spec.pos.z);
  if (y === null) return false;
  const e = d.spawnEntity(VASSAL_TYPE, { x: spec.pos.x, y, z: spec.pos.z }, { initialPersistence: true });
  e.setDynamicProperty(P_ID, spec.vassalId);
  e.setDynamicProperty(P_VILLAGE, villageId);
  linkOwners(e, owners);
  applyProps(e, spec);
  setName(e, spec.name);
  return true;
}

/** Spawns the Iron Golem leader unless one already exists for this village. */
function ensureLeader(d: McDimension, villageId: string, pos: Vec3, name: string): boolean {
  const have = d.getEntities({ type: "minecraft:iron_golem", tags: [LEADER_TAG] }).some((g) => villageOf(g) === villageId);
  if (have) return true;
  const y = groundY(d, pos.x, pos.z);
  if (y === null) return false;
  const g = d.spawnEntity("minecraft:iron_golem", { x: pos.x, y, z: pos.z }, { initialPersistence: true });
  g.addTag(LEADER_TAG);
  g.setDynamicProperty(P_VILLAGE, villageId);
  g.nameTag = name;
  return true;
}

// ---- other commands -----------------------------------------------------------------

export const setVassalProps: CommandHandler<"set_vassal_props"> = (cmd) => {
  const byId = new Map<string, Entity>();
  for (const e of allVassals()) {
    const id = vassalId(e);
    if (id) byId.set(id, e);
  }
  let missing = 0;
  for (const u of cmd.updates) {
    const e = byId.get(u.vassalId);
    if (!e?.isValid) {
      missing++;
      continue;
    }
    applyProps(e, u);
  }
  // Missing entities are normal (unloaded chunks / dead): the bridge reconciles on the next materialize.
  return { commandId: cmd.id, ok: true, error: missing > 0 ? `${missing} not loaded` : undefined };
};

// ---- physical orders --------------------------------------------------------------

/**
 * The vassal follows whoever "owns" it (Bedrock's follow_owner behavior, the same one wolves use), so before a
 * follow / attack order it is (re)tamed to the king who gave it. Bedrock has no scripted pathfinding API.
 */
function claim(e: Entity, king: Player): void {
  try {
    const t = e.getComponent("minecraft:tameable");
    if (t && t.tamedToPlayerId !== king.id) t.tame(king);
  } catch (err) {
    console.warn(`${TAG} could not assign ${vassalId(e) ?? "vassal"} to ${king.name}: ${String(err)}`);
  }
}

function applyOrder(e: Entity, order: string, king: Player | undefined): boolean {
  if (String(e.getProperty("throne:state")) === "kneeling") return false;
  switch (order) {
    case "follow":
    case "come_here":
      if (!king) return false;
      claim(e, king);
      e.triggerEvent("throne:order_follow");
      applyProps(e, { state: "marching" });
      return true;
    case "attack":
      if (!king) return false;
      claim(e, king);
      e.triggerEvent("throne:order_attack");
      applyProps(e, { state: "fighting" });
      return true;
    case "stay":
      e.triggerEvent("throne:order_stay");
      applyProps(e, { state: "idle" });
      return true;
    case "free":
      e.triggerEvent("throne:order_free");
      applyProps(e, { state: "idle" });
      return true;
    default:
      return false;
  }
}

export const vassalOrder: CommandHandler<"vassal_order"> = (cmd) => {
  const king = world.getAllPlayers().find((p) => p.id === cmd.playerId);
  if (!king && (cmd.order === "follow" || cmd.order === "come_here" || cmd.order === "attack")) {
    return { commandId: cmd.id, ok: false, error: "king_not_in_game" };
  }
  const wanted = new Set(cmd.vassalIds);
  let applied = 0;
  for (const e of allVassals()) {
    const id = vassalId(e);
    if (!id || !wanted.has(id) || !e.isValid) continue;
    try {
      if (applyOrder(e, cmd.order, king)) applied++;
    } catch (err) {
      console.warn(`${TAG} order ${cmd.order} failed for ${id}: ${String(err)}`);
    }
  }
  const missing = wanted.size - applied;
  console.warn(`${TAG} order ${cmd.order}: ${applied}/${wanted.size} vassals${king ? ` -> ${king.name}` : ""}`);
  // Unloaded / dead / kneeling vassals simply don't take part; that is normal.
  return { commandId: cmd.id, ok: true, error: missing > 0 ? `${missing} not reached` : undefined };
};

export const showText: CommandHandler<"show_text"> = (cmd) => {
  let speaker = "";
  if (cmd.vassalId) {
    const e = allVassals().find((v) => vassalId(v) === cmd.vassalId);
    if (e?.isValid) speaker = `§7<§f${baseName(e)}§7>§r `;
  }
  world.sendMessage(`${speaker}${cmd.text}`);
  return { commandId: cmd.id, ok: true };
};

export const surrenderVillage: CommandHandler<"surrender_village"> = (cmd) => {
  const info = putVillage(cmd.villageId, { name: getVillage(cmd.villageId)?.name ?? cmd.villageId, owners: cmd.owners });
  let kneeled = 0;
  for (const e of vassalsOfVillage(cmd.villageId)) {
    try {
      linkOwners(e, cmd.owners);
      applyProps(e, { state: "kneeling", emotion: "afraid" }); // also (re)writes the floating name tag
      refreshNameTag(e);
      kneeled++;
    } catch {
      /* entity vanished mid-loop */
    }
  }
  const names = cmd.owners.map((o) => o.name).join(" y ");
  world.sendMessage(`§6[Trono]§r La aldea ${info.name} se rinde ante ${names}. ${kneeled} vasallos se arrodillan.`);
  for (const p of world.getAllPlayers()) {
    try {
      p.onScreenDisplay.setTitle("§6Aldea conquistada", { subtitle: `§7${info.name} se arrodilla`, fadeInDuration: 10, stayDuration: 70, fadeOutDuration: 20 });
      p.playSound("random.levelup");
    } catch {
      /* cosmetic */
    }
  }
  return { commandId: cmd.id, ok: true };
};

// ---- world events -> bridge ----------------------------------------------------------

const lastInteract = new Map<string, number>();

function interact(player: Player, target: Entity, kind: "talk" | "hit"): void {
  const id = vassalId(target);
  const villageId = villageOf(target);
  const ref = playerRef(player);
  if (!id || !villageId || !ref) return;
  const key = `${player.id}:${id}:${kind}`;
  const now = system.currentTick;
  if (now - (lastInteract.get(key) ?? -100) < 10) return; // max ~2/s per pair
  lastInteract.set(key, now);
  if (lastInteract.size > 400) lastInteract.clear();
  const l = target.location;
  emit({ type: "vassal_interacted", vassalId: id, villageId, player: ref, kind, pos: { x: l.x, y: l.y, z: l.z } });
}

function killCause(src: { cause: EntityDamageCause; damagingEntity?: Entity }): "player" | "raider" | "golem" | "environment" | "other" {
  const by = src.damagingEntity;
  if (by?.typeId === "minecraft:player") return "player";
  if (by && /pillager|vindicator|evoker|ravager|vex/.test(by.typeId)) return "raider";
  if (by?.typeId === "minecraft:iron_golem") return "golem";
  return by ? "other" : "environment";
}

export function registerVassalEvents(): void {
  // Vassals that already existed before the skin mechanism (or were loaded from disk) get their skin on load.
  world.afterEvents.entityLoad.subscribe((ev) => {
    if (ev.entity.typeId === VASSAL_TYPE) syncSkin(ev.entity);
  });

  world.afterEvents.playerInteractWithEntity.subscribe((ev) => {
    if (ev.target.typeId === VASSAL_TYPE) interact(ev.player, ev.target, "talk");
  });

  world.afterEvents.entityHurt.subscribe((ev) => {
    const by = ev.damageSource.damagingEntity;
    if (ev.hurtEntity.typeId === VASSAL_TYPE && by?.typeId === "minecraft:player") interact(by as Player, ev.hurtEntity, "hit");
  });

  world.afterEvents.entityDie.subscribe((ev) => {
    const dead = ev.deadEntity;
    if (dead.typeId !== VASSAL_TYPE) return;
    try {
      const id = vassalId(dead);
      const villageId = villageOf(dead);
      if (!id || !villageId) return;
      const l = dead.location;
      const witnesses = dead.dimension
        .getEntities({ type: VASSAL_TYPE, location: l, maxDistance: 16 })
        .map(vassalId)
        .filter((w): w is string => w !== undefined && w !== id)
        .slice(0, 64);
      const killer = ev.damageSource.damagingEntity?.typeId === "minecraft:player" ? playerRef(ev.damageSource.damagingEntity as Player) : null;
      emit({
        type: "vassal_killed",
        vassalId: id,
        villageId,
        cause: killCause(ev.damageSource),
        killer: killer ?? undefined,
        pos: { x: l.x, y: l.y, z: l.z },
        witnessIds: witnesses,
        sentToDeath: false,
      });
    } catch (err) {
      console.warn(`${TAG} vassal death not reported: ${String(err)}`);
    }
  });
}

