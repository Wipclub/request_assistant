<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, reactive, ref } from "vue";
import {
  ArrowLeft,
  Camera,
  Check,
  ChevronDown,
  Cookie,
  Copy,
  Eye,
  EyeOff,
  Globe2,
  Info,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
  X,
} from "lucide-vue-next";
import { request, isPreview } from "../../lib/client";
import UiSelect, {
  type SelectOptionAdd,
  type SelectOptionEdit,
} from "./components/UiSelect.vue";
import RuleActions from "./components/RuleActions.vue";
import TransferPanel from "./components/TransferPanel.vue";
import CookieCopyPanel from "./components/CookieCopyPanel.vue";
import CookieSnapshotsPanel from "./components/CookieSnapshotsPanel.vue";
import { isSensitiveRule, type TransferTarget } from "../../lib/transfer";
import EnvironmentManager from "./components/EnvironmentManager.vue";
import {
  canAppendHeader,
  matchesRule,
  normalizeHost,
  validateRule,
} from "../../lib/rules";
import {
  emptyConfig,
  activeRules,
  type CookieSnapshot,
  type EnvironmentCommand,
  type Context,
  type CookieInput,
  type MatchedRuleHit,
  type MatchedRulesReport,
  type ResourceScope,
  type Rule,
  type RuleKind,
  type RuleOperation,
  type State,
} from "../../lib/types";
type Tab = "header" | "cookie" | "site";
const launchQuery = new URLSearchParams(location.search);
const standalone = launchQuery.get("standalone") === "1";
const launchView = launchQuery.get("view");
const launchTarget = launchQuery.get("target");
const rawSourceTabId = launchQuery.get("sourceTabId");
const parsedSourceTabId =
  rawSourceTabId !== null && /^\d+$/.test(rawSourceTabId)
    ? Number(rawSourceTabId)
    : undefined;
const sourceTabId = ref<number | undefined>(parsedSourceTabId);
const initialBundleImport = ref(standalone && launchView === "bundle-import");
const tab = ref<Tab>(
  launchView === "transfer-import" &&
    (launchTarget === "header" ||
      launchTarget === "cookie" ||
      launchTarget === "site")
    ? launchTarget
    : launchQuery.get("state") === "cookies"
      ? "site"
      : launchQuery.get("state") === "request"
        ? "cookie"
        : "header",
);
const tabs: { id: Tab; name: string }[] = [
  { id: "header", name: "Header" },
  { id: "cookie", name: "请求 Cookie" },
  { id: "site", name: "网站 Cookie" },
];
const state = ref<State>({
  config: emptyConfig(),
  syncError: "",
  dynamicRuleCount: 0,
});
const context = ref<Context | null>(null);
const cookies = ref<chrome.cookies.Cookie[]>([]);
const matchedHits = ref<Record<string, MatchedRuleHit>>({});
const snapshotsCount = ref(0);
const loading = ref(true);
const busy = ref(false);
const inlineSaving = ref("");
const cookieLoading = ref(false);
const error = ref("");
const notice = ref("");
const query = ref("");
const scopeFilter = ref("all");
const revealed = reactive(new Set<string>());
const confirmDelete = ref("");
const recentlySavedId = ref("");
const copiedCookieId = ref("");
const editor = ref<
  | "rule"
  | "site"
  | "environments"
  | "transfer"
  | "cookie-copy"
  | "cookie-snapshots"
  | null
>(null);
const duplicateMode = ref(false);
const ruleAdvanced = ref(false);
const editorError = ref("");
const transferMode = ref<"import" | "export">("import");
const transferTarget = ref<TransferTarget>("header");
const envManagerRef = ref<InstanceType<typeof EnvironmentManager> | null>(null);
const transferPanelRef = ref<InstanceType<typeof TransferPanel> | null>(null);
const cookieCopyRef = ref<InstanceType<typeof CookieCopyPanel> | null>(null);
const cookieSnapshotsRef = ref<InstanceType<
  typeof CookieSnapshotsPanel
> | null>(null);
const form = reactive<Rule>({
  id: "",
  kind: "header",
  key: "",
  value: "",
  enabled: true,
  scope: "domain",
  pattern: "",
  includeSubdomains: true,
  operation: "set",
  pathPrefix: "",
  resourceScope: "all",
});
const valueDrafts = ref<string[]>([""]);
const aliasDrafts = ref<string[]>([""]);
const selectedValueIndex = ref(0);
async function addValue() {
  if (busy.value || valueDrafts.value.length >= 30) return;
  valueDrafts.value.push("");
  aliasDrafts.value.push("");
  await nextTick();
  const input = document.getElementById(
    `rule-value-${valueDrafts.value.length - 1}`,
  );
  input?.focus({ preventScroll: true });
  input?.scrollIntoView({ block: "nearest", behavior: "instant" });
}
function removeValue(index: number) {
  if (valueDrafts.value.length === 1) return;
  valueDrafts.value.splice(index, 1);
  aliasDrafts.value.splice(index, 1);
  if (selectedValueIndex.value === index) selectedValueIndex.value = 0;
  else if (selectedValueIndex.value > index) selectedValueIndex.value--;
}
function valueOptions(rule: Rule) {
  return (rule.values || [rule.value]).map((value, index) => {
    const alias = rule.valueAliases?.[index]?.trim() || "";
    return {
      value,
      label:
        isSensitive(rule) && !revealed.has(rule.id)
          ? `值 ${index + 1} · ••••••`
          : value || "（空值）",
      description: alias || "未设置别名",
      descriptionPlaceholder: !alias,
    };
  });
}
const cookieForm = reactive<CookieInput>({
  name: "",
  value: "",
  domain: "",
  path: "/",
  hostOnly: true,
  secure: true,
  httpOnly: false,
  sameSite: "lax",
});
const expiry = ref("");
const advanced = ref(false);
let noticeTimer: ReturnType<typeof setTimeout> | undefined;
let noticeRemaining = 4500;
let noticeStartedAt = 0;
let savedTimer: ReturnType<typeof setTimeout> | undefined;
let copyCookieTimer: ReturnType<typeof setTimeout> | undefined;
const siteCookieId = (c: chrome.cookies.Cookie) =>
  JSON.stringify([c.name, c.domain, c.path, c.partitionKey, c.storeId]);
