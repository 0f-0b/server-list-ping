import { Buffer } from "node:buffer";
import type { SrvRecord } from "node:dns";
import { getServers, Resolver, resolveSrv } from "node:dns/promises";
import { Socket } from "node:net";
import type { Readable, Writable } from "node:stream";

import { deadlineWithResolvers } from "./deadline_with_resolvers.ts";

const { clz32 } = Math;

/** The default port of a Minecraft server. */
export const DEFAULT_PORT = 25565;

/** Options that can be passed to {@linkcode serverListPing}. */
export interface ServerListPingOptions {
  /** The hostname or the IP address of the server. */
  host: string;
  /** The port of the server. Defaults to {@linkcode DEFAULT_PORT}. */
  port?: number | undefined;
  /**
   * The [protocol version](https://minecraft.wiki/w/Protocol_version). The
   * vanilla server does not use this information. Defaults to `-1`.
   */
  protocol?: number | undefined;
  /** Additional parameters such as `_id`. */
  properties?: ReadonlyMap<string, string> | undefined;
  /** If `true`, do not resolve SRV records. */
  ignoreSrv?: boolean | undefined;
  /** A signal to abort the query. */
  signal?: AbortSignal | undefined;
}

/**
 * Queries a Minecraft server via
 * [Server List Ping](https://minecraft.wiki/w/Java_Edition_protocol/Server_List_Ping).
 *
 * @returns A {@linkcode Promise} that fulfills with the JSON response.
 *
 * @tags allow-net
 */
export async function serverListPing(
  options: ServerListPingOptions,
): Promise<string> {
  let {
    host,
    port = DEFAULT_PORT,
    protocol = -1,
    properties,
    ignoreSrv,
    signal,
  } = options;
  const props = new URLSearchParams(properties);
  if (!ignoreSrv) {
    props.delete("_o");
    if (port === DEFAULT_PORT) {
      try {
        const [record] = await querySrv(signal, `_minecraft._tcp.${host}`);
        if (record) {
          props.append("_o", `${host}:${port}`);
          host = record.name;
          port = record.port;
        }
      } catch {
        // The vanilla client silently ignores all errors here; we do the same.
        // Abort error will resurface later in `deadlineWithResolvers`.
      }
    }
  }
  let intentHost = host;
  if (props.size > 0) {
    intentHost += `?${props.toString().replace(/=(?![^&])/g, "") || "="}`;
  }
  if (intentHost.length > 1024) {
    throw new TypeError("Host is too long");
  }
  const socket = new Socket();
  try {
    return await deadlineWithResolvers(signal, (resolve, reject) => {
      socket.once("error", reject);
      socket.connect(port, host, async () => {
        try {
          sendRequest(socket, protocol, Buffer.from(intentHost), port);
          resolve(await readStatusResponse(socket));
        } catch (e) {
          reject(e);
        }
      });
    });
  } finally {
    socket.destroy();
  }
}

