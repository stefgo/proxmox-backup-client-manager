import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackupJob, RestoreSnapshotPayload } from "@pbcm/shared";

const jobs = vi.hoisted(() => new Map<string, unknown>());
const history = vi.hoisted(() => ({
    findQueuedJobs: vi.fn(() => [] as { id: string; job_id: string }[]),
    insertNewJob: vi.fn(),
    insertSkippedJob: vi.fn(),
    finishJob: vi.fn(),
}));
const runner = vi.hoisted(() => ({
    /** The runs under way, and how each one hands its place on. */
    started: new Map<string, () => void>(),
    finishFailedRun: vi.fn(),
    /** The environment of the run started last. */
    env: {} as NodeJS.ProcessEnv,
}));

vi.mock("../core/Config.js", () => ({ config: { queueDelaySeconds: 5 } }));
vi.mock("../core/Identity.js", () => ({ isRegistered: () => true }));
vi.mock("../core/Connection.js", () => ({ Connection: { send: vi.fn(), isConnected: () => true } }));
vi.mock("../repositories/JobHistoryRepository.js", () => ({ JobHistoryRepository: history }));
vi.mock("../repositories/JobRepository.js", () => ({
    JobRepository: {
        findById: (id: string) => (jobs.has(id) ? { name: id, config: JSON.stringify(jobs.get(id)) } : undefined),
    },
}));
vi.mock("./TunnelClient.js", () => ({ TunnelClient: {} }));
vi.mock("./execution/SnapshotQuery.js", () => ({ querySnapshot: vi.fn() }));
vi.mock("./execution/CommandBuilder.js", () => ({ buildBackupArgs: () => [], buildRestoreArgs: () => [] }));
vi.mock("./execution/RunPreparation.js", () => ({
    KEYFILE_PREFIX: {},
    writeTempKeyfile: vi.fn(),
    removeTempKeyfile: vi.fn(),
    applyRepositoryEnv: async () => "secret",
}));
vi.mock("./execution/ProcessRunner.js", () => ({
    ProcessRunner: {
        expect: vi.fn(),
        forget: vi.fn(),
        abort: () => false,
        finishFailedRun: runner.finishFailedRun,
        runProxmoxClient: async (spec: { runId: string; env: NodeJS.ProcessEnv; onSlotRelease: () => void }) => {
            runner.env = spec.env;
            runner.started.set(spec.runId, spec.onSlotRelease);
        },
    },
}));

const { Executor } = await import("./Executor.js");

const job = (datastore: string) => ({ repository: { baseUrl: "https://pbs:8007", datastore } }) as Partial<BackupJob>;
const restore = async (listFiles?: boolean) => {
    await Executor.executeRestore("restore", {
        runId: "restore",
        snapshot: "host/c1/2026-01-02T03:04:05Z",
        targetPath: "/restore",
        archives: ["root.pxar"],
        listFiles,
    } as RestoreSnapshotPayload);
    // It holds no place, so there is none to hand back.
    runner.started.delete("restore");
    return runner.env;
};
const under = () => [...runner.started.keys()];
const finish = (runId: string) => {
    const release = runner.started.get(runId)!;
    runner.started.delete(runId);
    release();
};

beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    jobs.clear();
    jobs.set("home", job("store"));
    jobs.set("etc", job("store"));
    jobs.set("photos", job("other"));
});

afterEach(async () => {
    // The queue is static: every test hands back what it holds.
    while (under().length > 0) {
        finish(under()[0]);
        await vi.advanceTimersByTimeAsync(6000);
    }
    vi.useRealTimers();
});

describe("Executor", () => {
    it("has the CLI list the files of a restore only when asked, and of no other run", async () => {
        vi.stubEnv("PBS_LOG", undefined);
        expect((await restore(true)).PBS_LOG).toBe("debug");
        expect(process.env.PBS_LOG).toBeUndefined();
        expect((await restore()).PBS_LOG).toBeUndefined();
        vi.stubEnv("PBS_LOG", "warn");
        expect((await restore(false)).PBS_LOG).toBe("warn");
        vi.unstubAllEnvs();
    });

    it("runs two jobs to the same datastore one after the other, and another beside them", async () => {
        await Executor.executeBackup("r1", "home");
        await Executor.executeBackup("r2", "etc");
        await Executor.executeBackup("r3", "photos");
        expect(under()).toEqual(["r1", "r3"]);
        expect(history.insertNewJob.mock.calls.map((c) => [c[0], c[3]])).toEqual([["r2", "queued"]]);

        finish("r1");
        await vi.advanceTimersByTimeAsync(5000);
        expect(under()).toEqual(["r3", "r2"]);
    });

    it("aborts a run that waits, and one whose turn has just come", async () => {
        await Executor.executeBackup("r1", "home");
        await Executor.executeBackup("r2", "etc");
        expect(Executor.abortRun("r2")).toBeNull();

        await Executor.executeBackup("r3", "etc");
        finish("r1");
        expect(Executor.abortRun("r3")).toBeNull();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(under()).toEqual([]);
        expect(history.finishJob.mock.calls.map((c) => [c[0], c[1]])).toEqual([["r2", "abort"], ["r3", "abort"]]);

        // Its place went back with it.
        await Executor.executeBackup("r4", "home");
        expect(under()).toEqual(["r4"]);
    });

    it("hands the place on when the job of a waiting run is gone", async () => {
        await Executor.executeBackup("r1", "home");
        await Executor.executeBackup("r2", "etc");
        jobs.delete("etc");
        finish("r1");
        await vi.advanceTimersByTimeAsync(5000);
        expect(runner.finishFailedRun).toHaveBeenCalledTimes(1);
        await Executor.executeBackup("r3", "home");
        expect(under()).toEqual(["r3"]);
    });

    it("resumes the queued runs of a restart one by one, without a second history entry", async () => {
        history.findQueuedJobs.mockReturnValue([{ id: "r1", job_id: "home" }, { id: "r2", job_id: "etc" }]);
        await Executor.resumeQueuedJobs();
        await vi.advanceTimersByTimeAsync(5000);
        expect(under()).toEqual(["r1"]);
        expect(history.insertNewJob).not.toHaveBeenCalled();
        finish("r1");
        await vi.advanceTimersByTimeAsync(5000);
        expect(under()).toEqual(["r2"]);
    });

    it("skips a further run while one of the job waits", async () => {
        await Executor.executeBackup("r1", "home");
        await Executor.executeBackup("r2", "etc");
        await Executor.executeBackup("r3", "etc");
        expect(history.insertSkippedJob).toHaveBeenCalledWith("r3", "etc", "etc", "Another run of this job is already queued.");
    });
});
