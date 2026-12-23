<!--
The hand-written part of the next release: what is new, why it matters, and
what an upgrade needs. It is placed above the list of commits in the GitHub
release and in CHANGELOG.md.

Write below this comment. Use "###" for headings -- "##" is the level of the
version itself. A release with nothing written here is refused. A beta from
dev keeps the text; the stable release from main empties this file again.

Nothing inside an HTML comment is published.
-->

### A config.yaml with a syntax error stops the start

The server and the agent now refuse to start when `config.yaml` has a syntax error, and the log names the line. Until now
the part that could still be read was used and the rest fell away without a word -- a tab in
the wrong place was enough to switch off a restriction such as `allowed_networks`.

**Before the upgrade**, look for keys that are there twice, tabs used as indentation and quotes
that are never closed: such a file kept working so far and does not any more.

### Outbound clients reconnect the way they should

- Changing the address of a connected outbound client no longer starts an endless loop, in which
  the server opened a new connection every five seconds until it was restarted.
- An agent that keeps refusing is tried less and less often, up to once a minute, instead of
  every five seconds.

### The post-script always runs

After a pre-script that succeeded, the post-script now runs whatever became of the backup: also
when the tunnel could not be opened, `proxmox-backup-client` could not be started or the run was
aborted before it began. Until now a file system frozen by the pre-script stayed frozen in these
cases. The post-script is given the outcome as a third argument -- `success`, `failed` or
`abort` -- and the next run of the job waits until it has ended.

**Check your post-script**: it must cope with a backup that never started, and it must not hang.

### Backups to the same datastore wait for each other

Two jobs of one client that write to the same datastore now run one after the other; the second
is shown as queued and can be aborted. Until now a Proxmox Backup Server refused it, because it
locks the client's backup group, and the run failed. Jobs to different datastores still run side
by side.

### Repositories with a self-signed certificate show up as online

The status and the snapshot list of a repository now accept the certificate whose fingerprint is
stored, as the backups always have. Until now such a repository was shown as offline although
its backups worked. The API token is only sent after the certificate was checked, and a
certificate that does not match is named as the reason.

### A changed repository reaches its jobs as a whole

"Distribute to clients" and saving a job now carry over everything the repository says --
address, datastore, user, token name, fingerprint and secret. Until now a new token's secret was
sent without its name, so the jobs could no longer log in, and a changed address did not arrive.
The job editor also marks the right repository when two differ only in their token.

### Dependency updates

- `semver` 7.5.4 → 7.8.6
