# Preview footage and previews: credits and licences

This folder is **not** covered by Renderly's Apache-2.0 licence. It holds the footage the app's
own packs are previewed on, and the stills and looping previews made from it. They are used only
as previews, always with an effect or transition applied (AGENTS.md, "Dependencies and licences").

- `footage/`: short clips from Pixabay, cut to 4 seconds and scaled to 480×270 at 30 fps without
  sound (`ffmpeg -ss <start> -t 4 -an -vf scale=480:270,fps=30 -c:v libx264 -crf 27`). They show
  no recognisable faces, logos or brands.
- `items/<pack>@<version>/<item>.webm` and `.webp`: an animated preview and a still of each item,
  rendered from the footage by `scripts/make-pack-previews.mjs` with the app's compositor.

All the footage is used under the
[Pixabay Content License](https://pixabay.com/service/license-summary/): free to use, no
attribution required (it is given here anyway), not to be sold or redistributed on its own.

| File | Source | Author | Licence | Cut from |
|---|---|---|---|---|
| `footage/mountain-lake.mp4` | https://pixabay.com/videos/mountains-lake-autumn-188595/ | Kanenori | Pixabay Content License | 2 s |
| `footage/pottery-hands.mp4` | https://pixabay.com/videos/potters-hands-art-pot-ceramic-45457/ | Josh_Malic | Pixabay Content License | 6 s |
| `footage/city-night.mp4` | https://pixabay.com/videos/night-city-architecture-cityscape-30154/ | bellergy | Pixabay Content License | 3 s |
| `footage/ocean-waves.mp4` | https://pixabay.com/videos/sea-ocean-wave-beach-blue-nature-24216/ | javlemus | Pixabay Content License | 5 s |
| `footage/white-blossoms.mp4` | https://pixabay.com/videos/snowball-flower-white-spherical-168572/ | NickyPe | Pixabay Content License | 2 s |

The previews in `items/` are made from these clips and carry the same licence and credits.
