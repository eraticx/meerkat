import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { createConnection } from "node:net";

import type { McpOAuthGrant } from "@meerkat/mcp-client";
import { z } from "zod";

import { McpCredentialUnavailableError } from "./oauth-error.js";

const MAX_MESSAGE_BYTES = 256 * 1024;
const VAULT_TIMEOUT_MS = 8_000;
const SERVER_ID = /^[0-9a-f]{16}$/u;
const endpoint = z.string().url();
const recordSchema = z
  .object({
    version: z.literal(1),
    grant: z
      .object({
        serverUrl: endpoint,
        resource: endpoint,
        issuer: endpoint,
        tokenEndpoint: endpoint,
        tokenAuthMethods: z.array(z.string()).optional(),
        client: z
          .object({
            id: z.string().min(1),
            secret: z.string().optional(),
            redirectUri: endpoint,
            tokenAuthMethod: z.string().optional(),
          })
          .strict(),
        tokens: z
          .object({
            accessToken: z.string().regex(/^[A-Za-z0-9._~+/-]+=*$/u),
            refreshToken: z.string().optional(),
            expiresAt: z.number().int().optional(),
            scope: z.string().optional(),
          })
          .strict(),
      })
      .strict(),
  })
  .strict();

/**
 * Accesses the desktop-owned Keychain/DPAPI bridge via a capability passed only to the Backend.
 * The application owns the on-disk format; the native side only handles opaque protected bytes.
 */
export class McpOAuthVault {
  private readonly port: number;
  private readonly capability: string | undefined;

  public constructor(private readonly credentialsDirectory: string) {
    this.port = Number(process.env["MEERKAT_MCP_VAULT_PORT"]);
    this.capability = process.env["MEERKAT_MCP_VAULT_CAPABILITY"];
    // Do not pass the private channel to any children launched later by the Backend.
    delete process.env["MEERKAT_MCP_VAULT_PORT"];
    delete process.env["MEERKAT_MCP_VAULT_CAPABILITY"];
  }

  /** Returns the validated record or null only when the native storage confirms absence. */
  public async read(serverId: string): Promise<McpOAuthGrant | null> {
    const value = await this.request("read", serverId);
    if (value === null) return null;
    try {
      return recordSchema.parse(JSON.parse(value)).grant;
    } catch {
      throw new McpCredentialUnavailableError();
    }
  }

  /** Saves the whole versioned record, never the SDK's pending state or verifier. */
  public async write(serverId: string, grant: McpOAuthGrant): Promise<void> {
    await this.request("write", serverId, JSON.stringify({ version: 1, grant }));
  }

  /** Removes exactly one stable service ID in the current environment; absence is success. */
  public async remove(serverId: string): Promise<void> {
    await this.request("remove", serverId);
  }

  private async request(
    action: "read" | "write" | "remove",
    serverId: string,
    record?: string,
  ): Promise<string | null> {
    if (
      !SERVER_ID.test(serverId) ||
      !Number.isInteger(this.port) ||
      this.port < 1 ||
      this.port > 65_535 ||
      !this.capability ||
      !/^[0-9a-f]{64}$/u.test(this.capability)
    ) {
      throw new McpCredentialUnavailableError();
    }
    const directory = process.platform === "win32" ? this.credentialsDirectory : undefined;
    const message = JSON.stringify({ action, serverId, directory, record }) + "\n";
    if (Buffer.byteLength(message) > MAX_MESSAGE_BYTES) throw new McpCredentialUnavailableError();
    const nonce = randomBytes(32).toString("hex");
    const capability = this.capability;
    const response = await new Promise<unknown>((resolve, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port: this.port });
      const fail = () => {
        socket.destroy();
        reject(new McpCredentialUnavailableError());
      };
      const timer = setTimeout(fail, VAULT_TIMEOUT_MS);
      let authenticated = false;
      let handshake = Buffer.alloc(0);
      let expected: Buffer | undefined;
      const chunks: Buffer[] = [];
      let length = 0;
      socket.once("error", fail);
      socket.once("close", () => {
        clearTimeout(timer);
        fail();
      });
      socket.on("data", (chunk: Buffer) => {
        if (!authenticated) {
          if (handshake.length + chunk.length > 128) return fail();
          handshake = Buffer.concat([handshake, chunk]);
          if (!handshake.includes(10)) return;
          const tag = handshake.toString("ascii");
          if (!/^[0-9a-f]{64}\n$/u.test(tag)) return fail();
          if (!expected) {
            const context = `${tag.trim()}:${nonce}`;
            const proof = createHmac("sha256", capability)
              .update(`request:${context}`)
              .digest("hex");
            expected = createHmac("sha256", capability).update(`reply:${context}`).digest();
            handshake = Buffer.alloc(0);
            socket.write(JSON.stringify({ nonce, proof }) + "\n");
            return;
          }
          if (!timingSafeEqual(Buffer.from(tag.trim(), "hex"), expected)) return fail();
          authenticated = true;
          // Even if the native listener has disappeared and the port was reused, never send plaintext to it.
          socket.end(message);
          return;
        }
        length += chunk.length;
        if (length > MAX_MESSAGE_BYTES) fail();
        else chunks.push(chunk);
      });
      socket.once("end", () => {
        try {
          if (!authenticated) return fail();
          resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
        } catch {
          fail();
        }
      });
    });
    if (!response || typeof response !== "object" || !("ok" in response) || response.ok !== true) {
      throw new McpCredentialUnavailableError();
    }
    if (action !== "read") return null;
    if ("record" in response && (response.record === null || typeof response.record === "string")) {
      return response.record;
    }
    throw new McpCredentialUnavailableError();
  }
}
