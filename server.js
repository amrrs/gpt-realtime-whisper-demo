import "dotenv/config";
import express from "express";
import http from "http";
import { WebSocketServer, WebSocket } from "ws";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const PORT = process.env.PORT || 3000;
const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
if (!OPENAI_API_KEY) {
  console.error("Missing OPENAI_API_KEY in environment (.env)");
  process.exit(1);
}

const app = express();
app.use(express.static(path.join(__dirname, "public")));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

// `intent=transcription` opts into a transcription-typed session — without
// it the realtime endpoint creates a speech-to-speech session that emits
// response.* events instead of input_audio_transcription.delta.
const OPENAI_URL =
  "wss://api.openai.com/v1/realtime?intent=transcription";

const ts = () => new Date().toISOString().slice(11, 23);

wss.on("connection", (client) => {
  console.log(`[${ts()}] [client] connected`);

  const upstream = new WebSocket(OPENAI_URL, {
    headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
  });

  // Forward a synthetic log line to the browser UI so the user can see
  // server-side activity in the on-screen log panel.
  const sendLog = (msg) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(JSON.stringify({ type: "proxy.log", message: msg }));
    }
  };

  let upstreamReady = false;
  const pending = [];

  upstream.on("open", () => {
    console.log(`[${ts()}] [openai] connected`);
    sendLog("upstream connected to OpenAI");
    upstream.send(
      JSON.stringify({
        type: "session.update",
        session: {
          type: "transcription",
          audio: {
            input: {
              format: { type: "audio/pcm", rate: 24000 },
              transcription: {
                model: "gpt-realtime-whisper",
                language: "en",
              },
            },
          },
        },
      })
    );
    upstreamReady = true;
    while (pending.length) upstream.send(pending.shift());
  });

  upstream.on("message", (data) => {
    const raw = data.toString();
    // Cheap peek at event type for server console — full event still goes
    // to the browser unchanged.
    try {
      const evt = JSON.parse(raw);
      if (evt.type && !evt.type.endsWith(".delta")) {
        console.log(`[${ts()}] [openai] ${evt.type}`);
      }
      if (evt.type === "error") {
        console.log(`[${ts()}] [openai] error:`, JSON.stringify(evt.error));
      }
    } catch {}
    if (client.readyState === WebSocket.OPEN) client.send(raw);
  });

  upstream.on("close", (code, reason) => {
    console.log(`[${ts()}] [openai] closed`, code, reason.toString());
    sendLog(`upstream closed (${code})`);
    if (client.readyState === WebSocket.OPEN) client.close();
  });

  upstream.on("error", (err) => {
    console.error(`[${ts()}] [openai] error`, err.message);
    sendLog(`upstream error: ${err.message}`);
  });

  client.on("message", (data) => {
    const payload = data.toString();
    if (upstreamReady) upstream.send(payload);
    else pending.push(payload);
  });

  client.on("close", () => {
    console.log(`[${ts()}] [client] disconnected`);
    if (upstream.readyState === WebSocket.OPEN) upstream.close();
  });
});

server.listen(PORT, () => {
  console.log(`Realtime Whisper app listening on http://localhost:${PORT}`);
});