async function querySrv(
  signal: AbortSignal | undefined,
  name: string,
): Promise<SrvRecord[]> {
  if (signal) {
    signal.throwIfAborted();
    const resolver = new Resolver();
    try {
      resolver.setServers(getServers());
    } catch {
      // `getServers` can only fail (under Deno with a `NotCapable` error) if
      // the default resolver has not been configured with custom DNS servers,
      // in which case it is unnecessary to call `resolver.setServers`.
    }
    const onAbort = () => resolver.cancel();
    signal.addEventListener("abort", onAbort);
    try {
      return await resolver.resolveSrv(name);
    } catch (e) {
      if ((e as { code?: string }).code === "ECANCELLED") {
        throw signal.reason;
      }
      throw e;
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
  return await resolveSrv(name);
}

function sendRequest(
  writable: Writable,
  protocol: number,
  host: Buffer,
  port: number,
): undefined {
  writeIntention(writable, protocol, host, port);
  writeStatusRequest(writable);
  writable.end();
}

function writeIntention(
  writable: Writable,
  protocol: number,
  host: Buffer,
  port: number,
): undefined {
  writable.write(leb128Encode(
    leb128Length(0) + leb128Length(protocol) +
      leb128Length(host.length) + host.length + 2 + leb128Length(1),
  ));
  writable.write(leb128Encode(0));
  writable.write(leb128Encode(protocol));
  writable.write(leb128Encode(host.length));
  writable.write(host);
  writable.write(be16Encode(port));
  writable.write(leb128Encode(1));
}

function writeStatusRequest(writable: Writable): undefined {
  writable.write(leb128Encode(leb128Length(0)));
  writable.write(leb128Encode(0));
}

/** `value` must be an integer between 0 and 2¹⁶ − 1. */
function be16Encode(value: number): Buffer<ArrayBuffer> {
  const buf = Buffer.allocUnsafe(2);
  buf.writeUInt16BE(value);
  return buf;
}

/** `value` must be an integer between −2³¹ and 2³² − 1. */
function leb128Encode(value: number): Buffer<ArrayBuffer> {
  const len = leb128Length(value);
  const buf = Buffer.allocUnsafe(len);
  for (let i = 0; i < len - 1; i++) {
    buf[i] = (value & 0x7f) | 0x80;
    value >>>= 7;
  }
  buf[len - 1] = value & 0x7f;
  return buf;
}

/** `value` must be an integer between −2³¹ and 2³² − 1. */
function leb128Length(value: number): number {
  return value === 0 ? 1 : ((38 - clz32(value)) / 7) | 0;
}

async function readStatusResponse(readable: Readable): Promise<string> {
  await takeVarInt21(readable);
  if (await takeVarInt32(readable) !== 0) {
    badProtocol();
  }
  const len = await takeVarInt32(readable);
  if (len > 32767 * 3) {
    badProtocol();
  }
  const response = (await readAll(readable, len)).toString();
  if (response.length > 32767) {
    badProtocol();
  }
  return response;
}

async function takeVarInt21(readable: Readable): Promise<number> {
  let result = 0;
  for (let i = 0; i < 3; i++) {
    const byte = await takeByte(readable);
    result |= (byte & 0x7f) << (i * 7);
    if (byte < 0x80) {
      return result;
    }
  }
  badProtocol();
}

async function takeVarInt32(readable: Readable): Promise<number> {
  let result = 0;
  for (let i = 0; i < 5; i++) {
    const byte = await takeByte(readable);
    result |= (byte & 0x7f) << (i * 7);
    if (byte < 0x80) {
      return result >>> 0;
    }
  }
  badProtocol();
}

async function takeByte(readable: Readable): Promise<number> {
  return (await readAll(readable, 1))[0];
}

async function readAll(
  readable: Readable,
  size: number,
): Promise<Buffer<ArrayBuffer>> {
  const buffer = await readShort(readable, size);
  if (buffer.length !== size) {
    badProtocol();
  }
  return buffer;
}

function readShort(
  readable: Readable,
  size: number,
): Promise<Buffer<ArrayBuffer>> {
  return new Promise((resolve) => {
    if (size === 0 || readable.readableEnded) {
      resolve(Buffer.alloc(0));
      return;
    }
    const data = readable.read(size);
    if (data !== null) {
      resolve(data);
      return;
    }
    const onReadable = () => {
      const data = readable.read(size);
      if (data !== null) {
        readable.off("readable", onReadable);
        readable.off("end", onEnd);
        resolve(data);
      }
    };
    const onEnd = () => {
      readable.off("readable", onReadable);
      readable.off("end", onEnd);
      resolve(Buffer.alloc(0));
    };
    readable.on("readable", onReadable);
    readable.on("end", onEnd);
  });
}

function badProtocol(): never {
  throw new TypeError("Bad protocol");
}
