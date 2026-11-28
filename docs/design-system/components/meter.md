# Level meter

A level meter shows how loud sound is, as it plays. It is a level, not a status: it never stands
for success, warning or failure.

- A horizontal bar on a `groove` track. The scale runs from -60 dB (silence) to +6 dB.
- The bar is `meter` up to -6 dB, `meter-hot` from -6 dB to 0 dB, and `danger` above 0 dB, where
  the sound clips. After a peak above 0 dB a 2px `danger` mark stays lit at the end for a moment.
- The level falls back at a steady 24 dB a second, so short peaks stay readable.
- The master meter in the viewer's transport bar has two bars, left above right. Each sounding
  track has a 2px meter along the bottom of its header.
- Meters are drawn on a canvas, redrawn only when the level changes. The canvas has an accessible
  name ("Master level, left and right", "A1 level").

## In code

- **Drawing**: `drawMeter` and `attachMeter` in `apps/editor/src/viewer/meters.ts`; colours from
  `packages/ui/src/tokens.ts` (`meter`, `meterHot`, `danger`, `groove`)
- **React**: `LevelMeter` in `apps/editor/src/viewer/LevelMeter.tsx`
