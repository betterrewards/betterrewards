# Better Rewards 体验改进计划 v2（2026-12-09）

> **历史文档。** 记录当时的计划和结论，和现在的实现不一定一致。现状见 [Architecture](../ARCHITECTURE.md)
> 和 [Glossary](glossary.md)。

- **来源**：[双角色浏览器走查报告](ux-walkthrough-2026-12-09.md)（证据截图 `ux-walkthrough-shots/`），并于同日经源码与截图逐条核验修订。
- **前提**：当前分支工作区已有约 58 个未提交改动（含 `0028_user_locale_partner_proof.sql` 等）；建议先整理并提交现有改动，再按本计划分批落地。
- **核心原则**：先把“零风险、高体感”的信任与认知断层修掉；涉及财务账本与上线门禁的改动，坚持**不污染 append-only 生产账本、不阻塞“先招人后接账”的真实团队节奏**。

---

## v1 → v2 核验校准（避免重复造轮子）

逐条对照源码与截图后，原 v1 计划中有以下误报或方案偏差，已在 v2 中剔除、降级或重设计：

| 原 v1 编号 | 原描述 | 源码 / 截图核实结果 | v2 处理 |
|---|---|---|---|
| v1 P0-2 | Mark paid 无 reference 输入框 | 误报。`PromptButton` 渲染的是 `<Textarea>`，截图 `169` 正中央已有输入框，提交与发信均已接通（脚本只扫了 `<input>`） | 降级为 P2-5（改为单行 `<Input>` 更利落） |
| v1 P1-7 | Payout day 自动备批 + 发信 | 已实现。`runPayoutScheduleJob` 默认每日 UTC 06:00 运行，自动建批并发送 `payout_batch_ready` | 剔除主项，仅在 P2-5 补邮件总额 |
| v1 P1-8 | Partner 端缺到账中间态 | `/portal/payouts` 已实现 `In payout` 卡与 pending/submitted 列表行；但查出首页 `/portal` 漏算了 `submitted` | 收敛为 P0-2 一行修 bug |
| v1 P1-6 | 砍 18 格选择器 + 粘贴识别 + Audience optional | 误报。截图 `137` 是单行 `<select>` 而非 18 格；`detectChannelKind` 自动识别和 `audienceSize` 可选均已实现 | 降级为 P2-1（URL 框移到左侧显性化） |
| v1 P0-1 | Hydration 禁点 + Login/Apply 改无 JS `<form method=POST>` | Hydration 静默失败属实，但为纯前端 Better Auth 流程重写无 JS POST 路由成本过高 | 收敛为 P0-1（仅做 `useHydrated()` 保护） |
| v1 P1-1 | 实例内建 Simulator 往账本写 `SIMULATED` 数据 | 混写生产账本风险极高（漏一处过滤即引发资金/统计事故），违背 append-only 信任定位 | 重设计为 P1-5（隔离 Sandbox + Stripe Test Mode 演练） |
| v1 P1-2 | 未连 Billing 强门禁锁死推广 | 会误伤“运营先招创作者、研发随后接 Stripe”的并行团队 | 重设计为 P1-6（Pre-launch 预热态，允许申请但延迟激活链接） |
| v1 P2-1 | Settings 拆 4 tab 解决“30 个币种长滚” | 截图 `130` 中币种为单行下拉，整页约 1.2 屏；硬拆 4 tab 反增跳转 | 降级为 P2-6（单页内小节标题分组） |
| v1 P2-9 | Ready 表每行加 Copy | `CopyInline` 已在 Ready 表与 Batch 表实现收款账号复制 | 合并入 P2-5（顺手补金额复制） |
| v1 P2-10 | Statement 标注 PDF/CSV | 实际输出为可打印 HTML（已含 Tax ID），标 PDF/CSV 会误导 | 修正为 P2-8（加 Print/Save as PDF 按钮并注明 Printable HTML） |

---

