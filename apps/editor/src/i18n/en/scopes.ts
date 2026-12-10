// English messages: the scopes panel and the viewer's magnifier (S6.4). Keys start with "scopes.".

export const scopes = {
  "scopes.title": "Scopes",
  "scopes.choose": "Scopes to show",
  "scopes.none": "Choose a scope above.",
  "scopes.waiting": "The scopes show once the viewer is ready.",
  "scopes.histogram": "Histogram",
  "scopes.histogram.label":
    "Histogram: how many pixels have each level of red, green, blue and brightness, dark on the left",
  "scopes.waveform": "Waveform",
  "scopes.waveform.label":
    "Waveform: the brightness of each column of the picture, from 0 at the bottom to 100 at the top",
  "scopes.parade": "RGB parade",
  "scopes.parade.label":
    "RGB parade: the red, green and blue waveforms side by side, from 0 at the bottom to 100 at the top",
  "scopes.vectorscope": "Vectorscope",
  "scopes.vectorscope.label":
    "Vectorscope: the hue and saturation of the picture's colours, grey in the centre, with the colour targets and the skin tone line",
  "scopes.resize": "Resize the scopes",
  "scopes.approximate":
    "This graphics processor cannot add up 32-bit numbers, so very dense areas of the scopes are approximate.",
  "scopes.magnifier.value": "R {r} G {g} B {b} · luma {y}",
  "scopes.magnifier.pixel": "Pixel {x}, {y}",
  "scopes.magnifier.label": "Magnifier: the pixel under the pointer",
} as const;
