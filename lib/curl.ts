export interface ParsedCurl {
  url: string;
  host: string;
  pathname: string;
  headers: { key: string; value: string }[];
  cookieHeader: string;
  ignoredHeaders: string[];
}

const IGNORED_HEADER_NAMES = new Set([
  ":authority",
  ":method",
  ":path",
  ":scheme",
  "host",
  "content-length",
  "connection",
  "accept-encoding",
  "upgrade-insecure-requests",
  "priority",
  "te",
  "transfer-encoding",
  "pragma",
  "cache-control",
]);

function isIgnoredHeader(name: string): boolean {
  const lower = name.toLowerCase();
  return (
    IGNORED_HEADER_NAMES.has(lower) ||
    lower.startsWith("sec-fetch-") ||
    lower.startsWith("sec-ch-ua")
  );
}

/** Detects whether clipboard/input text is a cURL command copied from DevTools or terminal. */
export function isCurlCommand(text: string): boolean {
  const first = text.trimStart().replace(/^\$\s+/, "");
  return /^curl(?:\s|\\|\^|$)/i.test(first);
}

function unescapeAnsiC(raw: string): string {
  return raw.replace(
    /\\([\\'"nrtbfv0]|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4})/g,
    (_, seq: string) => {
      switch (seq[0]) {
        case "n":
          return "\n";
        case "r":
          return "\r";
        case "t":
          return "\t";
        case "b":
          return "\b";
        case "f":
          return "\f";
        case "v":
          return "\v";
        case "0":
          return "\0";
        case "x":
        case "u":
          return String.fromCharCode(parseInt(seq.slice(1), 16));
        default:
          return seq;
      }
    },
  );
}

function tokenizeCurl(text: string): string[] {
  // Collapse bash `\` and Windows CMD `^` line continuations.
  const normalized = text
    .trim()
    .replace(/^\$\s+/, "")
    .replace(/\^\r?\n/g, " ")
    .replace(/\\\r?\n/g, " ");
  const isCmd = /(?:^|\s)\^"/.test(normalized);
  const tokens: string[] = [];
  let current = "";
  let inToken = false;
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i]!;
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current);
        current = "";
        inToken = false;
      }
      i++;
      continue;
    }
    inToken = true;

    // Bash ANSI-C quoting: $'...'
    if (ch === "$" && normalized[i + 1] === "'") {
      i += 2;
      let buf = "";
      while (i < normalized.length && normalized[i] !== "'") {
        if (normalized[i] === "\\" && i + 1 < normalized.length) {
          buf += normalized[i]! + normalized[i + 1]!;
          i += 2;
        } else {
          buf += normalized[i]!;
          i++;
        }
      }
      if (normalized[i] === "'") i++;
      current += unescapeAnsiC(buf);
      continue;
    }

    if (ch === "'") {
      i++;
      while (i < normalized.length && normalized[i] !== "'") {
        current += normalized[i]!;
        i++;
      }
      if (normalized[i] === "'") i++;
      continue;
    }

    if (ch === '"') {
      i++;
      while (i < normalized.length && normalized[i] !== '"') {
        const inner = normalized[i]!;
        if (isCmd && inner === "^" && i + 1 < normalized.length) {
          current += normalized[i + 1]!;
          i += 2;
        } else if (!isCmd && inner === "\\" && i + 1 < normalized.length) {
          const next = normalized[i + 1]!;
          current += ['"', "\\", "$", "`"].includes(next)
            ? next
            : `\\${next}`;
          i += 2;
        } else {
          current += inner;
          i++;
        }
      }
      if (normalized[i] === '"') i++;
      continue;
    }

    if (isCmd && ch === "^" && normalized[i + 1] === '"') {
      // Chrome DevTools "Copy as cURL (cmd)" wraps arguments in `^"...^"` with `^\^"` for inner quotes.
      i += 2;
      while (i < normalized.length) {
        if (normalized.slice(i, i + 2) === '^"') {
          i += 2;
          break;
        }
        if (normalized.slice(i, i + 3) === "^\\^" && normalized[i + 3] === '"') {
          current += '"';
          i += 4;
        } else if (normalized[i] === "^" && i + 1 < normalized.length) {
          current += normalized[i + 1]!;
          i += 2;
        } else if (normalized[i] === "\\" && normalized[i + 1] === '"') {
          current += '"';
          i += 2;
        } else {
          current += normalized[i]!;
          i++;
        }
      }
      continue;
    }

    if (isCmd && ch === "^" && i + 1 < normalized.length) {
      current += normalized[i + 1]!;
      i += 2;
      continue;
    }

    if (!isCmd && ch === "\\" && i + 1 < normalized.length) {
      current += normalized[i + 1]!;
      i += 2;
      continue;
    }

    current += ch;
    i++;
  }
  if (inToken) tokens.push(current);
  return tokens;
}

