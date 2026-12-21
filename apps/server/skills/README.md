# Bundled skills

Each folder here is one skill: `<name>/SKILL.md` (YAML front matter with `name` and `description`, then the
procedure) and optional `references/*.md`. They ship in the image (Dockerfile) and reach every engine:

- Claude Code: at start the app copies each one into `<claude config>/skills/<name>/` unless a skill of that
  name is already there (a person's own skill always wins). A copy the app made carries `.griffin-bundled`
  and is refreshed on every start; delete that file to keep your own edits.
- Every other engine: the `skill` tool lists and reads them (`apps/server/src/skills.mjs`), and their rules
  name each skill with its one-line description.
