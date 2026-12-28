<!--
The hand-written part of the next release: what is new, why it matters, and
what an upgrade needs. It is placed above the list of commits in the GitHub
release and in CHANGELOG.md.

Write below this comment. Use "###" for headings -- "##" is the level of the
version itself. A release with nothing written here is refused. A beta from
dev keeps the text; the stable release from main empties this file again.

Nothing inside an HTML comment is published.
-->

### Restores show output

The log of a restore stayed empty, because `proxmox-backup-client` prints nothing while it
restores an unencrypted archive. The history now shows the snapshot, the archive and the
target as soon as the restore starts, and how long it took once it succeeded.

To see every restored file as well, tick **List restored files in the log** in the restore
form. It is off by default: the log gets a line per file, and the middle of a very long list is
cut.

Both come from the agent, so update the clients as well as the server.

### Restoring several archives restores all of them

With several archives selected, only the first one was restored, without a word about the
others. Every archive now gets a run of its own, with its own log and status, and they run at
the same time.

- **Several archives go into a directory each** below the target, for example `/restore/root`
  and `/restore/etc`. A single archive still goes into the target itself.
- **Check earlier restores of several archives:** only one of them is there.
- **Scripts that start a restore over the API** now get `runIds`, a list, instead of `runId`.

### Dependency updates

- `ssh2` 1.17.0 → 2.0.0
- `@fontsource-variable/inter` 5.3.2 → 6.0.0

### A script that hangs no longer holds up the backups

A `preScript` or `postScript` that never ended kept every further backup to the same datastore
in the queue until the agent was restarted. A script is now stopped after an hour, with
everything it started, and the run counts as failed and says why.

- **Before the upgrade:** if one of your scripts takes longer than an hour, such as a large
  database dump, set `scriptTimeoutSeconds` in the agent's `config.yaml`. `0` means no limit.
- A process that a script leaves running in the background is no longer waited for.

### Dialogs keep what was typed

A click beside a form closed it, and everything typed into it was gone. Forms now close only by
**Cancel**, × or Escape. Three smaller faults went with it:

- A click in a confirmation could also close the dialog below it.
- Selecting text in a field and letting go of the mouse beside the dialog closed it.
- When a confirmation and the dialog below it closed at the same moment, the page behind could no
  longer be scrolled until it was reloaded.
