import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applySnapshot,
  deleteSnapshot,
  executeCrossSiteCopy,
  listCookieDomains,
  listCookiesForDomain,
  listSnapshots,
  planCrossSiteCopy,
  renameSnapshot,
  saveSnapshot,
} from "../lib/cookie-snapshots";
import type { Context } from "../lib/types";

function createMockCookieChrome(
  initialContext: Context,
  initialCookies: chrome.cookies.Cookie[] = [],
) {
  let ctx = initialContext;
  let jar = structuredClone(initialCookies);
  const store: Record<string, unknown> = {};
  const reloads: number[] = [];

  const api = {
    storage: {
      local: {
        get: async (key: string) => ({ [key]: structuredClone(store[key]) }),
        set: async (data: Record<string, unknown>) => {
          Object.assign(store, structuredClone(data));
        },
      },
    },
    tabs: {
      query: async () => [{ id: ctx.tabId, url: ctx.url }],
      reload: async (tabId: number) => {
        reloads.push(tabId);
      },
    },
    cookies: {
      getAllCookieStores: async () => [{ id: ctx.storeId || "0", tabIds: [ctx.tabId] }],
      getPartitionKey: async () => ({}),
      getAll: async () => structuredClone(jar),
      get: async (details: {
        url: string;
        name: string;
        partitionKey?: chrome.cookies.CookiePartitionKey;
      }) => {
        const u = new URL(details.url);
        return jar.find(
          (c) =>
            c.name === details.name &&
            u.pathname.startsWith(c.path) &&
            (c.partitionKey?.topLevelSite || "") ===
              (details.partitionKey?.topLevelSite || "") &&
            (c.hostOnly
              ? c.domain === u.hostname
              : u.hostname === c.domain.replace(/^\./, "") ||
                u.hostname.endsWith(`.${c.domain.replace(/^\./, "")}`)),
        );
      },
      set: async (details: any) => {
        const u = new URL(details.url);
        const domain = details.domain || u.hostname;
        const hostOnly = !details.domain;
        const next = {
          name: details.name,
          value: details.value,
          domain,
          path: details.path || "/",
          hostOnly,
          secure: !!details.secure,
          httpOnly: !!details.httpOnly,
          sameSite: details.sameSite || "lax",
          session: details.expirationDate === undefined,
          expirationDate: details.expirationDate,
          storeId: details.storeId || "0",
          ...(details.partitionKey ? { partitionKey: details.partitionKey } : {}),
        } as chrome.cookies.Cookie;
        const idx = jar.findIndex(
          (c) =>
            c.name === next.name &&
            c.domain === next.domain &&
            c.path === next.path &&
            c.hostOnly === next.hostOnly &&
            (c.partitionKey?.topLevelSite || "") ===
              (next.partitionKey?.topLevelSite || ""),
        );
        if (idx >= 0) jar[idx] = next;
        else jar.push(next);
        return next;
      },
      remove: async (details: {
        url: string;
        name: string;
        partitionKey?: chrome.cookies.CookiePartitionKey;
      }) => {
        const u = new URL(details.url);
        const idx = jar.findIndex(
          (c) =>
            c.name === details.name &&
            c.domain.replace(/^\./, "") === u.hostname &&
            (c.partitionKey?.topLevelSite || "") ===
              (details.partitionKey?.topLevelSite || ""),
        );
        if (idx < 0) return null;
        jar.splice(idx, 1);
        return details;
      },
    },
  } as unknown as typeof chrome;

  return {
    api,
    jar: () => jar,
    reloads: () => reloads,
    setContext: (next: Context) => {
      ctx = next;
    },
  };
}

const httpLocal: Context = {
  url: "http://localhost:3000/dashboard",
  hostname: "localhost",
  host: "localhost:3000",
  tabId: 7,
  storeId: "0",
};

