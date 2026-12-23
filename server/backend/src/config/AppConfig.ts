import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import * as client from "openid-client";
import YAML from "yaml";
import { logger } from "@pbcm/shared/node";
import {
    AppConfigSchema,
    AppSettingsSchema,
    DEFAULT_SERVER_PORT,
    OidcConfigSchema,
    TunnelSettingsSchema,
    TrustedProxySchema,
    type AppConfigParsed,
    configSyntaxIssue,
    firstIssue,
} from "@pbcm/shared";

import crypto from "crypto";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, "../../../config.yaml");

/**
 * The shape of config.yaml, derived from the schema in `shared` rather than declared
 * twice. The schema is the single definition of what a valid configuration is; this alias
 * exists so the rest of the backend keeps importing a name instead of a Zod type.
 *
 * Note the top level and `settings` stay loose (see AppConfigSchema): unknown keys carry
 * an operator's own additions, and saveConfig() writes this object back into the file.
 */
export type AppConfig = AppConfigParsed;

let configDoc: YAML.Document = new YAML.Document({});
let config: Partial<AppConfig> = {};

/**
 * True while a secretKey generated on this start exists only in memory. Every stored secret
 * is encrypted with it, so anything encrypted now would be unreadable after the next
 * restart -- see secretKeyPersisted(). Cleared by the next successful save.
 */
let secretKeyUnsaved = false;

/**
 * Reads config.yaml as it stands, without filling anything in.
 *
 * Merging defaults used to happen here, by hand, per block. That now belongs to
 * AppConfigSchema — but it cannot run yet: the two secrets below are generated on first
 * start, and validating before that would reject every fresh installation.
 */
function loadConfig() {
    if (fs.existsSync(CONFIG_PATH)) {
        let fileContent = "";
        try {
            fileContent = fs.readFileSync(CONFIG_PATH, "utf-8");
        } catch (e) {
            logger.error({ err: e }, "Failed to load config.yaml");
        }
        // A syntax error does not throw: the parser hands out what it could still read, and a
        // restriction that got lost that way would be off without a word.
        configDoc = YAML.parseDocument(fileContent);
        let issue = configSyntaxIssue(configDoc.errors);
        if (!issue) {
            try {
                config = (configDoc.toJS() ?? {}) as Partial<AppConfig>;
            } catch {
                issue = "an alias (*name) refers to nothing; a value that starts with * needs quotes";
            }
        }
        if (issue) {
            logger.fatal({ path: CONFIG_PATH }, `Invalid config.yaml -- ${issue}`);
            process.exit(1);
        }
    }
}

/**
 * Synchronizes the YAML document with the current config object
 * while preserving structure and comments.
 */
function syncDoc() {
    if (!configDoc.contents) {
        configDoc.contents = configDoc.createNode({});
    }

    const updateRecursive = (path: string[], value: unknown) => {
        if (value !== null && typeof value === "object" && !Array.isArray(value)) {
            for (const [key, val] of Object.entries(value)) {
                updateRecursive([...path, key], val);
            }
        } else {
            configDoc.setIn(path, value);
        }
    };
    
    // Explicitly handle root-level scalar values like jwtSecret
    for (const [key, value] of Object.entries(config)) {
        if (value !== undefined) {
            updateRecursive([key], value);
        }
    }
}

loadConfig();

export function saveConfig() {
    try {
        syncDoc();
        const yamlOutput = configDoc.toString();
        fs.writeFileSync(CONFIG_PATH, yamlOutput);
        secretKeyUnsaved = false;
    } catch (e) {
        logger.error({ err: e, path: CONFIG_PATH }, "Failed to save config.yaml");
        throw e;
    }
}

if (!config.jwtSecret) {
    logger.info("No JWT secret found in config.yaml, generating a new one...");
    config.jwtSecret = crypto.randomBytes(64).toString("hex");
    try {
        saveConfig();
        logger.info("Generated new JWT secret and saved to config.yaml");
    } catch (e) {
        logger.error({ err: e }, "Failed to save generated JWT secret to config.yaml");
    }
}

if (!config.secretKey) {
    logger.info("No secret key found in config.yaml, generating a new one...");
    config.secretKey = crypto.randomBytes(32).toString("hex");
    secretKeyUnsaved = true;
    try {
        saveConfig();
        logger.info("Generated new secret key and saved to config.yaml");
    } catch (e) {
        logger.error({ err: e }, "Failed to save generated secret key to config.yaml");
    }
}

