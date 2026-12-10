import { defineBackground } from "wxt/utils/define-background";
import { refreshActionBadge } from "../lib/badge";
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
import { importCookies } from "../lib/cookie-transfer";
import {
  importBundle,
  importRules,
  type ImportRequest,
} from "../lib/transfer";
import { createController } from "../lib/controller";
import { queryMatchedRules } from "../lib/matched";
import { updateEnvironment } from "../lib/environments";
import {
  addRuleValue,
  editRuleValue,
  removeRuleValue,
  selectRuleValue,
} from "../lib/rules";
import {
  currentContext,
  listCookies,
  removeCookie,
  writeCookie,
} from "../lib/cookies";
import {
  activeRules,
  type CookieInput,
  type EnvironmentCommand,
  type Request,
  type Rule,
} from "../lib/types";
export default defineBackground(() => {
  const controller = createController(chrome);
  let cookieQueue: Promise<unknown> = Promise.resolve();
  async function syncBadge(tab?: chrome.tabs.Tab) {
    try {
      const config = await controller.read();
      await refreshActionBadge(chrome, config, controller.status(), tab);
    } catch {
      /* Badge updates are best-effort UI feedback. */
    }
  }
  const ready = controller
    .sync()
    .catch(() => {})
    .finally(() => {
      void syncBadge();
    });
  chrome.runtime.onStartup.addListener(() => {
    void controller
      .sync()
      .catch(() => {})
      .finally(() => syncBadge());
  });
  chrome.runtime.onInstalled.addListener(() => {
    void controller
      .sync()
      .catch(() => {})
      .finally(() => syncBadge());
  });
  chrome.tabs?.onActivated.addListener(({ tabId }) => {
    void chrome.tabs
      .get(tabId)
      .then((tab) => syncBadge(tab))
      .catch(() => {});
  });
  chrome.tabs?.onUpdated.addListener((_tabId, changeInfo, tab) => {
    if (tab.active && (changeInfo.url || changeInfo.status === "complete"))
      void syncBadge(tab);
  });
  chrome.windows?.onFocusChanged.addListener((windowId) => {
    if (windowId !== chrome.windows.WINDOW_ID_NONE) void syncBadge();
  });
  async function state() {
    const config = await controller.read();
    const syncError = controller.status();
    void refreshActionBadge(chrome, config, syncError).catch(() => {});
    return {
      config,
      syncError,
      dynamicRuleCount: (await chrome.declarativeNetRequest.getDynamicRules())
        .length,
    };
  }
  async function route(message: Request) {
    await ready;
    switch (message.type) {
      case "CONTEXT": {
        const payload = (message.payload || {}) as { tabId?: number };
        const tabId =
          typeof payload.tabId === "number" ? payload.tabId : undefined;
        return currentContext(chrome, tabId);
      }
      case "STATE":
        return state();
      case "SYNC":
        await controller.sync();
        return state();
      case "MATCHED_RULES": {
        const payload = (message.payload || {}) as { tabId?: number };
        return queryMatchedRules(chrome, () => controller.read(), payload.tabId);
      }
      case "IMPORT_RULES":
        await controller.mutate((c) =>
          importRules(c, message.payload as ImportRequest),
        );
        return state();
      case "IMPORT_BUNDLE":
        await controller.mutate((c) =>
          importBundle(
            c,
            message.payload as {
              text: string;
              conflict: "skip" | "replace";
              expected: string;
            },
          ),
        );
        return state();
      case "IMPORT_COOKIES": {
        const run = cookieQueue.then(() =>
          importCookies(chrome, message.payload as ImportRequest),
        );
        cookieQueue = run.catch(() => {});
        return run;
      }
      case "SAVE_RULE":
        await controller.saveRule(message.payload as Rule);
        return state();
      case "ADD_RULE_VALUE":
        await controller.mutate((config) =>
          addRuleValue(
            config,
            message.payload as Parameters<typeof addRuleValue>[1],
          ),
        );
        return state();
      case "SELECT_RULE_VALUE":
        await controller.mutate((c) =>
          selectRuleValue(
            c,
            message.payload as Parameters<typeof selectRuleValue>[1],
          ),
        );
        return state();
      case "REMOVE_RULE_VALUE":
        await controller.mutate((c) =>
          removeRuleValue(
            c,
            message.payload as Parameters<typeof removeRuleValue>[1],
          ),
        );
        return state();
      case "EDIT_RULE_VALUE":
        await controller.mutate((c) =>
          editRuleValue(
            c,
            message.payload as Parameters<typeof editRuleValue>[1],
          ),
        );
        return state();
      case "ENVIRONMENT":
        await controller.mutate((c) =>
          updateEnvironment(c, message.payload as EnvironmentCommand),
        );
        return state();
      case "TOGGLE_ALL": {
        if (typeof message.payload !== "boolean")
          throw new Error("开关参数无效");
        await controller.mutate((c) => ({
          ...c,
          enabled: message.payload as boolean,
        }));
        return state();
      }
      case "TOGGLE_RULE": {
        await controller.mutate((c) => {
          const rule = activeRules(c).find((r) => r.id === message.payload);
          if (!rule) throw new Error("规则不存在，请刷新");
          rule.enabled = !rule.enabled;
          return c;
        });
        return state();
      }
      case "DELETE_RULE":
        await controller.mutate((c) => {
          if (!activeRules(c).some((r) => r.id === message.payload))
            throw new Error("当前环境中找不到该规则");
          return {
            ...c,
            rules: c.rules.filter((r) => r.id !== message.payload),
          };
        });
        return state();
      case "COOKIES":
      case "WRITE_COOKIE":
      case "DELETE_COOKIE":
      case "COOKIE_DOMAINS":
      case "COOKIE_DOMAIN_PREVIEW":
      case "COPY_COOKIES_FROM_DOMAIN":
      case "COOKIE_SNAPSHOTS":
      case "SAVE_COOKIE_SNAPSHOT":
      case "RENAME_COOKIE_SNAPSHOT":
      case "DELETE_COOKIE_SNAPSHOT":
      case "APPLY_COOKIE_SNAPSHOT":
      case "RELOAD_TAB": {
        const payload = (message.payload || {}) as Record<string, any>;
        const targetTabId =
          typeof payload.tabId === "number" ? payload.tabId : undefined;
        const context = await currentContext(chrome, targetTabId);
        if (!context) throw new Error("请先打开一个 HTTP / HTTPS 网站");
        // Bind every action to the tab shown to the user; switching tabs cannot redirect a write.
        if (payload.url !== context.url)
          throw new Error("当前网站已变化，请重新打开插件");
        if (message.type === "COOKIES") return listCookies(chrome, context);
        if (message.type === "COOKIE_DOMAINS")
          return listCookieDomains(chrome, context);
        if (message.type === "COOKIE_DOMAIN_PREVIEW") {
          const sourceCookies = await listCookiesForDomain(
            chrome,
            context,
            String(payload.sourceHost || ""),
          );
          const existing = await listCookies(chrome, context);
          return planCrossSiteCopy(sourceCookies, context, existing, {
            conflict: payload.conflict === "skip" ? "skip" : "replace",
          });
        }
        if (message.type === "COOKIE_SNAPSHOTS")
          return listSnapshots(chrome, context.hostname);
        if (message.type === "RELOAD_TAB") {
          if (context.tabId !== undefined)
            await chrome.tabs.reload(context.tabId);
          return true;
        }
        const run = cookieQueue.then(async () => {
          if (message.type === "RENAME_COOKIE_SNAPSHOT")
            return renameSnapshot(
              chrome,
              context.hostname,
              String(payload.id || ""),
              String(payload.name || ""),
            );
          if (message.type === "DELETE_COOKIE_SNAPSHOT")
            return deleteSnapshot(
              chrome,
              context.hostname,
              String(payload.id || ""),
            );
          if (message.type === "COPY_COOKIES_FROM_DOMAIN") {
            return executeCrossSiteCopy(chrome, {
              url: context.url,
              sourceHost: String(payload.sourceHost || ""),
              selectedKeys: Array.isArray(payload.selectedKeys)
                ? payload.selectedKeys.map(String)
                : undefined,
              conflict: payload.conflict === "skip" ? "skip" : "replace",
            });
          }
          const fresh = await currentContext(chrome, targetTabId);
          if (
            !fresh ||
            fresh.url !== context.url ||
            fresh.storeId !== context.storeId
          )
            throw new Error("当前网站已变化，请重新打开插件");
          if (message.type === "WRITE_COOKIE") {
            await writeCookie(chrome, fresh, payload.input as CookieInput);
            return listCookies(chrome, fresh);
          }
          if (message.type === "DELETE_COOKIE") {
            await removeCookie(
              chrome,
              fresh,
              payload.cookie as chrome.cookies.Cookie,
            );
            return listCookies(chrome, fresh);
          }
          if (message.type === "SAVE_COOKIE_SNAPSHOT") {
            return saveSnapshot(chrome, fresh, {
              name: String(payload.name || ""),
              overwriteId: payload.overwriteId,
            });
          }
          return applySnapshot(chrome, fresh, {
            id: String(payload.id || ""),
            clearOthers: !!payload.clearOthers,
            reloadTab: !!payload.reloadTab,
          });
        });
        cookieQueue = run.catch(() => {});
        return run;
      }
      default:
        throw new Error("不支持的操作");
    }
  }
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return false;
    route(message)
      .then((data) => respond({ ok: true, data }))
      .catch((e) =>
        respond({
          ok: false,
          error: e instanceof Error ? e.message : "操作失败",
        }),
      );
    return true;
  });
});
