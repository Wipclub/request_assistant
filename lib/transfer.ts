import {
  activeRules,
  DEFAULT_ENVIRONMENT_ID,
  type Config,
  type Context,
  type CookieInput,
  type Rule,
  type RuleKind,
  type RuleOperation,
} from "./types";
import { isCurlCommand, parseCurl } from "./curl";
import { validateConfig, validateRule } from "./rules";
import { validateCookieInput } from "./cookies";
export type TransferTarget = RuleKind | "site";
export interface ImportOptions {
  target: TransferTarget;
  conflict: "skip" | "replace";
  scope: "global" | "domain";
  pattern: string;
  operation: RuleOperation;
}
export interface ImportRequest extends ImportOptions {
  text: string;
  environmentId: string;
  expected: string;
  url?: string;
  tabId?: number;
}
export interface ImportRow<T> {
  item: T;
  action: "add" | "replace" | "skip";
}
export const MAX_IMPORT_BYTES = 1024 * 1024;
function read(text: string): unknown {
  if (
    typeof text !== "string" ||
    new TextEncoder().encode(text).length > MAX_IMPORT_BYTES
  )
    throw new Error("内容不能超过 1 MB");
  const clean = text.replace(/^\uFEFF/, "").trim();
  if (!clean) throw new Error("请粘贴内容或选择文件");
  if (/^[\[{]/.test(clean)) {
    try {
      return JSON.parse(clean);
    } catch {
      throw new Error("JSON 格式不正确，请检查逗号和引号");
    }
  }
  return clean;
}
const record = (v: any): v is Record<string, any> =>
  v && typeof v === "object" && !Array.isArray(v);
function collection(value: any, field: "rules" | "cookies"): unknown {
  if (record(value) && "format" in value) {
    if (value.format !== `request-helper.${field}` || value.version !== 1)
      throw new Error("文件类型或版本不匹配，请选择对应的导入页");
    return value[field];
  }
  return value;
}
function pairs(text: string): { name: string; value: string }[] {
  return text
    .replace(/^cookie\s*:\s*/i, "")
    .replace(/;\s*$/, "")
    .split(";")
    .map((part) => {
      const i = part.indexOf("=");
      if (i <= 0) throw new Error("Cookie 应为 name=value; other=value");
      return { name: part.slice(0, i).trim(), value: part.slice(i + 1).trim() };
    });
}
const ruleIdentity = (r: Rule) =>
  JSON.stringify([
    r.kind,
    r.key.toLowerCase(),
    r.scope,
    r.pattern,
    r.scope === "domain" && r.includeSubdomains,
    r.pathPrefix || "",
    r.resourceScope || "all",
  ]);
export const cookieIdentity = (
  c: Pick<CookieInput, "name" | "domain" | "path" | "partitionKey">,
) =>
  JSON.stringify([
    c.name,
    c.domain.replace(/^\./, "").toLowerCase(),
    c.path,
    c.partitionKey?.topLevelSite || "",
    !!c.partitionKey?.hasCrossSiteAncestor,
  ]);
export const ruleSnapshot = (c: Config) =>
  JSON.stringify([c.activeEnvironmentId, activeRules(c)]);
export const cookieSnapshot = (cookies: chrome.cookies.Cookie[]) =>
  JSON.stringify(
    [...cookies].sort((a, b) =>
      cookieIdentity(a).localeCompare(cookieIdentity(b)),
    ),
  );
function checkCount(items: unknown[]): void {
  if (!items.length || items.length > 500) throw new Error("每次导入 1–500 条");
}
export function parseRules(text: string, options: ImportOptions): Rule[] {
  let data = collection(read(text), "rules");
  let derivedPattern = options.pattern;
  if (typeof data === "string") {
    if (isCurlCommand(data)) {
      const parsed = parseCurl(data);
      if (options.scope === "domain" && !derivedPattern.trim() && parsed.host)
        derivedPattern = parsed.host;
      if (options.target === "cookie") {
        if (!parsed.cookieHeader.trim())
          throw new Error("该 cURL 命令中未包含 Cookie");
        data = [
          {
            key: "Cookie",
            value: pairs(parsed.cookieHeader)
              .map((p) => `${p.name}=${p.value}`)
              .join("; "),
          },
        ];
      } else {
        if (!parsed.headers.length)
          throw new Error(
            "未在 cURL 中找到可导入的自定义 Header（已自动忽略浏览器内置头）",
          );
        data = parsed.headers;
      }
    } else if (options.target === "cookie")
      data = [
        {
          key: "Cookie",
          value: pairs(data)
            .map((p) => `${p.name}=${p.value}`)
            .join("; "),
        },
      ];
    else
      data = data
        .split(/\r?\n/)
        .filter((s) => s.trim())
        .map((line, index) => {
          const i = line.indexOf(":");
          if (i <= 0) throw new Error(`第 ${index + 1} 行应为 Header 名称: 值`);
          return {
            key: line.slice(0, i).trim(),
            value: line.slice(i + 1).trim(),
          };
        });
  } else if (record(data) && !Array.isArray(data))
    data = Object.entries(data).map(([key, value]) => ({ key, value }));
  if (!Array.isArray(data))
    throw new Error("请输入 Header 文本、cURL 命令、JSON 对象或规则数组");
  checkCount(data);
  const seen = new Set<string>();
  return data.map((input, index) => {
    if (!record(input)) throw new Error(`第 ${index + 1} 条规则格式无效`);
    if (input.kind && input.kind !== options.target)
      throw new Error("规则类型不匹配，请切换到对应的标签页导入");
    const rule = validateRule({
      id: `import-${index}`,
      kind: options.target as RuleKind,
      key: input.key ?? input.name,
      value: input.value ?? "",
      ...(input.values !== undefined ? { values: input.values } : {}),
      ...(input.valueAliases !== undefined
        ? { valueAliases: input.valueAliases }
        : {}),
      enabled: input.enabled ?? true,
      scope: input.scope ?? options.scope,
      pattern: input.pattern ?? derivedPattern,
      includeSubdomains: input.includeSubdomains ?? true,
      operation: input.operation ?? options.operation,
      ...(input.pathPrefix !== undefined
        ? { pathPrefix: input.pathPrefix }
        : {}),
      ...(input.resourceScope !== undefined
        ? { resourceScope: input.resourceScope }
        : {}),
    });
    const identity = ruleIdentity(rule);
    if (seen.has(identity))
      throw new Error(`导入内容中存在重复规则：${rule.key}`);
    seen.add(identity);
    return rule;
  });
}
export function planRules(
  config: Config,
  text: string,
  options: ImportOptions,
): ImportRow<Rule>[] {
  return parseRules(text, options).map((item) => {
    const existing = activeRules(config).find(
      (r) => ruleIdentity(r) === ruleIdentity(item),
    );
    return {
      item: {
        ...item,
        ...(existing ? { id: existing.id } : {}),
        environmentId: config.activeEnvironmentId,
      },
      action: existing
        ? options.conflict === "replace"
          ? "replace"
          : "skip"
        : "add",
    };
  });
}
export function importRules(config: Config, payload: ImportRequest): Config {
  if (
    payload.environmentId !== config.activeEnvironmentId ||
    payload.expected !== ruleSnapshot(config)
  )
    throw new Error("环境或规则已变化，请返回列表后重新导入");
  validateOptions(payload);
  const rows = planRules(config, payload.text, payload);
  for (const row of rows) {
    if (row.action === "skip") continue;
    if (row.action === "add")
      config.rules.push({ ...row.item, id: crypto.randomUUID() });
    else
      config.rules[config.rules.findIndex((r) => r.id === row.item.id)] =
        row.item;
  }
  return validateConfig(config);
}
export function validateOptions(options: ImportOptions): void {
  if (
    !options ||
    !["header", "cookie", "site"].includes(options.target) ||
    !["skip", "replace"].includes(options.conflict) ||
    !["global", "domain"].includes(options.scope) ||
    !["set", "append", "remove"].includes(options.operation)
  )
    throw new Error("导入选项无效");
}
export function parseCookies(text: string, context: Context): CookieInput[] {
  let data = collection(read(text), "cookies");
  if (typeof data === "string") {
    if (isCurlCommand(data)) {
      const parsed = parseCurl(data);
      if (!parsed.cookieHeader.trim())
        throw new Error("该 cURL 命令中未包含 Cookie");
      data = pairs(parsed.cookieHeader);
    } else data = pairs(data);
  }
  if (!Array.isArray(data)) throw new Error("请输入 Cookie 字符串或 JSON 数组");
  checkCount(data);
  const seen = new Set<string>();
  return data.map((v, index) => {
    if (!record(v) || typeof v.name !== "string" || typeof v.value !== "string")
      throw new Error(`第 ${index + 1} 条 Cookie 需要 name 和 value`);
    for (const flag of ["hostOnly", "secure", "httpOnly", "session"])
      if (v[flag] !== undefined && typeof v[flag] !== "boolean")
        throw new Error(`第 ${index + 1} 条的 ${flag} 必须为布尔值`);
    if (
      (v.domain !== undefined && typeof v.domain !== "string") ||
      (v.path !== undefined && typeof v.path !== "string")
    )
      throw new Error(`第 ${index + 1} 条 Domain 或 Path 格式无效`);
    if (
      v.partitionKey !== undefined &&
      (!record(v.partitionKey) ||
        typeof v.partitionKey.topLevelSite !== "string" ||
        (v.partitionKey.hasCrossSiteAncestor !== undefined &&
          typeof v.partitionKey.hasCrossSiteAncestor !== "boolean"))
    )
      throw new Error("Cookie 分区信息无效");
    const item: CookieInput = {
      name: v.name,
      value: v.value,
      domain: v.domain ?? context.hostname,
      path: v.path ?? "/",
      hostOnly: v.hostOnly ?? !v.domain?.startsWith("."),
      secure: v.secure ?? context.url.startsWith("https:"),
      httpOnly: v.httpOnly ?? false,
      sameSite: v.sameSite ?? "lax",
      expirationDate: v.session === true ? undefined : v.expirationDate,
      ...(v.partitionKey
        ? {
            partitionKey: {
              topLevelSite: v.partitionKey.topLevelSite,
              ...(v.partitionKey.hasCrossSiteAncestor === undefined
                ? {}
                : {
                    hasCrossSiteAncestor: v.partitionKey.hasCrossSiteAncestor,
                  }),
            },
          }
        : {}),
    };
    validateCookieInput(context, item);
    const key = cookieIdentity(item);
    if (seen.has(key))
      throw new Error(
        `导入内容中存在同名且相同 Domain / Path 的 Cookie：${item.name}`,
      );
    seen.add(key);
    return item;
  });
}
export function planCookies(
  cookies: chrome.cookies.Cookie[],
  text: string,
  context: Context,
  conflict: "skip" | "replace",
): ImportRow<CookieInput>[] {
  const plain = typeof collection(read(text), "cookies") === "string";
  return parseCookies(text, context).map((item) => {
    const existing = cookies.find(
      (c) => cookieIdentity(c) === cookieIdentity(item),
    );
    if (
      existing &&
      !plain &&
      conflict === "replace" &&
      existing.hostOnly !== item.hostOnly
    )
      throw new Error(
        `${item.name} 的主机范围与已有 Cookie 不同，请先在列表中处理`,
      );
    const planned: CookieInput = {
      ...item,
      ...(existing && plain
        ? {
            hostOnly: existing.hostOnly,
            secure: existing.secure,
            httpOnly: existing.httpOnly,
            sameSite: existing.sameSite,
            expirationDate: existing.expirationDate,
          }
        : {}),
      ...(existing ? { domain: existing.domain, original: existing } : {}),
    };
    if (conflict === "replace") validateCookieInput(context, planned);
    return {
      item: planned,
      action: existing ? (conflict === "replace" ? "replace" : "skip") : "add",
    };
  });
}
export function exportRules(config: Config, kind: RuleKind): string {
  return JSON.stringify(
    {
      format: "request-helper.rules",
      version: 1,
      environment: config.environments.find(
        (e) => e.id === config.activeEnvironmentId,
      )?.name,
      rules: activeRules(config)
        .filter((r) => r.kind === kind)
        .map(({ id, environmentId, ...r }) => r),
    },
    null,
    2,
  );
}
export function exportCookies(cookies: chrome.cookies.Cookie[]): string {
  return JSON.stringify(
    {
      format: "request-helper.cookies",
      version: 1,
      cookies: cookies.map(({ storeId, ...c }) => c),
    },
    null,
    2,
  );
}

export const isSensitiveRule = (r: Pick<Rule, "kind" | "key">): boolean =>
  r.kind === "cookie" ||
  /authorization|auth|token|secret|password|session|credential|signature|(?:api|access|private|client|app|signing)[-_]?key/i.test(
    r.key,
  );

const isSensitiveHeaderValue = (value: string): boolean => {
  const trimmed = value.trim();
  return (
    /^bearer\s+/i.test(trimmed) ||
    /^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(trimmed)
  );
};

export function redactRule<T extends Omit<Rule, "id" | "environmentId">>(
  rule: T,
): T {
  if (rule.operation === "remove") return rule;
  const sensitiveByValue =
    rule.kind === "header" &&
    (isSensitiveHeaderValue(rule.value) ||
      (rule.values?.some(isSensitiveHeaderValue) ?? false));
  if (!isSensitiveRule(rule) && !sensitiveByValue) return rule;
  if (rule.kind === "cookie") {
    const value = rule.value
      .split(";")
      .map((part) => {
        const i = part.indexOf("=");
        return i > 0 ? `${part.slice(0, i).trim()}=<REDACTED>` : part.trim();
      })
      .join("; ");
    return { ...rule, value };
  }
  if (rule.values?.length) {
    const selectedIndex = Math.max(0, rule.values.indexOf(rule.value));
    const values = rule.values.map((_, i) => `<REDACTED_${i + 1}>`);
    return {
      ...rule,
      values,
      value: values[selectedIndex]!,
    };
  }
  return { ...rule, value: "<REDACTED>" };
}

export interface BundleEnvironment {
  name: string;
  rules: Omit<Rule, "id" | "environmentId">[];
}

export interface ConfigBundle {
  format: "request-helper.bundle";
  version: 1;
  scope: "all" | "environment";
  redacted: boolean;
  exportedAt: string;
  environments: BundleEnvironment[];
}

export interface BundlePlanRow {
  name: string;
  ruleCount: number;
  action: "add" | "replace" | "skip";
}

export const bundleSnapshot = (c: Config): string =>
  JSON.stringify([c.activeEnvironmentId, c.environments, c.rules]);

/** Exports one environment or all environments as a shareable JSON bundle (optionally redacted). */
export function exportBundle(
  config: Config,
  options: {
    scope: "all" | "environment";
    environmentId?: string;
    redact?: boolean;
  },
): string {
  const targetId = options.environmentId || config.activeEnvironmentId;
  const targets =
    options.scope === "all"
      ? config.environments
      : config.environments.filter((e) => e.id === targetId);
  if (!targets.length) throw new Error("未找到要导出的环境");
  const redact = options.redact !== false;
  const environments: BundleEnvironment[] = targets.map((env) => ({
    name: env.name,
    rules: config.rules
      .filter(
        (r) => (r.environmentId || DEFAULT_ENVIRONMENT_ID) === env.id,
      )
      .map(({ id, environmentId, ...rest }) =>
        redact ? redactRule(rest) : rest,
      ),
  }));
  const bundle: ConfigBundle = {
    format: "request-helper.bundle",
    version: 1,
    scope: options.scope,
    redacted: redact,
    exportedAt: new Date().toISOString(),
    environments,
  };
  return JSON.stringify(bundle, null, 2);
}

/** Parses and validates a request-helper.bundle JSON document. */
export function parseBundle(text: string): ConfigBundle {
  const data = read(text);
  if (
    !record(data) ||
    data.format !== "request-helper.bundle" ||
    data.version !== 1 ||
    !Array.isArray(data.environments)
  )
    throw new Error("请选择有效的环境备份包 JSON（request-helper.bundle）");
  if (!data.environments.length || data.environments.length > 30)
    throw new Error("备份包中的环境数量应为 1–30 个");

  const envNames = new Set<string>();
  const environments: BundleEnvironment[] = data.environments.map(
    (entry: any, envIndex: number) => {
      if (!record(entry) || typeof entry.name !== "string")
        throw new Error(`第 ${envIndex + 1} 个环境格式无效`);
      const name = entry.name.trim();
      if (!name || name.length > 24)
        throw new Error("环境名称需为 1–24 个字符");
      if (envNames.has(name.toLowerCase()))
        throw new Error(`备份包中存在重复环境名：${name}`);
      envNames.add(name.toLowerCase());
      if (!Array.isArray(entry.rules))
        throw new Error(`环境「${name}」的规则列表无效`);
      if (entry.rules.length > 500)
        throw new Error("规则总数不能超过 500 条");

      const seen = new Set<string>();
      const rules = entry.rules.map((rawRule: any, ruleIndex: number) => {
        if (!record(rawRule))
          throw new Error(`环境「${name}」第 ${ruleIndex + 1} 条规则无效`);
        const validated = validateRule({
          id: `bundle-${envIndex}-${ruleIndex}`,
          kind: rawRule.kind,
          key: rawRule.key,
          value: rawRule.value ?? "",
          ...(rawRule.values !== undefined ? { values: rawRule.values } : {}),
          ...(rawRule.valueAliases !== undefined
            ? { valueAliases: rawRule.valueAliases }
            : {}),
          enabled: rawRule.enabled ?? true,
          scope: rawRule.scope ?? "global",
          pattern: rawRule.pattern ?? "",
          includeSubdomains: rawRule.includeSubdomains ?? true,
          operation: rawRule.operation ?? "set",
          ...(rawRule.pathPrefix !== undefined
            ? { pathPrefix: rawRule.pathPrefix }
            : {}),
          ...(rawRule.resourceScope !== undefined
            ? { resourceScope: rawRule.resourceScope }
            : {}),
        });
        const identity = ruleIdentity(validated);
        if (seen.has(identity))
          throw new Error(
            `环境「${name}」存在重复规则：${validated.key}`,
          );
        seen.add(identity);
        const { id, environmentId, ...clean } = validated;
        return clean;
      });
      return { name, rules };
    },
  );
  const totalRules = environments.reduce((sum, e) => sum + e.rules.length, 0);
  if (totalRules > 500)
    throw new Error("备份包中的规则总数不能超过 500 条");
  return {
    format: "request-helper.bundle",
    version: 1,
    scope: data.scope === "environment" ? "environment" : "all",
    redacted: !!data.redacted,
    exportedAt: typeof data.exportedAt === "string" ? data.exportedAt : "",
    environments,
  };
}

/** Plans how a bundle imports against existing environments. */
export function planBundleImport(
  config: Config,
  text: string,
  conflict: "skip" | "replace",
): { redacted: boolean; rows: BundlePlanRow[]; totalRules: number } {
  const bundle = parseBundle(text);
  let projectedEnvs = config.environments.length;
  let projectedRules = config.rules.length;
  const rows: BundlePlanRow[] = bundle.environments.map((env) => {
    const existing = config.environments.find(
      (e) => e.name.toLowerCase() === env.name.toLowerCase(),
    );
    const action = existing
      ? conflict === "replace"
        ? "replace"
        : "skip"
      : "add";
    if (action === "add") {
      projectedEnvs += 1;
      projectedRules += env.rules.length;
    } else if (action === "replace" && existing) {
      const existingCount = config.rules.filter(
        (r) => (r.environmentId || DEFAULT_ENVIRONMENT_ID) === existing.id,
      ).length;
      projectedRules += env.rules.length - existingCount;
    }
    return {
      name: env.name,
      ruleCount: env.rules.length,
      action,
    };
  });
  if (projectedEnvs > 30) throw new Error("导入后环境数不能超过 30 个");
  if (projectedRules > 500) throw new Error("导入后规则总数不能超过 500 条");
  return {
    redacted: bundle.redacted,
    rows,
    totalRules: bundle.environments.reduce((sum, e) => sum + e.rules.length, 0),
  };
}

/** Applies a parsed bundle to a cloned config, enforcing environment/rule limits and expected concurrency check. */
export function importBundle(
  config: Config,
  payload: { text: string; conflict: "skip" | "replace"; expected: string },
): Config {
  if (!payload || !["skip", "replace"].includes(payload.conflict))
    throw new Error("导入选项无效");
  if (payload.expected !== bundleSnapshot(config))
    throw new Error("环境或规则已变化，请重新预览后导入");
  const bundle = parseBundle(payload.text);
  for (const env of bundle.environments) {
    const existing = config.environments.find(
      (e) => e.name.toLowerCase() === env.name.toLowerCase(),
    );
    if (existing) {
      if (payload.conflict === "skip") continue;
      config.rules = config.rules.filter(
        (r) => (r.environmentId || DEFAULT_ENVIRONMENT_ID) !== existing.id,
      );
      for (const r of env.rules) {
        config.rules.push({
          ...r,
          id: crypto.randomUUID(),
          environmentId: existing.id,
        });
      }
    } else {
      const id = crypto.randomUUID();
      config.environments.push({ id, name: env.name });
      for (const r of env.rules) {
        config.rules.push({
          ...r,
          id: crypto.randomUUID(),
          environmentId: id,
        });
      }
    }
  }
  return validateConfig(config);
}