/** The keys the server reads, per block; `""` is the top level. */
const KNOWN_KEYS: Record<string, string[]> = {
    "": Object.keys(AppConfigSchema.shape),
    settings: Object.keys(AppSettingsSchema.shape),
    oidc: Object.keys(OidcConfigSchema.shape),
    security: Object.keys(AppConfigSchema.shape.security.unwrap().shape),
    tunnel: Object.keys(TunnelSettingsSchema.shape),
};

/**
 * Logs every key in config.yaml the server does not read, so a typo -- `hst` for `hsts` --
 * does not leave a default in force without a word. Only a warning: the schemas are loose
 * on purpose, and an operator's own additions stay in the file.
 */
function warnUnknownKeys(raw: Record<string, unknown>) {
    for (const [block, known] of Object.entries(KNOWN_KEYS)) {
        const value = block === "" ? raw : raw[block];
        if (!value || typeof value !== "object" || Array.isArray(value)) continue;
        for (const key of Object.keys(value)) {
            if (known.includes(key)) continue;
            logger.warn(
                { path: CONFIG_PATH, key: block === "" ? key : `${block}.${key}` },
                "Unknown key in config.yaml -- ignored",
            );
        }
    }
}

/**
 * Checks config.yaml and fills in every default, once, at startup.
 *
 * Runs after the two secrets above have been repaired, and before anything reads a value:
 * a configuration error is a startup failure, not something to discover on the first
 * tunnel lease three hours in. That is why it exits instead of falling back to defaults —
 * a server that quietly ran on `maxConcurrentTunnels: 20` because the operator's `"zwanzig"`
 * was ignored would be worse than one that refuses to start and says so.
 *
 * The parsed result is written back through syncDoc(), so the defaults it applied become
 * visible in the file instead of staying implicit.
 */
function validateConfig(): AppConfig {
    const parsed = AppConfigSchema.safeParse(config);

    if (!parsed.success) {
        logger.fatal(
            { path: CONFIG_PATH },
            `Invalid config.yaml — ${firstIssue(parsed.error)}`,
        );
        process.exit(1);
    }

    warnUnknownKeys(config);
    config = parsed.data;
    try {
        saveConfig();
    } catch {
        // Already logged by saveConfig(). A read-only config file is not a reason to
        // refuse service — the values are valid, they just cannot be written back.
    }
    return parsed.data;
}

export const appConfig: AppConfig = validateConfig();

/**
 * Whether secretKey is on disk. A start that generated the key and could not write
 * it (read-only file, missing bind mount) runs on a key that is gone after the restart,
 * and with it every secret encrypted in between: repository secrets, outbound tokens,
 * SSH keys. SecretCrypto refuses to encrypt in that state instead.
 */
export function secretKeyPersisted(): boolean {
    return !secretKeyUnsaved;
}

/**
 * Reads the listen port from config.yaml or PBCM_SERVER_PORT. The environment wins, so a
 * container needs one variable rather than a mounted config file just to move the port.
 * The agent reads its own port exactly this way (see resolveListenPort in client/src/core).
 *
 * A value that is not a port is refused rather than silently replaced by the default: a
 * server listening somewhere other than where its operator put it takes every agent with
 * it. Node reads port 0 as "any free port", which is never what this setting means.
 */
function resolveServerPort(): number {
    const raw = process.env.PBCM_SERVER_PORT ?? appConfig.port;
    if (raw === undefined || raw === null || raw === "") return DEFAULT_SERVER_PORT;

    const port = Number(raw);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        logger.fatal(
            { value: raw },
            "Invalid listen port -- expected an integer between 1 and 65535",
        );
        process.exit(1);
    }
    return port;
}

export const serverPort: number = resolveServerPort();

/**
 * Reads the trusted reverse proxies from config.yaml or PBCM_TRUSTED_PROXIES (comma
 * separated). The environment wins, as it does for the port, so a container behind a proxy
 * needs no config file edit to say so.
 *
 * Read once, at startup: Fastify takes `trustProxy` when the instance is created, so a
 * change through the settings page only applies after a restart. An unusable entry in the
 * variable ends the start — the file's entries are already checked by AppConfigSchema.
 */
