import { matchesRule } from "./rules";
import { activeRules, type Config } from "./types";

export interface BadgeDisplay {
  text: string;
  bgColor: string;
  textColor: string;
  title: string;
}

/** Computes toolbar badge text, colors, and tooltip for the given config and tab URL. */
export function computeBadge(
  config: Config,
  tabUrl: string | undefined,
  syncError: string,
): BadgeDisplay {
  const envName =
    config.environments.find((e) => e.id === config.activeEnvironmentId)
      ?.name || "默认环境";
  if (syncError) {
    return {
      text: "!",
      bgColor: "#dc2626",
      textColor: "#ffffff",
      title: `请求助手 · ${envName} · 规则同步异常`,
    };
  }
  if (!config.enabled) {
    return {
      text: "OFF",
      bgColor: "#64748b",
      textColor: "#ffffff",
      title: `请求助手 · ${envName} · 已暂停注入`,
    };
  }
  if (tabUrl && /^https?:\/\//i.test(tabUrl)) {
    const count = activeRules(config).filter(
      (r) => r.enabled && matchesRule(r, tabUrl),
    ).length;
    if (count > 0) {
      return {
        text: count > 99 ? "99+" : String(count),
        bgColor: "#0f766e",
        textColor: "#ffffff",
        title: `请求助手 · ${envName} · 当前页匹配 ${count} 条规则`,
      };
    }
    return {
      text: "",
      bgColor: "#0f766e",
      textColor: "#ffffff",
      title: `请求助手 · ${envName} · 当前页无匹配规则`,
    };
  }
  return {
    text: "",
    bgColor: "#0f766e",
    textColor: "#ffffff",
    title: `请求助手 · ${envName}`,
  };
}

/** Updates Chrome extension action badge for the active tab (best-effort; ignores closed tabs). */
export async function refreshActionBadge(
  api: typeof chrome,
  config: Config,
  syncError: string,
  tab?: { id?: number; url?: string },
): Promise<void> {
  if (!api.action) return;
  let targetTab = tab;
  if (!targetTab && api.tabs?.query) {
    try {
      const [active] = await api.tabs.query({
        active: true,
        lastFocusedWindow: true,
      });
      if (active) targetTab = active;
    } catch {
      /* Ignore window/tab query failures when Chrome has no focused window. */
    }
  }
  const display = computeBadge(config, targetTab?.url, syncError);
  const envName =
    config.environments.find((e) => e.id === config.activeEnvironmentId)
      ?.name || "默认环境";
  const applyBadge = async (
    item: BadgeDisplay,
    scope: { tabId?: number },
  ) => {
    await api.action.setBadgeText({ text: item.text, ...scope });
    await api.action.setBadgeBackgroundColor({
      color: item.bgColor,
      ...scope,
    });
    if (typeof api.action.setBadgeTextColor === "function") {
      await api.action.setBadgeTextColor({
        color: item.textColor,
        ...scope,
      });
    }
    await api.action.setTitle({ title: item.title, ...scope });
  };
  try {
    if (targetTab?.id !== undefined) {
      await applyBadge(display, { tabId: targetTab.id });
      const globalDisplay: BadgeDisplay =
        syncError || !config.enabled
          ? display
          : {
              text: "",
              bgColor: "#0f766e",
              textColor: "#ffffff",
              title: `请求助手 · ${envName}`,
            };
      await applyBadge(globalDisplay, {});
    } else {
      await applyBadge(display, {});
    }
  } catch {
    /* Tab may close before badge updates resolve. */
  }
}
