import { test } from "node:test";
import assert from "node:assert/strict";
import { isCurlCommand, parseCurl } from "../lib/curl";
import { parseCookies, parseRules, type ImportOptions } from "../lib/transfer";
import type { Context } from "../lib/types";

const context: Context = {
  url: "https://api.example.com/v1/orders",
  hostname: "api.example.com",
  host: "api.example.com",
  storeId: "0",
  tabId: 1,
};

test("parses multi-line Chrome DevTools bash cURL, strips browser transport headers, and extracts Cookie", () => {
  const cmd = `curl 'https://api.example.com/v1/orders?page=1' \\
  -H 'accept: application/json' \\
  -H 'authorization: Bearer jwt-123' \\
  -H 'sec-fetch-site: same-origin' \\
  -H 'sec-ch-ua: "Chromium";v="132"' \\
  -H 'Cookie: sid=abc; theme=dark' \\
  --data-raw '{"id":1}'`;
  assert.equal(isCurlCommand(cmd), true);
  const parsed = parseCurl(cmd);
  assert.equal(parsed.host, "api.example.com");
  assert.deepEqual(parsed.headers, [
    { key: "accept", value: "application/json" },
    { key: "authorization", value: "Bearer jwt-123" },
  ]);
  assert.equal(parsed.cookieHeader, "sid=abc; theme=dark");
  assert.deepEqual(parsed.ignoredHeaders, ["sec-fetch-site", "sec-ch-ua"]);
});

test("parses Windows CMD cURL syntax with caret continuations and escaped quotes", () => {
  const cmd = `curl ^"https://staging.example.com/graphql^" ^
  -H ^"x-api-key: key-^\\^"quoted^\\^"^" ^
  -b ^"token=xyz; env=stage^"`;
  const parsed = parseCurl(cmd);
  assert.equal(parsed.host, "staging.example.com");
  assert.deepEqual(parsed.headers, [
    { key: "x-api-key", value: 'key-"quoted"' },
  ]);
  assert.equal(parsed.cookieHeader, "token=xyz; env=stage");
});

test("cURL integrates cleanly with parseRules (header & cookie) and parseCookies (site)", () => {
  const cmd = `curl 'https://svc.internal.test/ping' -H 'X-Trace: trace-9' -H 'Cookie: session=ok; uid=42'`;
  const headerOpts: ImportOptions = {
    target: "header",
    conflict: "skip",
    scope: "domain",
    pattern: "",
    operation: "set",
  };
  const headerRules = parseRules(cmd, headerOpts);
  assert.equal(headerRules.length, 1);
  assert.equal(headerRules[0]!.key, "X-Trace");
  assert.equal(headerRules[0]!.pattern, "svc.internal.test");

  const cookieRules = parseRules(cmd, {
    ...headerOpts,
    target: "cookie",
    operation: "append",
  });
  assert.equal(cookieRules.length, 1);
  assert.equal(cookieRules[0]!.value, "session=ok; uid=42");
  assert.equal(cookieRules[0]!.operation, "append");

  const siteCookies = parseCookies(cmd, context);
  assert.equal(siteCookies.length, 2);
  assert.equal(siteCookies[0]!.name, "session");
});

test("handles bash payloads containing ^\", skips cookie jar filenames, and counts H2 pseudo-headers", () => {
  const cmd = `curl 'https://api.example.com/v2/items' \\
  -H ':authority: api.example.com' \\
  -H ':method: POST' \\
  -H "x-trace: \\"ok\\"" \\
  -b cookies.txt \\
  --data-raw '{"pattern":"^\\"test"}'`;
  const parsed = parseCurl(cmd);
  assert.equal(parsed.host, "api.example.com");
  assert.deepEqual(parsed.headers, [{ key: "x-trace", value: '"ok"' }]);
  assert.equal(parsed.cookieHeader, "");
  assert.deepEqual(parsed.ignoredHeaders, [":authority", ":method"]);
});