function resolveTrustedProxies(): string[] {
    const raw = process.env.PBCM_TRUSTED_PROXIES;
    if (raw === undefined || raw.trim() === "") {
        return appConfig.security.trusted_proxies;
    }

    const entries = raw
        .split(",")
        .map((entry) => entry.trim())
        .filter((entry) => entry !== "");
    for (const entry of entries) {
        if (!TrustedProxySchema.safeParse(entry).success) {
            logger.fatal(
                { value: entry },
                "Invalid PBCM_TRUSTED_PROXIES entry -- expected an IP address, a CIDR network, or loopback, linklocal, uniquelocal",
            );
            process.exit(1);
        }
    }
    return entries;
}

export const trustedProxies: string[] = resolveTrustedProxies();

/**
 * A secret that comes from the environment: `<name>`, or `<name>_FILE` naming a file that
 * holds it (a Docker or Podman secret).
 *
 * Fatal when both are set or the file cannot be read or is empty: a server that started
 * without the secret it was given would fail later, somewhere that no longer says why.
 */
function readSecretFromEnv(name: string): string | null {
    const value = process.env[name]?.trim() || null;
    const file = process.env[`${name}_FILE`]?.trim() || null;
    if (value && file) {
        logger.fatal(`Set ${name} or ${name}_FILE, not both`);
        process.exit(1);
    }
    if (!file) return value;

    let content: string;
    try {
        content = fs.readFileSync(path.resolve(path.dirname(CONFIG_PATH), file), "utf8").trim();
    } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        logger.fatal(`${name}_FILE cannot be read at ${file}${code ? ` (${code})` : ""}`);
        process.exit(1);
    }
    if (!content) {
        logger.fatal(`${name}_FILE is empty: ${file}`);
        process.exit(1);
    }
    return content;
}

/** As short as config.yaml allows (`statusToken` in AppConfigSchema). */
const STATUS_TOKEN_MIN_LENGTH = 32;

/**
 * The token a reader without a session sends to read `GET /api/v1/status`:
 * `PBCM_STATUS_TOKEN` or `PBCM_STATUS_TOKEN_FILE`, else `statusToken` from config.yaml, else
 * none -- and without one that route asks for a session like every other.
 *
 * Kept apart from `appConfig`: that object is written back to the file, and a value from the
 * environment must not end up there. One that is too short stops the server, as it does in
 * the file.
 */
function resolveStatusToken(): string | null {
    const fromEnv = readSecretFromEnv("PBCM_STATUS_TOKEN");
    if (fromEnv !== null && fromEnv.length < STATUS_TOKEN_MIN_LENGTH) {
        logger.fatal(`PBCM_STATUS_TOKEN needs at least ${STATUS_TOKEN_MIN_LENGTH} characters`);
        process.exit(1);
    }
    return fromEnv ?? appConfig.statusToken ?? null;
}

export const statusToken: string | null = resolveStatusToken();

export function updateConfig(updates: Partial<AppConfig>) {
    Object.assign(appConfig, updates);
    config = appConfig;
    saveConfig();
}

/**
 * The OIDC block, if it is switched on. The schema has checked the fields at startup, but
 * TypeScript cannot follow that from `enabled` to the fields, so callers get them narrowed.
 */
export function getEnabledOidcSettings(): {
    issuer: string;
    client_id: string;
    client_secret: string;
    redirect_uri: string;
} | null {
    const oidc = appConfig.oidc;
    if (!oidc?.enabled) return null;
    return {
        issuer: oidc.issuer as string,
        client_id: oidc.client_id as string,
        client_secret: oidc.client_secret as string,
        redirect_uri: oidc.redirect_uri as string,
    };
}

let oidcConfig: client.Configuration | null = null;

export async function initOIDC() {
    const oidc = getEnabledOidcSettings();
    if (oidc) {
        try {
            oidcConfig = await client.discovery(
                new URL(oidc.issuer),
                oidc.client_id,
                oidc.client_secret
            );
            logger.info("OIDC Client initialized");
        } catch (e) {
            logger.error({ err: e }, "Failed to initialize OIDC client");
        }
    }
}

export function getOidcConfig() {
    return oidcConfig;
}
