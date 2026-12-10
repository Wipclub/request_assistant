import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const evidence = resolve(root, "evidence/v23");
await mkdir(evidence, { recursive: true });
const chromePath =
  process.env.CHROME_PATH ||
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const profile = await mkdtemp(resolve(tmpdir(), "request-helper-v23-"));

const server = createServer((req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (req.url.startsWith("/api/echo") || req.url.startsWith("/apiv2/echo") || req.url.startsWith("/other/echo")) {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(req.headers));
  } else {
    res.setHeader("Content-Type", "text/html");
    res.end(
      "<!doctype html><html><head><title>v2.3 fixture</title></head><body><h1>Fixture</h1></body></html>",
    );
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;
const altOrigin = `http://localhost:${port}`;

const child = spawn(
  chromePath,
  [
    "--headless=new",
    "--remote-debugging-pipe",
    "--enable-unsafe-extension-debugging",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${profile}`,
    "--window-size=480,600",
  ],
  { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
);

let id = 0;
let buffer = Buffer.alloc(0);
const pending = new Map();
child.stdio[4].on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  let zero;
  while ((zero = buffer.indexOf(0)) >= 0) {
    const text = buffer.subarray(0, zero).toString();
    buffer = buffer.subarray(zero + 1);
    if (!text) continue;
    const result = JSON.parse(text);
    const entry = pending.get(result.id);
    if (entry) {
      pending.delete(result.id);
      clearTimeout(entry.timer);
      result.error
        ? entry.reject(new Error(JSON.stringify(result.error)))
        : entry.resolve(result.result);
    }
  }
});

function cdp(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const number = ++id;
    const timer = setTimeout(() => {
      pending.delete(number);
      reject(new Error(`CDP timeout: ${method}`));
    }, 20000);
    pending.set(number, { resolve, reject, timer });
    child.stdio[3].write(
      JSON.stringify({
        id: number,
        method,
        params,
        ...(sessionId ? { sessionId } : {}),
      }) + "\0",
    );
  });
}

async function evaluate(session, expression) {
  const result = await cdp(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true },
    session,
  );
  if (result.exceptionDetails)
    throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}

async function until(fn, label) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out: ${label}`);
}

const checks = [];
function passed(label) {
  checks.push(label);
  console.log(`PASS ${label}`);
}

try {
  console.log("Browser", (await cdp("Browser.getVersion")).product);
  const { id: extensionId } = await cdp("Extensions.loadUnpacked", {
    path: resolve(root, ".output/chrome-mv3-dev"),
  });
  assert.ok(extensionId);

  const { targetId: fixtureId } = await cdp("Target.createTarget", {
    url: origin,
  });
  const { sessionId: fixture } = await cdp("Target.attachToTarget", {
    targetId: fixtureId,
    flatten: true,
  });
  await until(
    () =>
      evaluate(
        fixture,
        'location.hostname === "127.0.0.1" && document.readyState === "complete"',
      ),
    "fixture ready",
  );

  const { targetId: popupId } = await cdp("Target.createTarget", {
    url: "about:blank",
    background: true,
  });
  const { sessionId: popup } = await cdp("Target.attachToTarget", {
    targetId: popupId,
    flatten: true,
  });
  await cdp("Target.activateTarget", { targetId: fixtureId });
  await cdp(
    "Emulation.setDeviceMetricsOverride",
    { width: 480, height: 600, deviceScaleFactor: 1, mobile: false },
    popup,
  );
  await cdp("Emulation.setFocusEmulationEnabled", { enabled: true }, popup);
  await cdp(
    "Page.navigate",
    { url: `chrome-extension://${extensionId}/popup.html` },
    popup,
  );
  await until(
    () =>
      evaluate(
        popup,
        '!!document.querySelector(".add-button") && !document.querySelector(".add-button").disabled',
      ),
    "popup ready",
  );

  async function message(type, payload) {
    const result = await evaluate(
      popup,
      `chrome.runtime.sendMessage(${JSON.stringify({ type, payload })})`,
    );
    if (!result.ok) throw new Error(result.error);
    return result.data;
  }

  async function fetchEcho(path, headers = {}) {
    return evaluate(
      fixture,
      `fetch(${JSON.stringify(origin + path + "?t=")} + Date.now(), { cache: "no-store", headers: ${JSON.stringify(headers)} }).then(r => r.json())`,
    );
  }

  async function snapshot(name) {
    const { data } = await cdp(
      "Page.captureScreenshot",
      { format: "png", captureBeyondViewport: false },
      popup,
    );
    await writeFile(resolve(evidence, `${name}.png`), Buffer.from(data, "base64"));
  }

  // 1. Header remove, pathPrefix boundary, and resourceScope ('api')
  const state1 = await message("SAVE_RULE", {
    id: "",
    kind: "header",
    key: "X-Api-Token",
    value: "api-only-secret",
    enabled: true,
    scope: "domain",
    pattern: `127.0.0.1:${port}`,
    includeSubdomains: false,
    operation: "set",
    pathPrefix: "/api",
    resourceScope: "api",
  });
  await message("SAVE_RULE", {
    id: "",
    kind: "header",
    key: "X-Drop-Me",
    value: "",
    enabled: true,
    scope: "domain",
    pattern: `127.0.0.1:${port}`,
    includeSubdomains: false,
    operation: "remove",
    pathPrefix: "/api",
    resourceScope: "api",
  });
  await message("SAVE_RULE", {
    id: "",
    kind: "header",
    key: "X-Always",
    value: "on-root",
    enabled: true,
    scope: "domain",
    pattern: `127.0.0.1:${port}`,
    includeSubdomains: false,
    operation: "set",
  });

  await assert.rejects(
    message("SAVE_RULE", {
      id: "",
      kind: "header",
      key: "X-Custom",
      value: "nope",
      enabled: true,
      scope: "domain",
      pattern: `127.0.0.1:${port}`,
      includeSubdomains: false,
      operation: "append",
    }),
    /标准多值请求头/,
  );
  await message("SAVE_RULE", {
    id: "",
    kind: "header",
    key: "X-Forwarded-For",
    value: "10.0.0.2",
    enabled: true,
    scope: "domain",
    pattern: `127.0.0.1:${port}`,
    includeSubdomains: false,
    operation: "append",
    pathPrefix: "/api",
    resourceScope: "api",
  });

  const apiRes = await fetchEcho("/api/echo", {
    "X-Drop-Me": "should-remove",
    "X-Forwarded-For": "10.0.0.1",
  });
  assert.equal(apiRes["x-api-token"], "api-only-secret");
  assert.equal(apiRes["x-drop-me"], undefined);
  assert.equal(apiRes["x-always"], "on-root");
  assert.match(apiRes["x-forwarded-for"], /10\.0\.0\.1,\s*10\.0\.0\.2/);

  const apiV2Res = await fetchEcho("/apiv2/echo", { "X-Drop-Me": "keep-me" });
  assert.equal(apiV2Res["x-api-token"], undefined);
  assert.equal(apiV2Res["x-drop-me"], "keep-me");
  assert.equal(apiV2Res["x-always"], "on-root");
  passed("pathPrefix boundary, Header remove, allowlisted append and API resourceScope apply accurately");

  // 2. Session DNR map persistence + graceful MATCHED_RULES check
  const ctx = await message("CONTEXT");
  const apiRuleId = state1.config.rules.find((r) => r.key === "X-Api-Token").id;
  const sessionMap = await evaluate(
    popup,
    'chrome.storage.session.get("headerManagerDnrMap").then(d => d.headerManagerDnrMap)',
  );
  assert.equal(
    Object.values(sessionMap).includes(apiRuleId),
    true,
    "headerManagerDnrMap in chrome.storage.session must map X-Api-Token rule UUID",
  );
  const report = await message("MATCHED_RULES", { tabId: ctx.tabId });
  console.log("MATCHED_RULES report", JSON.stringify(report));
  if (report.supported) {
    assert.ok(report.hits[apiRuleId]?.count >= 1);
    passed("getMatchedRules reports real rule hit counts for current tab");
  } else {
    assert.match(report.reason || "", /activeTab|declarativeNetRequestFeedback/);
    assert.equal(await evaluate(popup, '!!document.querySelector(".error-banner")'), false);
    passed("session DNR map persisted and MATCHED_RULES degrades gracefully without activeTab gesture");
  }

  // Verify toolbar badge updates
  await until(
    async () =>
      (await evaluate(
        popup,
        `chrome.action.getBadgeText({ tabId: ${ctx.tabId} })`,
      )) === "1",
    "active tab badge text = 1",
  );
  await message("TOGGLE_ALL", false);
  await until(
    async () =>
      (await evaluate(
        popup,
        `chrome.action.getBadgeText({ tabId: ${ctx.tabId} })`,
      )) === "OFF",
    "paused tab badge text = OFF",
  );
  await message("TOGGLE_ALL", true);
  passed("toolbar action badge reflects matching count and OFF state");

  // Reload popup to verify UI hit labels, remove label, and Duplicate Rule action
  await cdp("Page.reload", {}, popup);
  await until(
    () => evaluate(popup, '[...document.querySelectorAll(".rule-name")].some(e => e.textContent.includes("X-Api-Token"))'),
    "reloaded popup with v2.3 rules",
  );
  assert.equal(
    await evaluate(
      popup,
      'document.querySelector(".rule-row .operation-label.is-remove")?.textContent?.trim()',
    ),
    "移除",
  );
  await snapshot("rules-refined");

  // Click duplicate rule button
  await evaluate(
    popup,
    `document.querySelector('[aria-label="复制规则 X-Api-Token"]').click()`,
  );
  await until(
    () =>
      evaluate(
        popup,
        'document.querySelector("#editor-title")?.textContent?.includes("复制") && !!document.querySelector(".editor-conflict-note") && document.querySelector(".save-button").disabled === true',
      ),
    "duplicate rule editor shows conflict note and disables save",
  );
  await snapshot("duplicate-conflict");
  await evaluate(
    popup,
    `(() => {
      const k = document.querySelector("#rule-key");
      k.value = "X-Api-Copy";
      k.dispatchEvent(new Event("input", { bubbles: true }));
    })()`,
  );
  await until(
    () =>
      evaluate(
        popup,
        '!document.querySelector(".editor-conflict-note") && document.querySelector(".save-button").disabled === false',
      ),
    "save button enables once key changes",
  );
  await evaluate(popup, 'document.querySelector(".save-button").click()');
  await until(
    () =>
      evaluate(
        popup,
        '!document.querySelector(".editor") && [...document.querySelectorAll(".rule-name")].some(e => e.textContent.includes("X-Api-Copy"))',
      ),
    "duplicated rule saved",
  );
  passed("duplicate rule button clones settings and saves new rule");

  // 3. Cross-site Cookie copy (localhost -> 127.0.0.1) + Multi-account snapshots
  // First seed a real HttpOnly cookie on localhost via chrome.cookies.set
  await evaluate(
    popup,
    `chrome.cookies.set({ url: ${JSON.stringify(altOrigin + "/")}, name: "cross_sso", value: "token-alpha", httpOnly: true, secure: false, sameSite: "lax", path: "/" })`,
  );
  await evaluate(popup, 'document.querySelector("#tab-site").click()');
  await until(
    () => evaluate(popup, '!!document.querySelector(".open-cookie-copy")'),
    "site tools bar ready",
  );
  await evaluate(popup, 'document.querySelector(".open-cookie-copy").click()');
  await until(
    () =>
      evaluate(
        popup,
        '[...document.querySelectorAll(".domain-chip")].some(el => el.textContent.includes("localhost"))',
      ),
    "localhost domain chip listed",
  );
  await evaluate(
    popup,
    '[...document.querySelectorAll(".domain-chip")].find(el => el.textContent.includes("localhost")).click()',
  );
  await until(
    () =>
      evaluate(
        popup,
        '[...document.querySelectorAll(".copy-cookie-name")].some(el => el.textContent.includes("cross_sso"))',
      ),
    "cross-site preview populated",
  );
  await snapshot("cookie-copy");
  await evaluate(popup, 'document.querySelector(".copy-submit").click()');
  await until(
    () =>
      evaluate(
        popup,
        '!document.querySelector(".editor") && [...document.querySelectorAll(".cookie-name")].some(el => el.textContent.includes("cross_sso"))',
      ),
    "cross_sso copied into 127.0.0.1",
  );
  const copiedCookies = await message("COOKIES", { url: ctx.url });
  assert.equal(copiedCookies.find((c) => c.name === "cross_sso").httpOnly, true);
  assert.equal(copiedCookies.find((c) => c.name === "cross_sso").value, "token-alpha");
  passed("cross-site Cookie copy transfers HttpOnly login cookie across domains");

  // Save snapshot "账号 A", change cookie to "账号 B", switch back to "账号 A"
  await evaluate(popup, 'document.querySelector(".open-cookie-snapshots").click()');
  await until(
    () => evaluate(popup, '!!document.querySelector("#snapshot-name-input")'),
    "snapshot panel ready",
  );
  await evaluate(
    popup,
    `(() => {
      const i = document.querySelector("#snapshot-name-input");
      i.value = "账号 A";
      i.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector(".snapshot-create-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    })()`,
  );
  await until(
    () =>
      evaluate(
        popup,
        '[...document.querySelectorAll(".snapshot-info strong")].some(e => e.textContent === "账号 A")',
      ),
    "snapshot A saved",
  );
  await snapshot("cookie-snapshots");
  // Mutate site cookie jar underneath
  await message("WRITE_COOKIE", {
    url: ctx.url,
    input: {
      name: "role",
      value: "guest-b",
      domain: "127.0.0.1",
      path: "/",
      hostOnly: true,
      secure: false,
      httpOnly: false,
      sameSite: "lax",
    },
  });
  await message("DELETE_COOKIE", {
    url: ctx.url,
    cookie: copiedCookies.find((c) => c.name === "cross_sso"),
  });
  assert.equal((await message("COOKIES", { url: ctx.url })).some((c) => c.name === "cross_sso"), false);

  await evaluate(popup, 'document.querySelector(".snapshot-apply-btn").click()');
  await until(
    () =>
      evaluate(
        popup,
        'document.querySelector(".snapshot-status")?.textContent?.includes("已切换到「账号 A」")',
      ),
    "snapshot A applied",
  );
  const restoredCookies = await message("COOKIES", { url: ctx.url });
  assert.equal(restoredCookies.find((c) => c.name === "cross_sso").value, "token-alpha");
  assert.equal(restoredCookies.some((c) => c.name === "role"), false);
  passed("multi-account cookie snapshot clears temp cookies and restores HttpOnly account");

  await evaluate(popup, 'document.querySelector("[aria-label=返回列表]").click()');
  await until(() => evaluate(popup, '!document.querySelector(".editor")'), "close snapshot drawer");

  // 4. cURL paste import
  await evaluate(popup, 'document.querySelector("#tab-header").click()');
  await until(() => evaluate(popup, '!!document.querySelector(".action-menu-trigger")'), "header tab ready");
  await evaluate(popup, 'document.querySelector(".action-menu-trigger").click()');
  await until(() => evaluate(popup, '!!document.querySelector(".import-button")'), "action menu ready");
  await evaluate(popup, 'document.querySelector(".import-button").click()');
  await until(() => evaluate(popup, '!!document.querySelector("#import-text")'), "import drawer ready");
  const curlSample = `curl 'https://api.curl-demo.test/v1/users' \\\n  -H 'x-curl-header: from-devtools' \\\n  -H 'sec-fetch-mode: cors'`;
  await evaluate(
    popup,
    `(() => {
      const t = document.querySelector("#import-text");
      t.value = ${JSON.stringify(curlSample)};
      t.dispatchEvent(new Event("input", { bubbles: true }));
    })()`,
  );
  await until(
    () => evaluate(popup, '!!document.querySelector(".curl-detected")'),
    "curl detected banner",
  );
  await snapshot("curl-import");
  await evaluate(popup, 'document.querySelector(".import-submit").click()');
  await until(
    () => evaluate(popup, '!!document.querySelector(".import-preview")'),
    "curl import preview",
  );
  await evaluate(popup, 'document.querySelector(".import-submit").click()');
  await until(
    () =>
      evaluate(
        popup,
        '!document.querySelector(".editor") && [...document.querySelectorAll(".rule-name")].some(e => e.textContent.includes("x-curl-header"))',
      ),
    "curl rule imported",
  );
  passed("DevTools cURL command pastes, previews, filters built-in headers and imports rule");

  // 5. Environment bundle import inside EnvironmentManager (must preserve no-.toast invariant)
  await evaluate(popup, 'document.querySelector(".environment-picker .select-trigger").click()');
  await until(() => evaluate(popup, '!!document.querySelector(".manage-environments")'), "env menu ready");
  await evaluate(popup, 'document.querySelector(".manage-environments").click()');
  await until(() => evaluate(popup, '!!document.querySelector(".import-bundle-open")'), "env manager ready");
  await evaluate(popup, 'document.querySelector(".import-bundle-open").click()');
  await until(() => evaluate(popup, '!!document.querySelector("#bundle-import-text")'), "bundle import form ready");
  const bundlePayload = JSON.stringify({
    format: "request-helper.bundle",
    version: 1,
    scope: "environment",
    redacted: true,
    exportedAt: new Date().toISOString(),
    environments: [
      {
        name: "导入验证环境",
        rules: [
          {
            kind: "header",
            key: "Authorization",
            value: "<REDACTED>",
            enabled: true,
            scope: "global",
            pattern: "",
            includeSubdomains: true,
            operation: "set",
          },
        ],
      },
    ],
  });
  await evaluate(
    popup,
    `(() => {
      const t = document.querySelector("#bundle-import-text");
      t.value = ${JSON.stringify(bundlePayload)};
      t.dispatchEvent(new Event("input", { bubbles: true }));
    })()`,
  );
  await until(
    () => evaluate(popup, '!!document.querySelector(".bundle-plan-row")'),
    "bundle plan rendered",
  );
  await evaluate(popup, 'document.querySelector(".bundle-import-submit").click()');
  await until(
    () =>
      evaluate(
        popup,
        'document.querySelector(".inline-status")?.textContent?.includes("已导入 1 个环境") && [...document.querySelectorAll(".environment-details strong")].some(e => e.textContent === "导入验证环境")',
      ),
    "bundle environment imported",
  );
  await until(
    () => evaluate(popup, '!document.querySelector(".toast")'),
    "no toast overlay in environment manager",
  );
  await snapshot("bundle-imported");
  passed("environment bundle imports inside EnvironmentManager with inline status and zero toast overlap");

  // 6. Standalone import window auto-opens bundle import and site import preserves sourceTabId
  const standaloneBundleFile = resolve(profile, "standalone-bundle.json");
  await writeFile(
    standaloneBundleFile,
    JSON.stringify({
      format: "request-helper.bundle",
      version: 1,
      scope: "environment",
      redacted: false,
      exportedAt: new Date().toISOString(),
      environments: [
        {
          name: "独立窗口导入",
          rules: [
            {
              kind: "header",
              key: "X-Standalone",
              value: "ok",
              enabled: true,
              scope: "global",
              pattern: "",
              includeSubdomains: true,
              operation: "set",
            },
          ],
        },
      ],
    }),
  );
  const { targetId: standaloneBundleId } = await cdp("Target.createTarget", {
    url: `chrome-extension://${extensionId}/popup.html?standalone=1&view=bundle-import`,
  });
  const { sessionId: standaloneBundle } = await cdp("Target.attachToTarget", {
    targetId: standaloneBundleId,
    flatten: true,
  });
  await until(
    () =>
      evaluate(
        standaloneBundle,
        'document.documentElement.dataset.surface === "standalone" && !!document.querySelector(".bundle-import-panel input[type=file]")',
      ),
    "standalone bundle import view",
  );
  const { root: bundleDom } = await cdp("DOM.getDocument", {}, standaloneBundle);
  const { nodeId: bundleFileNode } = await cdp(
    "DOM.querySelector",
    { nodeId: bundleDom.nodeId, selector: '.bundle-import-panel input[type="file"]' },
    standaloneBundle,
  );
  await cdp(
    "DOM.setFileInputFiles",
    { nodeId: bundleFileNode, files: [standaloneBundleFile] },
    standaloneBundle,
  );
  await until(
    () =>
      evaluate(
        standaloneBundle,
        '!!document.querySelector(".bundle-plan-row") && document.querySelector(".bundle-plan-row").textContent.includes("独立窗口导入")',
      ),
    "standalone bundle plan rendered",
  );
  await evaluate(standaloneBundle, 'document.querySelector(".bundle-import-submit").click()');
  await until(
    () =>
      evaluate(
        standaloneBundle,
        'document.querySelector(".inline-status")?.textContent?.includes("已导入 1 个环境")',
      ),
    "standalone bundle imported",
  );
  await cdp("Target.closeTarget", { targetId: standaloneBundleId });

  const { targetId: standaloneSiteId } = await cdp("Target.createTarget", {
    url: `chrome-extension://${extensionId}/popup.html?standalone=1&view=transfer-import&target=site&sourceTabId=${ctx.tabId}`,
  });
  const { sessionId: standaloneSite } = await cdp("Target.attachToTarget", {
    targetId: standaloneSiteId,
    flatten: true,
  });
  await until(
    () =>
      evaluate(
        standaloneSite,
        `!!document.querySelector(".transfer-panel") && document.querySelector(".transfer-destination strong")?.textContent === ${JSON.stringify(`127.0.0.1:${port}`)}`,
      ),
    "standalone site transfer preserves sourceTabId context",
  );
  await cdp("Target.closeTarget", { targetId: standaloneSiteId });
  passed("standalone import window handles file selection and sourceTabId site context cleanly");

  await writeFile(
    resolve(evidence, "report.json"),
    JSON.stringify({ checks, result: "passed" }, null, 2),
  );
  console.log(`${checks.length} v2.3 browser checks passed`);
} finally {
  for (const entry of pending.values()) clearTimeout(entry.timer);
  try {
    await cdp("Browser.close");
  } catch {}
  child.kill();
  server.close();
}
