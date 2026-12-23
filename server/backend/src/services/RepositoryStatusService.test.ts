import { beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("./PbsClient.js", () => ({ pbsGet: get }));

const { RepositoryStatusService } = await import("./RepositoryStatusService.js");

type Repo = Parameters<typeof RepositoryStatusService.check>[0];

const repo = (over: Partial<Repo> = {}): Repo =>
    ({
        id: "r1",
        base_url: "https://pbs.lan:8007/",
        datastore: "store",
        username: "backup@pbs",
        tokenname: "ha",
        ...over,
    }) as Repo;

beforeEach(() => {
    RepositoryStatusService.reset();
    get.mockReset().mockResolvedValue({ ok: true });
});

describe("check", () => {
    it("asks the datastore's status", async () => {
        expect(await RepositoryStatusService.check(repo())).toBe("online");
        expect(get).toHaveBeenCalledWith(repo(), "/admin/datastore/store/status");
    });

    it("counts an error answer, a failure and an incomplete record as offline", async () => {
        get.mockResolvedValueOnce({ ok: false });
        expect(await RepositoryStatusService.check(repo())).toBe("offline");
        get.mockRejectedValueOnce(new Error("aborted"));
        expect(await RepositoryStatusService.check(repo())).toBe("offline");
        expect(await RepositoryStatusService.check(repo({ datastore: "" }))).toBe("offline");
    });
});

describe("cached", () => {
    it("reuses a check for 30 seconds, then asks again", async () => {
        const now = Date.now();
        expect(await RepositoryStatusService.cached(repo(), now)).toBe("online");
        get.mockResolvedValue({ ok: false });
        expect(await RepositoryStatusService.cached(repo(), now + 29_000)).toBe("online");
        expect(get).toHaveBeenCalledTimes(1);
        expect(await RepositoryStatusService.cached(repo(), now + 31_000)).toBe("offline");
        expect(get).toHaveBeenCalledTimes(2);
    });

    it("asks once for readers that ask together", async () => {
        const [a, b] = await Promise.all([RepositoryStatusService.cached(repo()), RepositoryStatusService.cached(repo())]);
        expect([a, b]).toEqual(["online", "online"]);
        expect(get).toHaveBeenCalledTimes(1);
    });
});