## P0 — 信任止血与阻塞修复（约 1–2 天，零架构风险）

| # | 事项 | 涉及模块 | 做法 | 验收标准 |
|---|---|---|---|---|
| P0-1 | 水合前按钮防静默失败 | `apps/app/src/components/kit.tsx`、`routes/login.tsx`、`routes/admin/payouts.tsx` 等 | 封装轻量 `useHydrated()`（基于 `useSyncExternalStore`），关键提交/动作按钮在 hydration 完成前保持 `disabled`，阻止 SSR 阶段表单走原生 GET 刷新或点击无反馈 | 冷加载后立刻点登录、创建 payout batch：未水合前不可误触，水合后一次点通；无“点了没反应”或页面白刷 |
| P0-2 | 首页漏算 `submitted` 打款中余额 | `apps/app/src/routes/portal/index.tsx` | 修复 `processing` 汇总条件，从 `payout.status === "pending"` 对齐为 `payout.status === "pending" \|\| payout.status === "submitted"`（与 `/portal/payouts` 一致） | PayPal/Wise API 提交打款后，Partner 首页余额卡与 Earnings 页数字完全一致 |
| P0-3 | 后台任务健康度可见 | `apps/app/src/server/fns/admin.ts`、`routes/admin/index.tsx` / `settings.tsx` | 查询 `pgboss.job` 中积压超过阈值（如 >5 分钟未消费）或失败任务数；正常时不打扰或仅在 Settings 轻提示，异常时 Admin 顶栏/概览出现琥珀告警（提示 worker 未运行或队列积压） | 停掉 worker 并触发通知后，Admin 后台清晰出现告警，不再静默丢邮件 |
| P0-4 | 本地开发齐跑 worker | `package.json`、`README.md` | 根 `package.json` 新增 `pnpm dev:all` 同时拉起 app 与 worker；`README.md` Development 节补明通知邮件与自动审批依赖 worker | 新开发者照 README 启动后，审批/打款通知在 Mailpit 中 5 秒内送达 |
| P0-5 | Onboarding 第 5 步 Payouts 主次对调 | `apps/app/src/routes/admin_.onboarding.tsx`、`components/payout-channels-panel.tsx` | 第 5 步首屏第一主卡改为**手动 CSV 打款**（“今天即可用，无需 API key，随时可跳过”），主 CTA 明确导向继续；PayPal/Wise API 折叠为“可选自动化升级”次级区，RSA SCA 密钥生成收进 Wise 展开区内 | 新 Owner 进入第 5 步无压迫感，首屏清楚知道不用配 API 也能发钱 |

---

## P1 — 核心激活、真实场景覆盖与关键设计（约 1–2 周）

### 1A. 可直接实施的高杠杆项

| # | 事项 | 涉及模块 | 做法 | 验收标准 |
|---|---|---|---|---|
| P1-1 | Install 第 2 步拆双路径 + `localhost` 提示 | `apps/app/src/components/install-guide.tsx` | 将第 2 步拆为两个 Tab：**① Stripe Payment Links / Pricing Table（无代码，选它自动折叠服务端代码块）**、**② Custom Checkout（展示 Checkout/Customer metadata 代码）**；当 `appUrl` 为 `localhost`/`127.0.0.1` 时，在 snippet 下方给出一行提示，避免误贴到生产站点 | 用 Payment Links 的非技术 PM 在 UI 里完整走通“一行脚本”路径，兑现文档承诺 |
| P1-2 | **移动端（390px）+ 中文全流程专项走查与修复** | 全站（重点 Join 页、Partner Onboarding、Portal 首页/Links/Earnings、Admin 审核与打款） | 从原 P3 提前至 P1：在 390×844 移动端视口 + 中文界面完整走查双角色全链路，集中修复卡片溢出、表格横滚、按钮遮挡、中英文混杂与金额/日期格式问题 | 创作者全程用手机中文界面可流畅完成“点 Join → 申请 → 复制链接/海报 → 查收益” |
| P1-3 | Billing 步按产品形态收敛 | `apps/app/src/routes/admin_.onboarding.tsx` | 先选产品形态（Web SaaS / 移动 App / 都有），默认只突出对应主卡（Web 只突出 Stripe），其余供应商折叠在“其他收款渠道”中，降低四选一认知负担 | Web PM 首屏只面对 Stripe 一张主卡 |
| P1-4 | Pending 审核等待页预热 | `apps/app/src/routes/portal/index.tsx`、`routes/admin/settings.tsx` | 展示预计审核时长（默认文案如“通常 1–2 个工作日”，Owner 可选改）+ 展示预留 code 对应的链接预览（禁用态，标明“审核通过后生效”），消除纯空等焦虑 | 审核中页面能清楚回答“要等多久、通过后我的链接长什么样” |