const currentRules = computed(() => activeRules(state.value.config));
const environmentOptions = computed(() =>
  state.value.config.environments.map((e) => ({ value: e.id, label: e.name })),
);
const filterOptions = computed(() => [
  { value: "all", label: "全部规则" },
  { value: "current", label: "当前网站", disabled: !context.value },
]);
const scopeOptions = computed(() => [
  { value: "domain", label: "指定网站" },
  { value: "global", label: "所有网站" },
  ...(form.scope === "regex"
    ? [{ value: "regex", label: "旧版域名正则" }]
    : []),
]);
const matchedCount = computed(() =>
  state.value.config.enabled && context.value
    ? currentRules.value.filter(
        (r) => r.enabled && matchesRule(r, context.value!.url),
      ).length
    : 0,
);
const allKindRules = computed(() =>
  currentRules.value.filter((r) => r.kind === tab.value),
);
const filteredRules = computed(() =>
  allKindRules.value.filter(
    (r) =>
      (scopeFilter.value !== "current" ||
        (context.value && matchesRule(r, context.value.url))) &&
      `${r.key} ${r.value} ${(r.values || []).join(" ")} ${(r.valueAliases || []).join(" ")} ${r.pattern} ${r.pathPrefix || ""}`
        .toLowerCase()
        .includes(query.value.toLowerCase()),
  ),
);
const filteredCookies = computed(() =>
  cookies.value.filter((c) =>
    `${c.name} ${c.value} ${c.domain} ${c.path}`
      .toLowerCase()
      .includes(query.value.toLowerCase()),
  ),
);
const listCount = computed(() =>
  tab.value === "site" ? cookies.value.length : allKindRules.value.length,
);
const tabIndex = computed(() => tabs.findIndex((t) => t.id === tab.value));
const isSensitive = (r: Rule) => isSensitiveRule(r);
function ruleIdentityKey(
  rule: Pick<
    Rule,
    | "kind"
    | "key"
    | "scope"
    | "pattern"
    | "includeSubdomains"
    | "pathPrefix"
    | "resourceScope"
  >,
): string {
  let pattern = (rule.pattern || "").trim();
  if (rule.scope === "domain") {
    try {
      pattern = normalizeHost(pattern);
    } catch {
      pattern = pattern.toLowerCase();
    }
  } else if (rule.scope === "global") {
    pattern = "";
  }
  const path = rule.scope === "regex" ? "" : (rule.pathPrefix || "").trim();
  const normalizedPath = path && path !== "/" ? path : "";
  const resScope =
    rule.resourceScope && rule.resourceScope !== "all"
      ? rule.resourceScope
      : "all";
  return `${rule.kind}|${rule.kind === "cookie" ? "cookie" : rule.key.trim().toLowerCase()}|${rule.scope}|${pattern}|${rule.scope === "domain" ? !!rule.includeSubdomains : ""}|${normalizedPath}|${resScope}`;
}
const duplicateRuleConflict = computed(() => {
  if (editor.value !== "rule") return false;
  const target = ruleIdentityKey(form);
  return currentRules.value.some(
    (r) => r.id !== form.id && ruleIdentityKey(r) === target,
  );
});
function scheduleNotice(duration: number) {
  clearTimeout(noticeTimer);
  noticeRemaining = duration;
  noticeStartedAt = Date.now();
  noticeTimer = setTimeout(() => {
    notice.value = "";
  }, duration);
}
function flash(message: string) {
  notice.value = message;
  scheduleNotice(4500);
}
function pauseNotice() {
  if (!notice.value) return;
  clearTimeout(noticeTimer);
  noticeRemaining = Math.max(
    800,
    noticeRemaining - (Date.now() - noticeStartedAt),
  );
}
function resumeNotice() {
  if (!notice.value) return;
  scheduleNotice(noticeRemaining);
}
async function run(fn: () => Promise<void>, local = false) {
  if (busy.value) return;
  busy.value = true;
  if (local) editorError.value = "";
  else error.value = "";
  try {
    await fn();
  } catch (e) {
    const message = e instanceof Error ? e.message : "操作失败，请重试";
    if (local) {
      editorError.value = message;
      await nextTick();
      document
        .querySelector(".editor-error")
        ?.scrollIntoView({ block: "nearest" });
    } else error.value = message;
  } finally {
    busy.value = false;
  }
}
async function loadCookies() {
  if (!context.value) return;
  cookieLoading.value = true;
  try {
    cookies.value = await request("COOKIES", {
      url: context.value.url,
      ...(sourceTabId.value !== undefined ? { tabId: sourceTabId.value } : {}),
    });
  } finally {
    cookieLoading.value = false;
  }
}
async function loadSnapshotsCount() {
  if (!context.value) {
    snapshotsCount.value = 0;
    return;
  }
  try {
    const list = await request<CookieSnapshot[]>("COOKIE_SNAPSHOTS", {
      url: context.value.url,
      ...(sourceTabId.value !== undefined ? { tabId: sourceTabId.value } : {}),
    });
    snapshotsCount.value = list.length;
  } catch {
    snapshotsCount.value = 0;
  }
}
async function loadMatchedRules() {
  try {
    const report = await request<MatchedRulesReport>("MATCHED_RULES", {
      tabId: context.value?.tabId,
    });
    matchedHits.value = report.hits || {};
  } catch {
    matchedHits.value = {};
  }
}
function formatHitTime(hit: MatchedRuleHit): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const d = new Date(hit.lastTimeStamp);
  return `当前标签页累计命中 ${hit.count} 次（最近 ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}）`;
}
async function changeTab(id: Tab) {
  tab.value = id;
  query.value = "";
  confirmDelete.value = "";
  error.value = "";
  if (id === "site") {
    try {
      await Promise.all([loadCookies(), loadSnapshotsCount()]);
    } catch (e) {
      if (tab.value === "site") {
        error.value = e instanceof Error ? e.message : "读取 Cookie 失败";
      }
    }
  }
}
async function initialize() {
  loading.value = true;
  try {
    [context.value, state.value] = await Promise.all([
      request<Context | null>(
        "CONTEXT",
        sourceTabId.value !== undefined ? { tabId: sourceTabId.value } : undefined,
      ),
      request<State>("STATE"),
    ]);
    void loadMatchedRules();
    if (tab.value === "site")
      await Promise.all([loadCookies(), loadSnapshotsCount()]);
    if (standalone && launchView === "bundle-import") {
      editorError.value = "";
      editor.value = "environments";
    } else if (
      standalone &&
      launchView === "transfer-import" &&
      (launchTarget === "header" ||
        launchTarget === "cookie" ||
        launchTarget === "site")
    ) {
      transferMode.value = "import";
      transferTarget.value = launchTarget;
      editorError.value = "";
      editor.value = "transfer";
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : "加载失败，请重试";
  } finally {
    loading.value = false;
  }
}
function scopeName(r: Rule) {
  const base =
    r.scope === "global"
      ? "所有网站"
      : r.scope === "regex"
        ? `旧版正则 · ${r.pattern}`
        : `${r.pattern}${r.includeSubdomains ? " 及子域" : ""}`;
  const extras = [
    r.pathPrefix ? r.pathPrefix : "",
    r.resourceScope === "api"
      ? "仅 API"
      : r.resourceScope === "document"
        ? "仅文档"
        : "",
  ].filter(Boolean);
  return extras.length ? `${base} · ${extras.join(" · ")}` : base;
}
function matching(r: Rule) {
  return context.value && matchesRule(r, context.value.url);
}
function toggleReveal(id: string) {
  if (revealed.has(id)) revealed.delete(id);
  else revealed.add(id);
}
async function copyCookieValue(cookie: chrome.cookies.Cookie) {
  try {
    await navigator.clipboard.writeText(cookie.value);
    const id = siteCookieId(cookie);
    copiedCookieId.value = id;
    clearTimeout(copyCookieTimer);
    copyCookieTimer = setTimeout(() => {
      if (copiedCookieId.value === id) copiedCookieId.value = "";
    }, 1800);
    flash(`已复制 ${cookie.name} 的值`);
  } catch {
    error.value = "无法访问剪贴板";
  }
}
const editorReturnFocus = ref<HTMLElement | null>(null);
function restoreEditorFocus() {
  void nextTick(() => {
    const target = editorReturnFocus.value;
    if (target?.isConnected) target.focus({ preventScroll: true });
    else document.querySelector<HTMLElement>(".add-button")?.focus();
  });
}
async function focusEditor(returnTarget?: HTMLElement | null) {
  notice.value = "";
  editorReturnFocus.value =
    returnTarget ?? (document.activeElement as HTMLElement);
  await nextTick();
  const candidates = [
    ...document.querySelectorAll<HTMLElement>(
      ".editor input:not([disabled]):not([type=file]), .editor textarea:not([disabled]), .environment-manager .environment-choice:not([disabled]), .export-copy:not([disabled])",
    ),
  ].filter((el) => !el.closest("[inert]"));
  (
    candidates[0] ??
    document.querySelector<HTMLElement>(".editor .editor-header button")
  )?.focus();
}
async function openTransfer(mode: "import" | "export") {
  const returnTarget = document.querySelector<HTMLElement>(
    ".action-menu-trigger",
  );
  await run(async () => {
    state.value = await request<State>("STATE");
    if (tab.value === "site") await loadCookies();
    transferMode.value = mode;
    transferTarget.value = tab.value;
    editor.value = "transfer";
    void focusEditor(returnTarget);
  });
}
function transferDone(message: string) {
  editor.value = null;
  void loadMatchedRules();
  flash(message);
  restoreEditorFocus();
}
function openEnvironments() {
  const returnTarget = document.querySelector<HTMLElement>(
    ".environment-picker .select-trigger",
  );
  editor.value = "environments";
  editorError.value = "";
  void focusEditor(returnTarget);
}
function openCookieCopy() {
  if (!context.value) return;
  editor.value = "cookie-copy";
  editorError.value = "";
  void focusEditor(document.activeElement as HTMLElement | null);
}
function openCookieSnapshots() {
  if (!context.value) return;
  editor.value = "cookie-snapshots";
  editorError.value = "";
  void focusEditor(document.activeElement as HTMLElement | null);
}
async function importEnvironmentBundle(payload: {
  text: string;
  conflict: "skip" | "replace";
  expected: string;
}) {
  if (busy.value) throw new Error("正在处理，请稍后");
  notice.value = "";
  busy.value = true;
  try {
    state.value = await request<State>("IMPORT_BUNDLE", payload);
    query.value = "";
    revealed.clear();
    confirmDelete.value = "";
    void loadMatchedRules();
  } finally {
    busy.value = false;
  }
}
async function changeEnvironment(command: EnvironmentCommand) {
  if (busy.value) throw new Error("正在处理，请稍后");
  notice.value = "";
  busy.value = true;
  try {
    state.value = await request<State>("ENVIRONMENT", command);
    query.value = "";
    revealed.clear();
    confirmDelete.value = "";
    void loadMatchedRules();
    const name = state.value.config.environments.find(
      (e) => e.id === state.value.config.activeEnvironmentId,
    )!.name;
    if (editor.value !== "environments")
      flash(
        command.action === "rename"
          ? "环境名称已更新"
          : command.action === "delete"
            ? "环境已删除"
            : `已切换到「${name}」`,
      );
  } finally {
    busy.value = false;
  }
}
async function selectEnvironment(id: string) {
  try {
    await changeEnvironment({ action: "switch", id });
    error.value = "";
  } catch (e) {
    error.value = e instanceof Error ? e.message : "环境切换失败";
  }
}
function openRule(rule?: Rule, options?: { duplicate?: boolean }) {
  const duplicate = !!options?.duplicate;
  duplicateMode.value = duplicate;
  Object.assign(
    form,
    rule
      ? {
          ...rule,
          id: duplicate ? "" : rule.id,
          pathPrefix: rule.pathPrefix || "",
          resourceScope: rule.resourceScope || "all",
        }
      : {
          id: "",
          environmentId: state.value.config.activeEnvironmentId,
          kind: tab.value as RuleKind,
          key: tab.value === "cookie" ? "Cookie" : "",
          value: "",
          enabled: true,
          scope: context.value ? "domain" : "global",
          pattern: context.value?.host || "",
          includeSubdomains: true,
          operation: "set",
          pathPrefix: "",
          resourceScope: "all" as ResourceScope,
        },
  );
  // Reset optional fields as Object.assign does not remove fields from the previous editor.
  form.values = rule?.values ? [...rule.values] : undefined;
  form.valueAliases = rule?.valueAliases ? [...rule.valueAliases] : undefined;
  valueDrafts.value = rule?.values ? [...rule.values] : [rule?.value ?? ""];
  aliasDrafts.value = valueDrafts.value.map(
    (_, index) => rule?.valueAliases?.[index] || "",
  );
  selectedValueIndex.value = Math.max(
    0,
    valueDrafts.value.indexOf(rule?.value ?? ""),
  );
  ruleAdvanced.value = !!(
    rule?.pathPrefix ||
    (rule?.resourceScope && rule.resourceScope !== "all")
  );
  editor.value = "rule";
  editorError.value = "";
  advanced.value = false;
  void focusEditor().then(() => {
    if (duplicate && form.kind === "header") {
      document.querySelector<HTMLInputElement>("#rule-key")?.select();
    }
  });
}
function openCookie(cookie?: chrome.cookies.Cookie) {
  if (!context.value) return;
  Object.assign(cookieForm, {
    name: cookie?.name || "",
    value: cookie?.value || "",
    domain: cookie?.domain || context.value.hostname,
    path: cookie?.path || "/",
    hostOnly: cookie?.hostOnly ?? true,
    secure: cookie?.secure ?? context.value.url.startsWith("https:"),
    httpOnly: cookie?.httpOnly ?? false,
    sameSite: cookie?.sameSite || "lax",
    expirationDate: cookie?.expirationDate,
    original: cookie,
  });
  expiry.value = cookie?.expirationDate
    ? new Date(
        cookie.expirationDate * 1000 - new Date().getTimezoneOffset() * 60000,
      )
        .toISOString()
        .slice(0, 16)
    : "";
  editor.value = "site";
  editorError.value = "";
  advanced.value = false;
  void focusEditor();
}
function closeEditor() {
  if (!busy.value && editor.value) {
    initialBundleImport.value = false;
    editor.value = null;
    editorError.value = "";
    restoreEditorFocus();
  }
}
async function save() {
  await run(async () => {
    let savedId = "";
    if (editor.value === "rule") {
      const value = validateRule({
        ...form,
        pathPrefix: form.scope === "regex" ? undefined : form.pathPrefix,
        ...(form.operation === "remove"
          ? { value: "", values: undefined, valueAliases: undefined }
          : form.kind === "header"
            ? {
                value: valueDrafts.value[selectedValueIndex.value] ?? "",
                valueAliases: aliasDrafts.value.some((alias) => alias.trim())
                  ? [...aliasDrafts.value]
                  : undefined,
                values:
                  valueDrafts.value.length > 1
                    ? [...valueDrafts.value]
                    : undefined,
              }
            : { values: undefined, valueAliases: undefined }),
      });
      const existingIds = new Set(state.value.config.rules.map((r) => r.id));
      state.value = await request<State>("SAVE_RULE", value);
      void loadMatchedRules();
      savedId =
        value.id ||
        state.value.config.rules.find((r) => !existingIds.has(r.id))?.id ||
        "";
      flash(
        state.value.config.enabled && value.enabled
          ? "规则已保存，后续匹配请求将使用新配置"
          : "规则已保存，当前未开启注入",
      );
    } else {
      if (!context.value) throw new Error("请先打开网站");
      cookies.value = await request("WRITE_COOKIE", {
        url: context.value.url,
        input: {
          ...cookieForm,
          expirationDate: expiry.value
            ? new Date(expiry.value).getTime() / 1000
            : undefined,
        },
      });
      const matchedCookie = cookies.value.find(
        (c) =>
          c.name === cookieForm.name &&
          c.path === cookieForm.path &&
          c.domain.replace(/^\./, "").toLowerCase() ===
            cookieForm.domain.replace(/^\./, "").toLowerCase(),
      );
      savedId = matchedCookie ? siteCookieId(matchedCookie) : "";
      flash("Cookie 已写入并读回验证");
    }
    editor.value = null;
    if (savedId) {
      recentlySavedId.value = savedId;
      clearTimeout(savedTimer);
      savedTimer = setTimeout(() => {
        if (recentlySavedId.value === savedId) recentlySavedId.value = "";
      }, 1800);
    }
    void nextTick(() => {
      const row = savedId
        ? document.querySelector<HTMLElement>(
            `[data-item-id="${CSS.escape(savedId)}"]`,
          )
        : null;
      row?.scrollIntoView({ block: "nearest" });
      const editBtn = row?.querySelector<HTMLElement>(
        '.row-actions button[title^="编辑"]',
      );
      if (editBtn) editBtn.focus({ preventScroll: true });
      else restoreEditorFocus();
    });
  }, true);
}
async function toggleAll() {
  await run(async () => {
    state.value = await request("TOGGLE_ALL", !state.value.config.enabled);
    flash(
      state.value.config.enabled
        ? "请求注入已开启"
        : "请求注入已暂停，网站 Cookie 保留",
    );
  });
}
async function changeRuleValue(rule: Rule, value: string) {
  await run(async () => {
    state.value = await request<State>("SELECT_RULE_VALUE", {
      id: rule.id,
      environmentId: state.value.config.activeEnvironmentId,
      value,
    });
    flash(
      state.value.config.enabled && rule.enabled
        ? `${rule.key} 已切换，后续匹配请求将使用新值`
        : `${rule.key} 的值已保存，当前未开启注入`,
    );
  });
}
async function addRuleOption(rule: Rule, value: SelectOptionAdd) {
  if (busy.value) throw new Error("操作进行中，请稍后重试");
  inlineSaving.value = rule.id;
  busy.value = true;
  try {
    state.value = await request<State>("ADD_RULE_VALUE", {
      ...value,
      id: rule.id,
      environmentId:
        rule.environmentId || state.value.config.activeEnvironmentId,
    });
    flash(
      state.value.config.enabled && rule.enabled
        ? `${rule.key} 已添加并切换到新值`
        : "候选值已添加，当前未开启注入",
    );
  } finally {
    busy.value = false;
    inlineSaving.value = "";
  }
}
async function removeRuleOption(rule: Rule, value: string) {
  if (busy.value) throw new Error("操作进行中，请稍后重试");
  inlineSaving.value = rule.id;
  busy.value = true;
  try {
    state.value = await request<State>("REMOVE_RULE_VALUE", {
      value,
      id: rule.id,
      environmentId:
        rule.environmentId || state.value.config.activeEnvironmentId,
    });
    flash("候选值已删除");
  } finally {
    busy.value = false;
    inlineSaving.value = "";
  }
}
async function editRuleOption(rule: Rule, edit: SelectOptionEdit) {
  if (busy.value) throw new Error("操作进行中，请稍后重试");
  inlineSaving.value = rule.id;
  busy.value = true;
  try {
    state.value = await request<State>("EDIT_RULE_VALUE", {
      ...edit,
      id: rule.id,
      environmentId:
        rule.environmentId || state.value.config.activeEnvironmentId,
    });
    flash(
      edit.nextValue === edit.value && edit.nextAlias !== edit.previousAlias
        ? "别名已保存"
        : "候选值已保存",
    );
  } finally {
    busy.value = false;
    inlineSaving.value = "";
  }
}
async function toggleRule(rule: Rule) {
  await run(async () => {
    state.value = await request("TOGGLE_RULE", rule.id);
    void loadMatchedRules();
  });
}
async function requestDelete(id: string) {
  if (confirmDelete.value === id) {
    confirmDelete.value = "";
    return;
  }
  confirmDelete.value = id;
  await nextTick();
  const box = document.querySelector<HTMLElement>(".delete-confirm");
  box?.scrollIntoView({ block: "nearest" });
  box?.querySelector<HTMLButtonElement>(".delete-cancel")?.focus({
    preventScroll: true,
  });
}
async function deleteRule(rule: Rule) {
  await run(async () => {
    state.value = await request("DELETE_RULE", rule.id);
    void loadMatchedRules();
    confirmDelete.value = "";
    flash("规则已删除");
  });
}
async function deleteCookie(cookie: chrome.cookies.Cookie) {
  await run(async () => {
    cookies.value = await request("DELETE_COOKIE", {
      url: context.value!.url,
      cookie,
    });
    confirmDelete.value = "";
    flash("Cookie 已删除");
  });
}
async function refresh() {
  await run(async () => {
    if (tab.value === "site") {
      await Promise.all([loadCookies(), loadSnapshotsCount()]);
      flash("已重新读取网站 Cookie");
    } else {
      state.value = await request("SYNC");
      void loadMatchedRules();
      flash("规则已重新应用");
    }
  });
}
function tabKeydown(e: KeyboardEvent, index: number) {
  const next =
    e.key === "ArrowRight"
      ? (index + 1) % tabs.length
      : e.key === "ArrowLeft"
        ? (index + tabs.length - 1) % tabs.length
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? tabs.length - 1
            : -1;
  if (next < 0) return;
  e.preventDefault();
  const id = tabs[next]!.id;
  void changeTab(id);
  document.getElementById(`tab-${id}`)?.focus();
}
function keydown(e: KeyboardEvent) {
  if (e.key === "Escape") {
    if (
      editor.value === "environments" &&
      envManagerRef.value?.handleEscape()
    )
      return;
    if (
      editor.value === "transfer" &&
      transferPanelRef.value?.handleEscape()
    )
      return;
    if (
      editor.value === "cookie-copy" &&
      cookieCopyRef.value?.handleEscape()
    )
      return;
    if (
      editor.value === "cookie-snapshots" &&
      cookieSnapshotsRef.value?.handleEscape()
    )
      return;
    closeEditor();
    confirmDelete.value = "";
  }
  if (e.key === "Tab" && editor.value) {
    if (document.querySelector(".select-popover")) return;
    const nodes = [
      ...document.querySelectorAll<HTMLElement>(
        ".editor button:not([disabled]), .editor input:not([disabled]):not([type=file]), .editor textarea:not([disabled])",
      ),
    ].filter((el) => !el.closest("[inert]"));
    const first = nodes[0];
    const last = nodes.at(-1);
    if (e.shiftKey && document.activeElement === first) {
      last?.focus();
      e.preventDefault();
    } else if (!e.shiftKey && document.activeElement === last) {
      first?.focus();
      e.preventDefault();
    }
  }
}
let changeTimer: ReturnType<typeof setTimeout> | undefined;
function cookieChanged() {
  if (tab.value === "site" && !editor.value) {
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => {
      void loadCookies().catch(() => {});
    }, 180);
  }
}
onMounted(() => {
  void initialize();
  document.addEventListener("keydown", keydown);
  if (!isPreview) chrome.cookies.onChanged.addListener(cookieChanged);
});
onUnmounted(() => {
  clearTimeout(noticeTimer);
  clearTimeout(changeTimer);
  clearTimeout(savedTimer);
  clearTimeout(copyCookieTimer);
  document.removeEventListener("keydown", keydown);
  if (!isPreview) chrome.cookies.onChanged.removeListener(cookieChanged);
});
</script>

