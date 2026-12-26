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

### Dependency updates

- `ssh2` 1.17.0 → 2.0.0
