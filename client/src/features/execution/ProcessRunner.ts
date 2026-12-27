import { spawn, type ChildProcess } from "child_process";
import type { Writable } from "stream";
import {
    Repository,
    WS_EVENTS,
    ProtocolMap,
    JOB_STATUS,
    JOB_PHASE,
    runSnapshotPath,
} from "@pbcm/shared";
import { logger } from "@pbcm/shared/node";
import { JobHistoryRepository } from "../../repositories/JobHistoryRepository.js";
import { config } from "../../core/Config.js";
import { Connection } from "../../core/Connection.js";
import { CappedLog } from "../../core/CappedLog.js";
import { LogStream } from "../../core/LogStream.js";
import { TunnelClient, TunnelLease } from "../TunnelClient.js";
import { removeTempKeyfile } from "./RunPreparation.js";
import { backupTimeArgs } from "./CommandBuilder.js";
import type { RunFrame } from "./RestoreLog.js";
import { querySnapshot, type SnapshotQueryResult } from "./SnapshotQuery.js";
import { requireClientId } from "../../core/Identity.js";

/**
 * How long a run that was asked to stop is given to do so. `proxmox-backup-client` ends on
 * SIGTERM at once; this is for the one that does not -- stuck in a read on a dead link --
 * so an abort is never a request the operator has to repeat.
 */
const ABORT_KILL_AFTER_MS = 10_000;

/** The same for a script that ran into `scriptTimeoutSeconds`. */
const SCRIPT_KILL_AFTER_MS = 10_000;

/**
 * How long the last output of a script that has ended may take to arrive. Its pipes close
 * at once unless something it started holds them open, and that is not waited for.
 */
const SCRIPT_DRAIN_MS = 500;

/** What the operator's abort leaves in the run's log. */
const ABORTED_NOTE = "Aborted on request.";

/** A run this process knows about: accepted, and not yet over. */
interface LiveRun {
    /** Absent until the CLI is started: the run is still waiting for a script or a tunnel. */
    child?: ChildProcess;
    abortRequested: boolean;
    killTimer?: NodeJS.Timeout;
}

/**
 * The status a run ends with, from how its process ended.
 *
 * An abort that came too late does not rewrite the outcome: a CLI that still exited with
 * 0 has finished its work, and a backup that is in the repository is not an aborted one.
 */
export function runEndStatus(code: number | null, abortRequested: boolean): string {
    if (code === 0) return JOB_STATUS.SUCCESS;
    return abortRequested ? JOB_STATUS.ABORTED : JOB_STATUS.FAILED;
}

function spawnClient(command: string, args: string[], env: NodeJS.ProcessEnv) {
    return spawn(command, args, {
        shell: false,
        env,
        // Standard IO pipes: [stdin, stdout, stderr, pipe3 (repository password)]
        stdio: ["pipe", "pipe", "pipe", "pipe"],
    });
}

/**
 * Everything that starts a child process and reports what became of it.
 *
 * Split out of Executor so that class keeps only the queue and the orchestration. The
 * shape that mattered was already there: backup and restore meet in runProxmoxClient and
 * are the same procedure from that point on -- which is the whole reason the keyfile
 * cleanup lives in one place now instead of two.
 */
export class ProcessRunner {
    /**
     * The runs that can be aborted, by run id: from the moment one is accepted until its
     * CLI has exited. A run reading back its snapshot is no longer among them -- its backup
     * is done and in the repository, and "aborted" would be the wrong thing to call it.
     */
    private static live = new Map<string, LiveRun>();

    /**
     * Makes a run known before its CLI exists, so an abort that arrives while a pre-script
     * runs or a tunnel is being opened is kept and acted on before the spawn.
     */
    static expect(runId: string): void {
        if (!this.live.has(runId)) this.live.set(runId, { abortRequested: false });
    }

    /** The run ended without ever reaching the spawn. */
    static forget(runId: string): void {
        const run = this.live.get(runId);
        if (run?.killTimer) clearTimeout(run.killTimer);
        this.live.delete(runId);
    }

