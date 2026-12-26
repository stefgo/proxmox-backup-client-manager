/** One archive of a restore, and the directory it goes to. */
export interface RestoreTarget {
    archive: string;
    targetPath: string;
}

/**
 * Where each archive of a restore goes: a single one into the directory that was chosen,
 * several into one directory each below it, named after the archive (`root.pxar` -> `root`).
 *
 * Not all into one: `proxmox-backup-client restore` gives up on the first directory or file
 * that is already there, so two archives that both hold a `lib` could not be restored
 * together. The server starts the runs by this, and the dialog announces them by it.
 */
export function restoreTargets(targetPath: string, archives: string[]): RestoreTarget[] {
    // Named twice it would be restored twice, at the same time, into the same directory.
    const unique = [...new Set(archives)];
    if (unique.length <= 1) return unique.map((archive) => ({ archive, targetPath }));

    const base = targetPath.replace(/\/+$/, "");
    return unique.map((archive) => ({
        archive,
        targetPath: `${base}/${archive.replace(/\.pxar$/, "")}`,
    }));
}
