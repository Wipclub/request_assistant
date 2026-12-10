import {
  importBundle,
  importRules,
  planCookies,
  cookieSnapshot,
} from "./transfer";
import { planCrossSiteCopy } from "./cookie-snapshots";
import type {
  Config,
  Context,
  CookieSnapshot,
  MatchedRulesReport,
  State,
  Rule,
} from "./types";
import { activeRules, emptyConfig } from "./types";
import { updateEnvironment } from "./environments";
import {
  addRuleValue,
  editRuleValue,
  removeRuleValue,
  selectRuleValue,
  validateConfig,
} from "./rules";
// Preview is an explicit development route. Production extension always uses Chrome APIs.
const preview =
  import.meta.env.DEV && location.protocol !== "chrome-extension:";
export const isPreview = preview;
const sampleConfig: Config = {
  ...emptyConfig(),
  version: 2,
  enabled: true,
  rules: [
    {
      id: "preview-auth",
      kind: "header",
      key: "Authorization",
      value: "Bearer eyJhbGciOiJIUzI1NiJ9.local-dev-token",
      enabled: true,
      scope: "domain",
      pattern: "console.internal.test",
      includeSubdomains: true,
      operation: "set",
    },
    {
      id: "preview-env",
      kind: "header",
      key: "X-Environment",
      value: "staging",
      enabled: true,
      scope: "global",
      pattern: "",
      includeSubdomains: true,
      operation: "set",
    },
    {
      id: "preview-user",
      kind: "header",
      key: "X-Debug-User",
      value: "zhaojisen",
      enabled: false,
      scope: "domain",
      pattern: "console.internal.test",
      includeSubdomains: true,
      operation: "set",
    },
    {
      id: "preview-cookie",
      kind: "cookie",
      key: "Cookie",
      value: "tenant=shanghai; debug_mode=1",
      enabled: true,
      scope: "domain",
      pattern: "console.internal.test",
      includeSubdomains: false,
      operation: "set",
    },
  ],
};
const sampleCookies = [
  {
    name: "session_id",
    value: "c7a42f8e-91d3-local-session",
    domain: "console.internal.test",
    path: "/",
    secure: true,
    httpOnly: true,
    hostOnly: true,
    sameSite: "lax",
    session: true,
    storeId: "0",
  },
  {
    name: "tenant",
    value: "shanghai",
    domain: ".internal.test",
    path: "/",
    secure: true,
    httpOnly: false,
    hostOnly: false,
    sameSite: "lax",
    session: false,
    expirationDate: Date.now() / 1000 + 86400 * 30,
    storeId: "0",
  },
] as chrome.cookies.Cookie[];
async function previewRequest(type: string, payload: any): Promise<any> {
  const key = "header-manager-preview";
  let config: Config = validateConfig(
    JSON.parse(localStorage.getItem(key) || "null") ||
      (new URLSearchParams(location.search).get("state") === "empty"
        ? emptyConfig()
        : structuredClone(sampleConfig)),
  );
  let cookies: chrome.cookies.Cookie[] =
    JSON.parse(localStorage.getItem(`${key}-cookies`) || "null") ||
    structuredClone(sampleCookies);
  let snapshots: CookieSnapshot[] =
    JSON.parse(localStorage.getItem(`${key}-snapshots`) || "null") || [];
  const state = (): State => ({
    config,
    syncError: "",
    dynamicRuleCount: config.enabled
      ? activeRules(config).filter((r) => r.enabled).length
      : 0,
  });
  const previewContext: Context = {
    url: "https://console.internal.test/orders",
    hostname: "console.internal.test",
    host: "console.internal.test",
    storeId: "0",
    tabId: 1,
  };
  if (type === "CONTEXT") return previewContext;
  if (type === "STATE" || type === "SYNC") return state();
  if (type === "MATCHED_RULES") {
    const authRule = activeRules(config).find(
      (r) => r.id === "preview-auth" && r.enabled && config.enabled,
    );
    return {
      supported: true,
      hits: authRule
        ? {
            [authRule.id]: {
              count: 3,
              lastTimeStamp: Date.now() - 8000,
            },
          }
        : {},
    } satisfies MatchedRulesReport;
  }
  if (type === "COOKIES") return cookies;
  if (type === "COOKIE_DOMAINS")
    return [
      { domain: "auth.internal.test", count: 2, httpOnlyCount: 1 },
      { domain: "localhost", count: 1, httpOnlyCount: 0 },
    ];
  if (type === "COOKIE_DOMAIN_PREVIEW") {
    const mockSource = [
      {
        name: "sso_token",
        value: "mock-sso-value",
        domain: String(payload.sourceHost || "auth.internal.test"),
        path: "/",
        secure: true,
        httpOnly: true,
        hostOnly: true,
        sameSite: "lax",
        session: true,
        storeId: "0",
      },
    ] as chrome.cookies.Cookie[];
    return planCrossSiteCopy(mockSource, previewContext, cookies, {
      conflict: payload.conflict,
    });
  }
  if (type === "COPY_COOKIES_FROM_DOMAIN") {
    const sourceHost = String(payload.sourceHost || "auth.internal.test");
    const mockSource = [
      {
        name: "sso_token",
        value: "mock-sso-value",
        domain: sourceHost,
        path: "/",
        secure: true,
        httpOnly: true,
        hostOnly: true,
        sameSite: "lax",
        session: true,
        storeId: "0",
      },
    ] as chrome.cookies.Cookie[];
    const plan = planCrossSiteCopy(mockSource, previewContext, cookies, {
      conflict: payload.conflict === "skip" ? "skip" : "replace",
      selectedKeys: Array.isArray(payload.selectedKeys)
        ? payload.selectedKeys.map(String)
        : undefined,
    });
    let copied = 0;
    let adapted = 0;
    let skipped = 0;
    for (const item of plan) {
      if (item.status === "skipped") {
        skipped++;
        continue;
      }
      const nextCookie = {
        name: item.target.name,
        value: item.target.value,
        domain: item.target.domain,
        path: item.target.path,
        secure: item.target.secure,
        httpOnly: item.target.httpOnly,
        hostOnly: item.target.hostOnly,
        sameSite: item.target.sameSite,
        session: item.target.expirationDate === undefined,
        ...(item.target.expirationDate !== undefined
          ? { expirationDate: item.target.expirationDate }
          : {}),
        storeId: "0",
      } as chrome.cookies.Cookie;
      const idx = cookies.findIndex(
        (c) =>
          c.name === nextCookie.name &&
          c.path === nextCookie.path &&
          c.domain === nextCookie.domain,
      );
      if (idx >= 0) cookies[idx] = nextCookie;
      else cookies.push(nextCookie);
      if (item.status === "adapted") adapted++;
      else copied++;
    }
    localStorage.setItem(`${key}-cookies`, JSON.stringify(cookies));
    return { cookies, copied, adapted, skipped, failed: [] };
  }
  if (type === "COOKIE_SNAPSHOTS") return snapshots;
  if (type === "SAVE_COOKIE_SNAPSHOT") {
    const name = String(payload.name || "测试账号").trim();
    const mappedCookies = cookies.map(
      ({ storeId, session, hostOnly, ...c }) => ({
        ...c,
        hostOnly: !!hostOnly,
      }),
    );
    if (payload.overwriteId) {
      const existing = snapshots.find(
        (item) => item.id === payload.overwriteId,
      );
      if (!existing) throw new Error("快照不存在或已删除");
      existing.updatedAt = Date.now();
      existing.cookies = mappedCookies;
    } else {
      snapshots.unshift({
        id: crypto.randomUUID(),
        hostname: previewContext.hostname,
        name,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        cookies: mappedCookies,
      });
    }
    localStorage.setItem(`${key}-snapshots`, JSON.stringify(snapshots));
    return snapshots;
  }
  if (type === "RENAME_COOKIE_SNAPSHOT") {
    const s = snapshots.find((item) => item.id === payload.id);
    if (s) s.name = String(payload.name || s.name).trim();
    localStorage.setItem(`${key}-snapshots`, JSON.stringify(snapshots));
    return snapshots;
  }
  if (type === "DELETE_COOKIE_SNAPSHOT") {
    snapshots = snapshots.filter((item) => item.id !== payload.id);
    localStorage.setItem(`${key}-snapshots`, JSON.stringify(snapshots));
    return snapshots;
  }
  if (type === "APPLY_COOKIE_SNAPSHOT") {
    const s = snapshots.find((item) => item.id === payload.id);
    if (s) {
      const nextCookies = s.cookies.map((c) => ({
        ...c,
        session: c.expirationDate === undefined,
        storeId: "0",
      })) as chrome.cookies.Cookie[];
      if (payload.clearOthers) {
        cookies = nextCookies;
      } else {
        for (const nextCookie of nextCookies) {
          const idx = cookies.findIndex(
            (c) =>
              c.name === nextCookie.name &&
              c.domain === nextCookie.domain &&
              c.path === nextCookie.path,
          );
          if (idx >= 0) cookies[idx] = nextCookie;
          else cookies.push(nextCookie);
        }
      }
      localStorage.setItem(`${key}-cookies`, JSON.stringify(cookies));
    }
    return {
      cookies,
      restored: s?.cookies.length || 0,
      removed: 0,
      skipped: 0,
      failed: [],
    };
  }
  if (type === "RELOAD_TAB") return true;
  if (new URLSearchParams(location.search).get("fail") === "1")
    throw new Error("保存失败，请重试。输入内容已保留");
  if (type === "IMPORT_RULES") config = importRules(config, payload);
  else if (type === "IMPORT_BUNDLE") config = importBundle(config, payload);
  else if (type === "ADD_RULE_VALUE") config = addRuleValue(config, payload);
  else if (type === "SELECT_RULE_VALUE")
    config = selectRuleValue(config, payload);
  else if (type === "REMOVE_RULE_VALUE")
    config = removeRuleValue(config, payload);
  else if (type === "EDIT_RULE_VALUE") config = editRuleValue(config, payload);
  else if (type === "IMPORT_COOKIES") {
    if (payload.expected !== cookieSnapshot(cookies))
      throw new Error("网站 Cookie 已变化，请返回列表后重新导入");
    const context = await previewRequest("CONTEXT", null);
    const rows = planCookies(cookies, payload.text, context, payload.conflict);
    let imported = 0,
      skipped = 0;
    for (const { item, action } of rows) {
      if (action === "skip") {
        skipped++;
        continue;
      }
      const { original, ...input } = item;
      const value = {
        ...input,
        session: input.expirationDate === undefined,
        storeId: "0",
      } as chrome.cookies.Cookie;
      if (original) cookies[cookies.indexOf(original)] = value;
      else cookies.push(value);
      imported++;
    }
    localStorage.setItem(`${key}-cookies`, JSON.stringify(cookies));
    return { cookies, imported, skipped, failed: [] };
  } else if (type === "SAVE_RULE") {
    if (
      payload.environmentId &&
      payload.environmentId !== config.activeEnvironmentId
    )
      throw new Error("环境已切换，请重新打开规则编辑");
    const rule: Rule = {
      ...payload,
      environmentId: config.activeEnvironmentId,
      id: payload.id || crypto.randomUUID(),
    };
    const index = config.rules.findIndex((r) => r.id === rule.id);
    if (index < 0) config.rules.push(rule);
    else config.rules[index] = rule;
  } else if (type === "ENVIRONMENT")
    config = updateEnvironment(config, payload);
  else if (type === "TOGGLE_ALL") config.enabled = payload;
  else if (type === "TOGGLE_RULE") {
    const r = activeRules(config).find((r) => r.id === payload);
    if (r) r.enabled = !r.enabled;
  } else if (type === "DELETE_RULE")
    config.rules = config.rules.filter((r) => r.id !== payload);
  else if (type === "WRITE_COOKIE") {
    const c = {
      ...payload.input,
      session: !payload.input.expirationDate,
      storeId: "0",
    };
    const i = cookies.findIndex(
      (k) => k.name === c.name && k.domain === c.domain && k.path === c.path,
    );
    if (i < 0) cookies.push(c);
    else cookies[i] = c;
  } else if (type === "DELETE_COOKIE")
    cookies = cookies.filter(
      (c) =>
        !(
          c.name === payload.cookie.name &&
          c.domain === payload.cookie.domain &&
          c.path === payload.cookie.path
        ),
    );
  if (type === "WRITE_COOKIE" || type === "DELETE_COOKIE") {
    localStorage.setItem(`${key}-cookies`, JSON.stringify(cookies));
    return cookies;
  }
  config = validateConfig(config);
  localStorage.setItem(key, JSON.stringify(config));
  return state();
}
export async function isEphemeralActionPopup(): Promise<boolean> {
  if (location.protocol !== "chrome-extension:") return false;
  if (new URLSearchParams(location.search).get("standalone") === "1")
    return false;
  if (typeof chrome?.tabs?.getCurrent !== "function") return false;
  try {
    const tab = await chrome.tabs.getCurrent();
    return !tab;
  } catch {
    return false;
  }
}

