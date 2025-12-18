import "dotenv/config";
import { GoogleGenAI, Modality } from '@google/genai';
import mic from 'mic';
import Speaker from 'speaker';
import { spawn } from 'child_process';
import { appendFileSync, writeFileSync, mkdirSync, existsSync } from 'fs';
import { join } from 'path';

// =============================================================================
// CONFIGURATION
// =============================================================================

const config = {
  sourceLanguage: 'Portuguese Brazil',
  targetLanguage: 'English US',
  voiceName: 'Puck',
  // Audio output: null = default speaker, or device index like "4" for VB-Cable
  // Run: ffmpeg -f avfoundation -list_devices true -i "" 2>&1 | grep audio
  audioOutputDevice: null,
  logsDir: 'logs',
};

const SAMPLE_RATE_IN = 16000;
const SAMPLE_RATE_OUT = 24000;

// =============================================================================
// LOGGING
// =============================================================================

function getLogFilename() {
  const now = new Date();
  const date = now.toISOString().split('T')[0];
  const time = now.toTimeString().split(' ')[0].replace(/:/g, '-');
  const logsDir = join(process.cwd(), config.logsDir);
  if (!existsSync(logsDir)) mkdirSync(logsDir, { recursive: true });
  return join(logsDir, `speaker-${date}_${time}.log`);
}

const logFile = getLogFilename();
writeFileSync(logFile, `# Speaker Log\n# ${new Date().toISOString()}\n# ${config.sourceLanguage} → ${config.targetLanguage}\n${'─'.repeat(60)}\n\n`);

function log(type, text) {
  const timestamp = new Date().toLocaleTimeString();
  appendFileSync(logFile, `[${timestamp}] [${type}] ${text}\n`);
}

// =============================================================================
// GEMINI LIVE API
// =============================================================================

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const systemInstruction = `You are a real-time interpreter. Translate spoken ${config.sourceLanguage} to ${config.targetLanguage}.

CRITICAL RULES:
- ONLY output the translated speech - nothing else
- Do NOT explain, think out loud, or add commentary
- Do NOT repeat the original text
- Translate directly and immediately
- Keep the same tone and emotion as the speaker
- For names and technical terms, keep them unchanged

Be fast and natural. Act as an invisible interpreter.`;

const aiConfig = {
  responseModalities: [Modality.AUDIO],
  speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: config.voiceName } } },
  systemInstruction,
  // Enable transcriptions from Gemini
  inputAudioTranscription: {},
  outputAudioTranscription: {},
};

// =============================================================================
// AUDIO OUTPUT
// =============================================================================

function createFFmpegOutput(deviceIndex) {
  const ffmpeg = spawn('ffmpeg', [
    '-f', 's16le', '-ar', String(SAMPLE_RATE_OUT), '-ac', '1', '-i', 'pipe:0',
    '-f', 'audiotoolbox', '-audio_device_index', deviceIndex, '-'
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  ffmpeg.stderr.on('data', () => {});
  return ffmpeg.stdin;
}

function createSpeakerOutput() {
  return new Speaker({ channels: 1, bitDepth: 16, sampleRate: SAMPLE_RATE_OUT });
}

// =============================================================================
// MAIN
// =============================================================================

async function main() {
  const audioQueue = [];
  const responseQueue = [];
  let output = null;
  
  // Accumulate transcriptions until turn complete
  let inputBuffer = "";
  let outputBuffer = "";

  console.log(`📝 Logging to: ${logFile}`);

  async function waitMessage() {
    while (responseQueue.length === 0) await new Promise(r => setImmediate(r));
    return responseQueue.shift();
  }

  async function messageLoop() {
    while (true) {
      const msg = await waitMessage();
      const content = msg.serverContent;
      if (!content) continue;
      
      if (content.interrupted) { audioQueue.length = 0; continue; }
      
      // Handle audio output
      for (const part of content.modelTurn?.parts || []) {
        if (part.inlineData?.data) audioQueue.push(Buffer.from(part.inlineData.data, 'base64'));
      }
      
      // Accumulate transcriptions
      if (content.inputTranscription?.text) {
        inputBuffer += content.inputTranscription.text;
      }
      if (content.outputTranscription?.text) {
        // When first output arrives, flush input immediately
        if (outputBuffer === "" && inputBuffer.trim().length > 2) {
          console.log(`🗣️ ${inputBuffer.trim()}`);
          log('YOU', inputBuffer.trim());
        }
        outputBuffer += content.outputTranscription.text;
      }
      
      // On turn complete, flush translation
      if (content.turnComplete) {
        if (outputBuffer.trim().length > 2) {
          console.log(`   → ${outputBuffer.trim()}`);
          log('TRANSLATION', outputBuffer.trim());
          console.log('');
          appendFileSync(logFile, '\n');
        }
        inputBuffer = "";
        outputBuffer = "";
      }
    }
  }

  async function playbackLoop() {
    while (true) {
      if (audioQueue.length === 0) {
        if (output && !config.audioOutputDevice) { output.end(); output = null; }
        await new Promise(r => setImmediate(r));
      } else {
        if (!output) {
          output = config.audioOutputDevice ? createFFmpegOutput(config.audioOutputDevice) : createSpeakerOutput();
        }
        await new Promise(r => output.write(audioQueue.shift(), r));
      }
    }
  }

  messageLoop();
  playbackLoop();

  const session = await ai.live.connect({
    model: 'gemini-2.5-flash-native-audio-preview-12-2025',
    config: aiConfig,
    callbacks: {
      onopen: () => console.log('✅ Connected to Gemini Live API'),
      onmessage: (msg) => responseQueue.push(msg),
      onerror: (e) => console.error('❌ Error:', e.message),
      onclose: (e) => console.log('🔌 Closed:', e.reason),
    },
  });

  const micInstance = mic({ rate: String(SAMPLE_RATE_IN), bitwidth: '16', channels: '1' });
  micInstance.getAudioStream().on('data', (data) => {
    session.sendRealtimeInput({ audio: { data: data.toString('base64'), mimeType: `audio/pcm;rate=${SAMPLE_RATE_IN}` } });
  });
  micInstance.start();

  const outputName = config.audioOutputDevice ? `Device ${config.audioOutputDevice}` : 'Default Speaker';
  console.log(`
╔══════════════════════════════════════════════════════════╗
║          🗣️ Real-time Voice Translator                   ║
╠══════════════════════════════════════════════════════════╣
║  ${config.sourceLanguage.padEnd(20)} → ${config.targetLanguage.padEnd(20)} ║
║  🔊 Output: ${outputName.padEnd(42)}║
╚══════════════════════════════════════════════════════════╝
`);
  console.log('🎤 Speak now... (Ctrl+C to stop)\n' + '─'.repeat(60));
}

main().catch(console.error);
