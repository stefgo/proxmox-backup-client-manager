import { describe, expect, it } from "vitest";
import { RunQueue, targetOf } from "./RunQueue.js";

const run = (runId: string, jobId: string, target?: string) => ({ runId, jobId, target });

describe("RunQueue", () => {
    it("starts one run per datastore, the others in the order they came", () => {
        const queue = new RunQueue();
        expect(queue.admit(run("r1", "a", "x"))).toBe("start");
        expect(queue.admit(run("r2", "b", "x"))).toBe("queued");
        expect(queue.admit(run("r3", "c", "x"))).toBe("queued");
        expect(queue.release("r1").map((r) => r.runId)).toEqual(["r2"]);
        expect(queue.release("r2").map((r) => r.runId)).toEqual(["r3"]);
        expect(queue.release("r3")).toEqual([]);
        expect(queue.admit(run("r4", "a", "x"))).toBe("start");
    });

    it("does not hold up a run to another datastore, or one without a repository", () => {
        const queue = new RunQueue();
        queue.admit(run("r1", "a", "x"));
        expect(queue.admit(run("r2", "b", "y"))).toBe("start");
        expect(queue.admit(run("r3", "c"))).toBe("start");
        expect(queue.admit(run("r4", "d"))).toBe("start");
    });

    it("lets one further run of a job wait and skips the next", () => {
        const queue = new RunQueue();
        queue.admit(run("r1", "a", "x"));
        expect(queue.admit(run("r2", "a", "x"))).toBe("queued");
        expect(queue.admit(run("r3", "a", "x"))).toBe("skipped");
    });

    it("keeps the place of a run it handed out until that run asks to start", () => {
        const queue = new RunQueue();
        queue.admit(run("r1", "a", "x"));
        queue.admit(run("r2", "b", "x"));
        queue.release("r1");
        expect(queue.admit(run("r3", "c", "x"))).toBe("queued");
        expect(queue.admit(run("r2", "b", "x"))).toBe("start");
    });

    it("starts both runs a release makes room for", () => {
        const queue = new RunQueue();
        queue.admit(run("r1", "a", "x"));
        // The job was pointed at another datastore while it was running.
        queue.admit(run("r2", "a", "y"));
        queue.admit(run("r3", "b", "x"));
        expect(queue.release("r1").map((r) => r.runId)).toEqual(["r2", "r3"]);
    });

    it("notices a run whose datastore changed while it waited", () => {
        const queue = new RunQueue();
        queue.admit(run("r1", "a", "x"));
        expect(queue.holdsOtherTarget(run("r1", "a", "x"))).toBe(false);
        expect(queue.holdsOtherTarget(run("r1", "a", "y"))).toBe(true);
        expect(queue.holdsOtherTarget(run("r9", "z", "y"))).toBe(false);
    });

    it("forgets a cancelled run and gives a place back once", () => {
        const queue = new RunQueue();
        queue.admit(run("r1", "a", "x"));
        queue.admit(run("r2", "b", "x"));
        expect(queue.cancel("r2")?.jobId).toBe("b");
        expect(queue.cancel("r2")).toBeUndefined();
        expect(queue.release("r1")).toEqual([]);
        expect(queue.release("r1")).toEqual([]);
        expect(queue.isRunning("a")).toBe(false);
    });
});

describe("targetOf", () => {
    it("reads two spellings of one server as the same", () => {
        const target = targetOf({ baseUrl: "https://pbs.lan", datastore: "store" });
        expect(targetOf({ baseUrl: "https://PBS.lan:443/", datastore: "store" })).toBe(target);
        expect(targetOf({ baseUrl: "https://pbs.lan:8007", datastore: "store" })).not.toBe(target);
        expect(targetOf({ baseUrl: "https://pbs.lan", datastore: "other" })).not.toBe(target);
    });

    it("knows no target without a repository", () => {
        expect(targetOf(undefined)).toBeUndefined();
        expect(targetOf({ baseUrl: "", datastore: "store" })).toBeUndefined();
    });
});