export async function openStandaloneImportWindow(params: {
  view: "bundle-import" | "transfer-import";
  target?: "header" | "cookie" | "site";
  sourceTabId?: number;
}): Promise<void> {
  if (location.protocol !== "chrome-extension:" || !chrome?.runtime?.getURL)
    return;
  const search = new URLSearchParams({
    standalone: "1",
    view: params.view,
  });
  if (params.target) search.set("target", params.target);
  if (params.sourceTabId !== undefined)
    search.set("sourceTabId", String(params.sourceTabId));
  const url = chrome.runtime.getURL(`popup.html?${search.toString()}`);
  try {
    if (chrome.windows?.create) {
      await chrome.windows.create({
        url,
        type: "popup",
        width: 500,
        height: 640,
        focused: true,
      });
      return;
    }
  } catch {
    /* Fall back to opening a browser tab when windows API cannot create a popup. */
  }
  if (chrome.tabs?.create) {
    await chrome.tabs.create({ url, active: true });
  }
}

export async function request<T>(type: string, payload?: unknown): Promise<T> {
  if (preview) return previewRequest(type, payload);
  const result = await chrome.runtime.sendMessage({ type, payload });
  if (!result?.ok)
    throw new Error(result?.error || "后台未响应，请在扩展管理页重新加载插件");
  return result.data;
}
