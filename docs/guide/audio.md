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
