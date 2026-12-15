<!--
The hand-written part of the next release: what is new, why it matters, and
what an upgrade needs. It is placed above the list of commits in the GitHub
release and in CHANGELOG.md.

Write below this comment. Use "###" for headings -- "##" is the level of the
version itself. A release with nothing written here is refused. A beta from
dev keeps the text; the stable release from main empties this file again.

Nothing inside an HTML comment is published.
-->

### Dialogs answer to Return

- **Confirmations can be answered from the keyboard.** Return confirms a question where
  nothing is lost, such as distributing the fingerprint or generating a new token. Where
  something is deleted, aborted or overwritten — deleting a client, a job or a repository,
  aborting a run, starting a restore — focus starts on Cancel, so Return cancels and going
  ahead takes Tab first. Before, every dialog put the focus on its × button, and Return
  closed it.
- **Forms in a dialog start in their first field**, ready to type, instead of on the ×.

### Fixed

- **The registration token of a new client can no longer be dismissed by accident.** The
  dialog had a close button that took the keyboard focus when it opened, so a single Return
  closed it before the token was copied — and the token is shown only once. "Done" is now
  the only way out.
- **"Add Client" asks before throwing away what was typed.** Escape, Cancel, the × in the
  header and the sidebar left the wizard at once, even with a name or an address entered.
  Now they ask first, as every editor does.

### Dependency updates

- `@stefgo/react-ui-components` 4.12.1 → 4.13.0
