const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const clearBtn = document.getElementById("clearBtn");
const statusEl = document.getElementById("status");
const transcriptEl = document.getElementById("transcript");
const finalEl = transcriptEl.querySelector(".final");
const partialEl = document.getElementById("partial");
const logsEl = document.getElementById("logs");

let ws = null;
let audioCtx = null;
let micStream = null;
let workletNode = null;
let micSource = null;
let chunksSent = 0;

// Partial transcripts keyed by item_id so concurrent VAD segments stay
// separate while they stream in.
const partials = new Map();

function setStatus(text, live = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle("live", live);
}

function log(kind, value, isError = false) {
  const row = document.createElement("div");
  row.className = "log-row" + (isError ? " err" : "");
  const t = new Date().toISOString().slice(11, 23);
  row.innerHTML = `<span class="t">${t}</span><span class="k"></span><span class="v"></span>`;
  row.children[1].textContent = kind;
  row.children[2].textContent = value || "";
  logsEl.appendChild(row);
  // Trim old rows so the log doesn't grow unbounded.
  while (logsEl.childElementCount > 400) logsEl.removeChild(logsEl.firstChild);
  logsEl.scrollTop = logsEl.scrollHeight;
}

function bufferToBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(bin);
}

function renderPartial() {
  partialEl.textContent = Array.from(partials.values()).join(" ");
  transcriptEl.scrollTop = transcriptEl.scrollHeight;
}

function handleServerEvent(evt) {
  // Surface every event type in the log panel, with a compact preview.
  const preview =
    evt.type?.endsWith(".delta") && evt.delta
      ? JSON.stringify(evt.delta)
      : evt.transcript
        ? JSON.stringify(evt.transcript)
        : evt.error
          ? evt.error.message || JSON.stringify(evt.error)
          : evt.message || "";
  const isErr = evt.type === "error" || evt.type === "proxy.error";
  log(evt.type || "(no type)", preview, isErr);

  switch (evt.type) {
    case "session.created":
    case "transcription_session.created":
      setStatus("session ready", true);
      break;
    case "session.updated":
    case "transcription_session.updated":
      setStatus("listening…", true);
      break;

    // Both legacy and GA delta/completed names are forwarded to be safe.
    case "conversation.item.input_audio_transcription.delta":
    case "conversation.item.audio_transcription.delta": {
      const prev = partials.get(evt.item_id) || "";
      partials.set(evt.item_id, prev + (evt.delta || ""));
      renderPartial();
      break;
    }
    case "conversation.item.input_audio_transcription.completed":
    case "conversation.item.audio_transcription.completed": {
      partials.delete(evt.item_id);
      const text = (evt.transcript || "").trim();
      if (text) finalEl.textContent += (finalEl.textContent ? " " : "") + text;
      renderPartial();
      break;
    }

    case "input_audio_buffer.speech_started":
      setStatus("speaking…", true);
      break;
    case "input_audio_buffer.speech_stopped":
      setStatus("processing…", true);
      break;

    case "error":
    case "proxy.error":
      console.error("server error:", evt);
      setStatus("error: " + (evt.error?.message || evt.message || "unknown"));
      break;
    default:
      break;
  }
}

async function start() {
  startBtn.disabled = true;
  setStatus("requesting mic…");
  log("ui", "start clicked");

  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (err) {
    setStatus("mic denied: " + err.message);
    log("mic", err.message, true);
    startBtn.disabled = false;
    return;
  }

  setStatus("connecting…");
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(`${proto}//${location.host}/ws`);
  ws.binaryType = "arraybuffer";

  ws.addEventListener("open", async () => {
    log("ws", "connected to proxy");
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    log("audio", `ctx sampleRate=${audioCtx.sampleRate}`);
    await audioCtx.audioWorklet.addModule("/pcm-worklet.js");
    micSource = audioCtx.createMediaStreamSource(micStream);
    workletNode = new AudioWorkletNode(audioCtx, "pcm-worklet");
    chunksSent = 0;
    workletNode.port.onmessage = (e) => {
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      ws.send(
        JSON.stringify({
          type: "input_audio_buffer.append",
          audio: bufferToBase64(e.data),
        })
      );
      chunksSent++;
      // Log a heartbeat every ~1s of audio (10 chunks * 100ms) so the panel
      // shows activity without drowning in entries.
      if (chunksSent % 10 === 0) log("audio", `sent ${chunksSent} chunks`);
    };
    micSource.connect(workletNode);
    const sink = audioCtx.createGain();
    sink.gain.value = 0;
    workletNode.connect(sink).connect(audioCtx.destination);

    stopBtn.disabled = false;
    setStatus("listening…", true);
  });

  ws.addEventListener("message", (e) => {
    try {
      handleServerEvent(JSON.parse(e.data));
    } catch (err) {
      log("ws", "bad message: " + err.message, true);
    }
  });

  ws.addEventListener("close", () => {
    log("ws", "closed");
    setStatus("disconnected");
    cleanup();
  });

  ws.addEventListener("error", () => {
    log("ws", "connection error", true);
    setStatus("connection error");
  });
}

function cleanup() {
  if (workletNode) { try { workletNode.disconnect(); } catch {} workletNode = null; }
  if (micSource) { try { micSource.disconnect(); } catch {} micSource = null; }
  if (audioCtx) { audioCtx.close().catch(() => {}); audioCtx = null; }
  if (micStream) { micStream.getTracks().forEach((t) => t.stop()); micStream = null; }
  startBtn.disabled = false;
  stopBtn.disabled = true;
}

function stop() {
  log("ui", "stop clicked");
  if (ws && ws.readyState === WebSocket.OPEN) ws.close();
  cleanup();
  setStatus("idle");
}

startBtn.addEventListener("click", start);
stopBtn.addEventListener("click", stop);
clearBtn.addEventListener("click", () => {
  finalEl.textContent = "";
  partials.clear();
  renderPartial();
  logsEl.innerHTML = "";
});