### 1B. 需先出简短设计稿再编码的战略项（不污染生产账本）

| # | 事项 | 问题与红线 | 建议方案 | 验收标准 |
|---|---|---|---|---|
| P1-5 | **零门槛体验第一笔佣金** | **红线**：绝不向生产 `commission_entries` / `payouts` 混写 `SIMULATED` 假数据，避免污染 append-only 账本 | 两条腿走路：① 对外提供隔离的在线 Sandbox 实例（复用 `pnpm demo`，支持一键切换 Owner / Partner 视角体验完整收款与打款闭环）；② 在真实实例内优化 **Stripe Test Mode（`rk_test_`）一键演练指引**（提供测试卡清单、清晰标记当前处于 Test 模式、并支持切换 Live 前的核对清单） | 评估者 60 秒内可在 Sandbox 体验全链；真实部署者连 `rk_test_` 后 5 分钟内跑通首笔测试佣金且零污染生产账本 |
| P1-6 | **Pre-launch（先招人、后通账）状态** | 既要杜绝“Partner 拿真链接卖货却没佣金”，又不能卡住“运营先建页招人、研发晚两天接 Stripe”的团队 | 当 Billing 或 Checkout 归因未就绪时：允许 Program 开放申请与预留 code（标为“筹备中 / Pre-launch”），但 Partner Portal 明确提示追踪尚未开启、暂不发放可推广链接；Owner 完成 Billing 与归因验证后，点击 **Go Live** 一键激活全部已批准 Partner 链接并发送启用通知邮件 | 运营可提前招募首批创作者，同时彻底杜绝“带伤推广无佣金”事故 |

---

## P2 — 高体感微调与文档一致性（约 2–3 天，可穿插并行）

