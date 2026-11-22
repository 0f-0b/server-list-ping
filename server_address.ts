import { DEFAULT_PORT } from "./mod.ts";

export function parseProperties(input: string): Map<string, string> {
  return input.length === 0 ? new Map() : new Map(
    new URLSearchParams(`?${input.replace(/(?<![^&])(?![^&])/g, "=")}`),
  );
}

const integerRE = /^-?\d+$/;
const bracketedHostRE = /^\[([^:\]]*:[^\]]*)](?::(\d*))?$/;

export interface ServerAddress {
  readonly host: string;
  readonly port: number;
  readonly properties: ReadonlyMap<string, string>;
}

export function parseServerAddress(input: string): ServerAddress | null {
  let properties: Map<string, string>;
  const queryStart = input.lastIndexOf("?");
  if (queryStart !== -1) {
    properties = parseProperties(input.slice(queryStart + 1));
    input = input.slice(0, queryStart);
  } else {
    properties = new Map();
  }
  const userEnd = input.indexOf("@");
  if (userEnd !== -1) {
    properties.set("_id", input.slice(0, userEnd));
    input = input.slice(userEnd + 1);
  }
  let host: string;
  let portString: string | undefined;
  if (input.startsWith("[")) {
    const match = bracketedHostRE.exec(input);
    if (!match) {
      return null;
    }
    ({ 1: host, 2: portString } = match);
  } else {
    const parts = input.split(":", 3);
    if (parts.length === 2) {
      ({ 0: host, 1: portString } = parts);
    } else {
      host = input;
    }
  }
  let port: number = DEFAULT_PORT;
  if (portString) {
    if (!integerRE.test(portString)) {
      return null;
    }
    port = Number(portString) || 0;
    if (port < 0 || port > 65535) {
      return null;
    }
  }
  return { host, port, properties };
}
