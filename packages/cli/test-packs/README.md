# Test packs for the registry checks

Packs the registry's checks are tested with (`packages/cli/src/registry.test.ts` and the
"registry" browser scenario). They are fixtures, never published anywhere real.

- `warm-pulse`: a correct community effect. Every check passes; the end-to-end scenario publishes
  it to a local CDN and installs it from the in-app store.
- `ghost-trails`: breaks determinism. It discards dark pixels, so they keep whatever the output
  picture held before: the previous frame after playing, nothing on a cold render.
- `remote-grain`: names an external URL in its shader and its JSON. Refused before any rendering.