| # | 事项 | 涉及模块 | 做法 | 验收标准 |
|---|---|---|---|---|
| P2-1 | Partner Profile 渠道行视觉顺手化 | `apps/app/src/components/partner-profile-form.tsx` | 把 URL 输入框挪到最左侧、自动识别的平台下拉放右侧，贴合“先粘贴链接、系统自动认平台”的直觉；`Estimated audience size` 标题补 `(optional)` | 粘贴 YouTube/X/小红书主页后无需先碰下拉框 |
| P2-2 | Slug 可见性 + Brand 默认值透明 | `apps/app/src/routes/admin_.onboarding.tsx` | Program 步将 Slug 移出 Advanced 折叠区，紧跟 Name 展示完整 `/join/<slug>` 预览并注明“创建后不可改”；Brand 预览卡注明默认每月 1 号 / $25 起付可在下方或 Settings 调整 | Owner 不再无意间锁定永久 slug 或默认起付规则 |
| P2-3 | ShareKit Caption 语气可选 | `apps/app/src/components/link-builder.tsx`、`i18n/messages.ts` | 提供 2–3 种语气切换（中性推荐 / 正在体验 / 长期在用），默认使用**中性推荐版**，不替尚未深度使用产品的创作者强行表白 | 创作者可直接复制不别扭的文案 |
| P2-4 | Portal 统计卡口径清晰化 | `apps/app/src/routes/portal/index.tsx`、`components/kit.tsx` | `Customers referred` 标题或副标补 `30d` 口径与 Clicks/Earned 对齐；当上周期无数据或创作者入驻不满 30 天时，delta 显示中性提示（如 `New` / 不展示负百分比冲击） | 首单/新创作者不被 `-66.7%` 或跨周期数字差异误导 |
| P2-5 | 打款小摩擦三连修 | `apps/app/src/components/kit.tsx`、`routes/admin/payouts.tsx`、`server/services/notifications.ts` | ① `PromptButton` 支持单行 `<Input>` 模式，Mark paid 的 Reference 用单行框；② `payoutBatchReadyEmail` 补上各币种汇总金额；③ Ready/Batch 表金额旁支持一键复制 | 1–3 人小团队手动打款全程无需打开 CSV |
| P2-6 | Settings 单页分组 + 影响范围提示 | `apps/app/src/routes/admin/settings.tsx` | 保持单页不强拆 tab，在卡片内用 3 个清晰小节分隔（Brand / Partner approval / Payout rules），关键字段 hint 补明“Partner 在 Join 页 / Portal 会看到此项” | 扫一眼即可定位设置项且清楚对外影响 |
| P2-7 | Network 连接前三步预告 | `apps/app/src/routes/admin/network.tsx` | 未连接态展示简洁三步时间线（① OAuth 授权 → ② 添加 DNS TXT 验证域名 → ③ 勾选上架 Program 并标注审核预期） | 连接前预期明确，不靠盲点试错 |
| P2-8 | Statement 打印体验与文案准确化 | `apps/app/src/server/services/statement.ts`、`routes/portal/payouts.tsx` | 对账单 HTML 顶部加 `Print / Save as PDF` 按钮（`@media print` 隐藏），Portal 入口注明可打印/另存 PDF（含税号），不误标 CSV | 创作者一键存 PDF 报税 |
| P2-9 | 首次访问 `/login` 上下文补全 | `apps/app/src/routes/login.tsx` | 当实例已有 Owner 但尚无开放 Program 时，左侧/副标题仍给清晰的产品引导语（告知登录后进入配置向导），而非让未建完 Program 的访客面对空白上下文 | 新部署实例首屏语义清晰 |
| P2-10 | 文档与 UI 17 条口径统一 | `apps/app/src/i18n/messages.ts`、文档仓库 | 统一 snippet 体积（`~2.5 KB`）、Partner guide 的 Payout 配置顺序（向导第 2 步或 Account）、文档起付示例对齐默认 `$25` | 走查报告 17 条文档核对全部一致 |

---

## P3 — 外部真链路端到端验证（需真实外部凭证与域名）

| # | 事项 | 验证内容 |
|---|---|---|
| P3-1 | Stripe 真链路 E2E | 使用 `rk_test_` 完成：点击追踪 → 测试卡付款 → Webhook 入账 → 续费归因 → 退款冲正 → 打款确认 |
| P3-2 | Network 真链路 E2E | 使用真实域名完成：OAuth 连接 → `_betterrewards-network` DNS TXT 校验 → 上架目录 → 创作者申请 → Share details → 实例自动建号 |
| P3-3 | Worker 通知邮件全矩阵 | 在 worker 正常运行下实测五类核心邮件到达、双语渲染与链接正确性：审批通过（含 link+code）、首单佣金、佣金可结算、Payout day 备批提醒、打款完成（含 reference）与失败 |

---

## 推进顺序与依赖

