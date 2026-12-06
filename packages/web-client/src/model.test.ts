import { describe, expect, it } from "vitest";
import type { ChatLine, WebState, WebVassal } from "@throne/shared";
import { type AppState, canSpeak, composerHint, countByRole, initialState, mergeLines, reduce, selectedVassal, visibleLines, visibleVassals } from "./model.js";
import { aiBadge, loyaltyLabel } from "./labels.js";
import { clampRate, distanceVolume, pickVoice, pitchFromSemitones, planSpeech } from "./voice.js";
import { takeToken } from "./token.js";

const voice = { voiceId: "es-MX-JorgeNeural", gender: "male" as const, pitchSt: 0, rate: 1 };
const vassal = (id: string, name: string, role: WebVassal["role"] = "civilian"): WebVassal => ({
  id, villageId: "v", name, role, state: "idle", emotion: "calm", loyalty: 50, captain: false, pos: { x: 0, y: 64, z: 0 }, voice,
});
const world = (vassals: WebVassal[]): WebState => ({ villages: [], vassals, ai: { ai: "ok", activeProvider: "groq" }, gameOnline: true });
const line = (id: number, over: Partial<ChatLine> = {}): ChatLine => ({ id, atMs: id * 1000, kind: "vassal", text: `t${id}`, vassalId: "a", ...over });

describe("reducer", () => {
  it("merges history and live lines without duplicates, in order", () => {
    let s = initialState();
    s = reduce(s, { type: "history", lines: [line(2), line(1)] });
    s = reduce(s, { type: "line", line: line(3) });
    s = reduce(s, { type: "line", line: line(3) });
    expect(s.lines.map((l) => l.id)).toEqual([1, 2, 3]);
    expect(s.lastSpoke.a).toBe(3000);
  });

  it("bounds the history", () => {
    const many = Array.from({ length: 500 }, (_, i) => line(i + 1));
    expect(mergeLines([], many)).toHaveLength(400);
    expect(mergeLines([], many)[0]!.id).toBe(101);
  });

  it("drops a selection that no longer exists", () => {
    let s: AppState = { ...initialState(), selectedId: "gone" };
    s = reduce(s, { type: "state", state: world([vassal("a", "Ana")]) });
    expect(s.selectedId).toBeNull();
  });

  it("tracks my slot from presence", () => {
    let s = initialState();
    s = reduce(s, { type: "hello", protocol: 1, me: { name: "Jahseh7714", slot: null }, serverTtsEnabled: false, serverTimeMs: 0 });
    expect(s.connection).toBe("online");
    s = reduce(s, { type: "presence", players: [{ slot: 2, name: "jahseh7714", pos: { x: 0, y: 0, z: 0 }, viewDir: { x: 0, y: 0, z: 1 }, dimension: "overworld" }] });
    expect(s.me?.slot).toBe(2);
  });

  it("selects the vassal the king right-clicked in game and clears filters that would hide it", () => {
    let s = reduce(initialState(), { type: "state", state: world([vassal("a", "Ana"), vassal("b", "Bruno", "guard")]) });
    s = { ...s, filters: { query: "ana", role: "civilian" } };
    s = reduce(s, { type: "focus", vassalId: "b", player: "x" });
    expect(s.selectedId).toBe("b");
    expect(s.filters).toEqual({ query: "", role: "all" });
    expect(s.focusSeq).toBe(1);
    expect(visibleVassals(s).map((v) => v.id)).toContain("b");
    expect(reduce(s, { type: "focus", vassalId: "nope", player: "x" })).toBe(s); // unknown vassal: ignored
  });

  it("unauthorized error flips the connection state", () => {
    expect(reduce(initialState(), { type: "error", error: "unauthorized" }).connection).toBe("unauthorized");
  });
});

describe("views", () => {
  const base = reduce(initialState(), { type: "state", state: world([vassal("a", "Ana"), vassal("b", "Bruno", "guard"), vassal("c", "Berta", "builder")]) });

  it("filters by role and text, talkative vassals first", () => {
    expect(visibleVassals({ ...base, filters: { query: "", role: "guard" } }).map((v) => v.id)).toEqual(["b"]);
    expect(visibleVassals({ ...base, filters: { query: "BER", role: "all" } }).map((v) => v.id)).toEqual(["c"]);
    const spoke = { ...base, lastSpoke: { c: 5 } };
    expect(visibleVassals(spoke).map((v) => v.id)).toEqual(["c", "a", "b"]);
    expect(countByRole(base.world!.vassals)).toEqual({ all: 3, civilian: 1, builder: 1, soldier: 0, guard: 1 });
  });

  it("limits the chronicle to the selected vassal on request", () => {
    const s = { ...base, selectedId: "b", onlySelectedChat: true, lines: [line(1, { vassalId: "a" }), line(2, { vassalId: "b" })] };
    expect(visibleLines(s).map((l) => l.id)).toEqual([2]);
    expect(selectedVassal(s)?.name).toBe("Bruno");
  });

  it("explains why the composer is disabled", () => {
    expect(composerHint(initialState())).toMatch(/Reconectando/);
    const online = { ...base, connection: "online" as const, me: { name: "x", slot: null } };
    expect(composerHint(online)).toMatch(/Entra a Minecraft/);
    const inGame = { ...online, me: { name: "x", slot: 1 as const } };
    expect(composerHint(inGame)).toMatch(/Elige un vasallo/);
    expect(canSpeak({ ...inGame, selectedId: "a" })).toBe(true);
    expect(composerHint({ ...inGame, selectedId: "a" })).toBeNull();
  });
});

