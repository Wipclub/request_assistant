import {
  currentContext,
  domainMatches,
  listCookies,
  removeCookie,
  validateCookieInput,
  writeCookie,
} from "./cookies";
import { cookieIdentity } from "./transfer";
import type {
  Context,
  CookieDomainSummary,
  CookieInput,
  CookieSnapshot,
  CookieSnapshotItem,
  CrossSiteCopyPlanItem,
  CrossSiteCopyResult,
  SnapshotApplyResult,
} from "./types";

export const COOKIE_SNAPSHOTS_KEY = "headerManagerCookieSnapshotsV1";
const MAX_SNAPSHOTS_PER_HOST = 20;
const MAX_TOTAL_SNAPSHOTS = 200;
const MAX_SNAPSHOT_STORAGE_BYTES = 3 * 1024 * 1024;

/** Extracts a bare lowercase hostname from a domain, host:port, or URL string. */
export function normalizeCookieHostname(input: string): string {
  const raw = input.trim().replace(/^\./, "");
  if (!raw) throw new Error("请输入有效的源网站域名");
  let url: URL;
  try {
    url = new URL(raw.includes("://") ? raw : `https://${raw}`);
  } catch {
    throw new Error("请输入有效的源网站域名");
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname)
    throw new Error("请输入有效的 HTTP / HTTPS 域名");
  return url.hostname.toLowerCase();
}

/** Lists all domains with cookies in the current store, excluding the active hostname. */
export async function listCookieDomains(
  api: typeof chrome,
  context: Context,
): Promise<CookieDomainSummary[]> {
  const all = await api.cookies.getAll(
    context.storeId ? { storeId: context.storeId } : {},
  );
  const currentHost = context.hostname.toLowerCase();
  const map = new Map<string, { count: number; httpOnlyCount: number }>();
  for (const cookie of all) {
    const domain = cookie.domain.replace(/^\./, "").toLowerCase();
    if (!domain || domain === currentHost) continue;
    const entry = map.get(domain) || { count: 0, httpOnlyCount: 0 };
    entry.count++;
    if (cookie.httpOnly) entry.httpOnlyCount++;
    map.set(domain, entry);
  }
  return [...map.entries()]
    .map(([domain, counts]) => ({ domain, ...counts }))
    .sort((a, b) => b.count - a.count || a.domain.localeCompare(b.domain));
}

/** Reads cookies sent to sourceHost, deduplicated by (name, path) preferring the most specific domain. */
export async function listCookiesForDomain(
  api: typeof chrome,
  context: Context,
  sourceHostInput: string,
): Promise<chrome.cookies.Cookie[]> {
  const sourceHost = normalizeCookieHostname(sourceHostInput);
  const all = await api.cookies.getAll(
    context.storeId ? { storeId: context.storeId } : {},
  );
  const matching = all
    .filter((c) =>
      c.hostOnly
        ? c.domain.toLowerCase() === sourceHost
        : domainMatches(sourceHost, c.domain),
    )
    .sort(
      (a, b) =>
        b.domain.replace(/^\./, "").length -
          a.domain.replace(/^\./, "").length ||
        Number(b.hostOnly) - Number(a.hostOnly),
    );
  const deduped = new Map<string, chrome.cookies.Cookie>();
  for (const c of matching) {
    const key = `${c.name}\0${c.path || "/"}`;
    if (!deduped.has(key)) deduped.set(key, c);
  }
  return [...deduped.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path),
  );
}

