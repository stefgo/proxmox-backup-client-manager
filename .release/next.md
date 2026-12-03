<!--
The hand-written part of the next release: what is new, why it matters, and
what an upgrade needs. It is placed above the list of commits in the GitHub
release and in CHANGELOG.md.

Write below this comment. Use "###" for headings -- "##" is the level of the
version itself. A release with nothing written here is refused. A beta from
dev keeps the text; the stable release from main empties this file again.

Nothing inside an HTML comment is published.
-->

### Read the status from elsewhere

`GET /api/v1/status` answers with what the dashboard shows -- the verdict (`healthy`,
`degraded`, `critical`, `unknown`) and every line of **Needs attention** with the dashboard's
text -- for Home Assistant, a monitoring system or a script. Whether a repository answers is kept for 30 seconds there. Besides a session it
takes a status token that opens this route and nothing else: set `statusToken` in
`config.yaml` or `PBCM_STATUS_TOKEN` (`_FILE`), at least 32 characters. Without one
nothing changes. See [Status](https://stefgo.github.io/proxmox-backup-client-manager/api/#-status).

### Bind the agent to one address

An agent on a host with several interfaces can now listen on one of them only: set
`listenHost` in its `config.yaml`, or `PBCM_CLIENT_HOST`, to an IPv4 or IPv6 address. The
variable wins over the file, as `PBCM_CLIENT_PORT` does for the port. Without it the agent
listens on every interface, as before. In outbound mode the client's target address on the
server has to name that address; the container's health check follows it by itself.

### Dependency updates

- Locked dependencies refreshed to the newest versions their ranges allow
