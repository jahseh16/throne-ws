import type { ChatLine, VassalRole, WebVassal } from "@throne/shared";
import { h } from "./dom.js";
import { EMOTION_LABEL, ROLE_LABEL, STATE_LABEL, VILLAGE_STATUS_LABEL, aiBadge, loyaltyLabel, providerLabel, timeLabel } from "./labels.js";
import { composerHint, countByRole, selectedVassal, visibleLines, visibleVassals, type AppState } from "./model.js";

export interface Actions {
  select(id: string): void;
  setQuery(q: string): void;
  setRole(role: VassalRole | "all"): void;
  toggleOnlySelected(): void;
  send(text: string): void;
  setCaptain(id: string, on: boolean): void;
  micDown(): void;
  micUp(): void;
  toggleVoice(): void;
  setVolume(v: number): void;
  toggleSpatial(): void;
  replay(line: ChatLine): void;
  logout(): void;
}

export interface View {
  speakingId: string | null;
  voiceOn: boolean;
  voiceSupported: boolean;
  micSupported: boolean;
  volume: number;
  spatial: boolean;
  recording: boolean;
  busy: boolean;
}

const ROLES: (VassalRole | "all")[] = ["all", "civilian", "builder", "soldier", "guard"];

const rc = (el: HTMLElement, ...c: (Node | null)[]): void => el.replaceChildren(...c.filter((x): x is Node => x !== null));
const initial = (v: WebVassal): string => (v.name[0] ?? "?").toUpperCase();
const meter = (value: number): HTMLElement => h("div", { class: "meter", role: "meter", "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": value, "aria-label": "Lealtad" }, h("i", { style: `width:${value}%` }));

