// English messages: recording a voice-over (S8.4). Keys start with "voiceOver.".

export const voiceOver = {
  "voiceOver.title": "Voice-over",
  "voiceOver.close": "Close voice-over",
  "voiceOver.intro":
    "Record your voice while the timeline plays. The recording stays on this device.",
  "voiceOver.headphones": "Use headphones, so the microphone does not hear the timeline.",
  "voiceOver.microphone": "Microphone",
  "voiceOver.level": "Microphone level",
  "voiceOver.countIn": "Count-in",
  "voiceOver.countIn.off": "Off",
  "voiceOver.countIn.seconds": "{seconds} s",
  "voiceOver.trim": "Adjust timing",
  "voiceOver.trim.hint":
    "Takes are lined up by the delays your devices report. If yours still land late, raise this.",
  "voiceOver.asking": "Waiting for the microphone. Your browser may be asking for permission.",
  "voiceOver.counting": "Recording starts in {seconds}",
  "voiceOver.recording": "Recording voice-over",
  "voiceOver.saving": "Saving the take",
  "voiceOver.device.default": "System default",
  "voiceOver.device.unnamed": "Microphone {n}",
  "voiceOver.track": "Voice-over",
  "voiceOver.takeName": "Voice-over {n}",
  "voiceOver.undo": "Record voice-over",
  "voiceOver.recovered": {
    one: "A voice-over take that was cut short was put back on the timeline.",
    other: "{count} voice-over takes that were cut short were put back on the timeline.",
  },
  "voiceOver.lost.kept": "The microphone was disconnected. What was recorded is on the timeline.",
  "voiceOver.error.refused":
    "The browser did not allow the microphone. Allow it in the site settings beside the address, then try again.",
  "voiceOver.error.missing": "No microphone was found. Connect one and try again.",
  "voiceOver.error.busy":
    "The microphone could not be started. Another program may be using it; close that and try again.",
  "voiceOver.error.lost": "The microphone was disconnected. Connect one and try again.",
  "voiceOver.error.unsupported": "This browser cannot record from a microphone.",
  "voiceOver.error.other": "The microphone could not be started: {reason}",
  "voiceOver.error.preview": "The preview is not ready yet. Try again in a moment.",
  "voiceOver.error.readOnly": "This project is open for editing in another tab.",
  "voiceOver.error.sequence": "There is no timeline to record on.",
  "voiceOver.error.empty": "Nothing was recorded.",
  "voiceOver.error.writing":
    "Recording stopped because the take could not be written ({reason}). What was written before is kept.",
  "voiceOver.error.landing":
    "The take could not be put on the timeline ({reason}). It is kept, and is added when you open the project again.",
} as const;
