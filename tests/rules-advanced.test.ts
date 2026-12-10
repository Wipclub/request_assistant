import { test } from "node:test";
import assert from "node:assert/strict";
import {
  compileRulesWithMap,
  matchesRule,
  validateConfig,
  validateRule,
} from "../lib/rules";
import { emptyConfig, type Rule } from "../lib/types";

const baseRule = (changes: Partial<Rule> = {}): Rule => ({
  id: "r-1",
  environmentId: "default",
  kind: "header",
  key: "X-Custom",
  value: "v1",
  enabled: true,
  scope: "domain",
  pattern: "api.example.com",
  includeSubdomains: true,
  operation: "set",
  ...changes,
});

test("header and cookie operations support set, append (allowlisted) and remove without emitting value on remove", () => {
  const headerAppend = validateRule(
    baseRule({ key: "X-Forwarded-For", operation: "append", value: "10.0.0.2" }),
  );
  assert.equal(headerAppend.operation, "append");

  assert.throws(
    () => validateRule(baseRule({ key: "X-Custom", operation: "append" })),
    /标准多值请求头/,
  );
  assert.throws(
    () => validateRule(baseRule({ key: "Authorization", operation: "append" })),
    /标准多值请求头/,
  );

  const headerRemove = validateRule(
    baseRule({
      id: "r-remove",
      operation: "remove",
      value: "ignored",
      values: ["ignored", "two"],
      valueAliases: ["a", "b"],
    }),
  );
  assert.equal(headerRemove.operation, "remove");
  assert.equal(headerRemove.value, "");
  assert.equal(headerRemove.values, undefined);
  assert.equal(headerRemove.valueAliases, undefined);

  const cookieRemove = validateRule(
    baseRule({
      id: "c-remove",
      kind: "cookie",
      key: "Cookie",
      operation: "remove",
      value: "",
    }),
  );
  assert.equal(cookieRemove.operation, "remove");

  const compiled = compileRulesWithMap({
    ...emptyConfig(),
    rules: [headerAppend, headerRemove, cookieRemove],
  });
  assert.equal(compiled.map[1], headerAppend.id);
  assert.equal(compiled.map[2], headerRemove.id);
  assert.equal(compiled.map[3], cookieRemove.id);
  assert.equal(
    compiled.rules[1]!.action.requestHeaders![0]!.operation,
    "remove",
  );
  assert.equal(
    "value" in compiled.rules[1]!.action.requestHeaders![0]!,
    false,
  );
  assert.equal(
    "value" in compiled.rules[2]!.action.requestHeaders![0]!,
    false,
  );
});

test("pathPrefix respects directory boundaries, global scope, priority and validation", () => {
  const apiRule = validateRule(baseRule({ pathPrefix: "/api" }));
  assert.equal(apiRule.pathPrefix, "/api");
  for (const url of [
    "https://api.example.com/api",
    "https://api.example.com/api/",
    "https://api.example.com/api/v1/users",
    "https://api.example.com/api?page=1",
    "https://sub.api.example.com/api#hash",
  ]) {
    assert.equal(matchesRule(apiRule, url), true, url);
  }
  for (const url of [
    "https://api.example.com/apiv2/users",
    "https://api.example.com/v1/api",
    "https://api.example.com/",
  ]) {
    assert.equal(matchesRule(apiRule, url), false, url);
  }

  const slashOnly = validateRule(baseRule({ pathPrefix: "/" }));
  assert.equal("pathPrefix" in slashOnly, false);

  const globalPath = validateRule(
    baseRule({ scope: "global", pattern: "", pathPrefix: "/graphql" }),
  );
  assert.equal(matchesRule(globalPath, "https://any.test/graphql/query"), true);
  assert.equal(matchesRule(globalPath, "https://any.test/rest/query"), false);

  assert.throws(
    () => validateRule(baseRule({ pathPrefix: "api" })),
    /路径前缀必须以/,
  );
  assert.throws(
    () => validateRule(baseRule({ pathPrefix: "/api?x=1" })),
    /路径前缀/,
  );
  assert.throws(
    () => validateRule(baseRule({ scope: "regex", pattern: "x", pathPrefix: "/api" })),
    /旧版正则/,
  );

  const hostOnlyRule = validateRule(baseRule({ id: "host-only" }));
  const { rules } = compileRulesWithMap({
    ...emptyConfig(),
    rules: [hostOnlyRule, apiRule],
  });
  assert.ok(rules[1]!.priority! > rules[0]!.priority!);
});

test("resourceScope compiles resourceTypes and separates rule uniqueness identity", () => {
  const apiOnly = validateRule(
    baseRule({ id: "r-api", resourceScope: "api", pathPrefix: "/api" }),
  );
  const docOnly = validateRule(
    baseRule({ id: "r-doc", resourceScope: "document", pathPrefix: "/api" }),
  );
  const defaultAll = validateRule(baseRule({ id: "r-all", resourceScope: "all" }));
  assert.equal("resourceScope" in defaultAll, false);

  const valid = validateConfig({
    ...emptyConfig(),
    rules: [apiOnly, docOnly, defaultAll],
  });
  assert.equal(valid.rules.length, 3);

  assert.throws(
    () =>
      validateConfig({
        ...emptyConfig(),
        rules: [apiOnly, { ...apiOnly, id: "dup" }],
      }),
    /相同范围/,
  );

  const compiled = compileRulesWithMap(valid);
  assert.deepEqual(compiled.rules[0]!.condition.resourceTypes, [
    "xmlhttprequest",
    "other",
    "websocket",
    "webtransport",
  ]);
  assert.deepEqual(compiled.rules[1]!.condition.resourceTypes, [
    "main_frame",
    "sub_frame",
  ]);
});

test("validateRule rejects non-ASCII pathPrefix and compileRulesWithMap ranks api/document above all", () => {
  assert.throws(
    () => validateRule(baseRule({ pathPrefix: "/接口" })),
    /ASCII/,
  );

  const sameDomainAll = validateRule(
    baseRule({ id: "r-all", key: "X-Role", pathPrefix: "/api", resourceScope: "all" }),
  );
  const sameDomainApi = validateRule(
    baseRule({ id: "r-api", key: "X-Role", pathPrefix: "/api", resourceScope: "api" }),
  );
  const { rules } = compileRulesWithMap({
    ...emptyConfig(),
    rules: [sameDomainAll, sameDomainApi],
  });
  assert.ok(
    rules[1]!.priority! > rules[0]!.priority!,
    "api resourceScope should strictly outrank all on identical domain+path",
  );
});
