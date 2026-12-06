# Renderly pack registry

> The registry repository is github.com/isuryacharan/renderly-packs; Renderly keeps its source in
> `registry/`. The CDN is GitHub Pages, served from this repository's `gh-pages` branch
> (https://isuryacharan.github.io/renderly-packs/), to which the publish job only adds files. The
> governance documents (content guidelines, reviewers) are drafts until the owner accepts them
> (open question 7). See `docs/decisions/0010-registry.md` in the Renderly repository.

The registry holds the source of every community pack offered in Renderly's pack store. A pack
is submitted as a pull request; automated checks run on it; a maintainer reviews it; merging
publishes it to the CDN, where the app and the web store read it.

```
author ──pull request──► checks (CI) ──► review ──merge──► publish job ──► CDN
                                                                           ├ index.json (+ index.json.sig)
                                                                           ├ search.json
                                                                           ├ <id>@<version>.zip
                                                                           └ previews/<id>@<version>/<item>.webp|.webm
```

## Layout

| Path | Contents |
|---|---|
| `packs/<id>/` | One pack's source: `pack.json` and its item files. The current version only. |
| `registry.json` | Settings: the CDN address, the index's public signing keys, size limits, the frame-time budget. |
| `yanked.json` | Yanked versions: hidden from the store, still downloadable for projects that use them. |
| `CONTRIBUTING.md` | How to submit a pack. |
| `CONTENT-GUIDELINES.md` | What a pack may and may not contain. |
| `LICENCES.md` | The licence allow-list. |
| `REVIEWERS.md` | Who reviews what, and how. |
| `.github/workflows/` | The checks on pull requests, the bot comment, the GPU frame-time job and the publish job. |

The tooling is not kept here: the workflows run `renderly-pack` (`packages/cli` in the Renderly
repository, at a pinned commit), so the registry runs the same validator as the app.

## Running the checks yourself

From a Renderly checkout:

```
pnpm pack:cli check <path to this folder> --published none --out registry-check
```

`registry-check/comment.md` is what the bot would post, and `registry-check/previews/` holds the
previews. The frame-time check needs a GPU; without one it says "skipped: no GPU".