export function mountShell(root: HTMLElement, actions: Actions): { update(s: AppState, v: View): void; toast(msg: string): void; clearInput(): void } {
  // ---- header ----
  const villageBox = h("div", { class: "village" });
  const tools = h("div", { class: "tools" });
  const header = h(
    "header",
    { class: "top" },
    h("div", { class: "brand" }, h("h1", {}, "Trono de Susurros"), h("small", {}, "Crónica de la aldea")),
    villageBox,
    tools,
  );

  // ---- roster ----
  const search = h("input", { type: "search", placeholder: "Buscar vasallo…", "aria-label": "Buscar vasallo", autocomplete: "off", onInput: (e: Event) => actions.setQuery((e.target as HTMLInputElement).value) });
  const chips = h("div", { class: "chips", role: "group", "aria-label": "Filtrar por rol" });
  const list = h("ul", { id: "list", "aria-label": "Vasallos" });
  const orderHelp = "Prueba decirle: «te nombro capitán», «síganme», «vengan todos», «quédense aquí», «ataquen», «pueden irse». Si se lo dices al Capitán, obedece toda la aldea.";
  const roster = h("aside", { class: "panel roster" }, h("div", { class: "roster-head" }, search, chips), list);

  // ---- court ----
  const detail = h("section", { class: "panel detail placeholder", "aria-live": "polite" });
  const onlySel = h("button", { class: "btn", "aria-pressed": "false", onClick: () => actions.toggleOnlySelected() }, "Solo este vasallo");
  const lines = h("ul", { id: "lines", "aria-live": "polite", "aria-label": "Historial" });
  const chronicle = h("section", { class: "panel chronicle" }, h("div", { class: "chronicle-head" }, h("h3", {}, "Crónica"), onlySel), lines);

  const input = h("input", { type: "text", maxlength: 300, placeholder: "Habla con el vasallo…", "aria-label": "Mensaje al vasallo", autocomplete: "off" });
  const sendBtn = h("button", { class: "btn primary", type: "submit" }, "Enviar");
  const mic = h("button", { class: "btn mic", type: "button", "aria-label": "Mantén pulsado para hablar" }, "🎙 Hablar");
  const hint = h("div", { class: "hint" });
  const composer = h("form", { class: "panel composer" }, input, sendBtn, mic, hint);
  composer.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (text) actions.send(text);
  });
  mic.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    mic.setPointerCapture(e.pointerId);
    actions.micDown();
  });
  for (const ev of ["pointerup", "pointercancel"] as const) mic.addEventListener(ev, () => actions.micUp());
  mic.addEventListener("contextmenu", (e) => e.preventDefault());

  detail.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-captain]");
    if (btn?.dataset.id) actions.setCaptain(btn.dataset.id, btn.dataset.captain === "on");
  });
  list.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-id]");
    if (btn?.dataset.id) actions.select(btn.dataset.id);
  });
  lines.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>("[data-replay]");
    if (btn) {
      const line = replayable.get(Number(btn.dataset.replay));
      if (line) actions.replay(line);
    }
  });

  const toastEl = h("div", { class: "toast", role: "status", hidden: true });
  const layout = h("main", { class: "layout" }, roster, h("div", { class: "court" }, detail, chronicle, composer));
  root.replaceChildren(header, layout, toastEl);

  const replayable = new Map<number, ChatLine>();
  const sigs = { header: "", chips: "", list: "", detail: "", lines: "" };
  let seenFocus = 0;
  let toastTimer: number | undefined;

  function update(s: AppState, v: View): void {
    // header
    const village = s.world?.villages[0];
    const ai = s.world ? aiBadge(s.world.ai) : null;
    const hs = JSON.stringify([village, ai, s.connection, s.me, s.world?.gameOnline, v.voiceOn, v.volume, v.spatial, v.voiceSupported]);
    if (hs !== sigs.header) {
      sigs.header = hs;
      rc(villageBox,
        village
          ? h("span", { class: "name" }, village.name)
          : h("span", { class: "name" }, "Esperando al trono…"),
        village ? h("span", { class: `badge status-${village.status}` }, VILLAGE_STATUS_LABEL[village.status]) : null,
        village ? h("span", { class: "meta" }, `${village.population} habitantes · ${village.owners.length ? `Reyes: ${village.owners.join(", ")}` : "sin reyes"}`) : null,
      );
      const conn = s.connection === "online" ? { t: "Conectado", l: "ok" } : s.connection === "connecting" ? { t: "Conectando…", l: "warn" } : { t: "Sin conexión", l: "off" };
      const inGame = s.me?.slot != null;
      rc(tools,
        h("span", { class: `badge ${conn.l}` }, h("span", { class: "dot" }), conn.t),
        h("span", { class: `badge ${s.world?.gameOnline ? "ok" : "off"}` }, h("span", { class: "dot" }), s.world?.gameOnline ? "Minecraft en línea" : "Minecraft fuera de línea"),
        ai ? h("span", { class: `badge ${ai.level}`, title: "Proveedor de IA que responde ahora" }, h("span", { class: "dot" }), ai.text) : null,
        s.me ? h("span", { class: `badge ${inGame ? "ok" : ""}` }, `${s.me.name} · ${inGame ? `Rey ${s.me.slot}` : "fuera del juego"}`) : null,
        v.voiceSupported ? h("button", { class: "btn", "aria-pressed": String(v.voiceOn), onClick: () => actions.toggleVoice() }, v.voiceOn ? "🔊 Voz" : "🔇 Voz") : h("span", { class: "badge warn" }, "Sin síntesis de voz"),
        v.voiceSupported
          ? h("label", {}, "Volumen", h("input", { type: "range", min: 0, max: 100, value: Math.round(v.volume * 100), "aria-label": "Volumen de la voz", onInput: (e: Event) => actions.setVolume(Number((e.target as HTMLInputElement).value) / 100) }))
          : null,
        v.voiceSupported ? h("button", { class: "btn", "aria-pressed": String(v.spatial), title: "Los vasallos lejanos suenan más bajo", onClick: () => actions.toggleSpatial() }, "Distancia") : null,
        h("button", { class: "btn", onClick: () => actions.logout() }, "Salir"),
      );
    }

    // role chips
    const counts = s.world ? countByRole(s.world.vassals) : { all: 0, civilian: 0, builder: 0, soldier: 0, guard: 0 };
    const cs = JSON.stringify([counts, s.filters.role]);
    if (cs !== sigs.chips) {
      sigs.chips = cs;
      chips.replaceChildren(
        ...ROLES.map((r) =>
          h("button", { class: "chip", type: "button", "aria-pressed": String(s.filters.role === r), onClick: () => actions.setRole(r) }, `${r === "all" ? "Todos" : ROLE_LABEL[r]} ${counts[r]}`),
        ),
      );
    }

    // roster
    const vis = visibleVassals(s);
    const ls = vis.map((x) => `${x.id}|${x.emotion}|${x.loyalty}|${x.captain}|${x.state}|${s.lastSpoke[x.id] ?? 0}`).join(";") + `#${s.selectedId}#${v.speakingId}`;
    if (ls !== sigs.list) {
      sigs.list = ls;
      list.replaceChildren(
        ...(vis.length === 0
          ? [h("li", { class: "empty" }, s.world ? "Ningún vasallo coincide." : "Cargando vasallos…")]
          : vis.map((x) =>
              h(
                "li",
                {},
                h(
                  "button",
                  { class: `vassal role-${x.role}${v.speakingId === x.id ? " speaking" : ""}`, type: "button", "data-id": x.id, "aria-current": String(s.selectedId === x.id) },
                  h("span", { class: "avatar", "aria-hidden": "true" }, initial(x)),
                  h("span", { class: "nm" }, x.captain ? h("span", { class: "cap", title: "Capitán de la aldea" }, "[Capitán] ") : null, x.name),
                  h("span", { class: `pill emo-${x.emotion}` }, EMOTION_LABEL[x.emotion]),
                  h("span", { class: "sub" }, `${ROLE_LABEL[x.role]} · ${STATE_LABEL[x.state]}`),
                  meter(x.loyalty),
                ),
              ),
            )),
      );
    }

    if (search.value !== s.filters.query) search.value = s.filters.query;
    if (s.focusSeq !== seenFocus) {
      seenFocus = s.focusSeq;
      list.querySelector<HTMLElement>("[aria-current=true]")?.scrollIntoView({ block: "center" });
    }

    // detail
    const sel = selectedVassal(s);
    const selVillage = sel ? s.world?.villages.find((v) => v.id === sel.villageId) : undefined;
    const canAppoint = selVillage?.status === "conquered";
    const ds = sel ? JSON.stringify([sel, canAppoint]) : "none";
    if (ds !== sigs.detail) {
      sigs.detail = ds;
      detail.className = `panel detail${sel ? ` role-${sel.role}` : " placeholder"}`;
      if (!sel) detail.replaceChildren("Elige un vasallo de la lista para ver su estado y hablar con él.");
      else
        detail.replaceChildren(
          h("span", { class: "avatar", "aria-hidden": "true" }, initial(sel)),
          h("h2", {}, sel.captain ? h("span", { class: "cap" }, "[Capitán] ") : null, sel.name),
          h("div", { class: "facts" }, h("span", {}, ROLE_LABEL[sel.role]), h("span", {}, STATE_LABEL[sel.state]), h("span", { class: `emo-${sel.emotion}` }, EMOTION_LABEL[sel.emotion]), h("span", {}, `Posición ${Math.round(sel.pos.x)}, ${Math.round(sel.pos.y)}, ${Math.round(sel.pos.z)}`)),
          h("div", { class: "loy" }, h("span", {}, `Lealtad: ${loyaltyLabel(sel.loyalty)} (${sel.loyalty}/100) · voz ${sel.voice.voiceId.replace("Neural", "")}`), meter(sel.loyalty)),
          h(
            "div",
            { class: "captain-box" },
            h(
              "button",
              {
                class: `btn${sel.captain ? "" : " primary"}`,
                type: "button",
                "data-captain": sel.captain ? "off" : "on",
                "data-id": sel.id,
                disabled: !sel.captain && !canAppoint,
                title: canAppoint || sel.captain ? "" : "La aldea debe rendirse primero",
              },
              sel.captain ? "Quitar capitán" : "Nombrar Capitán",
            ),
            h("small", { class: "hint" }, orderHelp),
          ),
        );
    }

    // chronicle
    const vl = visibleLines(s);
    const lsig = `${vl.length}:${vl.at(-1)?.id ?? 0}:${s.onlySelectedChat}:${s.selectedId}`;
    onlySel.setAttribute("aria-pressed", String(s.onlySelectedChat));
    if (lsig !== sigs.lines) {
      sigs.lines = lsig;
      const nearBottom = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 90;
      replayable.clear();
      lines.replaceChildren(
        ...(vl.length === 0
          ? [h("li", { class: "empty" }, "Aún no ha hablado nadie. Habla con un vasallo en el juego o desde aquí.")]
          : vl.map((l) => {
              if (l.kind === "vassal") replayable.set(l.id, l);
              const role = s.world?.vassals.find((x) => x.id === l.vassalId)?.role;
              return h(
                "li",
                { class: `line ${l.kind}${role ? ` role-${role}` : ""}` },
                h(
                  "div",
                  { class: "who" },
                  h("b", {}, l.kind === "king" ? `${l.playerName ?? "Rey"} → ${l.vassalName ?? "vasallo"}` : (l.vassalName ?? "Aldea")),
                  h("span", {}, timeLabel(l.atMs)),
                  l.kind === "vassal" && l.provider ? h("span", { class: "tag" }, providerLabel(l.provider)) : null,
                  l.kind === "vassal" && v.voiceSupported ? h("button", { class: "replay", type: "button", "data-replay": l.id, "aria-label": "Repetir en voz alta", title: "Repetir en voz alta" }, "🔊") : null,
                ),
                h("div", { class: "text" }, l.text),
              );
            })),
      );
      if (nearBottom || vl.at(-1)?.kind === "king") lines.scrollTop = lines.scrollHeight;
    }

    // composer
    const blocked = composerHint(s);
    const can = blocked === null;
    input.disabled = !can || v.busy;
    sendBtn.disabled = !can || v.busy;
    mic.disabled = !can || !v.micSupported;
    mic.classList.toggle("rec", v.recording);
    mic.textContent = v.recording ? "● Grabando…" : "🎙 Hablar";
    input.placeholder = sel ? `Habla con ${sel.name}…` : "Habla con el vasallo…";
    hint.textContent = blocked ?? (v.micSupported ? "Mantén pulsado 🎙 (o la barra espaciadora) para hablar; suelta para enviar." : "Tu navegador no permite grabar audio: escribe el mensaje.");
  }

  return {
    update,
    clearInput: () => {
      input.value = "";
    },
    toast(msg: string): void {
      toastEl.textContent = msg;
      toastEl.hidden = false;
      window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => (toastEl.hidden = true), 3800);
    },
  };
}

/** Access-key screen. `onSubmit` receives the typed key. */
export function mountLock(root: HTMLElement, error: string | null, onSubmit: (key: string) => void): void {
  const input = h("input", { type: "password", placeholder: "Clave de acceso", "aria-label": "Clave de acceso", autocomplete: "off", required: true });
  const form = h(
    "form",
    { class: "panel lock" },
    h("h1", {}, "Trono de Susurros"),
    h("p", { class: "meta" }, "Solo los reyes de la aldea pueden entrar."),
    input,
    h("button", { class: "btn primary", type: "submit" }, "Entrar"),
    h("div", { class: "err", role: "alert" }, error ?? ""),
  );
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    if (input.value.trim()) onSubmit(input.value.trim());
  });
  root.replaceChildren(form);
  input.focus();
}
