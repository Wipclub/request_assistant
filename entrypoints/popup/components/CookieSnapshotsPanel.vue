<script setup lang="ts">
import { nextTick, onMounted, ref } from "vue";
import {
  Camera,
  Check,
  Info,
  Pencil,
  RefreshCw,
  RotateCcw,
  Trash2,
} from "lucide-vue-next";
import { request } from "../../../lib/client";
import type {
  Context,
  CookieSnapshot,
  SnapshotApplyResult,
} from "../../../lib/types";

const props = defineProps<{
  context: Context | null;
  cookieCount: number;
}>();

const emit = defineEmits<{
  cookies: [cookies: chrome.cookies.Cookie[]];
  snapshotsCount: [count: number];
  busy: [busy: boolean];
}>();

const snapshots = ref<CookieSnapshot[]>([]);
const newName = ref("");
const clearOthers = ref(true);
const autoReload = ref(false);
const loading = ref(false);
const busy = ref(false);
const error = ref("");
const statusMessage = ref("");
const needsManualReload = ref(false);
const renamingId = ref("");
const renameText = ref("");
const deletingId = ref("");
const renameInput = ref<HTMLInputElement>();
const deleteCancel = ref<HTMLButtonElement>();
const applyingId = ref("");
const setRenameInput = (el: unknown) => {
  if (el instanceof HTMLInputElement) renameInput.value = el;
};
const setDeleteCancel = (el: unknown) => {
  if (el instanceof HTMLButtonElement) deleteCancel.value = el;
};

async function runBusy(fn: () => Promise<void>) {
  if (busy.value || !props.context) return;
  busy.value = true;
  emit("busy", true);
  error.value = "";
  statusMessage.value = "";
  needsManualReload.value = false;
  try {
    await fn();
  } catch (e) {
    error.value = e instanceof Error ? e.message : "操作失败，请重试";
  } finally {
    busy.value = false;
    emit("busy", false);
  }
}

async function loadSnapshots() {
  if (!props.context) return;
  loading.value = true;
  error.value = "";
  try {
    const list = await request<CookieSnapshot[]>("COOKIE_SNAPSHOTS", {
      url: props.context.url,
    });
    snapshots.value = list;
    emit("snapshotsCount", list.length);
  } catch (e) {
    error.value = e instanceof Error ? e.message : "读取快照失败";
  } finally {
    loading.value = false;
  }
}

async function saveNew() {
  if (!newName.value.trim() || !props.cookieCount) return;
  await runBusy(async () => {
    const list = await request<CookieSnapshot[]>("SAVE_COOKIE_SNAPSHOT", {
      url: props.context!.url,
      name: newName.value.trim(),
    });
    snapshots.value = list;
    emit("snapshotsCount", list.length);
    statusMessage.value = `已保存账号快照「${newName.value.trim()}」`;
    needsManualReload.value = false;
    newName.value = "";
  });
}

async function overwriteSnapshot(snapshot: CookieSnapshot) {
  await runBusy(async () => {
    const list = await request<CookieSnapshot[]>("SAVE_COOKIE_SNAPSHOT", {
      url: props.context!.url,
      name: snapshot.name,
      overwriteId: snapshot.id,
    });
    snapshots.value = list;
    emit("snapshotsCount", list.length);
    statusMessage.value = `已用当前 Cookie 更新「${snapshot.name}」`;
    needsManualReload.value = false;
  });
}

async function startRename(snapshot: CookieSnapshot) {
  renamingId.value = snapshot.id;
  deletingId.value = "";
  renameText.value = snapshot.name;
  error.value = "";
  statusMessage.value = "";
  needsManualReload.value = false;
  await nextTick();
  renameInput.value?.focus();
  renameInput.value?.select();
}

async function requestDelete(snapshot: CookieSnapshot) {
  const nextId = deletingId.value === snapshot.id ? "" : snapshot.id;
  deletingId.value = nextId;
  renamingId.value = "";
  error.value = "";
  statusMessage.value = "";
  needsManualReload.value = false;
  if (!nextId) return;
  await nextTick();
  deleteCancel.value?.focus({ preventScroll: true });
}

