# Realtime Whisper

Browser app that streams microphone audio to OpenAI's `gpt-realtime-whisper` model and renders the transcript live as you speak.

## Architecture

```
Browser  ──mic──►  AudioWorklet (resample to 24kHz PCM16)
   │
   │  WebSocket: {input_audio_buffer.append, base64 pcm16}
   ▼
Node server (proxy, holds API key)
   │
   │  WebSocket: Authorization: Bearer $OPENAI_API_KEY
   ▼
wss://api.openai.com/v1/realtime?intent=transcription
   │
   │  conversation.item.input_audio_transcription.delta / .completed
   ▼
Server forwards events back to browser → live transcript UI
```

The browser never sees the OpenAI key. Server-side VAD (`server_vad`) decides when an utterance ends and the model emits a `.completed` event.

## Setup

```sh
cp .env.example .env       # then put your real OPENAI_API_KEY in .env
npm install
npm run check
npm start
```

Open http://localhost:3000 and click **Start listening**. Grant mic permission.

## Key files

- `server.js` — Express + WebSocket proxy. Opens an upstream WS to OpenAI, sends a `session.update` configuring `gpt-realtime-whisper`, and pipes events both ways.
- `public/pcm-worklet.js` — `AudioWorkletProcessor` that linearly resamples mic float32 audio to 24kHz, converts to int16, and posts ~100ms chunks to the main thread.
- `public/app.js` — captures mic, runs the worklet, base64-encodes each chunk as `input_audio_buffer.append`, and renders the streamed `delta` / `completed` transcript events.
- `public/index.html` — minimal dark UI.

## Notes

- Audio format is mono 24 kHz PCM16, base64 in the `audio` field of `input_audio_buffer.append`.
- Partial deltas are keyed by `item_id` so concurrent VAD segments don't collide.
- Pricing at the time of writing: $0.017 per minute of audio.
