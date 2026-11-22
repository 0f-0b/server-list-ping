#!/usr/bin/env -S deno serve --allow-import=jsr.io:443 --allow-net --allow-sys=networkInterfaces

import { serverListPing } from "./mod.ts";
import { parseServerAddress, type ServerAddress } from "./server_address.ts";

const integerRE = /^-?\d+$/;
const unsignedIntegerRE = /^\d+$/;
const defaultTimeout = 10000;
const maxTimeout = 120000;
const handler = async (
  signal: AbortSignal,
  origin: string,
  params: URLSearchParams,
) => {
  let address: ServerAddress | undefined;
  let protocol: number | undefined;
  let timeout = defaultTimeout;
  let ignoreSrv = false;
  for (const [name, value] of params) {
    switch (name) {
      case "address": {
        const result = parseServerAddress(value);
        if (!result?.host) {
          return new Response(
            `Invalid server address '${value}'`,
            { status: 400 },
          );
        }
        address = result;
        break;
      }
      case "protocol":
        if (!integerRE.test(value)) {
          return new Response(
            `Value of parameter 'protocol' must be an integer; got '${value}'`,
            { status: 400 },
          );
        }
        protocol = Number(value);
        if ((protocol | 0) !== protocol) {
          return new Response(
            `Value of parameter 'protocol' must fit in 32 bits; got '${value}'`,
            { status: 400 },
          );
        }
        break;
      case "timeout":
        if (!unsignedIntegerRE.test(value)) {
          return new Response(
            `Value of parameter 'timeout' must be an unsigned integer; got '${value}'`,
            { status: 400 },
          );
        }
        timeout = Number(value);
        if (timeout > maxTimeout) {
          return new Response(
            `Value of parameter 'timeout' must be no greater than ${maxTimeout}; got '${value}'`,
            { status: 400 },
          );
        }
        break;
      case "ignore-srv":
        ignoreSrv = true;
        break;
    }
  }
  if (!address) {
    return new Response(
      `Usage: ${origin}/?address=:address[&protocol=:protocol][&timeout=:ms][&ignore-srv]`,
    );
  }
  const { host, port, properties } = address;
  try {
    const json = await serverListPing({
      host,
      port,
      protocol,
      properties,
      ignoreSrv,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });
    return new Response(json, {
      headers: {
        "cache-control": "no-store",
        "content-type": "application/json",
      },
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") {
      return new Response("Request timed out", { status: 504 });
    }
    return new Response(`Request failed: ${e}`, { status: 502 });
  }
};
// biome-ignore lint/style/noDefaultExport: deno serve
export default {
  async fetch(req) {
    if (!["GET", "HEAD"].includes(req.method)) {
      return new Response(null, {
        status: 501,
        headers: { "connection": "close" },
      });
    }
    const url = new URL(req.url);
    if (url.pathname !== "/") {
      return new Response(null, { status: 404 });
    }
    const res = await handler(req.signal, url.origin, url.searchParams);
    res.headers.append("access-control-allow-origin", "*");
    res.headers.append("allow", "GET, HEAD");
    return res;
  },
} satisfies Deno.ServeDefaultExport;
