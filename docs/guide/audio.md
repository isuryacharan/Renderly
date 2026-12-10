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

## Sample rates

Sound plays and exports at 48 kHz. Files at any rate from 8 to 192 kHz are converted as they play.
A clip whose sound cannot be decoded in this browser shows **No sound**, with the reason in the
media library.
