import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { BackupJob, Repository } from "@pbcm/shared";

// The repository module opens the database when it is imported.
const row = {
    id: "r1",
    base_url: "https://new.lan:8007",
    datastore: "store",
    username: "backup@pbs",
    tokenname: "2027",
    fingerprint: "aa:bb",
};
const findSecret = vi.fn();
vi.mock("../repositories/RepositoryConfigRepository.js", () => ({
    RepositoryConfigRepository: {
        findById: (id: string) => (id === "r1" ? row : undefined),
        findSecret,
    },
}));
const cached: { clientId: string; jobs: BackupJob[] }[] = [];
const sendRequest = vi.fn();
vi.mock("./ProxyService.js", () => ({
    ProxyService: {
        getCachedJob: (clientId: string, jobId: string) =>
            cached.find((c) => c.clientId === clientId)?.jobs.find((j) => j.id === jobId),
        refreshJobCache: vi.fn(async () => {}),
        getAllCachedJobs: () => cached,
        getClientsWithStatus: () => [],
        sendRequest,
    },
}));
vi.mock("./FingerprintObservations.js", () => ({ FingerprintObservations: {} }));
vi.mock("./RepositoryStatusService.js", () => ({}));
vi.mock("./PbsClient.js", () => ({}));

const { completeJobSecrets, isCurrentCopy, managedRepository } = await import("./JobSecrets.js");
const { RepositoryController } = await import("../controllers/RepositoryController.js");

const managed: Repository = {
    repositoryId: "r1",
    baseUrl: "https://new.lan:8007",
    datastore: "store",
    username: "backup@pbs",
    tokenname: "2027",
    fingerprint: "aa:bb",
    secret: "new-secret",
};
const old: Repository = { ...managed, baseUrl: "https://old.lan:8007", tokenname: "2026", secret: "old-secret" };
const job = (repository: Repository) => ({ id: "j1", name: "daily", repository }) as BackupJob;

beforeEach(() => {
    findSecret.mockReset().mockReturnValue("new-secret");
    sendRequest.mockReset().mockResolvedValue({ success: true });
    cached.length = 0;
});

describe("completeJobSecrets", () => {
    it("takes the whole repository from the managed one, not the secret alone", async () => {
        const result = await completeJobSecrets("c1", job({ ...old, secret: "" }));
        expect(result).toEqual({ job: job(managed) });
    });

    it("keeps the job's own copy when its repository is no longer managed", async () => {
        const orphan = { ...old, repositoryId: "gone" };
        cached.push({ clientId: "c1", jobs: [job(orphan)] });
        const result = await completeJobSecrets("c1", job({ ...orphan, secret: "" }));
        expect(result).toEqual({ job: job(orphan) });
    });

    it("does not hand a stored secret to a different login", async () => {
        const orphan = { ...old, repositoryId: "gone" };
        cached.push({ clientId: "c1", jobs: [job(orphan)] });
        const result = await completeJobSecrets("c1", job({ ...orphan, baseUrl: "https://other", secret: "" }));
        expect(result).toHaveProperty("error");
    });

    it("answers with the reason when the secret cannot be decrypted", async () => {
        findSecret.mockImplementation(() => {
            throw new Error("wrong key");
        });
        expect(await completeJobSecrets("c1", job(old))).toEqual({ error: "wrong key" });
    });
});

describe("isCurrentCopy", () => {
    it("sees a difference in every field a run uses", () => {
        expect(isCurrentCopy({ ...managed, fingerprint: "AA:BB" }, managedRepository("r1")!)).toBe(true);
        for (const field of ["baseUrl", "datastore", "username", "tokenname", "fingerprint", "secret"] as const) {
            expect(isCurrentCopy({ ...managed, [field]: "cc:dd" }, managed), field).toBe(false);
        }
    });
});

describe("distribute", () => {
    const distribute = () =>
        RepositoryController.distribute(
            { params: { repositoryId: "r1" } } as unknown as FastifyRequest,
            {} as FastifyReply,
        );

    it("sends the address, the token name and the secret together", async () => {
        cached.push({ clientId: "c1", jobs: [job(old)] });
        expect(await distribute()).toMatchObject({ updated: [{ clientId: "c1", jobId: "j1" }], failed: [] });
        expect(sendRequest.mock.calls[0][2].job).toEqual(job(managed));
    });

    it("leaves a job alone that is up to date, or belongs to another repository", async () => {
        cached.push({ clientId: "c1", jobs: [job(managed), job({ ...managed, repositoryId: "r2" })] });
        expect(await distribute()).toMatchObject({ updated: [] });
        expect(sendRequest).not.toHaveBeenCalled();
    });
});
