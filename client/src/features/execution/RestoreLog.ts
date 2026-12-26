/**
 * What the agent itself writes into the log of a restore.
 *
 * `proxmox-backup-client restore` names the files it extracts at debug level only, so
 * restoring an unencrypted archive prints nothing at all -- the run then looked as if its
 * output had been lost.
 */
export interface RunFrame {
    /** Opens the log, before the tunnel and the CLI. */
    intro: string;
    /**
     * Closes the log of a run that succeeded. Never that of a failed one: the CLI puts its
     * reason last, and a webhook reports the last line.
     */
    outro: (durationMs: number) => string;
}

export function restoreFrame(restore: {
    snapshot: string;
    archive: string;
    targetPath: string;
}): RunFrame {
    return {
        intro:
            `Starting restore: ${restore.snapshot}\n` +
            `Archive: ${restore.archive}\n` +
            `Target: ${restore.targetPath}\n`,
        outro: (durationMs) =>
            `Restore finished\nDuration: ${(durationMs / 1000).toFixed(2)}s\n`,
    };
}
