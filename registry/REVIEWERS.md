# Reviewers

> **Draft for the owner's approval** (open question 7: who approves pull requests). Names and the
> contact address are to be filled in by the owner.

## Roles

| Role | May approve | Who |
|---|---|---|
| Maintainer | Declarative packs (JSON, GLSL shaders, LUTs, pictures); yanks; changes to the documents. | _to be named by the owner_ |
| Maintainer with scripted-pack rights | Scripted packs (code that runs in the sandbox), after a line-by-line code review. | _to be named by the owner_ |
| Owner | Changes to `registry.json` (CDN, keys, limits) and to the workflows. | the project owner |

## Rules

- **Declarative packs** need one approval from a maintainer, after every check passes.
- **Scripted packs** stay first-party until M7: the registry accepts none from the community
  yet. After that they need an approval from a maintainer with scripted-pack rights.
- Nobody approves their own pack.
- Reviewers check the content guidelines (`CONTENT-GUIDELINES.md`): the checks cannot judge
  originality, licensing truthfulness or what a picture shows.
- A yank needs one maintainer and states its reason in `yanked.json`.

Branch protection on `main` enforces this: required checks ("Pack checks"), one approving review,
CODEOWNERS for `registry.json` and `.github/` (the owner).

## Contact

Takedown and safety reports: _address to be set by the owner_.