/** Builds a safe cross-site copy plan targeting targetContext.hostname (hostOnly). */
export function planCrossSiteCopy(
  sourceCookies: chrome.cookies.Cookie[],
  targetContext: Context,
  existingTargetCookies: chrome.cookies.Cookie[],
  options: { selectedKeys?: string[]; conflict?: "replace" | "skip" } = {},
): CrossSiteCopyPlanItem[] {
  const conflict = options.conflict || "replace";
  const isHttps = new URL(targetContext.url).protocol === "https:";
  const targetHost = targetContext.hostname.toLowerCase();
  const nowSec = Date.now() / 1000;
  const keySet = options.selectedKeys ? new Set(options.selectedKeys) : null;

  return sourceCookies
    .filter((c) => !keySet || keySet.has(`${c.name}\0${c.path || "/"}`))
    .map((source) => {
      const notes: string[] = [];
      let status: CrossSiteCopyPlanItem["status"] = "copy";
      let expirationDate = source.expirationDate;
      if (expirationDate !== undefined && expirationDate <= nowSec) {
        expirationDate = undefined;
        status = "adapted";
        notes.push("原有效期已过，转为会话 Cookie");
      }
      if (source.partitionKey) {
        status = "adapted";
        notes.push("已移除分区标记");
      }

      const path = source.path || "/";
      let secure = source.secure;
      let sameSite: `${chrome.cookies.SameSiteStatus}` =
        source.sameSite || "lax";

      if (!isHttps) {
        if (
          source.name.startsWith("__Secure-") ||
          source.name.startsWith("__Host-")
        ) {
          status = "skipped";
          notes.push("HTTP 页面不支持写入 __Secure- / __Host- 前缀 Cookie");
        } else {
          if (secure) {
            secure = false;
            status = "adapted";
            notes.push("目标为 HTTP，已自动取消 Secure");
          }
          if (sameSite === "no_restriction") {
            sameSite = "lax";
            status = "adapted";
            notes.push("目标为 HTTP，已将 SameSite 调整为 Lax");
          }
        }
      } else {
        if (source.name.startsWith("__Host-") && path !== "/") {
          status = "skipped";
          notes.push("__Host- Cookie 的 Path 必须为 /");
        } else if (sameSite === "no_restriction" && !secure) {
          secure = true;
          status = "adapted";
          notes.push("SameSite=None 已启用 Secure");
        }
      }

      const domainMatchesTarget = existingTargetCookies.filter(
        (c) =>
          c.name === source.name &&
          c.path === path &&
          c.domain.replace(/^\./, "").toLowerCase() === targetHost,
      );
      const existing =
        domainMatchesTarget.find((c) => c.hostOnly && !c.partitionKey) ??
        domainMatchesTarget[0];

      const target: CookieInput = {
        name: source.name,
        value: source.value,
        domain: targetContext.hostname,
        path,
        hostOnly: true,
        secure,
        httpOnly: source.httpOnly,
        sameSite,
        ...(expirationDate !== undefined ? { expirationDate } : {}),
        ...(existing &&
        existing.hostOnly &&
        existing.domain.toLowerCase() === targetHost &&
        !existing.partitionKey
          ? { original: existing }
          : {}),
      };

      if (status !== "skipped" && existing && conflict === "skip") {
        status = "skipped";
        notes.push("目标网站已存在同名 Cookie，按设置跳过");
      }

      if (status !== "skipped") {
        try {
          validateCookieInput(targetContext, target);
        } catch (e) {
          status = "skipped";
          notes.push(e instanceof Error ? e.message : "不满足浏览器写入条件");
        }
      }

      return {
        name: source.name,
        sourceDomain: source.domain,
        target,
        status,
        ...(notes.length ? { note: notes.join("；") } : {}),
      };
    });
}

/** Executes cross-site Cookie copy onto the currently active tab. */
export async function executeCrossSiteCopy(
  api: typeof chrome,
  payload: {
    url: string;
    sourceHost: string;
    selectedKeys?: string[];
    conflict?: "replace" | "skip";
  },
): Promise<CrossSiteCopyResult> {
  const context = await currentContext(api);
  if (!context || context.url !== payload.url)
    throw new Error("当前网站已变化，请重新打开插件");
  const sourceCookies = await listCookiesForDomain(
    api,
    context,
    payload.sourceHost,
  );
  if (!sourceCookies.length) throw new Error("源网站没有可复制的 Cookie");
  const existingTarget = await listCookies(api, context);
  const plan = planCrossSiteCopy(sourceCookies, context, existingTarget, {
    selectedKeys: payload.selectedKeys,
    conflict: payload.conflict,
  });

  const result: CrossSiteCopyResult = {
    cookies: [],
    copied: 0,
    adapted: 0,
    skipped: 0,
    failed: [],
  };
  for (const item of plan) {
    if (item.status === "skipped") {
      result.skipped++;
      continue;
    }
    try {
      await writeCookie(api, context, item.target);
      if (item.status === "adapted") result.adapted++;
      else result.copied++;
    } catch (e) {
      result.failed.push({
        name: item.name,
        error: e instanceof Error ? e.message : "写入失败",
      });
    }
  }
  result.cookies = await listCookies(api, context);
  return result;
}

