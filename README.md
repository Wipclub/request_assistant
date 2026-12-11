# 请求助手

[![手动打包 ZIP](https://github.com/ZhaoJiSen/request_assistant/actions/workflows/package.yml/badge.svg)](https://github.com/ZhaoJiSen/request_assistant/actions/workflows/package.yml)

一个中文 Chrome 插件，集中管理请求 Header、请求 Cookie 和浏览器中保存的网站 Cookie。

## 直接安装

无需安装 Node.js，也不需要运行开发命令。Chrome 版本需为 **132 或更新版本**。

1. 打开仓库的 [Actions → 手动打包 ZIP](https://github.com/Wipclub/request_assistant/actions/workflows/package.yml)，点击 **Run workflow**。
2. 选择代码分支，输入版本号（如 `2.3.2`），再次点击 **Run workflow**。
3. 等待运行成功，在仓库的 [Releases](https://github.com/Wipclub/request_assistant/releases) 找到对应版本，下载附件 `request-helper-2.3.2-chrome.zip`，解压到准备长期保留的目录。
4. 打开 `chrome://extensions/`，开启右上角「开发者模式」；点击「加载已解压的扩展程序」，选择包含 **`manifest.json`** 的解压目录。
5. 在工具栏固定「请求助手」，打开需要调试的网站后点击插件图标。首次替换其他旧版插件时先停用旧版，避免重复修改请求。

升级现有插件时，将新 ZIP 的内容覆盖到原安装目录，再点击该插件的「重新加载」；保留目录和扩展 ID 才能继续读取原配置。

### 云端打包说明

- 版本号使用 `X.Y.Z`，每段为 0–65535，不能全部为 0；不带 `v` 或 `-beta` 等后缀。
- 云端使用 Node.js 24、`npm ci`、类型检查、逻辑测试，再生成正式 Chrome Manifest V3 ZIP；产物版本会与输入再次核对。
- 版本写入本次运行的 package.json / lockfile 和插件 manifest，不自动提交版本修改。验证通过后自动创建 `v<版本号>` 标签和正式 Release，标签指向本次运行的代码提交，并附加 ZIP 与自动生成的发布说明。
- 已存在的版本标签会使流程提前失败，不覆盖已有发布包；发布新包时请递增版本号。同版本的工作流串行执行。
- Release 附件作为长期下载入口，不额外嵌套一层 ZIP；Actions 中也保留单文件备份附件 **30 天**，该备份下载需要登录 GitHub。
- 手动工作流只在点击 Run workflow 时打包；也可按需运行 `npm run build` 在本地生成同样的 Chrome ZIP，不再自动复制安装目录。首次配置需将工作流推送到默认分支 `master`，Actions 页面才显示手动入口。

## 三种能力

| 页签        | 行为                                                                            | 持续时间                                               |
| ----------- | ------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Header      | 按全局或域名+路径前缀/请求类型设置、追加或删除请求头；同名精确规则优先          | 规则保存到本机，浏览器重启后仍保留                     |
| 请求 Cookie | 替换整段 Cookie 头、追加 Cookie 内容或移除 Cookie 请求头                        | 仅影响后续匹配请求，不修改浏览器保存的 Cookie          |
| 网站 Cookie | 查看当前网站及父域 Cookie，写入/编辑/删除、跨站复制登录态与多账号快照一键切换   | 实际修改浏览器 Cookie；会话/到期时间由 Cookie 属性决定 |

点击条目编辑，悬停或聚焦右侧操作区提供快捷编辑、复制规则与删除（删除前二次确认）；眼睛按钮显示/隐藏敏感值；Header 值允许为空。

### 规则作用域、命中反馈与工具栏徽章

- **操作类型**：Header 支持「设置 / 覆盖」「追加（限标准多值请求头）」和「移除请求头」；请求 Cookie 支持「替换整段」「追加」和「移除」。
- **精细范围**：支持配置路径前缀（如 `/api`）与请求类型范围（全部请求 / 仅 API `XHR/Fetch/WebSocket` / 仅页面文档），并严格按目录边界匹配。
- **工具栏徽章与命中次数**：扩展图标自动显示当前网页匹配到的启用规则数（暂停显示 `OFF`，同步异常显示 `!`）；点击工具栏图标打开弹窗后可读取 Chrome `declarativeNetRequest.getMatchedRules` 展示规则实时命中次数。

### 跨站复制登录态与账号快照

- **跨站复制登录态**：在网站 Cookie 页一键打开，从任意已登录站点选取 Cookie（支持 `HttpOnly`）复制到当前调试站点；复制前自动预览「新增 / 覆盖 / 跳过 / HTTP 属性适配（自动去 `Secure` / 调整 `SameSite=Lax` / 拦截 `__Secure-`/`__Host-` 前缀）」。
- **多账号 Cookie 快照**：按站点保存最多 20 组账号登录态（单次开关支持「切换前清空现有 Cookie」与「自动刷新当前页」），可在管理员、测试号等身份间一键切换。

顶部总开关只暂停 **Header 与请求 Cookie 注入**，不会撤销已写入的网站 Cookie。停用单条规则只改变其后续注入行为。

### 域名匹配

- 匹配的是**请求 URL**，例如页面位于 `localhost:5173`，API 位于 `api.company.test`，应将 API 域名填为规则目标。
- 新增规则默认填入当前页面主机，可手动改成实际 API 主机。
- 输入普通域名或网址即可；粘贴网址时只取主机，忽略路径和查询参数。
- 可选择包含子域名；填写端口时只匹配该端口，不填写时匹配任意端口。
- 同名 `set` 规则按具体程度处理：全局 < 旧版域名正则 < 指定网站；更具体的域名优先；相同主机的精确匹配优先于包含子域名。
- 「N 条匹配」由当前页面 URL 推算，是匹配配置数量，**不是请求命中次数**。跨域 API 是否匹配应以该 API 的 URL 和 DevTools Network 中的请求头为准。
- 修改规则只影响后续请求。已经发出的请求不会改变，页面或 Service Worker 缓存中的响应也不会因此重新请求。

### Cookie 细节

- 请求 Cookie 的「替换整段」会覆盖原 Cookie 头；「追加」保留原内容并追加，**不会按 Cookie 名称去重**。同名覆盖需求使用「替换整段」或编辑网站 Cookie。
- 网站 Cookie 包含 Domain、Path、Secure、HttpOnly、SameSite 和到期时间。到期时间留空为会话 Cookie。
- 编辑时锁定名称、Domain 和 Path，避免误生成第二条 Cookie。需要更改这些字段时新建一条，再删除原条目。
- 读取当前标签所在 Cookie store；可查看和编辑该网站分区中的已有 Cookie，保留其 partitionKey。新建的是普通非分区 Cookie。
- 浏览器会继续执行 Cookie 前缀、Secure、SameSite、公共后缀和第三方 Cookie 策略等约束；界面写入失败时保留输入并显示原因。
- 网站自身可能再次覆盖 Cookie；插件在 Cookie 变化时重新读取列表。
- 若同名、不同 Domain 的 Cookie 无法通过 Chrome 删除 API 唯一定位，插件会拒绝删除，防止误删其他项。
- 不支持在 `chrome://`、扩展管理页等非 HTTP/HTTPS 页面操作网站 Cookie。

## 本地开发

技术栈：Vue 3、TypeScript、WXT / Vite、Lucide 图标。控件是项目内样式，没有引入整套后台组件库。

需要 **Node.js 22.12+**（推荐 Node.js 24 LTS）。系统默认 Node 若低于该版本，请先切换版本。

```sh
npm install
npm run dev
```

常用命令：

```sh
npm run typecheck       # TypeScript / Vue 类型检查
npm run build           # 构建并在项目根目录生成 request-helper-<版本>-chrome.zip
npm test               # 规则、事务回滚、并发、Cookie 测试
npm run test:popup      # 从真实工具栏入口验证弹窗自动尺寸
npm run test:browser    # 隔离 Chrome + 本机测试网站，验证真实请求
npm run preview        # 仅开发用 UI 预览，使用独立的虚构配置
```

本地通过 `npm run dev` 调试，输出在 `.output/chrome-mv3-dev/`；如需浏览器回归，先让开发模式生成该目录。安装 ZIP 可从 GitHub Releases 获取，也可用 `npm run build` 生成，版本取自 package.json。

`test:browser` 默认使用 macOS 的 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`；其他平台通过 `CHROME_PATH` 指定可执行文件。测试创建临时 profile，不使用个人浏览器数据。

预览中的虚构配置不会进入正式插件。正式插件首次安装为空，使用真实 Chrome API；开发预览可通过 `?state=request`、`?state=cookies`、`?state=empty` 查看状态，通过 `?fail=1` 检查失败后输入保留。

## 目录

```text
entrypoints/background.ts   消息路由和后台生命周期
entrypoints/popup/          Vue 弹窗和统一样式
lib/rules.ts                规则验证、域名匹配和 DNR 编译
lib/controller.ts           串行修改、保存失败回滚、启动恢复
lib/cookies.ts              真实 Cookie 查询、写入、删除
lib/client.ts               类型化 UI 通信和独立开发预览
tests/                      逻辑测试和隔离 Chrome 端到端测试
.github/workflows/         GitHub 手动打包工作流
scripts/                    CI 版本设置与 ZIP 验证
.output/chrome-mv3-dev/     npm run dev 的本地调试输出
docs/                       设计、评审和验证记录
evidence/                   页面截图、录像、浏览器验证报告
```

## 数据与升级

配置仅存于 `chrome.storage.local`，不上传到服务器。插件需要所有 HTTP/HTTPS 网站访问权限，以支持用户显式配置的全局注入；`cookies` 权限用于真实网站 Cookie 读写，`activeTab` 用于当前网站上下文。

后台串行处理配置修改；Chrome 的 DNR 更新是原子操作，但 DNR 与 storage 不是同一个事务。插件使用 pending 标记和失败回滚，并在后台启动时以已提交配置恢复规则；恢复失败会显示「规则应用异常」，可打开「添加规则」右侧箭头菜单，选择「重新应用规则」重试。导入、导出也在此菜单中；网站 Cookie 页提供「重新读取 Cookie」。

只有在**相同扩展 ID** 下升级时才能读取旧版的 `headers` 数据；迁移保留原数据和备份，并保留旧版正则语义。新文件夹通常具有新的扩展 ID，因此本次独立安装不会自动读取另一个插件的数据，需要重新配置。原项目文件和旧插件数据均未修改。

独立设计评审及实测结果见 `docs/VERIFICATION.md`。


## 环境配置组

顶部下拉切换当前环境，下拉底部的「管理环境」可新建、复制、重命名与删除环境。新建从空白开始，复制得到独立规则，创建后立即切换。Header 和请求 Cookie 随组切换，网站 Cookie 不随组改动。总开关暂停后，切换环境也保持暂停。

更新后原有规则会自动归入“默认环境”，保留原 ID、启用状态和内容。迁移前配置备份在本机扩展存储中。至少保留一个环境；最多 30 个环境，全部环境共 500 条规则。

专项验证：现代 Node 下运行 `node --import tsx --test tests/environments.test.ts`、`node tests/environment-browser.mjs`；原有浏览器回归与原生弹窗检查继续适用。所有选择菜单均在扩展内渲染，不依赖系统原生 select。


### 批量导入、cURL 粘贴与脱敏配置备份

三个标签页右上角均提供“导入 / 导出”。导入全部留在原弹窗内完成，支持直接粘贴、一键「从剪贴板粘贴」以及 DevTools「Copy as cURL」（Bash 或 Windows CMD），先解析、检查新增/覆盖/跳过，再确认写入。

- **Header**：每行 `X-Environment: staging`；支持 `{ "X-Environment": "staging" }`、导出的规则 JSON，以及直接粘贴 cURL（自动识别 `-H` 请求头、过滤浏览器传输头并回填目标域名）。
- **请求 Cookie**：粘贴 `tenant=shanghai; debug=1`、`Cookie: ...`、cURL 中的 Cookie，或导出的规则 JSON。它只修改请求头。
- **网站 Cookie**：粘贴 Cookie 字符串、cURL Cookie，或 Chrome Cookie 数组 / 插件导出的 Cookie JSON。JSON 会保留 Cookie 属性；字符串覆盖同一项时保留已有属性，新建项使用当前主机与 `/`。
- **脱敏配置备份包**：在「管理环境」底部支持复制当前环境或全部环境为 `request-helper.bundle` JSON（默认对敏感 Token / Cookie / Authorization 脱敏，也支持下载文件留存），导入时点击「从剪贴板粘贴」或直接粘贴即可整包预览并写入。
- 默认跳过已有项，选“覆盖”才修改现有值。规则重复判断包含生效范围；网站 Cookie 包含名称、Domain、Path 与分区。一次最多 500 条，单次粘贴内容最大 1 MB。
- 规则只操作当前环境；网站 Cookie 与环境无关。导出当前标签的全部内容，不受搜索筛选影响，规则包括已停用项。
- 导出支持复制或下载 JSON，可再次导入。包含明文 Cookie / Token，请妥善保管。
- 网站 Cookie 由浏览器逐条写入，部分拒绝时会显示具体结果并保留失败项，修改后可再次预览重试。

本轮验证详见 [导入导出验证](evidence/import-export/VERIFICATION.md)。


### Header 多候选值

在添加或编辑 Header 时点击「添加候选值」，可为同一条规则保存最多 30 个值，并选定当前使用的值。保存后，规则列表里的下拉框可直接切换，切换成功后立即应用于后续匹配请求；再次打开插件仍保留选择。

单个值也显示下拉入口，点击底部「添加值」会在菜单内展开新值和可选别名输入，不跳转编辑页。点「添加并使用」会保存并选中新值，菜单保持打开；取消或 Esc 保留原选择，保存失败保留输入。候选值允许空字符串，不允许重复、换行或空字符；每个值最多 16,000 字符。删除当前候选值时会选中剩余首项，保存前可重新选择。暂停注入或停用规则时切换只保存选择，不自动开启规则。敏感 Header 的候选值沿用隐藏/显示机制。

每个值可填写环境别名（选填，最多 48 字符），列表同时显示别名与实际值；下拉顶部可搜索别名或可见值，搜索无结果时仍可添加。别名仅用于区分，不参与请求注入。

下拉中值和别名默认以文字显示，点击对应铅笔图标可原位修改，Enter 或右侧勾号保存，Esc 或叉号取消，不必进入完整编辑页。保存失败会保留输入；成功后菜单继续打开。修改当前值会应用于后续匹配请求，修改其他候选或别名不会切换当前选择。右侧“使用”按钮负责切换值；敏感值须先显示才能行内编辑。未保存的草稿在关闭菜单或开始编辑其他单元格时取消。

下拉选项行在悬停或键盘聚焦时显示删除按钮，确认后原位删除。删除当前值时改用首个剩余值；删除其他候选不切换选择，别名一并移除。至少保留一个候选值，删除失败保留原状态。

候选值与别名随规则、环境复制及 JSON 导入导出保留。旧规则自动保持原有单值，无需重新配置。此能力用于 Header；请求 Cookie 与网站 Cookie 的编辑方式保持不变。
