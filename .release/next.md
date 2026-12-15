<!--
The hand-written part of the next release: what is new, why it matters, and
what an upgrade needs. It is placed above the list of commits in the GitHub
release and in CHANGELOG.md.

Write below this comment. Use "###" for headings -- "##" is the level of the
version itself. A release with nothing written here is refused. A beta from
dev keeps the text; the stable release from main empties this file again.

Nothing inside an HTML comment is published.
-->

### Fixed

- The registration token of a new client can no longer be dismissed by accident. The dialog
  had a close button that took the keyboard focus when it opened, so a single Return closed
  it before the token was copied — and the token is shown only once. "Done" is now the only
  way out, as the dialog already intended.
- **"Add Client" asks before throwing away what was typed.** Escape, Cancel, the × in the
  header and the sidebar left the wizard at once, even with a name or an address entered.
  Now they ask first, as every editor does.