    /**
     * Asks a run to stop. False when this process has no such run under way.
     *
     * The run is not ended here: the CLI is signalled and the run ends where every run
     * ends, in its `close` handler -- so the keyfile, the tunnel lease and the job's slot
     * are given back by the same code as after any other exit.
     */
    static abort(runId: string): boolean {
        const run = this.live.get(runId);
        if (!run) return false;
        if (run.abortRequested) return true;
        run.abortRequested = true;

        const child = run.child;
        if (child) {
            logger.info(`Aborting run ${runId} on request`);
            child.kill("SIGTERM");
            run.killTimer = setTimeout(() => {
                logger.warn(`Run ${runId} did not stop on SIGTERM; killing it`);
                child.kill("SIGKILL");
            }, ABORT_KILL_AFTER_MS);
            // Must not keep the agent alive on its own.
            run.killTimer.unref();
        }
        return true;
    }

    /**
     * Runs a pre- or post-execution script if configured.
     * The script is executed with the operation type (backup/restore) and the job name, a
     * post-script with the status the run ended with as well.
     * Script output (stdout/stderr) is streamed to the server via WebSocket.
     *
     * scriptPath is executed directly, without a shell. It must therefore be an
     * executable file (shebang plus +x); a config value containing shell syntax
     * ("bash foo.sh", pipes, redirects) is not interpreted. Running it through a
     * shell would splice the server-supplied job name into the command line.
     *
     * A script that runs longer than `scriptTimeoutSeconds` is stopped, with everything it
     * started. One that has ended is done, even if a process it left in the background still
     * holds its output open.
     *
     * @param scriptPath - The path to the script to execute.
     * @param type - The operation type ('backup' or 'restore').
     * @param jobName - The name of the job.
     * @param runId - The unique identifier for this job execution.
     * @param outcome - The status of the run (`success`, `failed`, `abort`), for a post-script.
     * @returns null if the script finished successfully (exit code 0), otherwise what became
     *          of it, to be read after "the script": "failed", "was stopped after 3600 s".
     */
    static async runScript(
        scriptPath: string,
        type: string,
        jobName: string,
        runId: string,
        outcome?: string,
    ): Promise<string | null> {
        logger.info(`Running script: ${scriptPath} ${type} "${jobName}"`);

        // Inform server about script start
        Connection.send(WS_EVENTS.LOG_UPDATE, {
            jobId: runId,
            output: `[Script Start] Running ${scriptPath} (Op: ${type}, Job: ${jobName})\n`,
            stream: "stdout",
        });

        return new Promise((resolve) => {
            try {
                const child = spawn(scriptPath, outcome ? [type, jobName, outcome] : [type, jobName], {
                    shell: false,
                    env: { ...process.env },
                    // Its own process group: signalled alone, a shell would leave the
                    // command it waits for running.
                    detached: true,
                });

                const limit = config.scriptTimeoutSeconds;
                let done = false;
                let timedOut = false;
                const signalGroup = (signal: NodeJS.Signals) => {
                    try {
                        if (child.pid !== undefined) process.kill(-child.pid, signal);
                    } catch {
                        // Nothing of it is left.
                    }
                };

                child.stdout.on("data", (data: Buffer) => {
                    // Still read once the script is over, so what it left running can write on.
                    if (done) return;
                    const chunk = data.toString();
                    process.stdout.write(chunk);
                    Connection.send(WS_EVENTS.LOG_UPDATE, {
                        jobId: runId,
                        output: `[Script Stdout] ${chunk}`,
                        stream: "stdout",
                    });
                });

                child.stderr.on("data", (data: Buffer) => {
                    // Still read once the script is over, so what it left running can write on.
                    if (done) return;
                    const chunk = data.toString();
                    process.stderr.write(chunk);
                    Connection.send(WS_EVENTS.LOG_UPDATE, {
                        jobId: runId,
                        output: `[Script Stderr] ${chunk}`,
                        stream: "stderr",
                    });
                });

                const finish = (code: number | null) => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    const success = code === 0 && !timedOut;
                    const stopped = `was stopped after ${limit} s`;
                    const resultMsg = success
                        ? "finished successfully"
                        : timedOut
                          ? stopped
                          : `finished with error code ${code}`;

                    // Inform server about script end
                    Connection.send(WS_EVENTS.LOG_UPDATE, {
                        jobId: runId,
                        output: `[Script End] ${scriptPath} ${resultMsg}.\n`,
                        stream: success ? "stdout" : "stderr",
                    });

                    if (success) {
                        logger.info(
                            `Script ${scriptPath} finished successfully.`,
                        );
                        resolve(null);
                    } else {
                        logger.error(`Script ${scriptPath} ${resultMsg}.`);
                        resolve(timedOut ? stopped : "failed");
                    }
                };

                const timer =
                    limit > 0
                        ? setTimeout(() => {
                              timedOut = true;
                              logger.warn(`Script ${scriptPath} still runs after ${limit} s; stopping it`);
                              signalGroup("SIGTERM");
                              // Stands even if the script itself ends before: what it
                              // started may not.
                              setTimeout(() => {
                                  signalGroup("SIGKILL");
                                  setTimeout(() => finish(null), SCRIPT_DRAIN_MS);
                              }, SCRIPT_KILL_AFTER_MS);
                          }, limit * 1000)
                        : undefined;

                child.on("close", finish);
                child.on("exit", (code) => {
                    // A stopped one is waited for until its whole group is gone.
                    if (timedOut) return;
                    clearTimeout(timer);
                    setTimeout(() => finish(code), SCRIPT_DRAIN_MS);
                });

                child.on("error", (err) => {
                    // Also emitted when a running script could not be signalled.
                    if (child.pid !== undefined) return;
                    done = true;
                    clearTimeout(timer);
                    logger.error(
                        { err: err },
                        `Failed to start script ${scriptPath}:`,
                    );
                    Connection.send(WS_EVENTS.LOG_UPDATE, {
                        jobId: runId,
                        output: `[Script Error] Failed to start: ${err.message}\n`,
                        stream: "stderr",
                    });
                    resolve("failed");
                });
            } catch (e: unknown) {
                logger.error({ err: e }, `Exception during script execution:`);
                resolve("failed");
            }
        });
    }

    /**
     * Ends a run that failed before the backup process could even be started: the tunnel
     * paths, a config that does not resolve, a failed pre-script. Some of them have a history
     * row by then and some do not; the row is closed out or created, so every failure is in
     * the agent's own history -- and reaches the server with the history sync -- whether or
     * not the server is connected at that moment.
     */
    static finishFailedRun(
        runId: string,
        jobId: string | undefined,
        name: string,
        startTime: string,
        jobType: string,
        message: string,
    ) {
        try {
            JobHistoryRepository.recordFailedRun(
                runId,
                jobId ?? null,
                name,
                jobType,
                startTime,
                message,
            );
        } catch (e) {
            logger.error({ err: e }, "DB Update Error (pre-spawn failure)");
        }

        const payload: ProtocolMap["STATUS_UPDATE"]["req"] = {
            id: runId,
            jobId: jobId,
            name,
            startTime,
            status: JOB_STATUS.FAILED,
            endTime: new Date().toISOString(),
            error: message,
            stderr: message,
            type: jobType,
        };
        Connection.send(WS_EVENTS.STATUS_UPDATE, payload);
    }

    /**
     * Everything a run needs once its command line is built. The two entry points
     * below differ only in how they fill this in — from here on backup and restore
     * are the same procedure, which is the point: the keyfile cleanup that this
     * class lost once already went missing because there were two copies of it.
     */
    static async runProxmoxClient(spec: {
        runId: string;
        /** Backup only. Restores are authorised per run and carry no job id. */
        jobId?: string;
        jobType: "backup" | "restore";
        jobName: string;
        startTime: string;
        command: string;
        args: string[];
        env: NodeJS.ProcessEnv;
        password?: string;
        keyfilePath?: string;
        repository?: Repository;
        tunnelRequired: boolean;
        /** Restore only: what the agent adds to the log of a CLI that says next to nothing. */
        frame?: RunFrame;
        /**
         * Backup only: hands the run's concurrency slot back and starts whatever queued
         * up behind it. A callback rather than a `releaseSlot: boolean`, so this module
         * stays unaware of the queue that Executor keeps — it only has to promise that
         * every exit path calls it exactly once, after the post-script.
         */
        onSlotRelease?: () => void;
    }): Promise<void> {
        const {
            runId,
            jobId,
            jobType,
            jobName,
            startTime,
            command,
            env,
            password,
            keyfilePath,
            repository,
            tunnelRequired,
            frame,
            onSlotRelease,
        } = spec;
        // Extended with `--backup-time` right before the spawn, see below.
        let args = spec.args;

        // A restore enters here; a backup was announced by the Executor before its pre-script.
        ProcessRunner.expect(runId);

        logger.info(
            `Starting ${jobType} ${runId}: ${command} ${args.join(" ")}`,
        );

        try {
            JobHistoryRepository.startRunningJob(
                runId,
                jobId ?? null,
                jobType,
                startTime,
                jobName,
                frame?.intro,
            );
        } catch (e) {
            logger.error({ err: e }, "DB Log Error");
        }

        const runningPayload: ProtocolMap["STATUS_UPDATE"]["req"] = {
            id: runId,
            jobId: jobId,
            name: jobName,
            startTime: startTime,
            status: JOB_STATUS.RUNNING,
            type: jobType,
        };
        // The intro goes along here and into the history file, because log frames are not
        // replayed: a page opened after they were sent would show no output until the end.
        Connection.send(WS_EVENTS.STATUS_UPDATE, {
            ...runningPayload,
            stderr: frame?.intro,
        });

        // Bounded, because all three destinations of this output — memory for the length
        // of the run, the history file, and the sync to the server — pay for every byte.
        const stdoutLog = new CappedLog(config.logCapBytes);
        const stderrLog = new CappedLog(config.logCapBytes);
        const logStream = new LogStream(runId);
        // On stderr, where the CLI logs too: the dashboard shows stdout only without it.
        const note = (text: string) => {
            stderrLog.append(text);
            logStream.push("stderr", text);
        };
        if (frame) note(frame.intro);

        // A job configured for the tunnel reaches the PBS only through it. The lease is
        // requested here, immediately before the spawn, and released again in every exit
        // path below — a lease that is never released blocks the tunnel until maxLeaseMs.
        let lease: TunnelLease | undefined;
        // The snapshot a backup creates, once it is named.
        let snapshot: string | undefined;

        let ended = false;
        /**
         * The one way out of a run, whatever ended it: gives back what it held, records and
         * reports the status, runs the post-script, and hands on the slot last -- the next
         * run's pre-script must not meet this one's post-script. The post-script runs on
         * every path that leads here, because it undoes what the pre-script did: a run whose
         * tunnel failed has to thaw the file system as much as one that worked.
         */
        const end = async (outcome: {
            status: string;
            code?: number | null;
            error?: string;
            snapshotResult?: SnapshotQueryResult;
        }): Promise<void> => {
            if (ended) return;
            ended = true;
            const { status, code = null, error, snapshotResult } = outcome;

            ProcessRunner.forget(runId);
            TunnelClient.release(lease);
            lease = undefined;
            removeTempKeyfile(keyfilePath);
            logStream.close();

            if (stdoutLog.truncated || stderrLog.truncated) {
                logger.warn(
                    { runId, logCapBytes: config.logCapBytes },
                    "Run output exceeded logCapBytes; the middle was dropped from the stored log",
                );
            }

            const endTime = new Date().toISOString();
            try {
                JobHistoryRepository.finishJob(
                    runId,
                    status,
                    endTime,
                    code,
                    stdoutLog.toDbValue(),
                    stderrLog.toDbValue(),
                    snapshotResult,
                );
            } catch (e) {
                logger.error({ err: e }, "DB Update Error");
            }

            const finalPayload: ProtocolMap["STATUS_UPDATE"]["req"] = {
                ...runningPayload,
                status,
                exitCode: code ?? undefined,
                endTime,
                error,
                stdout: stdoutLog.toString(),
                stderr: stderrLog.toString(),
                // Explicitly null: a receiver that merges updates would keep the phase
                // of the previous one otherwise.
                phase: null,
                snapshot,
                snapshotDetails: snapshotResult?.details,
                snapshotError: snapshotResult?.error,
            };
            Connection.send(WS_EVENTS.STATUS_UPDATE, finalPayload);

            try {
                if (!config.postScript) return;
                const failure = await ProcessRunner.runScript(
                    config.postScript,
                    jobType,
                    jobName,
                    runId,
                    status,
                );
                // The run is already recorded as finished; a failing post-script turns a
                // successful one into a failed one after the fact.
                if (!failure || status !== JOB_STATUS.SUCCESS) return;

                const note = `Post-execution script ${failure}.`;
                logger.error(note);
                const stderrWithScript = `${stderrLog.toString()}\n${note}`;
                Connection.send(WS_EVENTS.STATUS_UPDATE, {
                    id: runId,
                    jobId: jobId,
                    name: jobName,
                    startTime: startTime,
                    status: JOB_STATUS.FAILED,
                    exitCode: code ?? undefined,
                    endTime: endTime,
                    stdout: stdoutLog.toString(),
                    stderr: stderrWithScript,
                    type: jobType,
                });
                JobHistoryRepository.failJob(runId, stderrWithScript);
            } catch (e) {
                logger.error({ err: e }, "DB Update Error (Post-Script Failure)");
            } finally {
                onSlotRelease?.();
            }
        };

        /**
         * Ends the run as aborted if that was asked for before the CLI exists. Asked twice:
         * after the pre-script, so no tunnel is opened for a run that will not start, and
         * after the tunnel, which can take as long as the SSH handshake does.
         */
        const abortedBeforeStart = async (): Promise<boolean> => {
            if (!ProcessRunner.live.get(runId)?.abortRequested) return false;
            logger.info(`${jobType} ${runId} aborted on request before it started`);
            stderrLog.append(ABORTED_NOTE);
            await end({ status: JOB_STATUS.ABORTED });
            return true;
        };
        if (await abortedBeforeStart()) return;

        try {
            if (tunnelRequired && repository) {
                lease = await TunnelClient.acquire(runId, jobId);
                env.PBS_REPOSITORY = TunnelClient.buildRepositoryValue(
                    repository,
                    lease,
                );
                // Measured by the server moments ago; the copy in the job config may be
                // months old and is only the fallback if the server could not measure.
                if (lease.fingerprint) {
                    env.PBS_FINGERPRINT = lease.fingerprint;
                }
            }
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            logger.error({ err: e }, `Tunnel acquisition failed (${jobType})`);
            stderrLog.append(message);
            await end({ status: JOB_STATUS.FAILED, error: message });
            return;
        }

        if (await abortedBeforeStart()) return;

        // A backup names its snapshot itself: `--backup-time` is fixed here, after the
        // queue and the tunnel lease, because the PBS refuses a time that is not after the
        // newest snapshot of the group. Recorded before the spawn, so a restart of the agent
        // can still find out afterwards whether the backup got through.
        if (jobType === "backup") {
            const backupTime = Math.floor(Date.now() / 1000);
            snapshot = runSnapshotPath(requireClientId(), backupTime);
            args = [...args, ...backupTimeArgs(backupTime)];
            try {
                JobHistoryRepository.setSnapshot(runId, snapshot);
            } catch (e) {
                logger.error({ err: e }, "DB Log Error (snapshot)");
            }
        }

        const failedToStart = (err: Error): Promise<void> => {
            logger.error({ err }, "Spawn Error");
            stderrLog.append("\nSpawn Error: " + err.message);
            return end({ status: JOB_STATUS.FAILED, error: err.message });
        };

        const spawnedAt = Date.now();
        let child: ReturnType<typeof spawnClient>;
        try {
            child = spawnClient(command, args, env);
        } catch (e) {
            await failedToStart(e instanceof Error ? e : new Error(String(e)));
            return;
        }
        // Nothing awaits between the check above and here, so no abort can fall between.
        const liveRun = ProcessRunner.live.get(runId);
        if (liveRun) liveRun.child = child;

        if (password) {
            // `stdio` is typed as possibly-null per slot because the shape depends on the
            // options object; slot 3 was configured as a pipe two lines above, so it is a
            // Writable here. Named as one rather than left as `any` -- `.write()` on the
            // wrong thing would fail silently into the catch below.
            const passwordPipe = child.stdio[3] as Writable;
            passwordPipe.on("error", () => {});
            passwordPipe.write(password);
            passwordPipe.end();
        }

        const pipeOutput = (
            source: NodeJS.ReadableStream,
            local: NodeJS.WritableStream,
            channel: "stdout" | "stderr",
        ) => {
            source.on("data", (data: Buffer) => {
                const chunk = data.toString();
                local.write(chunk);
                if (channel === "stdout") stdoutLog.append(chunk);
                else stderrLog.append(chunk);
                logger.debug({ output: chunk }, channel);
                // Batched rather than one frame per chunk: a chatty run produced
                // thousands of tiny messages, each of which the server then fanned out
                // to every open dashboard.
                logStream.push(channel, chunk);
            });
        };
        pipeOutput(child.stdout, process.stdout, "stdout");
        pipeOutput(child.stderr, process.stderr, "stderr");

        child.on("close", async (code: number | null) => {
            // A CLI that could not be started closes as well.
            if (ended) return;
            removeTempKeyfile(keyfilePath);
            if (frame && code === 0) note(frame.outro(Date.now() - spawnedAt));
            // Before the status update below: the batched log frames are display-only,
            // but they must not arrive after the message that says the run is over.
            logStream.close();

            // From here on the run cannot be aborted any more: its CLI is gone.
            const abortRequested = !!ProcessRunner.live.get(runId)?.abortRequested;
            ProcessRunner.forget(runId);

            const status = runEndStatus(code, abortRequested);
            if (status === JOB_STATUS.ABORTED) stderrLog.append(`\n${ABORTED_NOTE}`);
            logger.info(`${jobType} ${runId} finished with code ${code}`);

            // The last step of a successful backup: read back what it created. The run is
            // still `running` until this is done, and says so. The lease is held until
            // then -- a tunnel job reaches the PBS for the query the same way it did for
            // the backup. A failed query leaves the run a success, with the reason.
            let snapshotResult: SnapshotQueryResult | undefined;
            if (status === JOB_STATUS.SUCCESS && snapshot) {
                Connection.send(WS_EVENTS.STATUS_UPDATE, {
                    ...runningPayload,
                    phase: JOB_PHASE.SNAPSHOT,
                    snapshot,
                    stdout: stdoutLog.toString(),
                    stderr: stderrLog.toString(),
                });
                snapshotResult = await querySnapshot({ snapshot, command, env, password });
                if (snapshotResult.error) {
                    logger.warn(
                        { runId, snapshot, error: snapshotResult.error },
                        "Backup succeeded, but its snapshot details could not be read",
                    );
                }
            }
            await end({ status, code, snapshotResult });
        });

        child.on("error", (err: Error) => {
            // Also emitted for a running process that could not be signalled. That one goes
            // on, and `close` ends its run.
            if (child.pid !== undefined) {
                logger.error({ err, runId }, "Error on the running process");
                return;
            }
            void failedToStart(err);
        });
    }
}