describe("voice helpers", () => {
  it("converts semitones to pitch", () => {
    expect(pitchFromSemitones(0)).toBe(1);
    expect(pitchFromSemitones(12)).toBe(2);
    expect(pitchFromSemitones(-12)).toBeCloseTo(0.5);
    expect(pitchFromSemitones(-100)).toBeGreaterThanOrEqual(0.1);
    expect(clampRate(9)).toBe(1.6);
  });

  it("fades with distance but never to silence", () => {
    const here = { x: 0, y: 0, z: 0 };
    expect(distanceVolume(here, { x: 3, y: 0, z: 0 })).toBe(1);
    expect(distanceVolume(here, { x: 27, y: 0, z: 0 })).toBeCloseTo(0.56, 2);
    expect(distanceVolume(here, { x: 500, y: 0, z: 0 })).toBe(0.12);
    expect(distanceVolume(null, { x: 5, y: 0, z: 0 })).toBe(1);
  });

  const voices = [
    { name: "Microsoft Pablo - Spanish (Spain)", lang: "es-ES" },
    { name: "Microsoft Helena - Spanish (Spain)", lang: "es-ES" },
    { name: "Microsoft Dalia - Spanish (Mexico)", lang: "es-MX" },
    { name: "Microsoft Jorge - Spanish (Mexico)", lang: "es-MX" },
    { name: "Google US English", lang: "en-US" },
  ];
  it("picks a Spanish voice, stable per vassal, matching gender when the name says so", () => {
    expect(pickVoice(voices, "x", "female")).toBe(2);
    expect(pickVoice(voices, "x", "male")).toBe(3);
    // Spain's voices are only a last resort.
    expect(pickVoice(voices.slice(0, 2), "x", "male")).toBe(0);
    expect(pickVoice([{ name: "Google US English", lang: "en-US" }], "x", "male")).toBeNull();
    expect(pickVoice(voices, "same", "male")).toBe(pickVoice(voices, "same", "male"));
  });

  it("plans speech only for vassal lines, scaled by distance and master volume", () => {
    const l = line(1, { pos: { x: 100, y: 0, z: 0 }, voice: { ...voice, pitchSt: 12, rate: 0.9 } });
    const listener = { slot: 1 as const, name: "me", pos: { x: 0, y: 0, z: 0 }, viewDir: { x: 0, y: 0, z: 1 }, dimension: "overworld" as const };
    const far = planSpeech(l, voices, listener, 0.5, true)!;
    expect(far).toMatchObject({ pitch: 2, rate: 0.9 });
    expect(far.volume).toBeCloseTo(0.06, 2);
    expect(planSpeech(l, voices, listener, 0.5, false)!.volume).toBe(0.5);
    expect(planSpeech(line(2, { kind: "king" }), voices, listener, 1, true)).toBeNull();
  });
});

describe("labels and token", () => {
  it("labels loyalty and AI tiers", () => {
    expect(loyaltyLabel(0)).toBe("Sin lealtad");
    expect(loyaltyLabel(90)).toBe("Leal");
    expect(aiBadge({ ai: "ok", activeProvider: "groq" })).toEqual({ text: "IA · groq", level: "ok" });
    expect(aiBadge({ ai: "degraded", activeProvider: "openrouter" }).level).toBe("warn");
    expect(aiBadge({ ai: "degraded", activeProvider: "templates" }).text).toBe("Modo plantillas");
  });

  it("takes the token from the URL fragment once and clears it", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    let cleared = 0;
    expect(takeToken({ hash: "#k=abc%20123" }, storage, () => cleared++)).toBe("abc 123");
    expect(cleared).toBe(1);
    expect(takeToken({ hash: "" }, storage, () => cleared++)).toBe("abc 123");
    expect(cleared).toBe(1);
    expect(takeToken({ hash: "" }, { getItem: () => null, setItem: () => undefined }, () => undefined)).toBeNull();
  });
});
