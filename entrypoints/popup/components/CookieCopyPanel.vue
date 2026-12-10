<script setup lang="ts">
import { computed, onMounted, ref, watch } from "vue";
import {
  AlertTriangle,
  Check,
  Cookie,
  Copy,
  Info,
  RefreshCw,
} from "lucide-vue-next";
import UiSelect from "./UiSelect.vue";
import { request } from "../../../lib/client";
import type {
  Context,
  CookieDomainSummary,
  CrossSiteCopyPlanItem,
  CrossSiteCopyResult,
} from "../../../lib/types";

const props = defineProps<{
  context: Context | null;
}>();

const emit = defineEmits<{
  done: [message: string];
  cookies: [cookies: chrome.cookies.Cookie[]];
  busy: [busy: boolean];
}>();

const domains = ref<CookieDomainSummary[]>([]);
const domainFilter = ref("");
const sourceHost = ref("");
const conflict = ref<"replace" | "skip">("replace");
const plan = ref<CrossSiteCopyPlanItem[]>([]);
const selectedKeys = ref<Set<string>>(new Set());
const loadingDomains = ref(false);
const loadingPreview = ref(false);
const copying = ref(false);
const error = ref("");
const partialErrors = ref<{ name: string; error: string }[]>([]);

const itemKey = (item: CrossSiteCopyPlanItem) =>
  `${item.name}\0${item.target.path || "/"}`;

const filteredDomains = computed(() => {
  const q = domainFilter.value.trim().toLowerCase();
  if (!q) return domains.value.slice(0, 24);
  return domains.value
    .filter((d) => d.domain.includes(q))
    .slice(0, 24);
});

const copyableItems = computed(() =>
  plan.value.filter((item) => item.status !== "skipped"),
);

const checkedCopyableCount = computed(
  () =>
    copyableItems.value.filter((item) => selectedKeys.value.has(itemKey(item)))
      .length,
);

async function loadDomains() {
  if (!props.context) return;
  loadingDomains.value = true;
  error.value = "";
  try {
    domains.value = await request<CookieDomainSummary[]>("COOKIE_DOMAINS", {
      url: props.context.url,
    });
  } catch (e) {
    error.value = e instanceof Error ? e.message : "读取站点列表失败";
  } finally {
    loadingDomains.value = false;
  }
}

let previewSeq = 0;

async function loadPreview(
  host?: string,
  opts?: { preserveErrors?: boolean },
) {
  if (!props.context) return;
  const seq = ++previewSeq;
  const target = (host ?? sourceHost.value).trim();
  if (!target) {
    plan.value = [];
    selectedKeys.value = new Set();
    return;
  }
  sourceHost.value = target;
  loadingPreview.value = true;
  if (!opts?.preserveErrors) {
    error.value = "";
    partialErrors.value = [];
  }
  try {
    const items = await request<CrossSiteCopyPlanItem[]>(
      "COOKIE_DOMAIN_PREVIEW",
      {
        url: props.context.url,
        sourceHost: target,
        conflict: conflict.value,
      },
    );
    if (seq !== previewSeq) return;
    plan.value = items;
    selectedKeys.value = new Set(
      items.filter((i) => i.status !== "skipped").map(itemKey),
    );
  } catch (e) {
    if (seq !== previewSeq) return;
    plan.value = [];
    error.value = e instanceof Error ? e.message : "读取源网站 Cookie 失败";
  } finally {
    if (seq === previewSeq) loadingPreview.value = false;
  }
}

function toggleKey(key: string) {
  const next = new Set(selectedKeys.value);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  selectedKeys.value = next;
}

function toggleAll(checked: boolean) {
  selectedKeys.value = checked
    ? new Set(copyableItems.value.map(itemKey))
    : new Set();
}

async function submit() {
  if (
    !props.context ||
    copying.value ||
    !sourceHost.value.trim() ||
    !checkedCopyableCount.value
  )
    return;
  copying.value = true;
  emit("busy", true);
  error.value = "";
  partialErrors.value = [];
  try {
    const res = await request<CrossSiteCopyResult>("COPY_COOKIES_FROM_DOMAIN", {
      url: props.context.url,
      sourceHost: sourceHost.value.trim(),
      selectedKeys: [...selectedKeys.value],
      conflict: conflict.value,
    });
    emit("cookies", res.cookies);
    if (res.failed.length) {
      partialErrors.value = res.failed;
      error.value = `已复制 ${res.copied + res.adapted} 条，${res.failed.length} 条写入失败`;
      await loadPreview(undefined, { preserveErrors: true });
      return;
    }
    const adaptedNote = res.adapted
      ? `（其中 ${res.adapted} 条已适配 HTTP/会话属性）`
      : "";
    emit(
      "done",
      `已复制 ${res.copied + res.adapted} 条 Cookie 到 ${props.context.hostname}${adaptedNote}`,
    );
  } catch (e) {
    error.value = e instanceof Error ? e.message : "跨站复制失败";
  } finally {
    copying.value = false;
    emit("busy", false);
  }
}

watch(conflict, () => {
  if (sourceHost.value.trim()) void loadPreview();
});

onMounted(() => {
  void loadDomains();
});

function handleEscape(): boolean {
  return false;
}
defineExpose({ handleEscape });
</script>