async function commitRename(snapshot: CookieSnapshot) {
  if (!renameText.value.trim()) {
    error.value = "请输入快照名称";
    return;
  }
  await runBusy(async () => {
    const list = await request<CookieSnapshot[]>("RENAME_COOKIE_SNAPSHOT", {
      url: props.context!.url,
      id: snapshot.id,
      name: renameText.value.trim(),
    });
    snapshots.value = list;
    emit("snapshotsCount", list.length);
    renamingId.value = "";
    statusMessage.value = "快照名称已更新";
    needsManualReload.value = false;
  });
}

async function confirmRemove(snapshot: CookieSnapshot) {
  await runBusy(async () => {
    const list = await request<CookieSnapshot[]>("DELETE_COOKIE_SNAPSHOT", {
      url: props.context!.url,
      id: snapshot.id,
    });
    snapshots.value = list;
    emit("snapshotsCount", list.length);
    deletingId.value = "";
    statusMessage.value = `已删除快照「${snapshot.name}」`;
    needsManualReload.value = false;
  });
}

async function apply(snapshot: CookieSnapshot) {
  applyingId.value = snapshot.id;
  try {
    await runBusy(async () => {
      const res = await request<SnapshotApplyResult>("APPLY_COOKIE_SNAPSHOT", {
        url: props.context!.url,
        id: snapshot.id,
        clearOthers: clearOthers.value,
        reloadTab: autoReload.value,
      });
      emit("cookies", res.cookies);
      if (res.failed.length) {
        error.value = `已恢复 ${res.restored} 条，${res.failed.length} 条写入失败：${res.failed.map((f) => `${f.name}(${f.error})`).join("、")}`;
      } else {
        const skippedText = res.skipped ? `（跳过 ${res.skipped} 条过期）` : "";
        statusMessage.value = `已切换到「${snapshot.name}」，恢复 ${res.restored} 条 Cookie${skippedText}`;
        needsManualReload.value = !autoReload.value;
      }
    });
  } finally {
    applyingId.value = "";
  }
}

