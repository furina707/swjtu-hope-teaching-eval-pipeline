# 西南交通大学希望学院教务网教学评估流水线

教务网（URP，`119.6.110.75:9007`）教学评估的自动化 UserScript。

进入评教页面后，自动为每道题勾选 A、填入评语、等页面倒计时结束自动提交，
然后回到列表页进入下一位教师，直到所有教师评完为止。

- 原版：[ScriptCat · 4956](https://scriptcat.org/zh-CN/script-show-page/4956)（v1.1，93 次安装）
- 本仓库：v1.3.0，修复了 v1.1 会导致「提交成功但答案为空」的若干缺陷，
  并按真实教务网结构校正了选项判据、补齐了会话过期处理

## 版本要点

| 版本 | 内容 |
| --- | --- |
| v1.2.0 | 重写核心：正确派发事件、按题分组选 A、逐位教师推进 |
| v1.2.1 | 按真实页面校正：value 是「题号_权重」、`_1` 才是满分档、排除 `zcms` 干扰、确认框按钮是「是」 |
| v1.3.0 | 会话过期检测（`errorCode=invalidSession`）、运行期保活、掉线保留进度 |


## 相对 v1.1 的改动

v1.1 的原始代码保留在 [reference/v1.1.user.js](reference/v1.1.user.js) 备查。

| 问题 | v1.1 | v1.2 |
| --- | --- | --- |
| 选项勾选 | `radio.checked = true` 直接赋值，**不派发任何事件** | 走 `label` 点击 + `checked` + 派发 `click`/`change`/`input`；URP 前端用 jQuery 绑定，不派发事件后端就收不到答案 |
| 选 A 的判据 | 无差别把所有 `value` 以 `_1` 结尾的勾上，跨题混选 | 按 `name` 分组、每题只选一项 |
| 没有 `_1` 选项的题 | 整题空白，提交被校验拦截 | 回退到同组数值最小的可用项 |
| 禁用选项 | 会去勾 disabled 的 radio | 跳过 |
| 评语 | 直接改 `.value`，不触发事件 | 原生 setter + 派发 `input`/`change`/`blur` |
| 列表页推进 | 永远只点第一个「评估」，无法完成所有教师 | 记录已评教师，逐个推进，全部完成自动收工 |
| 按钮识别 | 只处理 `<button>` | 同时处理 `<button>` 与 `<a>`，并跳过「查看/已评/编辑」和禁用项 |
| `localStorage` 开关 | 置真后永不清除，之后每次进页面都自动跑 | 作为流水线内的接力标记，结束/停止/关闭页面即清除 |
| 失败处理 | 静默卡住 | 提交失败如实报错并停止；面板里有实时日志 |
| 手动入口 | 固定按钮，无停止 | 可拖动面板：开始/停止/清空进度、可改评语、显示倒计时与日志 |

## 结构

```
src/meta.txt        UserScript 元数据（构建时注入版本号）
src/core.js         纯逻辑：页面判别、选 A、评语、倒计时、列表推进、提交
src/userscript.js   外壳：面板 UI、状态机、轮询调度
scripts/build.js    拼装 + 语法校验 -> dist/
tests/              22 个单元测试，自带最小 DOM 桩件（无需 jsdom）
reference/          原 v1.1 源码存档
```

`core.js` 采用 UMD 写法，浏览器里挂 `window.AutoEvalCore`，node 里 `require` 即为测试所用。

## 开发

```bash
npm test        # 23 个单元测试（自带最小 DOM 桩件，无需 jsdom）
npm run build   # 产出 dist/*.user.js
npm run e2e     # 真实 Chrome 端到端测试（无头）
npm run e2e:watch   # 同上，但显示浏览器窗口，便于肉眼观察
npm run check   # 单测 + 构建 + 端到端
```

无第三方依赖，只需要 Node.js（端到端测试另需本机装有 Chrome 或 Edge）。

### 端到端测试怎么跑的

`tests/fixtures/` 里是仿真教务网页面：

- `index.html` —— 列表页，三位教师，点击「评估」跳转
- `evaluationPage.html` —— 详情页，4 道题、倒计时、`toEvaluation()` 提交

关键在于仿真页**复刻了真实页面的严格校验**：页面用 `addEventListener` 绑定
`change`/`input`，只有事件真的派发了，内部 `state` 才会更新；提交时若
`state.answers` 为空或没选 A，会被直接拒绝并给出原因。

`tests/e2e/cdp.js` 用 Node 内置 WebSocket 直连 Chrome DevTools 协议，
不需要 puppeteer，并通过请求拦截把假域名 `119.6.110.75:9007` 映射到本地
fixture 文件、顺带注入脚本。

同一套仿真页会分别跑 v1.1 和 v1.2 做对照：v1.1 预期被拒绝
（「有 4 题未作答 / 评语为空」），v1.2 预期全部通过。

## 安装

**直接安装**（需已装 Tampermonkey / ScriptCat）：

```
https://raw.githubusercontent.com/furina707/swjtu-hope-teaching-eval-pipeline/main/dist/swjtu-hope-eval-pipeline.user.js
```

打开上面的地址，脚本管理器会接管安装。也可以把
[dist/swjtu-hope-eval-pipeline.user.js](dist/swjtu-hope-eval-pipeline.user.js)
的内容新建脚本贴入。

### ScriptCat 源代码同步

ScriptCat 的「脚本管理 → 源代码同步」可以直接读这个 raw 地址：

| 字段 | 值 |
| --- | --- |
| 同步地址 | `https://raw.githubusercontent.com/furina707/swjtu-hope-teaching-eval-pipeline/main/dist/swjtu-hope-eval-pipeline.user.js` |
| 同步方式 | 自动同步 或 手动同步 均可 |
| 脚本说明同步地址 | `https://raw.githubusercontent.com/furina707/swjtu-hope-teaching-eval-pipeline/main/README.md` |

仓库里的 `dist/` 是入库的构建产物，所以这会直接拿到最新版本。

## 使用

1. 打开教务网教学评估列表页
2. 右上角面板点「开始」
3. 脚本会逐位进入、勾选、等倒计时、提交、再进入下一位

面板上的「清空进度」用于重新从第一位开始评。评语框留空则使用默认评语。

## 已知限制

- 只适配 `119.6.110.75:9007` 上的 URP 评教页；学校若更换域名需同步改 `@match` 与 URL 判据
- 未在真实教务系统上端到端验证，选择器按 URP 常见结构编写，若你的页面结构不同请先看面板日志再用
- 倒计时元素（`#RemainM` / `#RemainS`）不存在时，会在 5 秒后直接提交

## 许可

MIT。自动化操作账号存在被教务系统判定为异常的风险，使用前请自行评估，后果自负。
