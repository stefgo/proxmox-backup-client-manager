import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { X509Certificate } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { RepositoryRow } from "../repositories/RepositoryConfigRepository.js";

// The repository module opens the database when it is imported.
vi.mock("../repositories/RepositoryConfigRepository.js", () => ({
    RepositoryConfigRepository: { findSecret: () => "s3cret" },
}));
const { PbsCertificateError, pbsAuthHeader, pbsGet } = await import("./PbsClient.js");

/** What reached the server. A token in here was sent. */
const seen: { url?: string; host?: string; authorization?: string }[] = [];
const handler: http.RequestListener = (req, res) => {
    seen.push({ url: req.url, host: req.headers.host, authorization: req.headers.authorization });
    if (req.url?.includes("slow")) return;
    res.statusCode = req.url?.includes("denied") ? 401 : 200;
    res.end('{"data":[]}');
};

let dir: string;
let fingerprint: string;
let secure: https.Server;
let plain: http.Server;
const port = (server: http.Server | https.Server) => (server.address() as AddressInfo).port;

beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pbcm-pbs-"));
    const [key, cert] = [path.join(dir, "key.pem"), path.join(dir, "cert.pem")];
    execFileSync(
        "openssl",
        ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=localhost"],
        { stdio: "ignore" },
    );
    fingerprint = new X509Certificate(fs.readFileSync(cert)).fingerprint256;
    secure = https.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert) }, handler);
    plain = http.createServer(handler);
    await Promise.all([secure, plain].map((s) => new Promise<void>((resolve) => s.listen(0, "127.0.0.1", resolve))));
});

afterAll(() => {
    secure.closeAllConnections();
    plain.closeAllConnections();
    secure.close();
    plain.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

beforeEach(() => {
    seen.length = 0;
});

const repo = (over: Partial<RepositoryRow> = {}) =>
    ({
        id: "r1",
        base_url: `https://127.0.0.1:${port(secure)}/`,
        datastore: "store",
        username: "backup@pbs",
        tokenname: "ha",
        fingerprint: null,
        ...over,
    }) as RepositoryRow;

describe("pbsGet", () => {
    it("accepts a self-signed certificate whose fingerprint is stored, however it is written", async () => {
        const res = await pbsGet(repo({ fingerprint: fingerprint.toLowerCase() }), "/admin/datastore/store/status");
        expect(res).toEqual({ ok: true, status: 200, body: '{"data":[]}' });
        expect(seen).toEqual([
            {
                url: "/api2/json/admin/datastore/store/status",
                host: `127.0.0.1:${port(secure)}`,
                authorization: "PBSAPIToken backup@pbs!ha:s3cret",
            },
        ]);
    });

    it("sends nothing to a server with another certificate", async () => {
        const other = fingerprint.replace(/^../, fingerprint.startsWith("00") ? "11" : "00");
        await expect(pbsGet(repo({ fingerprint: other }), "/x")).rejects.toThrow(/does not match/);
        expect(seen).toEqual([]);
    });

    it("sends nothing to a server it cannot verify and has no fingerprint for", async () => {
        await expect(pbsGet(repo(), "/x")).rejects.toBeInstanceOf(PbsCertificateError);
        expect(seen).toEqual([]);
    });

    it("resolves with an error answer", async () => {
        expect(await pbsGet(repo({ fingerprint }), "/denied")).toMatchObject({ ok: false, status: 401 });
    });

    it("gives up on a server that does not answer", async () => {
        await expect(pbsGet(repo({ fingerprint }), "/slow", 200)).rejects.toThrow();
        expect(seen).toHaveLength(1);
    });

    it("rejects when nothing listens, or the address is none", async () => {
        await expect(pbsGet(repo({ base_url: "https://127.0.0.1:1" }), "/x")).rejects.toThrow(/ECONNREFUSED/);
        await expect(pbsGet(repo({ base_url: "nonsense" }), "/x")).rejects.toThrow(/address/);
    });

    it("goes on working for an address without TLS", async () => {
        expect(await pbsGet(repo({ base_url: `http://127.0.0.1:${port(plain)}` }), "/x")).toMatchObject({ ok: true });
    });
});

describe("pbsAuthHeader", () => {
    it("falls back to the token name `token`", () => {
        expect(pbsAuthHeader(repo({ tokenname: "" }))).toBe("PBSAPIToken backup@pbs!token:s3cret");
    });
});
