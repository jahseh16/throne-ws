import type { ChatLine, VassalRole, WsServerMessage } from "@throne/shared";
import { ApiError, Socket, api, explain } from "./api.js";
import { canSpeak, initialState, reduce, type AppState } from "./model.js";
import { Recorder } from "./ptt.js";
import { forgetToken, saveToken, takeToken } from "./token.js";
import { mountLock, mountShell, type View } from "./ui.js";
import { Speaker } from "./voice.js";

const root = document.getElementById("app") as HTMLElement;

function boot(): void {
  const token = takeToken(location, localStorage, () => history.replaceState(null, "", location.pathname + location.search));
  if (token) start(token);
  else mountLock(root, null, (k) => {
    saveToken(localStorage, k);
    start(k);
  });
}

function start(token: string): void {
  let state: AppState = initialState();
  const speaker = new Speaker();
  const recorder = new Recorder();
  const view: View = {
    speakingId: null,
    voiceOn: true,
    voiceSupported: speaker.supported,
    micSupported: Recorder.supported,
    volume: 0.9,
    spatial: true,
    recording: false,
    busy: false,
  };

  const ui = mountShell(root, {
    select: (id) => {
      state = { ...state, selectedId: id };
      draw();
    },
    setQuery: (q) => {
      state = { ...state, filters: { ...state.filters, query: q } };
      draw();
    },
    setRole: (role: VassalRole | "all") => {
      state = { ...state, filters: { ...state.filters, role } };
      draw();
    },
    toggleOnlySelected: () => {
      state = { ...state, onlySelectedChat: !state.onlySelectedChat };
      draw();
    },
    send: (text) => void send(text),
    setCaptain: (id, on) => {
      api.captain(token, id, on).catch(handleError);
    },
    micDown: () => void micDown(),
    micUp: () => void micUp(),
    toggleVoice: () => {
      view.voiceOn = !view.voiceOn;
      speaker.enabled = view.voiceOn;
      if (!view.voiceOn) speaker.stop();
      draw();
    },
    setVolume: (v) => {
      view.volume = v;
      speaker.volume = v;
      draw();
    },
    toggleSpatial: () => {
      view.spatial = !view.spatial;
      speaker.spatial = view.spatial;
      draw();
    },
    replay: (line: ChatLine) => speaker.replay(line),
    logout: () => {
      forgetToken(localStorage);
      socket.stop();
      location.reload();
    },
  });

  let queued = false;
  function draw(): void {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      ui.update(state, view);
    });
  }

  speaker.onSpeaking = (id) => {
    view.speakingId = id;
    draw();
  };

  // Browsers only allow speech after a user gesture: hold the first lines until then.
  let unlocked = navigator.userActivation?.hasBeenActive ?? false;
  const pending: ChatLine[] = [];
  const unlock = (): void => {
    if (unlocked) return;
    unlocked = true;
    for (const l of pending.splice(0).slice(-2)) speaker.say(l);
  };
  addEventListener("pointerdown", unlock, { once: true });
  addEventListener("keydown", unlock, { once: true });

  const socket = new Socket(token, {
    status: (s) => {
      state = { ...state, connection: s };
      if (s === "unauthorized") {
        socket.stop();
        forgetToken(localStorage);
        mountLock(root, "Esa clave no es válida.", (k) => {
          saveToken(localStorage, k);
          location.reload();
        });
        return;
      }
      draw();
    },
    message: (m: WsServerMessage) => {
      state = reduce(state, m);
      if (m.type === "hello") speaker.audioSource = m.serverTtsEnabled ? (l) => (l.id === undefined ? Promise.resolve(null) : api.tts(token, l.id)) : null;
      if (m.type === "hello") view.voiceSupported = speaker.supported;
      if (m.type === "presence") speaker.listener = state.players.find((p) => p.name.toLowerCase() === state.me?.name.toLowerCase()) ?? null;
      if (m.type === "line" && m.line.kind === "vassal") {
        if (unlocked) speaker.say(m.line);
        else pending.push(m.line);
      }
      draw();
    },
  });

  async function send(text: string): Promise<void> {
    if (!state.selectedId || !canSpeak(state) || view.busy) return;
    view.busy = true;
    draw();
    try {
      await api.say(token, state.selectedId, text);
      ui.clearInput();
    } catch (err) {
      handleError(err);
    } finally {
      view.busy = false;
      draw();
    }
  }

  function handleError(err: unknown): void {
    if (err instanceof ApiError && err.status === 401) {
      forgetToken(localStorage);
      location.reload();
      return;
    }
    ui.toast(explain(err));
  }

  async function micDown(): Promise<void> {
    if (!canSpeak(state) || view.recording || !Recorder.supported) return;
    speaker.stop(); // don't record the vassal's own voice
    view.recording = true;
    draw();
    const problem = await recorder.start(() => void micUp());
    if (problem) {
      view.recording = false;
      ui.toast(problem);
      draw();
    }
  }

  async function micUp(): Promise<void> {
    if (!view.recording) return;
    view.recording = false;
    draw();
    const result = await recorder.stop();
    recorder.release();
    if ("tooShort" in result) return ui.toast("Mantén pulsado mientras hablas.");
    if ("error" in result) return;
    view.busy = true;
    draw();
    try {
      const { text } = await api.stt(token, result.blob);
      if (!text) ui.toast("No te he oído. Prueba otra vez.");
      else if (state.selectedId) await api.say(token, state.selectedId, text.slice(0, 300));
    } catch (err) {
      handleError(err);
    } finally {
      view.busy = false;
      draw();
    }
  }

  // Space = push-to-talk (unless typing in a field).
  addEventListener("keydown", (e) => {
    if (e.code !== "Space" || e.repeat || (e.target as HTMLElement).closest("input, textarea, button")) return;
    e.preventDefault();
    void micDown();
  });
  addEventListener("keyup", (e) => {
    if (e.code === "Space") void micUp();
  });

  draw();
  socket.start();
}

boot();