<template>
  <div class="transfer-panel cookie-copy-panel">
    <div class="editor-body transfer-body">
      <p class="transfer-destination">
        <span>目标网站</span>
        <strong>{{ context?.host || "未打开网页" }}</strong>
      </p>
      <p class="editor-description">
        读取其他已登录网站的浏览器 Cookie（含 HttpOnly），写入当前网站，适合把线上登录态快速同步到本地调试环境。
      </p>

      <div class="field">
        <label for="source-domain-input">
          选择或输入源网站域名
          <span class="optional">{{ domains.length }} 个站点有 Cookie</span>
        </label>
        <div class="inline-input-action">
          <input
            id="source-domain-input"
            v-model="domainFilter"
            placeholder="搜索或输入域名，如 app.example.com"
            autocomplete="off"
            :disabled="copying"
            @keydown.enter.prevent="loadPreview(domainFilter)"
          />
          <button
            type="button"
            class="secondary-button compact"
            :disabled="copying || loadingPreview || !domainFilter.trim()"
            @click="loadPreview(domainFilter)"
          >
            读取
          </button>
        </div>
        <div v-if="loadingDomains" class="field-help">正在扫描已有 Cookie 站点…</div>
        <div v-else-if="filteredDomains.length" class="domain-chips">
          <button
            v-for="item in filteredDomains"
            :key="item.domain"
            type="button"
            class="domain-chip"
            :class="{ selected: sourceHost === item.domain }"
            :disabled="copying"
            @click="
              domainFilter = item.domain;
              loadPreview(item.domain);
            "
          >
            <span>{{ item.domain }}</span>
            <span class="domain-chip-count">{{ item.count }}</span>
          </button>
        </div>
      </div>

      <div class="field">
        <label for="cross-copy-conflict">目标站点已有同名 Cookie</label>
        <UiSelect
          id="cross-copy-conflict"
          v-model="conflict"
          label="目标站点已有同名 Cookie"
          :disabled="copying"
          :options="[
            { value: 'replace', label: '覆盖已有 Cookie（推荐）' },
            { value: 'skip', label: '跳过已有项，仅补充缺失' },
          ]"
        />
      </div>

      <div v-if="loadingPreview" class="field-help">正在读取源站 Cookie…</div>
      <section
        v-else-if="sourceHost && plan.length"
        class="copy-preview-box"
        aria-label="待复制 Cookie 列表"
      >
        <div class="copy-preview-header">
          <label class="checkbox-label">
            <input
              type="checkbox"
              :checked="
                copyableItems.length > 0 &&
                checkedCopyableCount === copyableItems.length
              "
              :disabled="copying || !copyableItems.length"
              @change="toggleAll(($event.target as HTMLInputElement).checked)"
            />
            <strong
              >{{ sourceHost }}（共 {{ plan.length }} 条，已选
              {{ checkedCopyableCount }} 条）</strong
            >
          </label>
        </div>
        <div class="copy-preview-list">
          <label
            v-for="item in plan"
            :key="itemKey(item)"
            class="copy-preview-row"
            :class="{ 'is-skipped': item.status === 'skipped' }"
          >
            <input
              type="checkbox"
              :checked="selectedKeys.has(itemKey(item))"
              :disabled="copying || item.status === 'skipped'"
              @change="toggleKey(itemKey(item))"
            />
            <div class="copy-preview-meta">
              <div class="copy-preview-title">
                <Cookie :size="13" />
                <span class="copy-cookie-name">{{ item.name }}</span>
                <span v-if="item.target.httpOnly" class="cookie-flag"
                  >HttpOnly</span
                >
                <span v-if="item.target.secure" class="cookie-flag"
                  >Secure</span
                >
              </div>
              <span class="copy-preview-sub">
                {{ item.sourceDomain }}{{ item.target.path }}
              </span>
              <span
                v-if="item.note"
                class="copy-preview-note"
                :class="item.status"
              >
                <AlertTriangle v-if="item.status === 'adapted'" :size="12" />
                {{ item.note }}
              </span>
            </div>
            <span class="transfer-action" :class="item.status === 'copy' ? 'add' : item.status === 'adapted' ? 'replace' : 'skip'">
              {{
                item.status === "copy"
                  ? "复制"
                  : item.status === "adapted"
                    ? "适配"
                    : "跳过"
              }}
            </span>
          </label>
        </div>
      </section>
      <p v-else-if="sourceHost && !loadingPreview && !error" class="field-help">
        未在 {{ sourceHost }} 下找到 Cookie。
      </p>

      <p v-if="error" class="editor-error" role="alert">
        <Info :size="16" /><span>{{ error }}</span>
      </p>
      <div v-if="partialErrors.length" class="editor-error" role="alert">
        <Info :size="16" />
        <ul class="transfer-failures">
          <li v-for="(f, idx) in partialErrors" :key="`${f.name}-${idx}`">
            <strong>{{ f.name }}</strong>
            <span>{{ f.error }}</span>
          </li>
        </ul>
      </div>
    </div>

    <footer class="editor-footer transfer-footer">
      <span class="transfer-limit">保留 HttpOnly · 仅写入当前域名</span>
      <button
        type="button"
        class="primary-button copy-submit"
        :disabled="copying || !checkedCopyableCount || !context"
        @click="submit"
      >
        <RefreshCw v-if="copying" class="spinning" :size="15" />
        <Copy v-else :size="15" />
        {{
          copying
            ? "正在复制"
            : `复制 ${checkedCopyableCount} 条到当前网站`
        }}
      </button>
    </footer>
  </div>
</template>
