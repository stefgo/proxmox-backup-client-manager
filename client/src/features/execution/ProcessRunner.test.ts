import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Repository } from "@pbcm/shared";

const config = vi.hoisted(() => ({ logCapBytes: 4096, postScript: undefined as string | undefined }));
const tunnel = vi.hoisted(() => ({ acquire: vi.fn(), release: vi.fn(), buildRepositoryValue: () => "repo" }));
const history = vi.hoisted(() => ({
    startRunningJob: vi.fn(),
    finishJob: vi.fn(),
    failJob: vi.fn(),
    setSnapshot: vi.fn(),
}));
const send = vi.hoisted(() => vi.fn());

vi.mock("../../core/Config.js", () => ({ config }));
vi.mock("../../core/Connection.js", () => ({ Connection: { send } }));
vi.mock("../../core/Identity.js", () => ({ requireClientId: () => "c1" }));
vi.mock("../../repositories/JobHistoryRepository.js", () => ({ JobHistoryRepository: history }));
vi.mock("../TunnelClient.js", () => ({ TunnelClient: tunnel }));
vi.mock("./RunPreparation.js", () => ({ removeTempKeyfile: vi.fn() }));
vi.mock("./SnapshotQuery.js", () => ({ querySnapshot: async () => ({ details: null, error: null }) }));

const { ProcessRunner, runEndStatus } = await import("./ProcessRunner.js");

let dir: string;
const script = (name: string, body: string): string => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    return file;
};
const calls = () => {
    const file = path.join(dir, "calls");
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : [];
};

/** Runs to the point where the slot is handed on, which is the last thing a run does. */
async function run(command: string, over: Partial<Parameters<typeof ProcessRunner.runProxmoxClient>[0]> = {}) {
    const released = vi.fn();
    await new Promise<void>((resolve, reject) => {
        ProcessRunner.runProxmoxClient({
            runId: "r1",
            jobId: "j1",
            jobType: "backup",
            jobName: "daily",
            startTime: "2026-12-23T00:00:00Z",
            command,
            args: [],
            env: {},
            tunnelRequired: false,
            onSlotRelease: () => {
                released(calls());
                resolve();
            },
            ...over,
        }).catch(reject);
    });
    // A second end would arrive with the `close` that follows an `error`.
    await new Promise((resolve) => setTimeout(resolve, 50));
    return released;
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pbcm-run-"));
    config.postScript = script("post.sh", `sleep 0.1; echo "$1|$2|$3" >> "${dir}/calls"`);
    vi.clearAllMocks();
    tunnel.acquire.mockReset();
});

afterEach(() => {
    ProcessRunner.forget("r1");
    fs.rmSync(dir, { recursive: true, force: true });
});

describe("the end of a run", () => {
    const expectOneEnd = (released: ReturnType<typeof vi.fn>, status: string) => {
        expect(calls()).toEqual([`backup|daily|${status}`]);
        // Once, and with the post-script behind it.
        expect(released.mock.calls).toEqual([[[`backup|daily|${status}`]]]);
        expect(history.finishJob).toHaveBeenCalledTimes(1);
        expect(history.finishJob.mock.calls[0][1]).toBe(status);
    };

    it("runs the post-script after a backup that worked", async () => {
        expectOneEnd(await run(script("ok.sh", "exit 0")), "success");
    });

    it("runs it after a backup that failed", async () => {
        expectOneEnd(await run(script("bad.sh", "exit 3")), "failed");
        expect(history.finishJob.mock.calls[0][3]).toBe(3);
    });

    it("runs it when the tunnel could not be opened", async () => {
        tunnel.acquire.mockRejectedValue(new Error("no tunnel"));
        const released = await run(script("ok.sh", "exit 0"), { tunnelRequired: true, repository: {} as Repository });
        expectOneEnd(released, "failed");
        expect(history.finishJob.mock.calls[0][5]).toContain("no tunnel");
    });

    it("runs it when the client cannot be started, and ends the run once", async () => {
        const released = await run(path.join(dir, "missing"));
        expectOneEnd(released, "failed");
        expect(history.finishJob.mock.calls[0][5]).toContain("ENOENT");
    });

    it("runs it when the run is aborted before the client starts", async () => {
        ProcessRunner.expect("r1");
        ProcessRunner.abort("r1");
        expectOneEnd(await run(script("ok.sh", "exit 0")), "abort");
        expect(tunnel.acquire).not.toHaveBeenCalled();
    });

    it("runs it when the running client is aborted", async () => {
        setTimeout(() => ProcessRunner.abort("r1"), 100);
        expectOneEnd(await run(script("long.sh", "exec sleep 5")), "abort");
    });

    it("turns a success into a failure when the post-script fails", async () => {
        config.postScript = script("post.sh", "exit 1");
        const released = await run(script("ok.sh", "exit 0"));
        expect(released).toHaveBeenCalledTimes(1);
        expect(history.failJob).toHaveBeenCalledTimes(1);
    });

    it("hands the slot on when there is no post-script, or none that starts", async () => {
        config.postScript = undefined;
        expect(await run(script("ok.sh", "exit 0"))).toHaveBeenCalledTimes(1);
        config.postScript = path.join(dir, "missing");
        expect(await run(script("ok.sh", "exit 0"))).toHaveBeenCalledTimes(1);
    });
});

describe("runEndStatus", () => {
    it("does not call finished work aborted", () => {
        expect(runEndStatus(0, true)).toBe("success");
        expect(runEndStatus(null, true)).toBe("abort");
        expect(runEndStatus(1, false)).toBe("failed");
    });
});