async function reloadPage() {
  if (!props.context) return;
  await runBusy(async () => {
    await request("RELOAD_TAB", { url: props.context!.url });
    needsManualReload.value = false;
    statusMessage.value = "已刷新当前页面使登录态生效";
  });
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

onMounted(() => {
  void loadSnapshots();
});

function handleEscape(): boolean {
  if (busy.value) return false;
  if (renamingId.value) {
    renamingId.value = "";
    return true;
  }
  if (deletingId.value) {
    deletingId.value = "";
    return true;
  }
  return false;
}
defineExpose({ handleEscape });
</script>

<template>
  <div class="transfer-panel cookie-snapshots-panel">
    <div class="editor-body transfer-body">
      <p class="transfer-destination">
        <span>当前网站</span>
        <strong>{{ context?.hostname || "未打开网页" }}</strong>
      </p>
      <p class="editor-description">
        将当前登录态 Cookie（含 HttpOnly）存为快照，随时在管理员、普通测试号等身份间一键切换。
      </p>

      <form class="snapshot-create-form" @submit.prevent="saveNew">
        <div class="field">
          <label for="snapshot-name-input">
            保存当前 Cookie 为新快照
            <span class="optional">当前共 {{ cookieCount }} 条</span>
          </label>
          <div class="inline-input-action">
            <input
              id="snapshot-name-input"
              v-model="newName"
              maxlength="32"
              placeholder="如：管理员 / 测试账号 B"
              autocomplete="off"
              :disabled="busy || !cookieCount"
            />
            <button
              type="submit"
              class="primary-button compact snapshot-save-btn"
              :disabled="busy || !cookieCount || !newName.trim()"
            >
              <Camera :size="14" />保存快照
            </button>
          </div>
          <p v-if="!cookieCount" class="field-help">
            当前网站暂无 Cookie，无法保存空白快照。
          </p>
        </div>
      </form>

      <div class="snapshot-options">
        <label class="checkbox-label">
          <input v-model="clearOthers" type="checkbox" :disabled="busy" />
          切换前清空当前网站其他 Cookie
        </label>
        <label class="checkbox-label">
          <input v-model="autoReload" type="checkbox" :disabled="busy" />
          切换后自动刷新当前页面
        </label>
      </div>

      <div v-if="statusMessage && !error" class="inline-status snapshot-status" role="status">
        <Check :size="15" />
        <span>{{ statusMessage }}</span>
        <button
          v-if="needsManualReload"
          type="button"
          class="text-button snapshot-reload-btn"
          :disabled="busy"
          @click="reloadPage"
        >
          <RotateCcw :size="13" />刷新页面
        </button>
      </div>

      <p v-if="error" class="editor-error" role="alert">
        <Info :size="16" /><span>{{ error }}</span>
      </p>

      <div v-if="loading" class="field-help">正在读取快照列表…</div>
      <div v-else-if="!snapshots.length" class="snapshot-empty">
        暂无保存的账号快照，填写上方名称即可保存当前登录状态。
      </div>
      <div v-else class="snapshot-list" aria-label="Cookie 快照列表">
        <article
          v-for="snapshot in snapshots"
          :key="snapshot.id"
          class="snapshot-row"
        >
          <div class="snapshot-row-main">
            <div class="snapshot-info">
              <strong :title="snapshot.name">{{ snapshot.name }}</strong>
              <span
                >{{ snapshot.cookies.length }} 条 Cookie ·
                {{ formatTime(snapshot.updatedAt) }}</span
              >
            </div>
            <div class="snapshot-actions">
              <button
                type="button"
                class="secondary-button compact snapshot-apply-btn"
                :disabled="busy"
                @click="apply(snapshot)"
              >
                <RefreshCw
                  v-if="busy && applyingId === snapshot.id"
                  class="spinning"
                  :size="13"
                />切换
              </button>
              <button
                type="button"
                class="icon-button"
                :disabled="busy || !cookieCount"
                title="用当前 Cookie 更新此快照"
                :aria-label="`更新快照 ${snapshot.name}`"
                @click="overwriteSnapshot(snapshot)"
              >
                <Camera :size="15" />
              </button>
              <button
                type="button"
                class="icon-button"
                :disabled="busy"
                title="重命名"
                :aria-label="`重命名快照 ${snapshot.name}`"
                @click="startRename(snapshot)"
              >
                <Pencil :size="15" />
              </button>
              <button
                type="button"
                class="icon-button delete-icon"
                :disabled="busy"
                title="删除快照"
                :aria-label="`删除快照 ${snapshot.name}`"
                @click="requestDelete(snapshot)"
              >
                <Trash2 :size="15" />
              </button>
            </div>
          </div>

          <form
            v-if="renamingId === snapshot.id"
            class="environment-form environment-inline-form"
            @submit.prevent="commitRename(snapshot)"
          >
            <div class="inline-input-action">
              <input
                :ref="setRenameInput"
                v-model="renameText"
                maxlength="32"
                aria-label="新快照名称"
                :disabled="busy"
                required
              />
              <button
                type="button"
                class="secondary-button compact"
                :disabled="busy"
                @click="renamingId = ''"
              >
                取消
              </button>
              <button
                type="submit"
                class="primary-button compact"
                :disabled="busy"
              >
                保存
              </button>
            </div>
          </form>

          <div v-if="deletingId === snapshot.id" class="environment-delete">
            <p>删除账号快照「{{ snapshot.name }}」？（不会影响浏览器当前 Cookie）</p>
            <div>
              <button
                :ref="setDeleteCancel"
                type="button"
                class="secondary-button compact"
                :disabled="busy"
                @click="deletingId = ''"
              >
                取消
              </button>
              <button
                type="button"
                class="danger-button"
                :disabled="busy"
                @click="confirmRemove(snapshot)"
              >
                删除快照
              </button>
            </div>
          </div>
        </article>
      </div>
    </div>
  </div>
</template>