async function readAllSnapshots(api: typeof chrome): Promise<CookieSnapshot[]> {
  const data = await api.storage.local.get(COOKIE_SNAPSHOTS_KEY);
  const list = data[COOKIE_SNAPSHOTS_KEY];
  return Array.isArray(list) ? (list as CookieSnapshot[]) : [];
}

async function writeAllSnapshots(
  api: typeof chrome,
  snapshots: CookieSnapshot[],
): Promise<void> {
  if (
    new TextEncoder().encode(JSON.stringify(snapshots)).length >
    MAX_SNAPSHOT_STORAGE_BYTES
  ) {
    throw new Error("快照总存储空间超出上限，请先删除不需要的旧快照");
  }
  await api.storage.local.set({ [COOKIE_SNAPSHOTS_KEY]: snapshots });
}

function toSnapshotItem(c: chrome.cookies.Cookie): CookieSnapshotItem {
  return {
    name: c.name,
    value: c.value,
    domain: c.domain,
    path: c.path,
    hostOnly: c.hostOnly,
    secure: c.secure,
    httpOnly: c.httpOnly,
    sameSite: c.sameSite,
    ...(c.expirationDate !== undefined
      ? { expirationDate: c.expirationDate }
      : {}),
    ...(c.partitionKey ? { partitionKey: c.partitionKey } : {}),
  };
}

