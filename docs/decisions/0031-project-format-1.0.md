# 0031. Project format 1.0 is schema version 18

- Status: Accepted (owner, 2026-12-10)
- Date: 2026-12-10
- Slice: R.6

## Context

The release plan asks for "schema v1 documented, with the upgrade path tested from every earlier
development version that testers used". The project schema's version number has counted every
stored change since M1: it is 18 today, and testers' projects exist at many of those versions. The
plan's "v1" names the first stable format, not the number in the file.

## Options

1. **Renumber the current schema to 1.** The file would say what the plan says, but the number
   already means "18 steps of upgrades" in every stored project, fixture and upgrade function;
   two different projects would both say version 1, and the app could not tell a 2026-11 project
   from a 1.0 one. Refused by the slice's rules and by AGENTS.md rule 9.
2. **A second field, `formatVersion: "1.0"`, in the file.** Clear in the file, but it is a stored
   change (schema version 19) for a label alone, and the two numbers could disagree.
3. **Keep the number; name schema version 18 "format 1.0" in the documentation** (chosen).

## Decision

Format 1.0 is schema version 18 (accepted by the owner, 2026-12-10). `docs/schema/README.md` documents it;
`docs/schema/format-1.0.json` records the version and the SHA-256 of `project.v18.schema.json`.
`packages/core/src/format.test.ts` fails when that file changes (a change must be a new schema
version), finds a fixture for every version from 1 to 17 and checks each upgrades to exactly the
current fixture without changing its input, and checks a newer version is refused.

## Consequences

- No stored data changes; nothing to upgrade.
- If the owner prefers option 2, it is a schema version 19 with `formatVersion` written by an
  upgrade function, and this record is superseded.
- Every later schema version keeps the promise in `docs/schema/README.md`: 1.0 projects open and
  upgrade; version 18's file never changes.