test("cross-site copy lists domains, preserves HttpOnly, adapts HTTPS->HTTP Secure flags and guards prefixes", async () => {
  const future = Date.now() / 1000 + 86400;
  const mock = createMockCookieChrome(httpLocal, [
    {
      name: "sid",
      value: "prod-session",
      domain: ".example.com",
      path: "/",
      hostOnly: false,
      secure: true,
      httpOnly: true,
      sameSite: "no_restriction",
      session: false,
      expirationDate: future,
      storeId: "0",
    },
    {
      name: "__Host-csrf",
      value: "secret",
      domain: "app.example.com",
      path: "/",
      hostOnly: true,
      secure: true,
      httpOnly: false,
      sameSite: "lax",
      session: true,
      storeId: "0",
    },
    {
      name: "local_pref",
      value: "dark",
      domain: "localhost",
      path: "/",
      hostOnly: true,
      secure: false,
      httpOnly: false,
      sameSite: "lax",
      session: true,
      storeId: "0",
    },
  ]);

  const domains = await listCookieDomains(mock.api, httpLocal);
  assert.equal(domains.find((d) => d.domain === "example.com")!.httpOnlyCount, 1);
  assert.equal(domains.some((d) => d.domain === "localhost"), false);

  const sourceCookies = await listCookiesForDomain(
    mock.api,
    httpLocal,
    "https://app.example.com/login",
  );
  assert.equal(sourceCookies.length, 2);

  const plan = planCrossSiteCopy(
    sourceCookies,
    httpLocal,
    mock.jar().filter((c) => c.domain === "localhost"),
  );
  const sidPlan = plan.find((p) => p.name === "sid")!;
  assert.equal(sidPlan.status, "adapted");
  assert.equal(sidPlan.target.httpOnly, true);
  assert.equal(sidPlan.target.secure, false);
  assert.equal(sidPlan.target.sameSite, "lax");

  const hostPlan = plan.find((p) => p.name === "__Host-csrf")!;
  assert.equal(hostPlan.status, "skipped");
  assert.match(hostPlan.note!, /HTTP/);

  const res = await executeCrossSiteCopy(mock.api, {
    url: httpLocal.url,
    sourceHost: "app.example.com",
    conflict: "replace",
  });
  assert.equal(res.adapted, 1);
  assert.equal(res.skipped, 1);
  const copiedSid = res.cookies.find((c) => c.name === "sid")!;
  assert.equal(copiedSid.httpOnly, true);
  assert.equal(copiedSid.value, "prod-session");
  assert.equal(copiedSid.domain, "localhost");
});

test("multi-account cookie snapshots save, rename, overwrite, switch cleanly and optionally reload", async () => {
  const mock = createMockCookieChrome(httpLocal, [
    {
      name: "auth",
      value: "admin-token",
      domain: "localhost",
      path: "/",
      hostOnly: true,
      secure: false,
      httpOnly: true,
      sameSite: "lax",
      session: true,
      storeId: "0",
    },
  ]);

  let snapshots = await saveSnapshot(mock.api, httpLocal, { name: "管理员" });
  assert.equal(snapshots.length, 1);
  const adminId = snapshots[0]!.id;

  // Simulate switching account manually on site
  mock.jar().length = 0;
  mock.jar().push({
    name: "auth",
    value: "guest-token",
    domain: "localhost",
    path: "/",
    hostOnly: true,
    secure: false,
    httpOnly: true,
    sameSite: "lax",
    session: true,
    storeId: "0",
  });
  mock.jar().push({
    name: "extra_guest_flag",
    value: "1",
    domain: "localhost",
    path: "/",
    hostOnly: true,
    secure: false,
    httpOnly: false,
    sameSite: "lax",
    session: true,
    storeId: "0",
  });

  snapshots = await saveSnapshot(mock.api, httpLocal, { name: "游客" });
  assert.equal(snapshots.length, 2);

  // Apply admin snapshot with clearOthers=true, reloadTab=true
  const applied = await applySnapshot(mock.api, httpLocal, {
    id: adminId,
    clearOthers: true,
    reloadTab: true,
  });
  assert.equal(applied.restored, 1);
  assert.equal(applied.removed, 2);
  assert.equal(applied.cookies.length, 1);
  assert.equal(applied.cookies[0]!.value, "admin-token");
  assert.equal(applied.cookies[0]!.httpOnly, true);
  assert.deepEqual(mock.reloads(), [7]);

  await renameSnapshot(mock.api, httpLocal.hostname, adminId, "超级管理员");
  assert.equal(
    (await listSnapshots(mock.api, httpLocal.hostname)).find(
      (s) => s.id === adminId,
    )!.name,
    "超级管理员",
  );
  await deleteSnapshot(mock.api, httpLocal.hostname, adminId);
  assert.equal((await listSnapshots(mock.api, httpLocal.hostname)).length, 1);
});

