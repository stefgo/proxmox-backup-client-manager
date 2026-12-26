import type { FastifyReply, FastifyRequest } from "fastify";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RestoreSnapshotPayload } from "@pbcm/shared";

const send = vi.hoisted(() => vi.fn());
const registerRunTarget = vi.hoisted(() => vi.fn());

vi.mock("../services/ProxyService.js", () => ({ ProxyService: { sendFireAndForget: send } }));
vi.mock("../repositories/ClientTunnelRepository.js", () => ({
    ClientTunnelRepository: new Proxy({}, { get: () => () => ({}) }),
}));
vi.mock("../services/TunnelService.js", () => ({ TunnelService: { registerRunTarget } }));
vi.mock("./websocket/TunnelLease.js", () => ({ TunnelLease: { configuredTarget: () => "target" } }));
vi.mock("../services/JobSecrets.js", () => ({
    managedRepository: () => ({ repositoryId: "7", baseUrl: "https://pbs:8007" }),
    completeJobSecrets: vi.fn(),
    redactJob: vi.fn(),
}));

const { JobController } = await import("./JobController.js");

async function restore(body: object) {
    const reply = { code: vi.fn(() => reply), send: vi.fn((payload: unknown) => payload) };
    const answer = await JobController.triggerRestore(
        {
            params: { clientId: "c1" },
            body: {
                snapshot: "host/c1/2026-01-02T03:04:05Z",
                targetPath: "/restore",
                repositoryId: "7",
                ...body,
            },
        } as unknown as FastifyRequest,
        reply as unknown as FastifyReply,
    );
    return { reply, answer, payloads: send.mock.calls.map((c) => c[2] as RestoreSnapshotPayload) };
}

beforeEach(() => vi.clearAllMocks());

describe("triggerRestore", () => {
    it("starts a run of its own for every archive", async () => {
        const { answer, payloads } = await restore({ archives: ["root.pxar", "etc.pxar"], listFiles: true });
        expect(payloads.map((p) => [p.archives, p.targetPath, p.listFiles])).toEqual([
            [["root.pxar"], "/restore/root", true],
            [["etc.pxar"], "/restore/etc", true],
        ]);
        const runIds = payloads.map((p) => p.runId);
        expect(new Set(runIds).size).toBe(2);
        expect(answer).toEqual({ status: "triggered", runIds });
    });

    it("authorises the tunnel for each of them", async () => {
        const { payloads } = await restore({ archives: ["root.pxar", "etc.pxar"], tunnel: { required: true } });
        expect(payloads).toHaveLength(2);
        expect(registerRunTarget.mock.calls.map((c) => c[1])).toEqual(payloads.map((p) => p.runId));
    });

    it("refuses a restore of nothing", async () => {
        const { reply, payloads } = await restore({ archives: [] });
        expect(reply.code).toHaveBeenCalledWith(400);
        expect(payloads).toEqual([]);
    });
});
