import {
    BackupJob,
    RestoreSnapshotPayload,
    RUN_SNAPSHOT_BACKUP_TYPE,
} from "@pbcm/shared";
import { config } from "../../core/Config.js";
import { requireClientId } from "../../core/Identity.js";

/**
 * Turns a stored job configuration into the argument list for `proxmox-backup-client`.
 *
 * These two are the only part of a run with no I/O in them — no spawn, no file, no
 * socket. That makes them the first thing in the agent that can be checked without a
 * running process, which is the point of separating them out: an argument list is exactly
 * the kind of thing that is easy to get subtly wrong and hard to notice.
 *
 * Nothing here is passed through a shell. The Executor spawns with `shell: false`, so a
 * path or archive name containing spaces or quotes is one argument, not an injection.
 */

/**
 * Refuses a positional value that the CLI would read as an option. The schemas already hold
 * these values to a form that never starts with `-`; this is the second line, for a job
 * stored before they did and for a restore from a server of an older build.
 */
function positional(value: string, what: string): string {
    if (value.startsWith("-")) {
        throw new Error(`Refusing ${what} "${value}": it would be read as an option`);
    }
    return value;
}

/** Where the encryption keyfile ends up, if the job has one. */
export interface KeyfileArgs {
    keyfilePath?: string;
}

/**
 * `proxmox-backup-client backup <name>.pxar:<path> … [--exclude <pattern> …]
 *  --backup-id <clientId> [--keyfile <path> --crypt-mode encrypt]`
 *
 * `--exclude` is an option of the whole run, not of one archive: the CLI matches each
 * pattern against every archive, relative to that archive's root (gitignore syntax, a
 * leading `/` anchors it there). That is why exclusions are stored on the job.
 *
 * `--backup-id` is this agent's own client id, never a chosen value: the same string is
 * the snapshot group in PBS, so the side that decides which client a snapshot belongs to
 * has to be the side that holds the identity.
 *
 * `--keyfile` and `--crypt-mode` belong to the `backup` subcommand, not to the program, so
 * they go after it. In front of it the CLI reads the first option as the command name and
 * refuses the run.
 */
export function buildBackupArgs(
    jobConfigData: Partial<BackupJob>,
    { keyfilePath }: KeyfileArgs = {},
): string[] {
    const args: string[] = ["backup"];

    const archives = jobConfigData.archives || [];
    if (Array.isArray(archives)) {
        for (const item of archives) {
            args.push(positional(`${item.name}.pxar:${item.path}`, "archive"));
        }
    }

    const excludes = jobConfigData.excludes || [];
    if (Array.isArray(excludes)) {
        for (const pattern of excludes) {
            args.push("--exclude", pattern);
        }
    }

    args.push("--backup-id", requireClientId());

    if (keyfilePath) {
        args.push("--keyfile", keyfilePath, "--crypt-mode", "encrypt");
    }

    if (Array.isArray(config.backupParams)) {
        // The agent sets the snapshot time itself (`backupTimeArgs`), right before the
        // process starts; it is how the run knows its snapshot. A second value would make
        // one of the two silently win.
        if (config.backupParams.some((p) => p === "--backup-time" || p.startsWith("--backup-time="))) {
            throw new Error(
                "backupParams must not contain --backup-time: the agent sets the snapshot time itself.",
            );
        }
        args.push(...config.backupParams);
    }

    return args;
}

/**
 * `--backup-time <epoch>`, appended to a backup's arguments immediately before the spawn.
 * Not part of `buildBackupArgs`: that runs before the tunnel lease and the queue delay, and
 * the PBS refuses a snapshot time that is not after the newest one in the group.
 */
export function backupTimeArgs(backupTime: number): string[] {
    return ["--backup-time", String(backupTime)];
}

/**
 * `proxmox-backup-client snapshot list host/<clientId> --output-format json` -- the
 * snapshots of this client's group, as the PBS API returns them. `backup` itself has no
 * JSON output, so this is how a run reads back what it created.
 */
export function buildSnapshotListArgs(): string[] {
    return [
        "snapshot",
        "list",
        `${RUN_SNAPSHOT_BACKUP_TYPE}/${requireClientId()}`,
        "--output-format",
        "json",
    ];
}

/**
 * `proxmox-backup-client restore <snapshot> <archive> <targetPath> [--keyfile <path>]`
 *
 * Exactly one archive: the CLI restores one at a time, and the server starts a run for
 * each. Throws on none, which would reach the CLI as a malformed command line, and on
 * several, which only an older server sends: restoring the first alone looked like success.
 *
 * `--keyfile` follows the subcommand for the same reason as in `buildBackupArgs`.
 */
export function buildRestoreArgs(
    payload: RestoreSnapshotPayload,
    { keyfilePath }: KeyfileArgs = {},
): string[] {
    const [archive, ...others] = payload.archives ?? [];
    if (!archive) throw new Error("No archive specified for restore");
    if (others.length > 0) {
        throw new Error("A run restores one archive. Update the server, or restore them one by one.");
    }

    const args: string[] = [
        "restore",
        positional(payload.snapshot, "snapshot"),
        positional(archive, "archive"),
        positional(payload.targetPath, "target path"),
    ];

    if (keyfilePath) {
        args.push("--keyfile", keyfilePath);
    }

    if (Array.isArray(config.restoreParams)) {
        args.push(...config.restoreParams);
    }

    return args;
}
