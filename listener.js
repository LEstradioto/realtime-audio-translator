#!/usr/bin/env node
/**
 * Fast Listener - Real-time transcription + translation with whisper-flow segments
 * Usage: node listener.js -d <device-index>
 */

import "dotenv/config";
import Groq from "groq-sdk";
import { writeFileSync, appendFileSync, mkdirSync, existsSync } from "fs";
import { join } from "path";
import { AudioCapture, createSession, shouldCloseSegment, resetSession, pcmToWav, normalizeText, isSilentBuffer, SAMPLE_RATE } from "./audio-stream.js";

// =============================================================================
// CONFIGURATION
// =============================================================================

const config = {
  source: "en",
  target: "pt-BR",
  logsDir: "logs",
};

const MAX_CONTEXT_LINES = 8;

// =============================================================================
// CLI
// =============================================================================

function parseArgs() {
  const args = process.argv.slice(2);
  let device = "";
  
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-d" || args[i] === "--device") device = args[++i] || "";
    if (args[i] === "-s" || args[i] === "--source") config.source = args[++i] || config.source;
    if (args[i] === "-t" || args[i] === "--target") config.target = args[++i] || config.target;
    if (args[i] === "-h" || args[i] === "--help") {
      console.log(`
👂 Fast Listener - Transcription + translation with whisper-flow segments

Usage: node listener.js -d <device-index> [options]

Options:
  -d, --device <index>   Audio input device (required)
  -s, --source <lang>    Source language (default: en)
  -t, --target <lang>    Target language (default: pt-BR)

List devices: ffmpeg -f avfoundation -list_devices true -i ""
      `);
      process.exit(0);
    }
  }
  
  if (!device) { console.error("❌ --device required. Use -h for help."); process.exit(1); }
  return device;
}

// =============================================================================
// LOGGING
// =============================================================================

function getLogFilename() {
  const now = new Date();
  const date = now.toISOString().split('T')[0];
  const time = now.toTimeString().split(' ')[0].replace(/:/g, '-');
  const logsDir = join(process.cwd(), config.logsDir);
  if (!existsSync(logsDir)) mkdirSync(logsDir, { recursive: true });
  return join(logsDir, `listener-${date}_${time}.log`);
}

// =============================================================================
// TRANSLATION
// =============================================================================

const contextHistory = [];

async function translate(text, geminiKey) {
  let contextPrompt = "";
  if (contextHistory.length > 0) {
    contextPrompt = `\nPrevious: ${contextHistory.slice(-MAX_CONTEXT_LINES).map(c => `"${c.translation}"`).join(" ")}\n\n`;
  }

  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${geminiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `Translate ${config.source} to ${config.target}. Output ONLY translation:${contextPrompt}"${text}"` }] }],
        generationConfig: { temperature: 0.1, maxOutputTokens: 200 }
      })
    }
  );
  const data = await response.json();
  return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || text;
}

// =============================================================================
// MAIN
// =============================================================================

async function main() {
  const device = parseArgs();
  const groqKey = process.env.GROQ_API_KEY;
  const geminiKey = process.env.GEMINI_API_KEY;
  
  if (!groqKey) { console.error("❌ GROQ_API_KEY not set"); process.exit(1); }
  if (!geminiKey) { console.error("❌ GEMINI_API_KEY not set"); process.exit(1); }

  const logFile = getLogFilename();
  writeFileSync(logFile, `# Listener Log\n# ${new Date().toISOString()}\n# ${config.source} → ${config.target}\n${'─'.repeat(60)}\n\n`);

  console.log(`
╔══════════════════════════════════════════════════════════╗
║          👂 Fast Listener (whisper-flow)                 ║
╠══════════════════════════════════════════════════════════╣
║  ${config.source.padEnd(10)} → ${config.target.padEnd(38)} ║
║  🎤 Device: ${device.padEnd(42)}║
║  📝 Log: ${logFile.split('/').pop().padEnd(45)}║
╚══════════════════════════════════════════════════════════╝
`);

  const groq = new Groq({ apiKey: groqKey });
  const capture = new AudioCapture();
  const session = createSession();

  let isProcessing = false;
  let lastOutputText = "";
  let pendingTranslation = null;  // Track pending partial for finalization

  async function processAudio(chunk, silenceDuration) {
    session.window.push(chunk);
    if (isProcessing) return;
    
    const windowBuffer = Buffer.concat(session.window);
    
    // If extended silence and we have a pending partial, finalize it
    if (silenceDuration > 1500 && pendingTranslation) {
      console.log(`\r\x1b[K${pendingTranslation} \x1b[32m✓\x1b[0m`);
      session.finalizedTexts.add(normalizeText(pendingTranslation));
      
      const timestamp = new Date().toLocaleTimeString();
      appendFileSync(logFile, `[${timestamp}] → ${pendingTranslation}\n\n`);
      
      pendingTranslation = null;
      lastOutputText = "";
      resetSession(session);
      return;
    }
    
    // Skip if buffer is mostly silence (prevents hallucinations)
    if (isSilentBuffer(windowBuffer)) {
      if (silenceDuration > 2000) resetSession(session);
      return;
    }
    
    isProcessing = true;
    const startTime = Date.now();

    try {
      const wav = pcmToWav(windowBuffer, SAMPLE_RATE);
      const file = new File([new Uint8Array(wav)], "audio.wav", { type: "audio/wav" });

      const result = await groq.audio.transcriptions.create({
        file, model: "whisper-large-v3-turbo", language: config.source, response_format: "text"
      });

      const text = String(result).trim();
      const normalized = normalizeText(text);
      const { close } = shouldCloseSegment(text, session, silenceDuration);

      if (text.length > 3) {
        const translation = await translate(text, geminiKey);
        const elapsed = Date.now() - startTime;
        const normalizedTranslation = normalizeText(translation);

        if (normalizedTranslation !== normalizeText(lastOutputText) && !session.finalizedTexts.has(normalizedTranslation)) {
          if (close) {
            console.log(`\r\x1b[K${translation} \x1b[32m✓\x1b[0m \x1b[2m(${elapsed}ms)\x1b[0m`);
            session.finalizedTexts.add(normalizedTranslation);
            contextHistory.push({ source: text, translation });
            if (contextHistory.length > MAX_CONTEXT_LINES) contextHistory.shift();
            
            const timestamp = new Date().toLocaleTimeString();
            appendFileSync(logFile, `[${timestamp}] ${text}\n          → ${translation}\n\n`);
            pendingTranslation = null;
          } else {
            process.stdout.write(`\r\x1b[K\x1b[2m${translation}...\x1b[0m`);
            pendingTranslation = translation;  // Track for potential finalization
          }
          lastOutputText = translation;
        }
      }

      session.prevText = normalized;
      if (close) { resetSession(session); pendingTranslation = null; }

    } catch (err) {
      if (!err.message?.includes("too short")) console.error("\n❌", err.message);
    }

    isProcessing = false;
  }

  capture.start(device, processAudio);

  process.on("SIGINT", () => {
    console.log(`\n👋 Stopped. Log: ${logFile}`);
    capture.stop();
    process.exit(0);
  });

  console.log("✨ Listening... (Ctrl+C to stop)");
  console.log("   Partial in gray, final with ✓\n" + "─".repeat(60));

  await new Promise(() => {});
}

main();
