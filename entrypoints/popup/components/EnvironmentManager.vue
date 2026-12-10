<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from "vue";
import {
  Check,
  Copy,
  Download,
  FileUp,
  Info,
  Pencil,
  Plus,
  Trash2,
  Upload,
} from "lucide-vue-next";
import UiSelect from "./UiSelect.vue";
import {
  isEphemeralActionPopup,
  openStandaloneImportWindow,
} from "../../../lib/client";
import {
  bundleSnapshot,
  exportBundle,
  MAX_IMPORT_BYTES,
  planBundleImport,
} from "../../../lib/transfer";
import type { Config, EnvironmentCommand } from "../../../lib/types";
const props = defineProps<{
  config: Config;
  busy: boolean;
  standalone?: boolean;
  initialBundleImport?: boolean;
  onChange: (command: EnvironmentCommand) => Promise<void>;
  onImportBundle: (payload: {
    text: string;
    conflict: "skip" | "replace";
    expected: string;
  }) => Promise<void>;
}>();
const editing = ref<{
  action: "create" | "rename" | "duplicate";
  id: string;
} | null>(null);
const name = ref("");
const error = ref("");
const statusMessage = ref("");
const deleting = ref("");
const nameInput = ref<HTMLInputElement>();
const deleteCancel = ref<HTMLButtonElement>();
const setNameInput = (el: unknown) => {
  if (el instanceof HTMLInputElement) nameInput.value = el;
};
const setDeleteCancel = (el: unknown) => {
  if (el instanceof HTMLButtonElement) deleteCancel.value = el;
};
const redactExport = ref(true);
const importingBundle = ref(false);
const bundleText = ref("");
const bundleConflict = ref<"skip" | "replace">("skip");
const bundleFileInput = ref<HTMLInputElement>();
const bundleTextarea = ref<HTMLTextAreaElement>();
const chooseBundleBtn = ref<HTMLButtonElement>();
const inActionPopup = ref(false);
const draggingFile = ref(false);
let statusTimer: ReturnType<typeof setTimeout> | undefined;
let formTrigger: HTMLElement | null = null;
const bundlePlan = computed(() => {
  if (!bundleText.value.trim()) return null;
  try {
    return {
      ok: true as const,
      ...planBundleImport(
        props.config,
        bundleText.value,
        bundleConflict.value,
      ),
    };
  } catch (e) {
    return {
      ok: false as const,
      message: e instanceof Error ? e.message : "备份包解析失败",
    };
  }
});
watch(bundleText, () => {
  if (importingBundle.value) error.value = "";
});
const title = computed(() =>
  editing.value?.action === "rename"
    ? "重命名环境"
    : editing.value?.action === "duplicate"
      ? "复制环境"
      : "新建环境",
);
function count(id: string) {
  return props.config.rules.filter((r) => r.environmentId === id).length;
}
function showStatus(message: string) {
  statusMessage.value = message;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    statusMessage.value = "";
  }, 4000);
}
async function start(action: "create" | "rename" | "duplicate", id = "") {
  const source = props.config.environments.find((e) => e.id === id);
  formTrigger = document.activeElement as HTMLElement | null;
  editing.value = { action, id };
  importingBundle.value = false;
  deleting.value = "";
  error.value = "";
  statusMessage.value = "";
  name.value = action === "rename" ? source!.name : "";
  await nextTick();
  nameInput.value?.focus();
  nameInput.value?.select();
  nameInput.value
    ?.closest(".environment-form")
    ?.scrollIntoView({ block: "nearest" });
}
async function requestDelete(id: string) {
  formTrigger = document.activeElement as HTMLElement | null;
  deleting.value = id;
  editing.value = null;
  importingBundle.value = false;
  error.value = "";
  statusMessage.value = "";
  await nextTick();
  const box = document.querySelector(".environment-delete");
  box?.scrollIntoView({ block: "nearest" });
  deleteCancel.value?.focus({ preventScroll: true });
}
function cancelDelete() {
  deleting.value = "";
  void nextTick(() => {
    if (formTrigger?.isConnected) formTrigger.focus({ preventScroll: true });
  });
}
async function execute(command: EnvironmentCommand) {
  if (props.busy) return;
  error.value = "";
  statusMessage.value = "";
  const targetName =
    "id" in command
      ? props.config.environments.find((e) => e.id === command.id)?.name
      : undefined;
  try {
    await props.onChange(command);
    editing.value = null;
    deleting.value = "";
    if (command.action === "switch" && targetName)
      showStatus(`已切换到「${targetName}」`);
    else if (command.action === "rename")
      showStatus(`环境名称已更新为「${command.name.trim()}」`);
    else if (command.action === "create")
      showStatus(`已创建并切换到「${command.name.trim()}」`);
    else if (command.action === "duplicate")
      showStatus(`已复制并切换到「${command.name.trim()}」`);
    else if (command.action === "delete" && targetName)
      showStatus(`已删除环境「${targetName}」`);
  } catch (e) {
    error.value = e instanceof Error ? e.message : "操作失败，请重试";
  }
}
async function submit() {
  if (!editing.value || props.busy) return;
  if (!name.value.trim()) {
    error.value = "请输入环境名称";
    nameInput.value?.focus();
    return;
  }
  const command =
    editing.value.action === "create"
      ? { action: "create" as const, name: name.value }
      : { ...editing.value, name: name.value };
  await execute(command);
}
function cancel() {
  editing.value = null;
  error.value = "";
  void nextTick(() => {
    if (formTrigger?.isConnected) formTrigger.focus({ preventScroll: true });
  });
}
function downloadBundle(scope: "environment" | "all") {
  error.value = "";
  const content = exportBundle(props.config, {
    scope,
    redact: redactExport.value,
  });
  const url = URL.createObjectURL(
    new Blob([content], { type: "application/json" }),
  );
  const a = document.createElement("a");
  a.href = url;
  a.download = `request-helper-${scope === "all" ? "all-environments" : "environment"}-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  showStatus(
    `已下载${scope === "all" ? "全库" : "当前环境"}备份包（${redactExport.value ? "敏感值已脱敏" : "含完整值"}）`,
  );
}
async function openBundleImport() {
  formTrigger = document.activeElement as HTMLElement | null;
  editing.value = null;
  deleting.value = "";
  error.value = "";
  statusMessage.value = "";
  bundleText.value = "";
  importingBundle.value = true;
  await nextTick();
  bundleTextarea.value?.focus();
  bundleTextarea.value
    ?.closest(".bundle-import-panel")
    ?.scrollIntoView({ block: "nearest" });
}
function closeBundleImport() {
  importingBundle.value = false;
  bundleText.value = "";
  error.value = "";
  void nextTick(() => {
    if (formTrigger?.isConnected) formTrigger.focus({ preventScroll: true });
  });
}
async function loadBundleFile(file: File) {
  error.value = "";
  if (file.size > MAX_IMPORT_BYTES) throw new Error("文件不能超过 1 MB");
  bundleText.value = await file.text();
}
async function chooseBundleFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  if (!file) return;
  try {
    await loadBundleFile(file);
  } catch (e) {
    error.value = e instanceof Error ? e.message : "无法读取文件";
  } finally {
    input.value = "";
  }
}
async function dropBundleFile(event: DragEvent) {
  draggingFile.value = false;
  if (props.busy) return;
  const file = event.dataTransfer?.files?.[0];
  if (!file) return;
  try {
    await loadBundleFile(file);
  } catch (e) {
    error.value = e instanceof Error ? e.message : "无法读取文件";
  }
}
function triggerBundleFile() {
  if (props.busy) return;
  if (inActionPopup.value) {
    void openStandaloneImportWindow({ view: "bundle-import" });
    return;
  }
  bundleFileInput.value?.click();
}
async function submitBundleImport() {
  if (props.busy || !bundlePlan.value?.ok) return;
  error.value = "";
  try {
    const plan = bundlePlan.value;
    await props.onImportBundle({
      text: bundleText.value,
      conflict: bundleConflict.value,
      expected: bundleSnapshot(props.config),
    });
    const applied = plan.rows.filter((r) => r.action !== "skip").length;
    const skipped = plan.rows.length - applied;
    importingBundle.value = false;
    bundleText.value = "";
    showStatus(
      `已导入 ${applied} 个环境（跳过 ${skipped} 个）${plan.redacted ? "；已脱敏字段请按需补全" : ""}`,
    );
  } catch (e) {
    error.value = e instanceof Error ? e.message : "导入备份包失败";
  }
}
function handleEscape(): boolean {
  if (props.busy) return false;
  if (editing.value) {
    cancel();
    return true;
  }
  if (importingBundle.value) {
    closeBundleImport();
    return true;
  }
  if (deleting.value) {
    cancelDelete();
    return true;
  }
  return false;
}
defineExpose({ handleEscape });
onMounted(async () => {
  if (props.initialBundleImport) {
    editing.value = null;
    deleting.value = "";
    error.value = "";
    statusMessage.value = "";
    bundleText.value = "";
    importingBundle.value = true;
  }
  inActionPopup.value = await isEphemeralActionPopup();
  if (props.initialBundleImport) {
    await nextTick();
    chooseBundleBtn.value?.focus();
    chooseBundleBtn.value
      ?.closest(".bundle-import-panel")
      ?.scrollIntoView({ block: "nearest" });
  }
});
onUnmounted(() => {
  clearTimeout(statusTimer);
});
</script>

<template>
  <div class="environment-manager editor-body">
    <p class="editor-description">
      每个环境独立保存 Header 和请求 Cookie 规则。网站 Cookie 由浏览器单独管理。
    </p>
    <p
      v-if="statusMessage && !error && !editing"
      class="inline-status"
      role="status"
    >
      <Check :size="15" />{{ statusMessage }}
    </p>
    <div class="environment-list" aria-label="环境列表">
      <article
        v-for="environment in config.environments"
        :key="environment.id"
        class="environment-row"
        :class="{ current: environment.id === config.activeEnvironmentId }"
      >
        <button
          type="button"
          class="environment-choice"
          :aria-label="`切换到环境 ${environment.name}`"
          :aria-pressed="environment.id === config.activeEnvironmentId"
          :disabled="busy || !!editing || importingBundle"
          @click="execute({ action: 'switch', id: environment.id })"
        >
          <span class="environment-radio"
            ><Check
              v-if="environment.id === config.activeEnvironmentId"
              :size="12"
          /></span>
          <span class="environment-details"
            ><strong :title="environment.name">{{ environment.name }}</strong>
            <span
              >{{ count(environment.id) }} 条规则<span
                v-if="environment.id === config.activeEnvironmentId"
              >
                · 当前使用</span
              ></span
            ></span
          >
        </button>
        <div class="environment-actions">
          <button
            type="button"
            class="icon-button"
            :disabled="busy || !!editing || importingBundle"
            :aria-label="`重命名环境 ${environment.name}`"
            title="重命名"
            @click="start('rename', environment.id)"
          >
            <Pencil :size="15" />
          </button>
          <button
            type="button"
            class="icon-button"
            :disabled="busy || !!editing || importingBundle || config.environments.length >= 30"
            :aria-label="`复制环境 ${environment.name}`"
            title="复制环境"
            @click="start('duplicate', environment.id)"
          >
            <Copy :size="15" />
          </button>
          <button
            type="button"
            class="icon-button delete-icon"
            :disabled="busy || !!editing || importingBundle || config.environments.length === 1"
            :aria-label="`删除环境 ${environment.name}`"
            title="删除环境"
            @click="requestDelete(environment.id)"
          >
            <Trash2 :size="15" />
          </button>
        </div>
        <form
          v-if="editing?.action === 'rename' && editing.id === environment.id"
          class="environment-form environment-inline-form"
          @submit.prevent="submit"
        >
          <div class="field">
            <label for="environment-name">重命名环境</label>
            <input
              id="environment-name"
              :ref="setNameInput"
              v-model="name"
              maxlength="24"
              :disabled="busy"
              placeholder="如 测试环境"
              autocomplete="off"
              required
            />
          </div>
          <p v-if="error" class="editor-error" role="alert">
            <Info :size="16" />{{ error }}
          </p>
          <div class="environment-form-actions">
            <button
              type="button"
              class="secondary-button compact"
              :disabled="busy"
              @click="cancel"
            >
              取消
            </button>
            <button
              type="submit"
              class="primary-button compact environment-save"
              :disabled="busy"
            >
              {{ busy ? "正在保存" : "保存名称" }}
            </button>
          </div>
        </form>
        <div v-if="deleting === environment.id" class="environment-delete">
          <p>
            删除「{{ environment.name }}」及其中的
            {{ count(environment.id) }} 条规则？
          </p>
          <p
            v-if="environment.id === config.activeEnvironmentId"
            class="field-help"
          >
            删除后切换到「{{
              config.environments.find((e) => e.id !== environment.id)?.name
            }}」。
          </p>
          <div>
            <button
              :ref="setDeleteCancel"
              type="button"
              class="secondary-button compact"
              :disabled="busy"
              @click="cancelDelete"
            >
              取消
            </button>
            <button
              type="button"
              class="danger-button"
              :disabled="busy"
              @click="execute({ action: 'delete', id: environment.id })"
            >
              删除环境
            </button>
          </div>
        </div>
      </article>
    </div>
    <button
      v-if="!editing && !importingBundle"
      type="button"
      class="secondary-button new-environment"
      :disabled="busy || config.environments.length >= 30"
      @click="start('create')"
    >
      <Plus :size="16" />新建环境
    </button>
    <form
      v-else-if="editing && editing.action !== 'rename'"
      class="environment-form"
      @submit.prevent="submit"
    >
      <h3>{{ title }}</h3>
      <p v-if="editing.action === 'duplicate'" class="field-help">
        复制「{{
          config.environments.find((e) => e.id === editing!.id)?.name
        }}」的规则，创建后立即切换。
      </p>
      <p v-else-if="editing.action === 'create'" class="field-help">
        从空白规则开始，创建后立即切换。
      </p>
      <div class="field">
        <label for="environment-name">环境名称</label>
        <input
          id="environment-name"
          :ref="setNameInput"
          v-model="name"
          maxlength="24"
          :disabled="busy"
          placeholder="如 测试环境"
          autocomplete="off"
          required
        />
      </div>
      <p v-if="error" class="editor-error" role="alert">
        <Info :size="16" />{{ error }}
      </p>
      <div class="environment-form-actions">
        <button
          type="button"
          class="secondary-button"
          :disabled="busy"
          @click="cancel"
        >
          取消
        </button>
        <button
          type="submit"
          class="primary-button environment-save"
          :disabled="busy"
        >
          {{ busy ? "正在保存" : "创建并切换" }}
        </button>
      </div>
    </form>
    <p v-if="error && !editing && !importingBundle" class="editor-error" role="alert">
      <Info :size="16" />{{ error }}
    </p>
    <section
      v-if="!editing && !importingBundle"
      class="bundle-section"
      aria-label="整套备份与分享"
    >
      <div class="bundle-header">
        <strong>备份与分享（环境包）</strong>
        <label class="checkbox-label">
          <input v-model="redactExport" type="checkbox" :disabled="busy" />
          脱敏导出（隐藏 Cookie 与敏感 Token 值）
        </label>
      </div>
      <div class="bundle-actions">
        <button
          type="button"
          class="secondary-button compact export-bundle-current"
          :disabled="busy"
          @click="downloadBundle('environment')"
        >
          <Download :size="14" />导出当前环境
        </button>
        <button
          type="button"
          class="secondary-button compact export-bundle-all"
          :disabled="busy"
          @click="downloadBundle('all')"
        >
          <Download :size="14" />导出全部环境
        </button>
        <button
          type="button"
          class="secondary-button compact import-bundle-open"
          :disabled="busy"
          @click="openBundleImport"
        >
          <Upload :size="14" />导入环境包
        </button>
      </div>
    </section>
    <form
      v-else-if="importingBundle"
      class="environment-form bundle-import-panel"
      @submit.prevent="submitBundleImport"
    >
      <h3>导入环境备份包</h3>
      <p v-if="standalone" class="info-box">
        <Info :size="16" />独立窗口模式：点击「选择文件」或拖入文件即可导入，窗口不会自动关闭。
      </p>
      <div
        class="field import-dropzone"
        :class="{ 'is-dragging': draggingFile }"
        @dragover.prevent="draggingFile = true"
        @dragleave="draggingFile = false"
        @drop.prevent="dropBundleFile"
      >
        <div class="values-heading">
          <label for="bundle-import-text">粘贴备份包 JSON</label
          ><button
            ref="chooseBundleBtn"
            type="button"
            class="text-button"
            :disabled="busy"
            :title="
              inActionPopup
                ? '将在独立窗口中选择文件，避免弹窗自动关闭'
                : '从本地文件读取备份包 JSON'
            "
            @click="triggerBundleFile"
          >
            <FileUp :size="14" />选择文件
          </button>
        </div>
        <input
          ref="bundleFileInput"
          class="visually-hidden"
          type="file"
          accept=".json,application/json"
          aria-label="选择备份包 JSON 文件"
          :disabled="busy"
          @change="chooseBundleFile"
        />
        <textarea
          id="bundle-import-text"
          ref="bundleTextarea"
          v-model="bundleText"
          rows="4"
          spellcheck="false"
          :disabled="busy"
          placeholder='粘贴或拖入 request-helper.bundle 格式的 JSON 文件'
        />
      </div>
      <div class="field">
        <label for="bundle-conflict">同名环境处理</label>
        <UiSelect
          id="bundle-conflict"
          v-model="bundleConflict"
          label="同名环境处理"
          :disabled="busy"
          :options="[
            { value: 'skip', label: '跳过已有同名环境' },
            { value: 'replace', label: '覆盖同名环境的全部规则' },
          ]"
        />
      </div>
      <template v-if="bundlePlan?.ok">
        <p v-if="bundlePlan.redacted" class="info-box">
          <Info :size="16" />此备份包已脱敏导出，导入后敏感字段会保留 &lt;REDACTED&gt; 占位符，请按需补全。
        </p>
        <div class="bundle-plan-list">
          <div
            v-for="row in bundlePlan.rows"
            :key="row.name"
            class="bundle-plan-row"
          >
            <span>{{ row.name }}（{{ row.ruleCount }} 条规则）</span>
            <span class="transfer-action" :class="row.action">
              {{
                row.action === "add"
                  ? "新增环境"
                  : row.action === "replace"
                    ? "覆盖规则"
                    : "跳过"
              }}
            </span>
          </div>
        </div>
      </template>
      <p v-else-if="bundlePlan && !bundlePlan.ok" class="editor-error" role="alert">
        <Info :size="16" />{{ bundlePlan.message }}
      </p>
      <p v-if="error" class="editor-error" role="alert">
        <Info :size="16" />{{ error }}
      </p>
      <div class="environment-form-actions">
        <button
          type="button"
          class="secondary-button compact"
          :disabled="busy"
          @click="closeBundleImport"
        >
          取消
        </button>
        <button
          type="submit"
          class="primary-button compact bundle-import-submit"
          :disabled="busy || !bundlePlan?.ok || !bundlePlan.rows.some((r) => r.action !== 'skip')"
        >
          {{ busy ? "正在导入" : "确认导入环境包" }}
        </button>
      </div>
    </form>
    <p class="environment-limit">
      {{ config.environments.length }} / 30 个环境
    </p>
  </div>
</template>
