# Audio

Every track sounds: audio clips, and the sound of video clips on video tracks (hidden video
tracks too). A muted track is silent; when any track is soloed, only soloed tracks play. Freeze
frames and turned-off clips are silent.

Audio clips always show their waveform. It is worked out the first time a file is used and kept
in the project's cache, so the next time it shows at once.

## A clip's sound

Select clips with sound and open the inspector's **Audio** tab:

- **Volume** in decibels, from -60 (silent) to +24. It can be keyframed.
- **Pan** from left to right. It can be keyframed.
- **Channels:** Stereo, Left only, Right only, Mono (both mixed) or Swap left and right.
- **Stream:** which sound stream of a file that has several.
- **Fades:** a **Fade in** at the clip's start and a **Fade out** at its end, each with a
  **Shape** (Linear, Equal power, Slow start, Fast start or S-curve).

Volume and pan changes are heard at once while playing.

## Linked sound

- **Detach audio** moves the sound of the selected video clips to clips on an audio track, linked
  to the picture. Linked clips move, trim, split and delete together.
- **Link or unlink the selected clips** joins clips so they edit together, or separates them.
- **Crossfade the two selected clips over their overlap** gives two overlapping clips on
  different tracks equal-power fades across the overlap.

These are in the timeline's toolbar.

## Speed and pitch

At any speed other than 1, the sound plays at that speed too. In the **Speed** tab, **Pitch**
chooses **Keep** (the default: the voice stays at its pitch) or **Follow speed** (like a tape
played faster or slower).

## Meters

The meters beside the viewer show the master level while playing, and each track header shows its
own level. They turn red above 0 dB, where the sound would clip.

## Recording a voice-over

The microphone button in the timeline's toolbar opens the voice-over bar. Press **Turn on the
microphone**; your browser asks for permission the first time. Pick the microphone, check its level,
put the playhead where you want to begin and press **Start recording**. After the count-in the
timeline plays and records you; **Stop recording**, or pausing, ends the take.

The take appears as a clip where the playhead was, on an audio track of its own, and as a file in
the media library. One undo takes it away. Recordings are saved in the project while you speak, so
if the tab closes unexpectedly, the take is put back when you open the project again, less its
last two seconds or so. Nothing is uploaded.

Use headphones, so the microphone does not record the timeline as well. Takes are lined up using
the delays your devices report. If yours still land late (wireless headphones often report too
little), raise **Adjust timing** for the next takes.

## Finding beats

Select clips with music and press the metronome button in the timeline's toolbar. Renderly marks
the beats as small ticks at the foot of each clip. They snap like other markers and stay on the
music when you trim the clip or change its speed. **Remove beat markers from the selected clips**
in the command palette takes them away. Very fast music may be marked on every second beat, and
sound without a steady beat is left unmarked.

## Keyframes from a sound

A picture, a text or an effect can move with a sound. Select the clip, right-click the keyframe
diamond of a number (Scale, say) and choose **Keyframes from a sound…**, or run **Make keyframes
from a sound…** from the command palette. Then choose:

- the **Sound**: any clip with sound on this timeline, muted or not;
- what to **Follow**: how loud it is, or its beats;
- the number's value at the quietest and the loudest moment, or between beats and on a beat;
- **Smoothing** for a calmer motion, or how fast a beat's pulse rises and falls.

You get ordinary keyframes for as long as the sound plays, in one undo step; the number keeps its
old value or keyframes everywhere else. They do not follow the sound afterwards: if you move it or
change its speed, make them again.

## Reducing noise

For steady noise such as hiss, hum or a fan. Select a clip and press **Noise** under **Clip effects**
in the inspector's **Audio** tab (or under the track's or the master's effects). Renderly listens to
the sound first, learns what the noise is like from its quiet moments, then adds the effect.

- **Reduction** is how far the noise is turned down. More can make a voice sound thin.
- **Sensitivity** decides what counts as noise. Raise it if noise is left, lower it if the voice
  suffers.

If you trim the clip to another part or change an effect before it, press **Learn the noise again**.
Noise that keeps changing, such as traffic or other voices, is not taken out.

## Turning music down under speech

Select the music and open **Ducking** in the inspector's **Audio** tab. **Duck under speech** finds
when somebody speaks on the other tracks and turns the music down with volume keyframes.

- **Voice** is who to listen to: all other tracks, or one of them. To choose clips, select them and
  press **Use as the voice**, then select the music again. The voice should be a track of speech:
  singing counts as speech too.
- **Amount** is how far the music goes down. **Fade down** ends as the speech starts, and **Fade up**
  begins as it ends. In pauses shorter than **Hold** the music stays down.

The keyframes are like any others, so you can move or change them. Ducking does not follow later
edits: after moving the voice, press **Duck again**. That starts from the volume the clip had before
ducking, with the keyframes it had then, and replaces volume keyframes you changed since. **Remove
ducking** brings the earlier volume back. Nothing is uploaded, and no speech model is needed.

## Loudness

Beside the master meter, the transport shows the loudness of what has played since you pressed
Play: integrated (I), short-term (S), loudness range (LRA) and true peak (TP), as EBU R128
measures them.

The loudness button next to it opens the Loudness window. Pick a target: Streaming (-14 LUFS),
Podcast (-16 LUFS), Broadcast (-23 LUFS), or your own target and true-peak ceiling.

- **Normalise the mix** measures the whole sequence (or the part between the in and out marks)
  and sets one gain on the mix so it lands on the target.
- **Normalise the selected clips** measures each selected clip alone and gives each its own gain,
  under its volume. Use it to even out clips before normalising the mix.

Measuring renders the mix as an export would, in the background, and shows in the jobs list. The
gain is never more than keeps the true peak under the ceiling, so a quiet mix with loud peaks can
land under the target; the window says so. Each normalisation is one undo step, and the clear
buttons take the gain away again. If you change the mix afterwards, normalise again.

## Sample rates

Sound plays and exports at 48 kHz. Files at any rate from 8 to 192 kHz are converted as they play.
A clip whose sound cannot be decoded in this browser shows **No sound**, with the reason in the
media library.