/** Lists Cookie snapshots for the given hostname sorted by newest update first. */
export async function listSnapshots(
  api: typeof chrome,
  hostname: string,
): Promise<CookieSnapshot[]> {
  const host = hostname.toLowerCase();
  return (await readAllSnapshots(api))
    .filter((s) => s.hostname === host)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Saves the current website cookies as a named account snapshot (or overwrites an existing one). */
export async function saveSnapshot(
  api: typeof chrome,
  context: Context,
  input: { name: string; overwriteId?: string },
): Promise<CookieSnapshot[]> {
  const host = context.hostname.toLowerCase();
  const cookies = await listCookies(api, context);
  if (!cookies.length && !input.overwriteId)
    throw new Error("当前网站没有可保存的 Cookie");
  const all = await readAllSnapshots(api);
  const now = Date.now();

  if (input.overwriteId) {
    const existing = all.find(
      (s) => s.id === input.overwriteId && s.hostname === host,
    );
    if (!existing) throw new Error("快照不存在或已删除");
    existing.updatedAt = now;
    existing.cookies = cookies.map(toSnapshotItem);
    await writeAllSnapshots(api, all);
    return listSnapshots(api, host);
  }

  const trimmed = (input.name || "").trim();
  if (!trimmed || trimmed.length > 32)
    throw new Error("快照名称需为 1–32 个字符");
  const hostSnapshots = all.filter((s) => s.hostname === host);
  if (hostSnapshots.length >= MAX_SNAPSHOTS_PER_HOST)
    throw new Error(`单站点最多保存 ${MAX_SNAPSHOTS_PER_HOST} 个快照`);
  if (all.length >= MAX_TOTAL_SNAPSHOTS)
    throw new Error(`总共最多保存 ${MAX_TOTAL_SNAPSHOTS} 个快照，请清理旧快照`);
  if (
    hostSnapshots.some((s) => s.name.toLowerCase() === trimmed.toLowerCase())
  )
    throw new Error(`已存在名为「${trimmed}」的快照`);

  all.push({
    id: crypto.randomUUID(),
    hostname: host,
    name: trimmed,
    createdAt: now,
    updatedAt: now,
    cookies: cookies.map(toSnapshotItem),
  });
  await writeAllSnapshots(api, all);
  return listSnapshots(api, host);
}

/** Renames an existing snapshot on the current hostname. */
export async function renameSnapshot(
  api: typeof chrome,
  hostname: string,
  id: string,
  nextName: string,
): Promise<CookieSnapshot[]> {
  const host = hostname.toLowerCase();
  const trimmed = (nextName || "").trim();
  if (!trimmed || trimmed.length > 32)
    throw new Error("快照名称需为 1–32 个字符");
  const all = await readAllSnapshots(api);
  const target = all.find((s) => s.id === id && s.hostname === host);
  if (!target) throw new Error("快照不存在或已删除");
  if (
    all.some(
      (s) =>
        s.hostname === host &&
        s.id !== id &&
        s.name.toLowerCase() === trimmed.toLowerCase(),
    )
  )
    throw new Error(`已存在名为「${trimmed}」的快照`);
  target.name = trimmed;
  target.updatedAt = Date.now();
  await writeAllSnapshots(api, all);
  return listSnapshots(api, host);
}

/** Deletes a saved snapshot on the current hostname. */
export async function deleteSnapshot(
  api: typeof chrome,
  hostname: string,
  id: string,
): Promise<CookieSnapshot[]> {
  const host = hostname.toLowerCase();
  const all = await readAllSnapshots(api);
  const filtered = all.filter((s) => !(s.id === id && s.hostname === host));
  if (filtered.length === all.length) throw new Error("快照不存在或已删除");
  await writeAllSnapshots(api, filtered);
  return listSnapshots(api, host);
}

/** Restores a saved cookie snapshot to the active website, optionally clearing existing cookies first. */
export async function applySnapshot(
  api: typeof chrome,
  context: Context,
  input: { id: string; clearOthers: boolean; reloadTab: boolean },
): Promise<SnapshotApplyResult> {
  const host = context.hostname.toLowerCase();
  const snapshot = (await readAllSnapshots(api)).find(
    (s) => s.id === input.id && s.hostname === host,
  );
  if (!snapshot) throw new Error("快照不存在或不属于当前网站");

  const result: SnapshotApplyResult = {
    cookies: [],
    restored: 0,
    removed: 0,
    skipped: 0,
    failed: [],
  };

  const nowSec = Date.now() / 1000;
  const isHttps = context.url.startsWith("https://");
  if (input.clearOthers && snapshot.cookies.length > 0) {
    const restorable = snapshot.cookies.some((item) => {
      if (item.expirationDate !== undefined && item.expirationDate <= nowSec)
        return false;
      if (
        !isHttps &&
        (item.secure ||
          item.name.startsWith("__Secure-") ||
          item.name.startsWith("__Host-"))
      )
        return false;
      return true;
    });
    if (!restorable) {
      throw new Error(
        "该快照中的所有 Cookie 均已过期或无法在当前 HTTP 页面恢复，已取消清空当前 Cookie",
      );
    }
  }

  if (input.clearOthers) {
    // Delete broadest parent-domain cookies first so chrome.cookies.get (earliest-creationTime) never blocks child/hostOnly deletion.
    let remaining = (await listCookies(api, context)).sort(
      (a, b) =>
        a.domain.replace(/^\./, "").length -
          b.domain.replace(/^\./, "").length ||
        Number(a.hostOnly) - Number(b.hostOnly) ||
        a.path.length - b.path.length,
    );
    while (remaining.length > 0) {
      const deferred: { cookie: chrome.cookies.Cookie; error: string }[] = [];
      let removedThisPass = 0;
      for (const cookie of remaining) {
        try {
          await removeCookie(api, context, cookie);
          result.removed++;
          removedThisPass++;
        } catch (e) {
          deferred.push({
            cookie,
            error: e instanceof Error ? e.message : "删除失败",
          });
        }
      }
      if (removedThisPass === 0) {
        for (const item of deferred) {
          result.failed.push({ name: item.cookie.name, error: item.error });
        }
        break;
      }
      remaining = deferred.map((d) => d.cookie);
    }
  }

  const existingAfterClear = await listCookies(api, context);
  for (const item of snapshot.cookies) {
    if (item.expirationDate !== undefined && item.expirationDate <= nowSec) {
      result.skipped++;
      continue;
    }
    const existing = existingAfterClear.find(
      (c) => cookieIdentity(c) === cookieIdentity(item),
    );
    const cookieInput: CookieInput = {
      ...item,
      ...(existing && existing.hostOnly === item.hostOnly
        ? { original: existing }
        : {}),
    };
    try {
      await writeCookie(api, context, cookieInput);
      result.restored++;
    } catch (e) {
      result.failed.push({
        name: item.name,
        error: e instanceof Error ? e.message : "写入失败",
      });
    }
  }

  if (input.reloadTab && context.tabId !== undefined && api.tabs?.reload) {
    await api.tabs.reload(context.tabId).catch(() => {});
  }
  result.cookies = await listCookies(api, context);
  return result;
}
