export type RuleKind = "header" | "cookie";
export type RuleOperation = "set" | "append" | "remove";
export type ResourceScope = "all" | "api" | "document";
export interface Rule {
  id: string;
  environmentId?: string;
  kind: RuleKind;
  key: string;
  value: string;
  /** Optional Header choices; value is the currently selected choice. */
  values?: string[];
  /** Optional aliases aligned with values (or [value] for a single value). */
  valueAliases?: string[];
  enabled: boolean;
  scope: "global" | "domain" | "regex";
  pattern: string;
  includeSubdomains: boolean;
  operation: RuleOperation;
  /** Optional request URL pathname prefix, e.g. /api/v1 */
  pathPrefix?: string;
  /** Optional resource scope: all (default), api (XHR/Fetch), document (frames) */
  resourceScope?: ResourceScope;
}
export interface MatchedRuleHit {
  count: number;
  lastTimeStamp: number;
}
export interface MatchedRulesReport {
  supported: boolean;
  hits: Record<string, MatchedRuleHit>;
  reason?: string;
}
export interface CookieSnapshotItem {
  name: string;
  value: string;
  domain: string;
  path: string;
  hostOnly: boolean;
  secure: boolean;
  httpOnly: boolean;
  sameSite: `${chrome.cookies.SameSiteStatus}`;
  expirationDate?: number;
  partitionKey?: chrome.cookies.CookiePartitionKey;
}
export interface CookieSnapshot {
  id: string;
  hostname: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  cookies: CookieSnapshotItem[];
}
export interface CookieDomainSummary {
  domain: string;
  count: number;
  httpOnlyCount: number;
}
export interface CrossSiteCopyPlanItem {
  name: string;
  sourceDomain: string;
  target: CookieInput;
  status: "copy" | "adapted" | "skipped";
  note?: string;
}
export interface CrossSiteCopyResult {
  cookies: chrome.cookies.Cookie[];
  copied: number;
  adapted: number;
  skipped: number;
  failed: { name: string; error: string }[];
}
export interface SnapshotApplyResult {
  cookies: chrome.cookies.Cookie[];
  restored: number;
  removed: number;
  skipped: number;
  failed: { name: string; error: string }[];
}
export interface Config {
  version: 2;
  enabled: boolean;
  rules: Rule[];
  environments: Environment[];
  activeEnvironmentId: string;
}
export interface Environment {
  id: string;
  name: string;
}
export type EnvironmentCommand =
  | { action: "create"; name: string }
  | { action: "duplicate"; name: string; id: string }
  | { action: "rename"; name: string; id: string }
  | { action: "switch" | "delete"; id: string };
export const DEFAULT_ENVIRONMENT_ID = "default";
export const activeRules = (config: Config): Rule[] =>
  config.rules.filter(
    (r) =>
      (r.environmentId || DEFAULT_ENVIRONMENT_ID) ===
      (config.activeEnvironmentId || DEFAULT_ENVIRONMENT_ID),
  );
export interface Context {
  url: string;
  hostname: string;
  host: string;
  tabId?: number;
  storeId?: string;
  partitionKey?: chrome.cookies.CookiePartitionKey;
}
export interface State {
  config: Config;
  syncError: string;
  dynamicRuleCount: number;
}
export interface CookieInput {
  name: string;
  value: string;
  domain: string;
  path: string;
  hostOnly: boolean;
  secure: boolean;
  httpOnly: boolean;
  sameSite: `${chrome.cookies.SameSiteStatus}`;
  expirationDate?: number;
  partitionKey?: chrome.cookies.CookiePartitionKey;
  original?: chrome.cookies.Cookie;
}
export interface Request {
  type: string;
  payload?: unknown;
}
export const emptyConfig = (): Config => ({
  version: 2,
  enabled: true,
  rules: [],
  environments: [{ id: DEFAULT_ENVIRONMENT_ID, name: "默认环境" }],
  activeEnvironmentId: DEFAULT_ENVIRONMENT_ID,
});
