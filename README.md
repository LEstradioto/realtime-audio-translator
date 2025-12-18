# Real-time Audio Translator (its under development)

This is an experiment for real-time translation using the new Gemini API. It is actually quite good!

## What's the idea?

Basically, talk to people who speak different languages without the awkward pauses.

- **You talk** → gets translated → plays as audio (gemini native api) → they hear you in their language
- **They talk** → you see translated subtitles

For this to work on virtual meetings, would need to setup virtual audio cable thing like **VB-Cable** or **BlackHole-2ch**

1. Send your translated voice to the virtual cable
2. Set that as your mic in Zoom/Meet/whatever
3. Capture their audio from another virtual device
4. Everyone's happy!

## Requirements

- Node.js 18+, ffmpeg (`brew install ffmpeg`)
- `.env` with `GEMINI_API_KEY` and `GROQ_API_KEY`

## Usage

```bash
npm run speaker              # Speak and hear translation
npm run listen -- -d 3       # Listen to device 3, show subtitles
```

List audio devices: `ffmpeg -f avfoundation -list_devices true -i ""`

## Notes
- Expect latency, but should be generally around 3 seconds, which is acceptable for casual conversations (this depends on multiple things: network, Gemini response time, audio chunk size, etc.)
- Do not know the costs yet, shouldnt be higher but... need to test more