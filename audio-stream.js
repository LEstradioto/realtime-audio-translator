/**
 * Shared audio streaming with whisper-flow segment detection
 * Used by both listener.js and speaker.js
 */

import { spawn } from "child_process";

// =============================================================================
// CONFIGURATION
// =============================================================================

export const SAMPLE_RATE = 16000;
const STREAMING_CHUNK_MS = 2000;
const MIN_CHUNK_MS = 800;
const MIN_CHUNK_SIZE = (SAMPLE_RATE * 2 * MIN_CHUNK_MS) / 1000;
const MAX_WINDOW_MS = 15000;
const MAX_WINDOW_SIZE = (SAMPLE_RATE * 2 * MAX_WINDOW_MS) / 1000;
const SAME_OUTPUT_THRESHOLD = 2;
const SILENCE_THRESHOLD = 400;
const SILENCE_DURATION_MS = 1200;

// =============================================================================
// SESSION (whisper-flow style)
// =============================================================================

export function createSession() {
  return {
    window: [],
    prevText: "",
    sameOutputCount: 0,
    lastSoundTime: Date.now(),
    finalizedTexts: new Set(),
  };
}

export function getWindowSize(session) {
  return session.window.reduce((acc, buf) => acc + buf.length, 0);
}

export function shouldCloseSegment(currentText, session, silenceDuration) {
  const normalized = normalizeText(currentText);
  
  // 1. Same output detection
  if (normalized === session.prevText && normalized.length > 0) {
    session.sameOutputCount++;
    if (session.sameOutputCount >= SAME_OUTPUT_THRESHOLD) {
      return { close: true, reason: "same_output" };
    }
  } else {
    session.sameOutputCount = 0;
  }

  // 2. Silence detection - CLOSE if we have content and silence
  if (silenceDuration >= SILENCE_DURATION_MS && getWindowSize(session) > MIN_CHUNK_SIZE) {
    return { close: true, reason: "silence" };
  }

  // 3. Max window size
  if (getWindowSize(session) >= MAX_WINDOW_SIZE) {
    return { close: true, reason: "max_size" };
  }

  return { close: false, reason: "" };
}
// Check if audio buffer is mostly silence
export function isSilentBuffer(buffer, threshold = SILENCE_THRESHOLD) {
  return calculateRMS(buffer) < threshold;
}

export function resetSession(session) {
  session.window = [];
  session.sameOutputCount = 0;
  session.prevText = "";
}

// =============================================================================
// AUDIO CAPTURE (ffmpeg)
// =============================================================================

export class AudioCapture {
  constructor() {
    this.process = null;
    this.buffer = Buffer.alloc(0);
    this.lastSoundTime = Date.now();
    this.onData = null;
    this.streamTimer = null;
  }

  start(deviceIndex, onData) {
    this.onData = onData;
    this.buffer = Buffer.alloc(0);
    this.lastSoundTime = Date.now();

    this.process = spawn("ffmpeg", [
      "-f", "avfoundation", "-i", `none:${deviceIndex}`,
      "-ar", String(SAMPLE_RATE), "-ac", "1", "-f", "s16le", "-loglevel", "error", "-"
    ]);

    this.process.stdout?.on("data", (data) => {
      this.buffer = Buffer.concat([this.buffer, data]);
      if (calculateRMS(data) > SILENCE_THRESHOLD) {
        this.lastSoundTime = Date.now();
      }
    });

    this.streamTimer = setInterval(() => {
      if (this.buffer.length >= MIN_CHUNK_SIZE) {
        const chunk = this.buffer;
        this.buffer = Buffer.alloc(0);
        this.onData?.(chunk, Date.now() - this.lastSoundTime);
      }
    }, STREAMING_CHUNK_MS);

    this.process.stderr?.on("data", (data) => {
      const msg = data.toString().trim();
      if (msg) console.error("🎤", msg);
    });
  }

  stop() {
    if (this.streamTimer) clearInterval(this.streamTimer);
    this.process?.kill("SIGTERM");
  }
}

// =============================================================================
// UTILITIES
// =============================================================================

export function calculateRMS(buffer) {
  if (buffer.length < 2) return 0;
  let sum = 0;
  for (let i = 0; i < buffer.length - 1; i += 2) {
    const sample = buffer.readInt16LE(i);
    sum += sample * sample;
  }
  return Math.sqrt(sum / (buffer.length / 2));
}

export function pcmToWav(pcm, sampleRate = SAMPLE_RATE) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function normalizeText(text) {
  return text.toLowerCase().replace(/[^\w\s]/g, "").trim();
}
