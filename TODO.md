- TEST THE AUDIO ROUTING WITH A REAL MEETING AT MACOS:

```
YOU (mic) → speaker.js → VB-Cable → Meeting (your mic)
THEM → BlackHole → listener.js → Subtitles
```

1. `brew install blackhole-2ch` + download VB-Cable from vb-audio.com
2. **Multi-Output Device**: Audio MIDI Setup → + → Create Multi-Output → check BlackHole 2ch + Headphones → name "Meeting + Capture"
3. **Meeting settings**: Mic = VB-Cable, Speaker = Meeting + Capture
4. **Run**: `npm run speaker` (audioOutputDevice: "4" for VB-Cable) + `npm run listen -- -d <blackhole-index>`

Toggle Real Voice
- **Aggregate Device**: Audio MIDI Setup → Create Aggregate with Real Mic + VB-Cable; stop speaker.js = real voice, run = translation
- **macOS Shortcut**: System Settings → Keyboard → Shortcuts to switch input devices

---

- can we make it faster somwhow?
- better UI/UX?
- more features?