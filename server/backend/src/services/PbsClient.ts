import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import { normalizeFingerprint, parseRepositoryEndpoint } from "@pbcm/shared";
import {
    RepositoryConfigRepository,
    type RepositoryRow,
} from "../repositories/RepositoryConfigRepository.js";

/** How long a PBS may take, from the first packet to the last byte of its answer. */
const TIMEOUT_MS = 5000;

export interface PbsResponse {
    ok: boolean;
    status: number;
    body: string;
}

/** The PBS showed a certificate that nothing vouches for. No token was sent. */
export class PbsCertificateError extends Error {}

/**
 * The Authorization header for the PBS API. The secret is decrypted here, for this one
 * request, and nowhere else.
 */
export function pbsAuthHeader(repo: RepositoryRow): string {
    const secret = RepositoryConfigRepository.findSecret(repo.id) ?? "";
    return `PBSAPIToken ${repo.username}!${repo.tokenname || "token"}:${secret}`;
}

/**
 * Whether the peer is the PBS the repository means: its certificate validates against a CA,
 * or it is the one whose fingerprint is stored. The same two answers the agent accepts
 * (`resolveFingerprint` in the client's RunPreparation.ts), so a repository its backups
 * reach is one the dashboard reaches, too.
 */
function assertTrusted(socket: tls.TLSSocket, repo: RepositoryRow): void {
    if (socket.authorized) return;
    const stored = normalizeFingerprint(repo.fingerprint);
    if (stored && normalizeFingerprint(socket.getPeerCertificate()?.fingerprint256) === stored) return;
    throw new PbsCertificateError(
        stored
            ? "The PBS shows a certificate that does not match the stored fingerprint"
            : "The certificate of the PBS cannot be verified -- store its fingerprint",
    );
}

/** Opens the connection, and gives it back only once the certificate has been accepted. */
function connect(repo: RepositoryRow, signal: AbortSignal): Promise<{ socket: net.Socket; hostHeader: string }> {
    const baseUrl = repo.base_url ?? "";
    const endpoint = parseRepositoryEndpoint(baseUrl);
    if (!endpoint) return Promise.reject(new Error("Invalid repository address"));
    const { port, protocol } = endpoint;
    // An IPv6 literal carries brackets in a URL and none anywhere else.
    const host = endpoint.host.replace(/^\[|\]$/g, "");
    const hostHeader = new URL(baseUrl).host;

    return new Promise((resolve, reject) => {
        const secure = protocol !== "http:";
        const socket = secure
            ? tls.connect({
                  host,
                  port,
                  // SNI must not carry an IP literal (RFC 6066).
                  ...(net.isIP(host) ? {} : { servername: host }),
                  // Judged in assertTrusted, before anything is sent: Node's own check
                  // knows nothing of a pinned fingerprint.
                  rejectUnauthorized: false,
              })
            : net.connect({ host, port });
        const fail = (err: Error) => {
            socket.destroy();
            reject(err);
        };
        const onAbort = () => fail(new Error("Timed out"));
        signal.addEventListener("abort", onAbort, { once: true });
        socket.once("error", fail);
        socket.once(secure ? "secureConnect" : "connect", () => {
            signal.removeEventListener("abort", onAbort);
            socket.off("error", fail);
            try {
                if (socket instanceof tls.TLSSocket) assertTrusted(socket, repo);
                resolve({ socket, hostHeader });
            } catch (e) {
                fail(e as Error);
            }
        });
    });
}

/**
 * One GET against the API of a repository's PBS, with its token. Rejects when the PBS cannot
 * be reached, takes too long, or shows a certificate nothing vouches for; any answer it
 * gives resolves.
 */
export async function pbsGet(repo: RepositoryRow, path: string, timeoutMs = TIMEOUT_MS): Promise<PbsResponse> {
    const signal = AbortSignal.timeout(timeoutMs);
    const { socket, hostHeader } = await connect(repo, signal);
    try {
        return await new Promise<PbsResponse>((resolve, reject) => {
            const req = http.request(
                {
                    createConnection: () => socket,
                    path: `/api2/json${path}`,
                    headers: { Host: hostHeader, Authorization: pbsAuthHeader(repo), Connection: "close" },
                    signal,
                },
                (res) => {
                    const chunks: Buffer[] = [];
                    res.on("data", (chunk: Buffer) => chunks.push(chunk));
                    res.on("error", reject);
                    res.on("end", () => {
                        const status = res.statusCode ?? 0;
                        resolve({
                            ok: status >= 200 && status < 300,
                            status,
                            body: Buffer.concat(chunks).toString("utf8"),
                        });
                    });
                },
            );
            req.on("error", reject);
            req.end();
        });
    } finally {
        socket.destroy();
    }
}