<template>
  <main class="app-shell">
    <div class="main-view" :inert="editor || inlineSaving ? true : undefined">
      <header class="app-header">
        <div class="brand">
          <h1>请求助手</h1>
          <section v-if="context" class="site-context" aria-label="当前网站">
            <strong
              class="site-host"
              :title="`${context.url} · ${matchedCount} 条匹配`"
              >{{ context.host }}</strong
            >
            <span class="sr-only match-summary">{{
              state.syncError
                ? "规则应用异常"
                : `${matchedCount} 条规则匹配当前页面 URL，不代表实际请求命中次数`
            }}</span>
          </section>
        </div>
        <div
          class="environment-controls"
          :class="{ 'is-site-scoped': tab === 'site' }"
        >
          <UiSelect
            class="environment-picker"
            :model-value="state.config.activeEnvironmentId"
            :options="environmentOptions"
            label="当前环境"
            :disabled="busy || loading"
            @update:model-value="selectEnvironment"
          >
            <template #footer>
              <button
                type="button"
                class="manage-environments"
                :disabled="busy || loading"
                @click="openEnvironments"
              >
                <Settings2 :size="15" />管理环境
              </button>
            </template>
          </UiSelect>
        </div>
        <button
          class="master-control"
          :class="{ 'is-site-scoped': tab === 'site' }"
          :disabled="busy || loading"
          :aria-pressed="state.config.enabled"
          aria-label="请求注入总开关"
          :title="
            state.config.enabled
              ? '注入已开启，点击暂停'
              : '注入已暂停，点击开启'
          "
          @click="toggleAll"
        >
          <span
            class="master-label"
            :class="{ paused: !state.config.enabled }"
            >{{ state.config.enabled ? "注入中" : "已暂停" }}</span
          ><span class="switch" :class="{ on: state.config.enabled }"
            ><span
          /></span>
        </button>
      </header>
      <div class="tab-workspace">
        <div class="workspace-navigation">
          <nav class="tab-bar" role="tablist" aria-label="配置类型">
            <span
              class="tab-indicator"
              :style="{ transform: `translateX(${tabIndex * 100}%)` }"
            />
            <button
              v-for="(item, index) in tabs"
              :id="`tab-${item.id}`"
              :key="item.id"
              role="tab"
              :aria-selected="tab === item.id"
              :tabindex="tab === item.id ? 0 : -1"
              :class="{ selected: tab === item.id }"
              aria-controls="content-panel"
              @keydown="tabKeydown($event, index)"
              @click="changeTab(item.id)"
            >
              {{ item.name }}
              <span v-if="tab === item.id" class="tab-count">{{
                listCount
              }}</span>
            </button>
          </nav>
        </div>
        <div v-if="error || state.syncError" class="error-banner" role="alert">
          <Info :size="16" /><span>{{ error || state.syncError }}</span
          ><button
            class="icon-button"
            aria-label="重新尝试"
            @click="initialize"
          >
            <RefreshCw :size="15" />
          </button>
        </div>
        <section
          id="content-panel"
          class="content-panel"
          role="tabpanel"
          :aria-labelledby="`tab-${tab}`"
          :aria-busy="loading || (tab === 'site' && cookieLoading)"
        >
          <div class="section-title sr-only">
            <h2>
              {{
                tab === "header"
                  ? "请求 Header"
                  : tab === "cookie"
                    ? "Cookie 注入"
                    : "网站 Cookie"
              }}
            </h2>
          </div>
          <div class="workspace-toolbar">
            <div class="rule-search-controls">
              <label class="search-field"
                ><Search :size="15" /><input
                  v-model="query"
                  aria-label="搜索配置"
                  :placeholder="
                    tab === 'site' ? '搜索 Cookie' : '搜索规则'
                  " /><button
                  v-if="query"
                  class="clear-search"
                  aria-label="清空搜索"
                  @click="query = ''"
                >
                  <X :size="14" /></button
              ></label>
              <UiSelect
                v-if="tab !== 'site'"
                class="filter-select"
                v-model="scopeFilter"
                :options="filterOptions"
                label="筛选规则范围"
                :disabled="busy || loading"
              />
            </div>
            <RuleActions
              :site="tab === 'site'"
              :disabled="busy || loading"
              :add-disabled="tab === 'site' && !context"
              :import-disabled="
                busy ||
                loading ||
                (tab === 'site' && (!context || cookieLoading))
              "
              :export-disabled="
                busy ||
                loading ||
                !listCount ||
                (tab === 'site' && (!context || cookieLoading))
              "
              :refresh-disabled="
                busy ||
                loading ||
                (tab === 'site' && (!context || cookieLoading))
              "
              @add="tab === 'site' ? openCookie() : openRule()"
              @import="openTransfer('import')"
              @export="openTransfer('export')"
              @refresh="refresh"
            />
          </div>
          <p v-if="tab === 'cookie'" class="section-note">
            <Info :size="15" />仅修改请求头，不会写入网站 Cookie。
          </p>
          <p v-if="tab === 'site'" class="section-note">
            <Info :size="15" />浏览器 Cookie 不随环境切换，也不受注入开关影响。
          </p>
          <div v-if="tab === 'site' && context" class="site-tools-bar">
            <button
              type="button"
              class="site-tool-btn open-cookie-copy"
              :disabled="busy || cookieLoading"
              @click="openCookieCopy"
            >
              <Copy :size="13" />跨站复制登录态
            </button>
            <button
              type="button"
              class="site-tool-btn open-cookie-snapshots"
              :disabled="busy || cookieLoading"
              @click="openCookieSnapshots"
            >
              <Camera :size="13" />账号快照
              <span v-if="snapshotsCount" class="site-tool-count">{{
                snapshotsCount
              }}</span>
            </button>
          </div>
          <div v-if="loading" class="empty-state" role="status">
            <RefreshCw class="spinning" :size="24" />
            <p>正在读取配置</p>
          </div>
          <div v-else-if="tab !== 'site'" class="rule-list">
            <div v-if="!filteredRules.length" class="empty-state">
              <span class="empty-symbol"><Settings2 :size="25" /></span>
              <h3>
                {{
                  query || scopeFilter === "current"
                    ? "没有匹配的规则"
                    : tab === "header"
                      ? "添加第一条 Header 规则"
                      : "添加第一条 Cookie 规则"
                }}
              </h3>
              <p>
                {{
                  query
                    ? "试试其他关键词。"
                    : scopeFilter === "current"
                      ? "当前网站还没有匹配的配置。"
                      : tab === "header"
                        ? "设置 Authorization 或自定义请求头。"
                        : "为发出的请求替换或追加 Cookie。"
                }}
              </p>
              <div class="empty-actions">
                <button
                  v-if="query"
                  type="button"
                  class="secondary-button compact"
                  @click="query = ''"
                >
                  清空搜索
                </button>
                <button
                  v-else-if="scopeFilter === 'current'"
                  type="button"
                  class="secondary-button compact"
                  @click="scopeFilter = 'all'"
                >
                  查看全部规则
                </button>
                <button
                  v-else
                  type="button"
                  class="primary-button compact"
                  :disabled="busy"
                  @click="openRule()"
                >
                  <Plus :size="15" />{{
                    tab === "header" ? "添加第一条规则" : "添加 Cookie 规则"
                  }}
                </button>
              </div>
            </div>
            <article
              v-for="rule in filteredRules"
              :key="rule.id"
              :data-item-id="rule.id"
              class="rule-row request-rule-row"
              :class="{
                disabled: !rule.enabled || !state.config.enabled,
                'is-just-saved': recentlySavedId === rule.id,
              }"
            >
              <button
                class="row-toggle"
                :disabled="busy"
                :aria-label="`${rule.enabled ? '停用' : '启用'} ${rule.key}`"
                :aria-pressed="rule.enabled"
                @click="toggleRule(rule)"
              >
                <span class="switch small" :class="{ on: rule.enabled }"
                  ><span
                /></span>
              </button>
              <div class="rule-content">
                <button
                  class="rule-details"
                  :aria-label="`编辑 ${rule.key}`"
                  @click="openRule(rule)"
                >
                  <span class="rule-name"
                    >{{ rule.key
                    }}<span
                      v-if="rule.kind === 'cookie' || rule.operation !== 'set'"
                      class="operation-label"
                      :class="{ 'is-remove': rule.operation === 'remove' }"
                      >{{
                        rule.operation === "remove"
                          ? "移除"
                          : rule.operation === "append"
                            ? "追加"
                            : "替换整段"
                      }}</span
                    ></span
                  >
                  <span
                    v-if="rule.operation === 'remove'"
                    class="rule-value is-remove"
                    >{{
                      rule.kind === "cookie"
                        ? "请求时移除 Cookie 头"
                        : "请求时移除此请求头"
                    }}</span
                  >
                  <span v-else-if="rule.kind !== 'header'" class="rule-value">{{
                    isSensitive(rule) && !revealed.has(rule.id)
                      ? "••••••••••••••••••••"
                      : rule.value || "（空值）"
                  }}</span>
                </button>
                <UiSelect
                  v-if="rule.kind === 'header' && rule.operation !== 'remove'"
                  class="rule-value-picker"
                  searchable
                  :columns="{ label: '值', description: '别名' }"
                  add-label="添加值"
                  :add-disabled="(rule.values?.length || 1) >= 30"
                  :model-value="rule.value"
                  :options="valueOptions(rule)"
                  :label="`切换 ${rule.key} 的值`"
                  :disabled="busy && inlineSaving !== rule.id"
                  :value-edit-disabled="
                    isSensitive(rule) && !revealed.has(rule.id)
                  "
                  :sensitive="isSensitive(rule)"
                  :revealed="revealed.has(rule.id)"
                  :toggle-reveal="() => toggleReveal(rule.id)"
                  :save-option="(edit) => editRuleOption(rule, edit)"
                  :remove-option="(value) => removeRuleOption(rule, value)"
                  @update:model-value="changeRuleValue(rule, $event)"
                  :add-option="(value) => addRuleOption(rule, value)"
                />
                <span class="rule-scope"
                  ><Globe2 :size="12" /><span :title="scopeName(rule)">{{
                    scopeName(rule)
                  }}</span
                  ><span
                    v-if="
                      context &&
                      matching(rule) &&
                      rule.enabled &&
                      state.config.enabled &&
                      !state.syncError
                    "
                    class="matched-label"
                    >当前匹配</span
                  ><span
                    v-if="
                      state.config.enabled &&
                      rule.enabled &&
                      !state.syncError &&
                      matchedHits[rule.id]?.count
                    "
                    class="hit-label"
                    :title="formatHitTime(matchedHits[rule.id]!)"
                    >已命中 {{ matchedHits[rule.id]!.count }} 次</span
                  ></span
                >
              </div>
              <div class="row-actions">
                <button
                  class="icon-button"
                  :aria-label="`编辑规则 ${rule.key}`"
                  title="编辑规则"
                  @click="openRule(rule)"
                >
                  <Pencil :size="15" /></button
                ><button
                  class="icon-button"
                  :aria-label="`复制规则 ${rule.key}`"
                  title="复制规则"
                  @click="openRule(rule, { duplicate: true })"
                >
                  <Copy :size="15" /></button
                ><button
                  v-if="isSensitive(rule) && rule.operation !== 'remove'"
                  class="icon-button"
                  :aria-label="`${revealed.has(rule.id) ? '隐藏' : '显示'} ${rule.key} 的值`"
                  @click="toggleReveal(rule.id)"
                >
                  <EyeOff v-if="revealed.has(rule.id)" :size="16" /><Eye
                    v-else
                    :size="16"
                  /></button
                ><button
                  class="icon-button delete-icon"
                  :aria-label="`删除 ${rule.key}`"
                  @click="requestDelete(rule.id)"
                >
                  <Trash2 :size="15" />
                </button>
              </div>
              <div v-if="confirmDelete === rule.id" class="delete-confirm">
                <span>删除规则「{{ rule.key }}」？</span
                ><button
                  class="text-button delete-cancel"
                  :disabled="busy"
                  @click="confirmDelete = ''"
                >
                  取消</button
                ><button
                  class="danger-button"
                  :disabled="busy"
                  @click="deleteRule(rule)"
                >
                  删除
                </button>
              </div>
            </article>
          </div>
          <div v-else class="rule-list cookie-list">
            <div v-if="!context || !filteredCookies.length" class="empty-state">
              <span class="empty-symbol"><Cookie :size="26" /></span>
              <h3>
                {{
                  !context
                    ? "先打开一个网站"
                    : query
                      ? "没有匹配的 Cookie"
                      : "这个网站没有 Cookie"
                }}
              </h3>
              <p>
                {{
                  !context
                    ? "支持 HTTP 和 HTTPS 页面。"
                    : query
                      ? "试试其他名称或域名。"
                      : "可以手动写入需要的 Cookie。"
                }}
              </p>
              <div v-if="context" class="empty-actions">
                <button
                  v-if="query"
                  type="button"
                  class="secondary-button compact"
                  @click="query = ''"
                >
                  清空搜索
                </button>
                <button
                  v-else
                  type="button"
                  class="primary-button compact"
                  :disabled="busy"
                  @click="openCookie()"
                >
                  <Plus :size="15" />写入 Cookie
                </button>
              </div>
            </div>
            <article
              v-for="cookie in filteredCookies"
              :key="siteCookieId(cookie)"
              :data-item-id="siteCookieId(cookie)"
              class="rule-row site-cookie-row"
              :class="{
                'is-just-saved': recentlySavedId === siteCookieId(cookie),
              }"
            >
              <span class="cookie-row-symbol"
                ><Cookie :size="18" :stroke-width="1.5"
              /></span>
              <div class="rule-content">
                <span class="cookie-heading">
                  <span class="rule-name cookie-name" :title="cookie.name">{{
                    cookie.name
                  }}</span>
                  <span
                    v-if="cookie.httpOnly"
                    class="cookie-flag"
                    title="仅服务端可读（HttpOnly）"
                    >HttpOnly</span
                  >
                  <span
                    v-if="cookie.secure"
                    class="cookie-flag"
                    title="仅 HTTPS 传输（Secure）"
                    >Secure</span
                  >
                  <span class="cookie-flag"
                    >{{ cookie.session ? "会话" : "持久"
                    }}{{ cookie.partitionKey ? " · 分区" : "" }}</span
                  >
                </span>
                <div class="cookie-value-line">
                  <span class="rule-value">{{
                    revealed.has(siteCookieId(cookie))
                      ? cookie.value || "（空值）"
                      : "••••••••••••••••"
                  }}</span>
                  <button
                    type="button"
                    class="inline-mini-btn"
                    :aria-label="`${revealed.has(siteCookieId(cookie)) ? '隐藏' : '显示'} Cookie ${cookie.name} 的值`"
                    :title="
                      revealed.has(siteCookieId(cookie)) ? '隐藏值' : '显示值'
                    "
                    @click="toggleReveal(siteCookieId(cookie))"
                  >
                    <EyeOff
                      v-if="revealed.has(siteCookieId(cookie))"
                      :size="14"
                    /><Eye v-else :size="14" />
                  </button>
                  <button
                    type="button"
                    class="inline-mini-btn"
                    :aria-label="`复制 Cookie ${cookie.name} 的值`"
                    :title="
                      copiedCookieId === siteCookieId(cookie)
                        ? '已复制'
                        : '复制值'
                    "
                    @click="copyCookieValue(cookie)"
                  >
                    <Check
                      v-if="copiedCookieId === siteCookieId(cookie)"
                      :size="14"
                    /><Copy v-else :size="14" />
                  </button>
                </div>
                <span class="rule-scope"
                  ><span :title="`${cookie.domain}${cookie.path}`"
                    >{{ cookie.domain }}{{ cookie.path }}</span
                  ></span
                >
              </div>
              <div class="row-actions">
                <button
                  class="icon-button"
                  :aria-label="`编辑网站 Cookie ${cookie.name}`"
                  title="编辑 Cookie"
                  @click="openCookie(cookie)"
                >
                  <Pencil :size="15" /></button
                ><button
                  class="icon-button delete-icon"
                  :aria-label="`删除 Cookie ${cookie.name}`"
                  @click="requestDelete(siteCookieId(cookie))"
                >
                  <Trash2 :size="15" />
                </button>
              </div>
              <div
                v-if="confirmDelete === siteCookieId(cookie)"
                class="delete-confirm"
              >
                <span>从浏览器删除「{{ cookie.name }}」？</span
                ><button
                  class="text-button delete-cancel"
                  :disabled="busy"
                  @click="confirmDelete = ''"
                >
                  取消</button
                ><button
                  class="danger-button"
                  :disabled="busy"
                  @click="deleteCookie(cookie)"
                >
                  删除
                </button>
              </div>
            </article>
          </div>
        </section>
      </div>
    </div>
    <Transition name="toast"
      ><div
        v-if="notice"
        class="toast"
        role="status"
        @mouseenter="pauseNotice"
        @mouseleave="resumeNotice"
      >
        <Check :size="17" />{{ notice }}
      </div></Transition
    >
    <Transition name="editor">
      <section
        v-if="editor"
        class="editor"
        role="dialog"
        aria-modal="true"
        aria-labelledby="editor-title"
      >
        <header class="editor-header">
          <button
            class="icon-button"
            :disabled="busy"
            aria-label="返回列表"
            @click="closeEditor"
          >
            <ArrowLeft :size="19" />
          </button>
          <h2 id="editor-title">
            {{
              editor === "transfer"
                ? `${transferMode === "import" ? "批量导入" : "导出"}${transferTarget === "header" ? " Header" : transferTarget === "cookie" ? "请求 Cookie" : "网站 Cookie"}`
                : editor === "environments"
                  ? "管理环境"
                  : editor === "cookie-copy"
                    ? "跨站复制登录态"
                    : editor === "cookie-snapshots"
                      ? "账号 Cookie 快照"
                      : editor === "rule"
                        ? `${form.id ? "编辑" : duplicateMode ? "复制" : "添加"}${form.kind === "header" ? " Header" : "请求 Cookie"}`
                        : `${cookieForm.original ? "编辑" : "写入"}网站 Cookie`
            }}
          </h2>
        </header>
        <TransferPanel
          v-if="editor === 'transfer'"
          ref="transferPanelRef"
          :target="transferTarget"
          :mode="transferMode"
          :config="state.config"
          :context="context"
          :cookies="cookies"
          :standalone="standalone"
          :source-tab-id="sourceTabId"
          @state="state = $event"
          @cookies="cookies = $event"
          @busy="busy = $event"
          @done="transferDone"
        />
        <EnvironmentManager
          v-else-if="editor === 'environments'"
          ref="envManagerRef"
          :config="state.config"
          :busy="busy"
          :standalone="standalone"
          :initial-bundle-import="initialBundleImport"
          :on-change="changeEnvironment"
          :on-import-bundle="importEnvironmentBundle"
        />
        <CookieCopyPanel
          v-else-if="editor === 'cookie-copy'"
          ref="cookieCopyRef"
          :context="context"
          @cookies="cookies = $event"
          @busy="busy = $event"
          @done="transferDone"
        />
        <CookieSnapshotsPanel
          v-else-if="editor === 'cookie-snapshots'"
          ref="cookieSnapshotsRef"
          :context="context"
          :cookie-count="cookies.length"
          @cookies="cookies = $event"
          @snapshots-count="snapshotsCount = $event"
          @busy="busy = $event"
        />
        <form
          v-else
          id="config-form"
          class="editor-body"
          @submit.prevent="save"
        >
          <template v-if="editor === 'rule'">
            <div class="field">
              <label for="rule-key">{{
                form.kind === "header" ? "Header 名称" : "请求头名称"
              }}</label
              ><input
                id="rule-key"
                v-model="form.key"
                :disabled="form.kind === 'cookie'"
                placeholder="如 X-Environment"
                autocomplete="off"
                required
              />
            </div>
            <div v-if="form.kind === 'header'" class="field">
              <label for="header-operation">操作方式</label>
              <UiSelect
                id="header-operation"
                :model-value="form.operation"
                label="操作方式"
                :disabled="busy"
                :options="[
                  { value: 'set', label: '设置 / 覆盖请求头' },
                  {
                    value: 'append',
                    label:
                      form.key.trim() && !canAppendHeader(form.key)
                        ? '追加到已有请求头末尾（仅标准多值头）'
                        : '追加到已有请求头末尾',
                    disabled:
                      !!form.key.trim() &&
                      !canAppendHeader(form.key) &&
                      form.operation !== 'append',
                  },
                  { value: 'remove', label: '移除此请求头' },
                ]"
                @update:model-value="
                  form.operation = $event as RuleOperation
                "
              />
              <p
                v-if="
                  form.operation === 'append' &&
                  form.key.trim() &&
                  !canAppendHeader(form.key)
                "
                class="field-help is-warning"
              >
                当前 Header 不支持追加（Chrome 仅支持
                Accept、Cache-Control、X-Forwarded-For 等标准多值头），请改用「设置 /
                覆盖」。
              </p>
              <p v-else-if="form.operation === 'append'" class="field-help">
                Chrome 仅支持对标准多值请求头（如
                Accept、Cache-Control、X-Forwarded-For）追加，自定义 Header
                请使用「设置 / 覆盖」。
              </p>
            </div>
            <div v-else class="field">
              <label for="operation">注入方式</label
              ><UiSelect
                id="operation"
                :model-value="form.operation"
                label="注入方式"
                :disabled="busy"
                :options="[
                  { value: 'set', label: '替换整段 Cookie 头' },
                  { value: 'append', label: '追加到已有 Cookie 头' },
                  { value: 'remove', label: '移除 Cookie 请求头' },
                ]"
                @update:model-value="
                  form.operation = $event as Rule['operation']
                "
              />
              <p class="field-help">
                {{
                  form.operation === "remove"
                    ? "匹配请求的 Cookie 请求头将被删除（不更改网站已存 Cookie）。"
                    : form.operation === "set"
                      ? "匹配请求原有的 Cookie 头将被完整替换。"
                      : "保留原内容并追加；同名 Cookie 不会自动去重。"
                }}
              </p>
            </div>
            <p v-if="form.operation === 'remove'" class="info-box">
              <Info :size="16" />匹配请求发出时将移除
              {{
                form.kind === "cookie"
                  ? "Cookie 请求头"
                  : form.key.trim() || "此请求头"
              }}，无需填写值。
            </p>
            <div v-else-if="form.kind === 'header'" class="field header-values">
              <div class="values-heading">
                <label for="rule-value"
                  >Header 值<span class="optional">允许空值</span></label
                ><span v-if="valueDrafts.length > 1" class="values-count"
                  >{{ valueDrafts.length }} 个候选值</span
                >
              </div>
              <p v-if="valueDrafts.length > 1" class="field-help">
                选中一个值用于注入，保存后可在列表快速切换。
              </p>
              <div
                v-for="(_, index) in valueDrafts"
                :key="index"
                class="value-draft"
                :class="{
                  'is-selected':
                    valueDrafts.length > 1 && selectedValueIndex === index,
                }"
              >
                <div v-if="valueDrafts.length > 1" class="value-draft-heading">
                  <label class="value-choice"
                    ><input
                      v-model="selectedValueIndex"
                      type="radio"
                      name="active-header-value"
                      :value="index"
                      :disabled="busy"
                    />候选值 {{ index + 1
                    }}<span
                      v-if="selectedValueIndex === index"
                      class="value-current-tag"
                      >当前使用</span
                    ></label
                  >
                  <button
                    type="button"
                    class="icon-button delete-icon"
                    :aria-label="`删除候选值 ${index + 1}`"
                    :disabled="busy"
                    @click="removeValue(index)"
                  >
                    <Trash2 :size="15" />
                  </button>
                </div>
                <textarea
                  :id="index === 0 ? 'rule-value' : `rule-value-${index}`"
                  v-model="valueDrafts[index]"
                  :aria-label="`Header 值 ${index + 1}`"
                  :rows="valueDrafts.length > 1 ? 1 : 3"
                  placeholder="输入需要注入的值"
                  spellcheck="false"
                  :disabled="busy"
                />
                <label class="value-alias-label" :for="`rule-alias-${index}`"
                  >别名<span class="optional">选填</span></label
                >
                <input
                  :id="`rule-alias-${index}`"
                  v-model="aliasDrafts[index]"
                  class="value-alias-input"
                  :aria-label="`候选值 ${index + 1} 的别名`"
                  :disabled="busy"
                  maxlength="48"
                  placeholder="如：测试环境、预发布、生产"
                  autocomplete="off"
                />
              </div>
              <button
                type="button"
                class="text-button add-value"
                :disabled="busy || valueDrafts.length >= 30"
                @click="addValue"
              >
                <Plus :size="15" />添加候选值
              </button>
            </div>
            <div v-else class="field">
              <label for="rule-value">Cookie 内容</label
              ><textarea
                id="rule-value"
                v-model="form.value"
                :rows="4"
                placeholder="tenant=shanghai; debug_mode=1"
                spellcheck="false"
              />
            </div>
            <div class="field">
              <label for="rule-scope">生效范围</label
              ><UiSelect
                id="rule-scope"
                :model-value="form.scope"
                :options="scopeOptions"
                label="生效范围"
                :disabled="busy"
                @update:model-value="form.scope = $event as Rule['scope']"
              />
            </div>
            <div v-if="form.scope !== 'global'" class="field">
              <label for="rule-domain">{{
                form.scope === "regex" ? "域名正则" : "请求目标域名"
              }}</label
              ><input
                id="rule-domain"
                v-model="form.pattern"
                :placeholder="
                  form.scope === 'regex'
                    ? 'example\\.com'
                    : 'api.example.com 或 localhost:8080'
                "
                required
              /><label v-if="form.scope === 'domain'" class="checkbox-label"
                ><input
                  v-model="form.includeSubdomains"
                  type="checkbox"
                />包含子域名</label
              >
              <p class="field-help">
                {{
                  form.scope === "regex"
                    ? "从旧版迁移；切换为「指定网站」后可直接输入域名。"
                    : "按请求 URL 匹配，接口与页面域名不同时请填写接口域名。"
                }}
              </p>
            </div>
            <p v-if="form.scope === 'global'" class="info-box">
              <Info :size="16" />此配置作用于所有 HTTP / HTTPS
              网站，请确认值适合通用注入。
            </p>
            <button
              class="advanced-toggle"
              type="button"
              :aria-expanded="ruleAdvanced"
              @click="ruleAdvanced = !ruleAdvanced"
            >
              高级匹配条件（路径 / 请求类型）<ChevronDown
                :size="16"
                :class="{ rotated: ruleAdvanced }"
              />
            </button>
            <div
              class="advanced-collapse"
              :class="{ 'is-open': ruleAdvanced }"
              :inert="!ruleAdvanced ? true : undefined"
            >
              <div class="advanced-fields">
                <div class="field">
                  <label for="rule-path-prefix"
                    >路径前缀<span class="optional">选填</span></label
                  >
                  <input
                    id="rule-path-prefix"
                    v-model="form.pathPrefix"
                    :disabled="busy || form.scope === 'regex'"
                    placeholder="/api/v1"
                    autocomplete="off"
                  />
                  <p class="field-help">
                    {{
                      form.scope === "regex"
                        ? "旧版正则模式暂不支持单独设置路径前缀。"
                        : "按目录边界匹配，例如 /api 匹配 /api/users，不匹配 /apiv2。"
                    }}
                  </p>
                </div>
                <div class="field">
                  <label for="rule-resource-scope">请求类型</label>
                  <UiSelect
                    id="rule-resource-scope"
                    :model-value="form.resourceScope || 'all'"
                    label="请求类型"
                    :disabled="busy"
                    :options="[
                      { value: 'all', label: '全部请求' },
                      { value: 'api', label: '仅接口请求（XHR / Fetch）' },
                      { value: 'document', label: '仅页面文档（Frame）' },
                    ]"
                    @update:model-value="
                      form.resourceScope = $event as ResourceScope
                    "
                  />
                </div>
              </div>
            </div>
            <label class="checkbox-label field-enable"
              ><input
                v-model="form.enabled"
                type="checkbox"
              />保存后启用这条规则</label
            >
          </template>
          <template v-else>
            <p class="editor-description">
              {{
                cookieForm.original
                  ? "修改后会立即更新浏览器中的这条 Cookie。"
                  : "写入当前网站；浏览器会按域名、Path 和 Cookie 属性决定发送范围。"
              }}
            </p>
            <div class="field">
              <label for="cookie-name">名称</label
              ><input
                id="cookie-name"
                v-model="cookieForm.name"
                :disabled="!!cookieForm.original"
                placeholder="session_id"
                required
                autocomplete="off"
              />
            </div>
            <div class="field">
              <label for="cookie-value"
                >值<span class="optional">允许空值</span></label
              ><textarea
                id="cookie-value"
                v-model="cookieForm.value"
                rows="3"
                spellcheck="false"
              />
            </div>
            <button
              class="advanced-toggle"
              type="button"
              :aria-expanded="advanced"
              @click="advanced = !advanced"
            >
              域名与 Cookie 属性<ChevronDown
                :size="16"
                :class="{ rotated: advanced }"
              />
            </button>
            <div
              class="advanced-collapse"
              :class="{ 'is-open': advanced }"
              :inert="!advanced ? true : undefined"
            >
              <div class="advanced-fields">
              <div class="field">
                <label for="cookie-domain">Domain</label
                ><input
                  id="cookie-domain"
                  v-model="cookieForm.domain"
                  :disabled="!!cookieForm.original"
                  :required="advanced"
                /><label class="checkbox-label"
                  ><input
                    v-model="cookieForm.hostOnly"
                    type="checkbox"
                    :disabled="!!cookieForm.original"
                  />仅当前主机</label
                >
              </div>
              <div class="field">
                <label for="cookie-path">Path</label
                ><input
                  id="cookie-path"
                  v-model="cookieForm.path"
                  :disabled="!!cookieForm.original"
                  :required="advanced"
                />
              </div>
              <div class="checkbox-row">
                <label class="checkbox-label"
                  ><input
                    v-model="cookieForm.secure"
                    type="checkbox"
                  />Secure</label
                ><label class="checkbox-label"
                  ><input
                    v-model="cookieForm.httpOnly"
                    type="checkbox"
                  />HttpOnly</label
                >
              </div>
              <div class="field">
                <label for="same-site">SameSite</label
                ><UiSelect
                  id="same-site"
                  :model-value="cookieForm.sameSite"
                  label="SameSite"
                  :disabled="busy"
                  :options="[
                    { value: 'lax', label: 'Lax' },
                    { value: 'strict', label: 'Strict' },
                    { value: 'no_restriction', label: 'None（需要 Secure）' },
                    { value: 'unspecified', label: '未指定' },
                  ]"
                  @update:model-value="
                    cookieForm.sameSite = $event as CookieInput['sameSite']
                  "
                />
              </div>
              <div class="field">
                <label for="expiry"
                  >到期时间<span class="optional"
                    >留空为会话 Cookie</span
                  ></label
                ><input id="expiry" v-model="expiry" type="datetime-local" />
              </div>
              <p v-if="cookieForm.original?.partitionKey" class="field-help">
                保留原有的分区信息。
              </p>
              </div>
            </div>
          </template>
        </form>
        <div
          v-if="
            (editor === 'rule' || editor === 'site') &&
            (editorError || (editor === 'rule' && duplicateRuleConflict))
          "
          class="editor-feedback"
        >
          <p v-if="editorError" class="editor-error" role="alert">
            <Info :size="16" />{{ editorError }}
          </p>
          <p v-else class="editor-conflict-note" role="status">
            <Info :size="16" />相同范围已有「{{
              form.kind === "cookie" ? "Cookie" : form.key.trim()
            }}」，请修改{{
              form.kind === "cookie"
                ? "生效域名、路径前缀或请求类型"
                : "名称、生效域名、路径前缀或请求类型"
            }}后再保存。
          </p>
        </div>
        <footer
          v-if="
            editor !== 'environments' &&
            editor !== 'transfer' &&
            editor !== 'cookie-copy' &&
            editor !== 'cookie-snapshots'
          "
          class="editor-footer"
        >
          <button
            type="button"
            class="secondary-button"
            :disabled="busy"
            @click="closeEditor"
          >
            取消</button
          ><button
            class="primary-button save-button"
            type="submit"
            form="config-form"
            :disabled="busy || (editor === 'rule' && duplicateRuleConflict)"
          >
            <RefreshCw v-if="busy" class="spinning" :size="15" /><Check
              v-else
              :size="16"
            />{{
              busy ? "正在保存" : editor === "site" ? "写入 Cookie" : "保存规则"
            }}
          </button>
        </footer>
      </section>
    </Transition>
  </main>
</template>
