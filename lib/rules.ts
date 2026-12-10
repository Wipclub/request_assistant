import type { Config, Rule } from "./types";
import { activeRules, DEFAULT_ENVIRONMENT_ID, emptyConfig } from "./types";
const TOKEN = /^[!#$%&'*+.^_`|~\w-]+$/;
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** Chromium MV3 declarativeNetRequest allowlist for request-header `append` operations. */
export const APPENDABLE_REQUEST_HEADERS = new Set([
  "accept",
  "accept-encoding",
  "accept-language",
  "access-control-request-headers",
  "cache-control",
  "connection",
  "content-language",
  "cookie",
  "forwarded",
  "if-match",
  "if-none-match",
  "keep-alive",
  "range",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "user-agent",
  "via",
  "want-digest",
  "x-forwarded-for",
]);
export const canAppendHeader = (name: string): boolean =>
  APPENDABLE_REQUEST_HEADERS.has(name.trim().toLowerCase());
const ALL_RESOURCE_TYPES = [
  "main_frame",
  "sub_frame",
  "stylesheet",
  "script",
  "image",
  "font",
  "object",
  "xmlhttprequest",
  "ping",
  "csp_report",
  "media",
  "websocket",
  "webtransport",
  "other",
] as chrome.declarativeNetRequest.ResourceType[];
const API_RESOURCE_TYPES = [
  "xmlhttprequest",
  "other",
  "websocket",
  "webtransport",
] as chrome.declarativeNetRequest.ResourceType[];
const DOCUMENT_RESOURCE_TYPES = [
  "main_frame",
  "sub_frame",
] as chrome.declarativeNetRequest.ResourceType[];
export function normalizeHost(value: string): string {
  const url = new URL(value.includes("://") ? value : `https://${value}`);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    !url.hostname
  )
    throw new Error("请输入有效的 HTTP / HTTPS 域名");
  return url.host.toLowerCase();
}
export function validateRule(input: Rule): Rule {
  if (!input || !["header", "cookie"].includes(input.kind))
    throw new Error("规则类型无效");
  if (!["global", "domain", "regex"].includes(input.scope))
    throw new Error("请选择生效范围");
  if (
    typeof input.key !== "string" ||
    typeof input.value !== "string" ||
    typeof input.pattern !== "string"
  )
    throw new Error("规则内容无效");
  const rule = {
    ...input,
    key: input.kind === "cookie" ? "Cookie" : input.key.trim(),
    enabled: !!input.enabled,
    includeSubdomains: !!input.includeSubdomains,
    operation: input.operation || "set",
  };
  if (!TOKEN.test(rule.key))
    throw new Error("Header 名称只能包含字母、数字和合法符号");
  if (!["set", "append", "remove"].includes(rule.operation))
    throw new Error(
      rule.kind === "cookie" ? "请选择 Cookie 注入方式" : "请选择 Header 操作方式",
    );
  if (/[\r\n\0]/.test(rule.value)) throw new Error("值不能包含换行或空字符");
  if (rule.value.length > 16000)
    throw new Error("值过长，请限制在 16,000 字符以内");
  if (rule.kind === "header" && rule.key.toLowerCase() === "cookie")
    throw new Error("请在「请求 Cookie」中管理 Cookie 头");
  if (
    rule.kind === "header" &&
    rule.operation === "append" &&
    !canAppendHeader(rule.key)
  )
    throw new Error(
      "Chrome 仅允许对标准多值请求头（如 Accept、Cache-Control、X-Forwarded-For）使用「追加」，自定义 Header 请选择「设置 / 覆盖」",
    );
  if (rule.operation === "remove") {
    rule.value = "";
    delete rule.values;
    delete rule.valueAliases;
  } else {
    if (rule.values !== undefined) {
      if (
        rule.kind !== "header" ||
        !Array.isArray(rule.values) ||
        !rule.values.length ||
        rule.values.length > 30 ||
        rule.values.some((value) => typeof value !== "string")
      )
        throw new Error("Header 候选值应为 1–30 个文本值");
      if (
        rule.values.some(
          (value) => /[\r\n\0]/.test(value) || value.length > 16000,
        )
      )
        throw new Error("候选值不能包含换行或空字符，且不能超过 16,000 字符");
      if (new Set(rule.values).size !== rule.values.length)
        throw new Error("候选值不能重复");
      if (!rule.values.includes(rule.value))
        throw new Error("当前值必须是候选值之一");
      rule.values = [...rule.values];
    }
    if (rule.valueAliases !== undefined) {
      if (
        rule.kind !== "header" ||
        !Array.isArray(rule.valueAliases) ||
        rule.valueAliases.length !== (rule.values || [rule.value]).length ||
        rule.valueAliases.some(
          (alias) =>
            typeof alias !== "string" ||
            alias.length > 48 ||
            /[\r\n\0]/.test(alias),
        )
      )
        throw new Error("每个候选值的别名需为 48 字符以内的单行文本");
      rule.valueAliases = rule.valueAliases.map((alias) => alias.trim());
    }
    if (
      rule.kind === "cookie" &&
      (!rule.value.trim() ||
        !rule.value.split(";").every((part) => {
          const i = part.indexOf("=");
          return i > 0 && TOKEN.test(part.slice(0, i).trim());
        }))
    )
      throw new Error("Cookie 格式应为 name=value; other=value");
  }
  if (rule.pathPrefix !== undefined) {
    if (typeof rule.pathPrefix !== "string")
      throw new Error("路径前缀必须以 / 开头");
    const trimmed = rule.pathPrefix.trim();
    if (!trimmed || trimmed === "/") delete rule.pathPrefix;
    else {
      if (
        !trimmed.startsWith("/") ||
        trimmed.length > 200 ||
        /[\s\r\n\0?#]/.test(trimmed)
      )
        throw new Error("路径前缀必须以 / 开头，且不含空格、查询参数或片段");
      if (/[^\x00-\x7F]/.test(trimmed))
        throw new Error("路径前缀仅支持 ASCII 字符（中文请使用 URL 编码）");
      if (rule.scope === "regex")
        throw new Error("旧版正则不支持单独设置路径前缀");
      rule.pathPrefix = trimmed;
    }
  }
  if (rule.resourceScope !== undefined) {
    if (rule.resourceScope === "all") delete rule.resourceScope;
    else if (!["api", "document"].includes(rule.resourceScope))
      throw new Error("请求类型范围无效");
  }
  if (rule.scope === "domain") {
    if (!rule.pattern.trim()) throw new Error("请输入生效域名");
    rule.pattern = normalizeHost(rule.pattern.trim());
  } else if (rule.scope === "regex") {
    if (
      !rule.pattern.trim() ||
      rule.pattern.length > 1000 ||
      /[^\x00-\x7F]/.test(rule.pattern)
    )
      throw new Error("旧版正则必须为 ASCII 字符且不超过 1,000 字符");
    try {
      new RegExp(`^https?://${rule.pattern}/`);
    } catch {
      throw new Error("域名正则格式无效");
    }
  } else rule.pattern = "";
  return rule;
}
/** Change only the selected value on the current rule, preserving concurrent edits. */
export function selectRuleValue(
  config: Config,
  input: { id: string; environmentId: string; value: string },
): Config {
  if (!input || input.environmentId !== config.activeEnvironmentId)
    throw new Error("环境已切换，请刷新后重试");
  const rule = activeRules(config).find((r) => r.id === input.id);
  if (
    !rule ||
    rule.kind !== "header" ||
    rule.operation === "remove" ||
    !(rule.values || [rule.value]).includes(input.value)
  )
    throw new Error("候选值已变化，请刷新后重试");
  rule.value = input.value;
  return config;
}
/** Append to the latest candidate set without overwriting concurrent rule edits. */
export function addRuleValue(
  config: Config,
  input: { id: string; environmentId: string; value: string; alias: string },
): Config {
  if (!input || input.environmentId !== config.activeEnvironmentId)
    throw new Error("环境已切换，请刷新后重试");
  const rule = activeRules(config).find((r) => r.id === input.id);
  if (!rule || rule.kind !== "header" || rule.operation === "remove")
    throw new Error("规则已变化，请返回列表后重试");
  const values = rule.values || [rule.value];
  const next = validateRule({
    ...rule,
    value: input.value,
    values: [...values, input.value],
    valueAliases: [...(rule.valueAliases || values.map(() => "")), input.alias],
  });
  Object.assign(rule, next);
  return config;
}
/** Remove only the target candidate from the latest rule. */
export function removeRuleValue(
  config: Config,
  input: { id: string; environmentId: string; value: string },
): Config {
  if (!input || input.environmentId !== config.activeEnvironmentId)
    throw new Error("环境已切换，请刷新后重试");
  const rule = activeRules(config).find((r) => r.id === input.id);
  if (
    !rule ||
    rule.kind !== "header" ||
    rule.operation === "remove" ||
    typeof input.value !== "string"
  )
    throw new Error("规则已变化，请刷新后重试");
  const values = [...(rule.values || [rule.value])];
  const index = values.indexOf(input.value);
  if (index < 0) throw new Error("候选值已变化，请刷新后重试");
  if (values.length === 1) throw new Error("至少保留一个候选值");
  const aliases = rule.valueAliases ? [...rule.valueAliases] : undefined;
  values.splice(index, 1);
  aliases?.splice(index, 1);
  const next = validateRule({
    ...rule,
    values,
    valueAliases: aliases,
    value: rule.value === input.value ? values[0]! : rule.value,
  });
  Object.assign(rule, next);
  return config;
}
/** Edit one field on the latest candidate without replacing the whole rule. */
export function editRuleValue(
  config: Config,
  input:
    | {
        id: string;
        environmentId: string;
        value: string;
        field: "value" | "alias";
        text: string;
        previousAlias: string;
      }
    | {
        id: string;
        environmentId: string;
        value: string;
        field: "both";
        nextValue: string;
        nextAlias: string;
        previousAlias: string;
      },
): Config {
  if (!input || input.environmentId !== config.activeEnvironmentId)
    throw new Error("环境已切换，请刷新后重试");
  if (input.field === "both") {
    if (
      typeof input.nextValue !== "string" ||
      typeof input.nextAlias !== "string"
    )
      throw new Error("编辑内容无效");
  } else if (
    !["value", "alias"].includes(input.field) ||
    typeof input.text !== "string"
  )
    throw new Error("编辑内容无效");
  const rule = activeRules(config).find((r) => r.id === input.id);
  if (!rule || rule.kind !== "header" || rule.operation === "remove")
    throw new Error("规则已变化，请刷新后重试");
  const values = [...(rule.values || [rule.value])];
  const index = values.indexOf(input.value);
  if (index < 0) throw new Error("候选值已变化，请刷新后重试");
  const aliases = [...(rule.valueAliases || values.map(() => ""))];
  if (input.field === "both") {
    if (input.nextAlias !== input.previousAlias) {
      if (aliases[index] !== input.previousAlias)
        throw new Error("别名已变化，请刷新后重试");
      aliases[index] = input.nextAlias;
    }
    if (input.nextValue !== input.value) values[index] = input.nextValue;
    const next = validateRule({
      ...rule,
      values,
      valueAliases: aliases,
      value:
        input.nextValue !== input.value && rule.value === input.value
          ? input.nextValue
          : rule.value,
    });
    Object.assign(rule, next);
    return config;
  }
  if (input.field === "alias" && aliases[index] !== input.previousAlias)
    throw new Error("别名已变化，请刷新后重试");
  if (input.field === "value") values[index] = input.text;
  else aliases[index] = input.text;
  const next = validateRule({
    ...rule,
    values,
    valueAliases: aliases,
    value:
      input.field === "value" && rule.value === input.value
        ? input.text
        : rule.value,
  });
  Object.assign(rule, next);
  return config;
}
export function validateConfig(config: Config): Config {
  if (
    !config ||
    config.version !== 2 ||
    !Array.isArray(config.rules) ||
    config.rules.length > 500
  )
    throw new Error("配置无效或规则超过 500 条");
  const environments =
    config.environments === undefined
      ? emptyConfig().environments
      : config.environments;
  if (
    !Array.isArray(environments) ||
    !environments.length ||
    environments.length > 30
  )
    throw new Error("环境数量应为 1–30 个");
  const names = new Set<string>();
  const ids = new Set<string>();
  const normalizedEnvironments = environments.map((env) => {
    if (
      !env ||
      typeof env.id !== "string" ||
      !env.id ||
      env.id.length > 100 ||
      typeof env.name !== "string"
    )
      throw new Error("环境配置无效");
    const name = env.name.trim();
    if (!name || name.length > 24) throw new Error("环境名称需为 1–24 个字符");
    if (ids.has(env.id) || names.has(name.toLowerCase()))
      throw new Error("环境名称或标识重复");
    ids.add(env.id);
    names.add(name.toLowerCase());
    return { id: env.id, name };
  });
  const activeEnvironmentId =
    config.activeEnvironmentId || DEFAULT_ENVIRONMENT_ID;
  if (!ids.has(activeEnvironmentId)) throw new Error("当前环境不存在");
  const rules = config.rules.map((input) => {
    const rule = validateRule({
      ...input,
      environmentId: input.environmentId || DEFAULT_ENVIRONMENT_ID,
    });
    if (!ids.has(rule.environmentId!)) throw new Error("规则所属环境不存在");
    return rule;
  });
  if (new Set(rules.map((r) => r.id)).size !== rules.length)
    throw new Error("规则标识重复");
  const seen = new Set<string>();
  for (const rule of rules) {
    const identity = `${rule.environmentId}|${rule.kind}|${rule.key.toLowerCase()}|${rule.scope}|${rule.pattern}|${rule.scope === "domain" ? rule.includeSubdomains : ""}|${rule.pathPrefix || ""}|${rule.resourceScope || "all"}`;
    if (seen.has(identity))
      throw new Error(`相同范围已有 ${rule.key}，请编辑已有规则`);
    seen.add(identity);
  }
  return {
    version: 2,
    enabled: !!config.enabled,
    rules,
    environments: normalizedEnvironments,
    activeEnvironmentId,
  };
}
function pathSuffixRegex(pathPrefix?: string): string {
  if (!pathPrefix || pathPrefix === "/") return "";
  const rest = escapeRegex(pathPrefix.slice(1));
  return pathPrefix.endsWith("/") ? rest : `${rest}(?:[/?#]|$)`;
}
export function ruleRegex(rule: Rule): string {
  const pathSuffix = pathSuffixRegex(rule.pathPrefix);
  if (rule.scope === "global")
    return pathSuffix ? `^https?://[^/]+/${pathSuffix}` : "^https?://";
  if (rule.scope === "regex") return `^https?://${rule.pattern}/`;
  const url = new URL(`https://${rule.pattern}`);
  const subdomains =
    rule.includeSubdomains &&
    !url.hostname.includes(":") &&
    !/^[\d.]+$/.test(url.hostname)
      ? "(?:[^/:]+\\.)*"
      : "";
  return `^https?://${subdomains}${escapeRegex(url.hostname)}${url.port ? `:${url.port}` : "(?::[0-9]+)?"}/${pathSuffix}`;
}
export function compileRulesWithMap(config: Config): {
  rules: chrome.declarativeNetRequest.Rule[];
  map: Record<number, string>;
} {
  if (!config.enabled) return { rules: [], map: {} };
  const map: Record<number, string> = {};
  const rules = activeRules(config).flatMap((rule, index) => {
    if (!rule.enabled) return [];
    const id = index + 1;
    map[id] = rule.id;
    const headerAction: chrome.declarativeNetRequest.ModifyHeaderInfo =
      rule.operation === "remove"
        ? {
            header: rule.key.toLowerCase(),
            operation: "remove" as chrome.declarativeNetRequest.HeaderOperation,
          }
        : {
            header: rule.key.toLowerCase(),
            operation:
              rule.operation as chrome.declarativeNetRequest.HeaderOperation,
            value: rule.value,
          };
    const pathBoost = rule.pathPrefix
      ? Math.min(400, rule.pathPrefix.length * 2)
      : 0;
    const basePriority =
      rule.scope === "global"
        ? 1 + pathBoost
        : rule.scope === "regex"
          ? 500
          : 1000 +
            rule.pattern.length * 2 +
            (rule.includeSubdomains ? 0 : 1) +
            pathBoost * 2;
    const resourceBoost =
      rule.resourceScope === "api" || rule.resourceScope === "document" ? 1 : 0;
    return [
      {
        id,
        priority: basePriority * 2 + resourceBoost,
        action: {
          type: "modifyHeaders" as chrome.declarativeNetRequest.RuleActionType,
          requestHeaders: [headerAction],
        },
        condition: {
          regexFilter: ruleRegex(rule),
          isUrlFilterCaseSensitive: false,
          resourceTypes:
            rule.resourceScope === "api"
              ? API_RESOURCE_TYPES
              : rule.resourceScope === "document"
                ? DOCUMENT_RESOURCE_TYPES
                : ALL_RESOURCE_TYPES,
        },
      },
    ];
  });
  return { rules, map };
}
export function compileRules(
  config: Config,
): chrome.declarativeNetRequest.Rule[] {
  return compileRulesWithMap(config).rules;
}
export function matchesRule(rule: Rule, url: string): boolean {
  try {
    return new RegExp(ruleRegex(rule), "i").test(url);
  } catch {
    return false;
  }
}
export function migrateLegacy(headers: unknown): Config {
  const config = emptyConfig();
  if (!Array.isArray(headers)) return config;
  config.rules = headers.map((h, index) => ({
    id: typeof h.id === "string" ? h.id : `legacy-${index}`,
    environmentId: DEFAULT_ENVIRONMENT_ID,
    kind: String(h.key).toLowerCase() === "cookie" ? "cookie" : "header",
    key: String(h.key ?? ""),
    value: String(h.value ?? ""),
    enabled: h.enabled !== false,
    scope: h.type === "domain" ? "regex" : "global",
    pattern: String(h.pattern ?? ""),
    includeSubdomains: false,
    operation: "set",
  }));
  return config;
}
