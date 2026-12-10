import { DNR_APPLIED_AT_KEY, DNR_MAP_KEY } from "./controller";
import { currentContext } from "./cookies";
import { compileRulesWithMap } from "./rules";
import type { Config, MatchedRuleHit, MatchedRulesReport } from "./types";

/** Queries real Chrome declarativeNetRequest match counts for tabId and maps ruleIds back to rule UUIDs. */
export async function queryMatchedRules(
  api: typeof chrome,
  readConfig: () => Promise<Config>,
  requestedTabId?: number,
): Promise<MatchedRulesReport> {
  if (typeof api.declarativeNetRequest?.getMatchedRules !== "function")
    return { supported: false, hits: {} };
  const tabId = requestedTabId ?? (await currentContext(api))?.tabId;
  if (tabId === undefined) return { supported: true, hits: {} };
  try {
    let map: Record<number, string> | undefined;
    let appliedAt: number | undefined;
    try {
      const [mapStored, tsStored] = await Promise.all([
        api.storage?.session?.get(DNR_MAP_KEY),
        api.storage?.session?.get(DNR_APPLIED_AT_KEY),
      ]);
      map = mapStored?.[DNR_MAP_KEY] as Record<number, string> | undefined;
      const rawAppliedAt = tsStored?.[DNR_APPLIED_AT_KEY];
      if (
        typeof rawAppliedAt === "number" &&
        Number.isFinite(rawAppliedAt) &&
        rawAppliedAt > 0
      ) {
        appliedAt = rawAppliedAt;
      }
    } catch {
      /* Ignore storage.session unavailability. */
    }
    if (!map) {
      map = compileRulesWithMap(await readConfig()).map;
      try {
        await api.storage?.session?.set({ [DNR_MAP_KEY]: map });
      } catch {
        /* Ignore storage.session write failures. */
      }
    }
    const res = await api.declarativeNetRequest.getMatchedRules({
      tabId,
      ...(appliedAt !== undefined ? { minTimeStamp: appliedAt } : {}),
    });
    const hits: Record<string, MatchedRuleHit> = {};
    for (const item of res.rulesMatchedInfo || []) {
      if (item.rule.rulesetId !== "_dynamic") continue;
      const ruleUuid = map[item.rule.ruleId];
      if (!ruleUuid) continue;
      const prev = hits[ruleUuid];
      hits[ruleUuid] = {
        count: (prev?.count || 0) + 1,
        lastTimeStamp: Math.max(prev?.lastTimeStamp || 0, item.timeStamp),
      };
    }
    return { supported: true, hits };
  } catch (e) {
    return {
      supported: false,
      hits: {},
      reason: e instanceof Error ? e.message : String(e),
    };
  }
}