```text
[前置] 整理提交当前 ux/walkthrough-fixes 工作区改动
   │
   ├─► P0-1 ~ P0-5（全部独立，1–2 天收完，立刻跑 pnpm verify）
   │
   ├─► P1-1（Install 双路径）+ P1-3（Billing 收敛）+ P1-4（Pending 预热）
   ├─► P1-2（移动端 390px + 中文专项走查与修复）
   ├─► P2 各项按需穿插（P2-10 文档对齐放最后统一核对）
   │
   └─► [先出设计稿] P1-5（Sandbox + Stripe Test Mode）& P1-6（Pre-launch 状态）
          │
          └─► P3-1 / P3-2 / P3-3（真外部环境验收）
```

---

## 核心验收指标

| 指标 | 目标 |
|---|---|
| 评估者首次体验到“看到完整佣金与打款闭环” | < 60 秒（在线 Sandbox） |
| 新部署 Owner（有 `rk_test_`）从登录到跑通首笔测试佣金 | < 5 分钟 |
| Owner 向导完成率（尤其第 4 步 Install / 第 5 步 Payouts） | > 85% |
| Partner（自动批准）从点 Join 到拿到可分享链接 | < 2 分钟（含手机端） |
| Owner 从收到备批提醒到完成手动打款（1–3 人） | < 60 秒 |
| 冷加载静默点击失败率（登录 / 建批） | 0 |

---

## 明确不做什么（边界与防蔓延）

- **不修改核心佣金与归因账本规则**（ledger、hold、duration、reversal 已验证可靠）。
- **不向生产账本表混入模拟/测试脏数据**（隔离 Sandbox 与真实账本彻底分开）。
- **不为无 JS 浏览器重写整套服务端表单登录/申请路由**（做好 hydration 保护即可）。
- **不重做品牌视觉系统**（现有视觉语言与 Join/Portal 页面质量已被走查验证为优势）。

---

## 实施状态（2026-12-09 落地批次）

- **已完成**：P0-1（`useHydrated` + Button 全局保护、Login 原生按钮禁用）、P0-2（portal 首页 `submitted` 漏算）、P0-3（`getJobsHealth` + Admin 琥珀告警，含单测）、P0-4（`pnpm dev:all` 实测双进程 + README 说明）、P0-5（Payouts 步手动主卡 + API 折叠、Skip 转主按钮）。
- **已完成**：P1-1（Install 双 Tab + localhost 提示）、P1-3（Billing 产品形态收敛）、P1-4（Pending 的 SLA 文案 + 链接禁用预览；Owner 可改文案未做设置项，暂为默认文案）、P2-1（URL 左置 + Audience 标 optional）、P2-2（Slug 移出 Advanced 带 `/join/…` 预览 + Brand 默认值说明）、P2-3（Caption 三语气默认中性）、P2-4（30d 口径 + 新人无同比）、P2-5（三件套：单行 Reference、备批邮件币种总额、金额一键复制）、P2-6（Settings 三小节）、P2-7（Network 三步预告）、P2-8（Statement Print/PDF 按钮 + Portal 提示）、P2-9（Login setupHint）、P2-10 仓库内部分（snippet 体积统一 ~2.5 KB；network 站点文档属外部仓库，需在该仓库同步）。
- **已完成（轻量版）**：P1-5 的 Test Mode 部分——连接视图暴露 `apiKeyMode`，Stripe 卡显示模式徽标，测试模式给出演练清单（测试卡、预期 pending 佣金、切 Live 替换密钥）；在线 Sandbox 实例未建（需独立部署，设计见 v2 表）。P1-6 的 Pre-launch 提示版——Portal loader 返回 `billingReady`，Approved 视图在 billing 未就绪时显示筹备中提示（申请与占码不受影响）；"Go Live 一键激活 + 群发通知"未做，待完整设计排期。
- **已完成走查**：P1-2 移动端 390px + 中文双角色走查（截图 `m-*.png`），修复 1 处真溢出（Links 页 Link builder 的 `min-w-0` 缺失，`docScrollWidth` 510 → 390）。
- **待外部环境**：P3-1（Stripe `rk_test_` 真链路）、P3-2（Network 真域名链路）、P3-3（worker 正常时五类邮件矩阵）。