test("cross-site copy adapts non-secure no_restriction on HTTP, snapshot preserves partitionKey, clears 3-level hierarchy, and guards empty-restorable clear", async () => {
  const httpsApp: Context = {
    url: "https://app.example.com/dashboard",
    hostname: "app.example.com",
    host: "app.example.com",
    storeId: "0",
    tabId: 11,
    partitionKey: { topLevelSite: "https://example.com" },
  };
  const httpSameSite: Context = {
    url: "http://app.example.com/dashboard",
    hostname: "app.example.com",
    host: "app.example.com",
    storeId: "0",
    tabId: 12,
  };

  // HTTP non-secure no_restriction adaptation
  const copyPlan = planCrossSiteCopy(
    [
      {
        name: "cross_flag",
        value: "1",
        domain: "auth.example.com",
        path: "/",
        hostOnly: true,
        secure: false,
        httpOnly: false,
        sameSite: "no_restriction",
        session: true,
        storeId: "0",
      } as chrome.cookies.Cookie,
    ],
    httpLocal,
    [],
  );
  assert.equal(copyPlan[0]!.status, "adapted");
  assert.equal(copyPlan[0]!.target.sameSite, "lax");

  // 3-level domain cookie clearing + partitionKey preservation
  const mock = createMockCookieChrome(httpsApp, [
    {
      name: "sid",
      value: "root",
      domain: ".example.com",
      path: "/",
      hostOnly: false,
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      session: true,
      storeId: "0",
    },
    {
      name: "sid",
      value: "sub",
      domain: ".app.example.com",
      path: "/",
      hostOnly: false,
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      session: true,
      storeId: "0",
    },
    {
      name: "sid",
      value: "host",
      domain: "app.example.com",
      path: "/",
      hostOnly: true,
      secure: true,
      httpOnly: true,
      sameSite: "lax",
      session: true,
      storeId: "0",
      partitionKey: { topLevelSite: "https://example.com" },
    },
  ]);

  const saved = await saveSnapshot(mock.api, httpsApp, { name: "multi-tier" });
  const snapId = saved[0]!.id;
  assert.deepEqual(
    saved[0]!.cookies.find((c) => c.hostOnly)?.partitionKey,
    { topLevelSite: "https://example.com" },
  );

  // Applying HTTPS-only snapshot on HTTP with clearOthers should abort before clearing
  await assert.rejects(
    applySnapshot(mock.api, httpSameSite, {
      id: snapId,
      clearOthers: true,
      reloadTab: false,
    }),
    /已取消清空/,
  );
  assert.equal(mock.jar().length, 3);

  // Applying with clearOthers removes all 3 levels cleanly
  const applied = await applySnapshot(mock.api, httpsApp, {
    id: snapId,
    clearOthers: true,
    reloadTab: false,
  });
  assert.equal(applied.removed, 3);
  assert.equal(applied.failed.length, 0);
  assert.equal(applied.restored, 3);
});