const FLAGS_WITH_VALUE = new Set([
  "-X",
  "--request",
  "-d",
  "--data",
  "--data-raw",
  "--data-binary",
  "--data-urlencode",
  "--data-ascii",
  "-F",
  "--form",
  "-u",
  "--user",
  "-e",
  "--referer",
  "-o",
  "--output",
  "-m",
  "--max-time",
  "--connect-timeout",
  "-x",
  "--proxy",
]);

/** Parses a Bash or Windows CMD cURL command into target URL, custom headers, and Cookie string. */
export function parseCurl(text: string): ParsedCurl {
  if (!isCurlCommand(text)) throw new Error("请输入以 curl 开头的命令");
  const tokens = tokenizeCurl(text);
  if (!tokens.length || tokens[0]!.toLowerCase() !== "curl")
    throw new Error("未识别到有效的 curl 命令");

  let rawUrl = "";
  const headerMap = new Map<string, { key: string; value: string }>();
  const cookies: string[] = [];
  const ignoredHeaders: string[] = [];

  const pushHeader = (line: string) => {
    const idx = line.indexOf(":", line.startsWith(":") ? 1 : 0);
    if (idx <= 0) return;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    const lower = key.toLowerCase();
    if (lower === "cookie") {
      if (value) cookies.push(value.replace(/;\s*$/, ""));
      return;
    }
    if (isIgnoredHeader(key)) {
      if (!ignoredHeaders.includes(lower)) ignoredHeaders.push(lower);
      return;
    }
    headerMap.set(lower, { key, value });
  };

  for (let i = 1; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token === "-H" || token === "--header") {
      if (i + 1 < tokens.length) pushHeader(tokens[++i]!);
    } else if (token.startsWith("--header=")) {
      pushHeader(token.slice("--header=".length));
    } else if (token.startsWith("-H") && token.length > 2) {
      pushHeader(token.slice(2));
    } else if (token === "-b" || token === "--cookie") {
      if (i + 1 < tokens.length) {
        const val = tokens[++i]!.trim().replace(/;\s*$/, "");
        if (val && val.includes("=")) cookies.push(val);
      }
    } else if (token.startsWith("--cookie=")) {
      const val = token.slice("--cookie=".length).trim().replace(/;\s*$/, "");
      if (val && val.includes("=")) cookies.push(val);
    } else if (token === "-A" || token === "--user-agent") {
      if (i + 1 < tokens.length)
        headerMap.set("user-agent", {
          key: "User-Agent",
          value: tokens[++i]!,
        });
    } else if (token === "--url") {
      if (i + 1 < tokens.length) rawUrl = tokens[++i]!;
    } else if (token.startsWith("--url=")) {
      rawUrl = token.slice("--url=".length);
    } else if (FLAGS_WITH_VALUE.has(token)) {
      i++;
    } else if (!token.startsWith("-") && !rawUrl) {
      if (/^https?:\/\//i.test(token)) rawUrl = token;
    }
  }

  let host = "";
  let pathname = "";
  if (rawUrl) {
    try {
      const parsedUrl = new URL(rawUrl);
      if (["http:", "https:"].includes(parsedUrl.protocol)) {
        host = parsedUrl.host.toLowerCase();
        pathname = parsedUrl.pathname;
      }
    } catch {
      /* Allow header extraction even if the URL placeholder in cURL is non-standard. */
    }
  }

  return {
    url: rawUrl,
    host,
    pathname,
    headers: [...headerMap.values()],
    cookieHeader: cookies.join("; "),
    ignoredHeaders,
  };
}
