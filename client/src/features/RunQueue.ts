/** A backup run and what it needs for itself while it is under way. */
export interface QueuedRun {
    runId: string;
    jobId: string;
    /**
     * The datastore it writes to. All backups of an agent go into one group there
     * (`host/<clientId>`), and the PBS locks the group for the length of a backup: a second
     * one at the same time is refused. Undefined for a job without a repository.
     */
    target?: string;
}

export type Admission = "start" | "queued" | "skipped";

/**
 * Which datastore a job writes to, in one spelling -- `https://PBS/` and `https://pbs:443`
 * are the same server.
 */
export function targetOf(repository: { baseUrl?: string; datastore?: string } | undefined): string | undefined {
    if (!repository?.baseUrl || !repository.datastore) return undefined;
    let server = repository.baseUrl;
    try {
        server = new URL(repository.baseUrl).origin;
    } catch {
        // Not an address the CLI could use either; compared as written.
    }
    return `${server}|${repository.datastore}`;
}

/**
 * Decides when a backup may start: one run per job, and one per datastore. Runs that have
 * to wait do so in the order they came; runs to different datastores do not wait for each
 * other.
 *
 * A run handed out by `release` holds its place from that moment on, so nothing that
 * arrives during its delay can overtake it.
 */
export class RunQueue {
    private readonly holding = new Map<string, QueuedRun>();
    private waiting: QueuedRun[] = [];

    /**
     * Asks for a run to start. `skipped` when another run of its job is waiting already: a
     * second one would only repeat it. A run that holds its place is let through; the
     * caller asks `holdsOtherTarget` first.
     */
    admit(run: QueuedRun): Admission {
        if (this.holding.has(run.runId)) return "start";
        if (this.waiting.some((w) => w.jobId === run.jobId)) return "skipped";
        if (this.isFree(run)) {
            this.holding.set(run.runId, run);
            return "start";
        }
        this.waiting.push(run);
        return "queued";
    }

    /** Whether the run was handed its place for a datastore that is not its target any more. */
    holdsOtherTarget(run: QueuedRun): boolean {
        const held = this.holding.get(run.runId);
        return !!held && held.target !== run.target;
    }

    /** Whether a run of this job is under way, as opposed to one of another job. */
    isRunning(jobId: string): boolean {
        return [...this.holding.values()].some((run) => run.jobId === jobId);
    }

    /**
     * Gives a run's place back and hands it on. Returns the runs that may start now, which
     * can be two: one of the same job and one to the same datastore. Harmless for a run that
     * holds nothing.
     */
    release(runId: string): QueuedRun[] {
        if (!this.holding.delete(runId)) return [];
        const next: QueuedRun[] = [];
        this.waiting = this.waiting.filter((run) => {
            if (!this.isFree(run)) return true;
            this.holding.set(run.runId, run);
            next.push(run);
            return false;
        });
        return next;
    }

    /** Takes a waiting run out. Undefined when it is not waiting. */
    cancel(runId: string): QueuedRun | undefined {
        const run = this.waiting.find((w) => w.runId === runId);
        if (run) this.waiting = this.waiting.filter((w) => w !== run);
        return run;
    }

    private isFree(run: QueuedRun): boolean {
        for (const held of this.holding.values()) {
            if (held.jobId === run.jobId) return false;
            if (run.target !== undefined && held.target === run.target) return false;
        }
        return true;
    }
}
