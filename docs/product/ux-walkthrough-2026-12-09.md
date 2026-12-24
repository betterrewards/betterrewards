# Better Rewards 双角色浏览器走查与 100 倍体验改进报告

> **历史文档。** 记录当时的计划和结论，和现在的实现不一定一致。现状见 [Architecture](../ARCHITECTURE.md)
> 和 [Glossary](glossary.md)。

- 日期：2026-12-09
- 方法：真实 Chromium 浏览器走查（Playwright 驱动，两个隔离会话，1440×1000），全新 Postgres + Mailpit，清空实例从零开始；每步截图 + 页面文本留档（`ux-walkthrough-shots/`）。销售环节没有 Stripe 测试账户，佣金用账本服务（`createEarning` + `approveDueEntries`，与 `demo` 脚本同一路径）注入 4 笔：3 笔 40 天前（已过 30 天 hold）、1 笔昨天（pending）。
- 被测对象：当前工作区代码（含一批未提交的 UX 修改，见 `git status`，约 58 个文件）。结论针对这个状态，不是 `main` HEAD。
- 视角：产品负责人（Owner，SaaS 公司 PM，第一次用，无 Stripe 测试 key 在手边）和网红/创作者（Partner，Pat，YouTube + newsletter 创作者）。
- 未覆盖：真实 Stripe 收款与 webhook、PayPal/Wise 真打款、连接生产 network（OAuth + 域名 TXT 验证需要真实域名与账户）、移动端视口、中文界面全流程（只验证了语言切换入口存在）、邮件在 worker 运行时 的真实投递（见 §5 caveat）。

## 一句话结论

这个产品的**骨架已经是对的**：无密码魔术链接、模板化 Program、实时预览、安装后当场验证、Launch 页招募工具包、Partner 零钱卡片、Owner 打款前预览——这些都做得比同类产品好。真正拦住用户的是三件事：**① 没连 billing 就验证不了钱（本地/无 key 时是死胡同）；② 每个页面都对，却没有"下一步只有一件事"的感觉；③ 等待与打款环节的信任细节（参考号、邮件、pending 态）还差一口气。**

按"就现在的体验直觉"打分（满分 10）：Owner 入驻 7.2，Partner 入驻 8.0，找钱/打钱 7.5。下面§6 给出让每个维度提升一个数量级的改造方案——"100 倍"不是数字游戏，是三个 10 倍相乘：**时间↓10 倍 × 困惑↓10 倍 × 激活率↑10 倍**。

---

## 1. Owner（产品负责人）旅程复盘

### 1.1 登录与 Brand（第 1/6 步）

- 首页 `/` 未登录直接跳 `/login`（截图 `01-public-home-fresh.png`）。第一次来的 PM 看不到"这是什么"，直接面对邮箱框。登录页文案不错（"Your link is waiting"、"First time here? We'll set up your account as you sign in"），但**没有一句话说清"登录后会发生什么、要不要付费、要准备什么"**。
- Brand 表单扎实：产品名/官网必填、Logo 上传（带尺寸提示）、About、auto-approve 开关（默认关，hint 写明"Off is safer at the start"），右侧实时预览卡（`04-owner-brand-filled.png`）。Payout day / minimum / partner terms 折叠在 Advanced 里——好。
- 发现一个细节：预览卡读取 `payoutDay` 显示"Prepared on day X" chip，但如果 PM 没碰 Advanced，默认 `payoutDay=1`、`minimums={usd:2500}` 直接生效，**PM 在不知情的情况下已经定下了 $25 起付和每月 1 号**。默认值即决策，至少在预览里标一句"默认值，可在 Advanced 改"。

### 1.2 Billing（第 2/6 步）——最大的死胡同

- 四张供应商卡（Stripe / RevenueCat / Apple / Google Play）平铺，像在让 Web PM 做一道选择题（`05-owner-billing-stripe.png`）。README 的定位是"web = Stripe"，但第一屏没有主次。
- Stripe 页其实做得好：给"Create restricted key"外链（权限预选）、粘贴框、检查清单（key 配置/secret/权限有效/webhook/catalog 数量）。
- 但现实阻碍：PM 手边没有 `rk_test`，也没有公网域名能让本地实例收到 webhook。第 2 步因此只能点 `Skip for now`（页面有 amber 警告，很诚实）。**代价是：后面整个 Launch 的"能不能赚钱"清单从这一刻起就挂红，Partner 分享了链接也没有佣金——信任在还没开始时就受损。**
- 100 倍改法见 §6.1：内置 60 秒模拟器（fake billing provider + 一键造一笔测试销售），让 PM 先看到钱怎么流，再去连真 Stripe。

### 1.3 First program（第 3/6 步）

- 模板好（SaaS Recurring 20%·12mo / High First Sale 30% / Flat Bounty $50·30d hold，与文档一致，`06-owner-program-defaults.png`），模板切换即时变预览；默认名被 Brand 提前命名为"Acme Analytics Partner Program"，slug 自动生成——小而美的自动化。
- 摩擦点：`Products` 字段空状态文案是一段电报体（"Nothing picked in a store: every product there earns commissions, and nothing is discounted there..."）——PM 需要解码。未连任何 billing 时 `Customer discount` 区块只能警告"Nothing connected can give this discount yet"，功能在但点了像坏了。
- Slug 藏在 Advanced terms 里，文档说"join link cannot change later"——PM 在 Advanced 里根本找不到它在哪、能不能改。

### 1.4 Tracking / Install（第 4/6 步）

- 四步向导：① snippet ② 传 click 给 Stripe ③ 打开 test page 验证 ④ 真付款验证（`08-owner-install-web.png`）。第 ③ 步真的做到了"当场变绿"：我们用 Open test page 的 via 码打开测试页，返回后状态变 "Working: the snippet reported from on Dec 9, 2026, 5:57 PM"（`09-owner-install-verified.png`）。**这是全程最爽的一步，competent feeling 拉满。**
- 但第 ④ 步在无 Stripe 时永远 Pending，底部只剩 `Skip for now`。而文档承诺的"Payment Links 只要一行 HTML、不用写服务端代码"在向导里只是一行小字备注，②的服务端代码块反而占视觉中心。**文档画的饼（15 分钟无代码）在 UI 里没有兑现成路径。**
- 另一个隐坑：snippet 地址是实例地址（localhost 时是 localhost），PM 复制到自己站点时会自然困惑"为什么填 localhost"。

### 1.5 Payouts（第 5/6 步）——优先级倒了

- 一上来就是 PayPal Payouts API 和 Wise Business API 的完整凭证表单（Client ID/Secret、Webhook ID、RSA SCA 公钥生成……），"Skip, use manual payouts" 在页面最底部（`44-owner-payouts-step2.png`）。
- 产品负责人第一天真正需要的是："我可以用手动 CSV 打款，这就够开始了"；API 是规模化之后的事。现在的顺序让 PM 以为"不填这些就没法发钱"。
- 话说回来，页顶确实写了"Manual CSV payouts always remain available"，且 Partners 能看到的 payout methods 被明示（PayPal/Wise/Bank/Alipay/Other）——信息对，呈现顺序错。

### 1.6 Launch（第 6/6 步）——全程最强的一页

- "Can partners earn from their links?" 就绪清单（billing ✗ / tracking ✓ / checkout ✗），每条带 Fix；一句大白话警告"Partners can join and share links now, but no commission is recorded until every item above is done"（`45-owner-launch2.png`）。
- 招募工具包齐全：公开 join link（Copy + Preview）、邮件邀请框（"Name, email" 一行一个）、Optional 连 network（按钮文案与本地 `docs/guides/network.md` 说的 "Connect with OAuth" 一致）。
- 问题同 §1.2 的根：清单允许红着上线。网红拿到链接去推、卖了却没佣金——这是这个产品最贵的事故形态。**上线门禁应该和就绪清单绑定：billing 未通时，链接先以"测试模式"存在并明示，或者干脆用模拟器让它先通。**

### 1.7 后台

- Dashboard/Programs/Partners 空状态都给下一动作（"Share your program's join link or add one here"，`128-owner-programs3.png`）。
- Settings 是一页到底：产品名、Logo、Display currency（30 个币种下拉）、auto-approve、"Ask applicants for proof"、Minimum payout（多币种）、Payout day（28 个选项）全平铺（`130-owner-settings3.png`）。能找到，但没有分组导航、没有"改了影响谁"的预告。
- Stripe 页（集成页）单独存在并有 Permissions 检查与 Products 导入（`133-owner-stripe3.png`），与向导里的 Stripe 卡是两套入口，PM 会问"我刚才连的到底算不算数"（实际上是同一份状态，只是没有一句"已在向导第 2 步连接"的呼应）。
- Network 页（`131-owner-network3.png`）文案诚实："Checked programs appear in the directory once your company is approved and your domain is verified"；Listed programs 勾选、Applications 空状态都清楚。**但在连接之前，PM 看不到后续要做的事（域名 TXT 验证值长什么样、审核要等多久），是典型的"点进去才知道"**——连 network 的意愿会被压低。

## 2. Partner（网红）旅程复盘

### 2.1 发现与 Join 页——全场最佳页面

（`20-partner-join-page.png`）

- 左主栏：大标题 + "25% for 12 mo" 大数字卡 + 一句话介绍；**Earnings estimator**（拖滑杆选客户数 × 平均客单价，即时算 per cycle 和 12 个月总额 $3,750）；Program terms 明示（commission / hold 30d / attribution 90d / minimum $25 / 每月 1 号备款 / payout methods）；FAQ 手风琴（tracking、续费、hold 原因、何时收款、多久拿链接）。
- 右侧 sticky 申请卡：Email → 魔术链接，"right back to this application" 这句承诺是真兑现的（登录后回到 `#apply`，`135-partner-apply3-form.png`）。
- 挑刺：estimator 默认值（25 人 × $50）算出的年总额假设客户月月续费 12 个月，对"first payment only"以外的 program 没问题，但创作者会把 $3,750 当承诺读。建议加一句 "if they renew monthly" 的小字（12mo 计划下现在其实有 "with recurring payments" 字样，算合格）。
- FAQ 里 "How fast will I get my referral link?" 是创作者最关心的问题，却排在最后一项。

### 2.2 申请（Apply）

- 表单极轻：name or channel、code（可选，**实时查可用性**：`patcreator` 直接通过，3–30 字母数字提示）、where will you promote（optional）、Continue。无 terms 时不弹协议（`136-partner-apply3-filled.png`）。
- 提交后进入 Portal onboarding 向导（Profile → Payout → Review），不是直接进 Portal——这一步的衔接文案"Add at least one channel so the company can see your audience"让繁琐的表单有了理由。

### 2.3 Profile 步（18 个渠道平台大选择器）

- Profile 页有：name or brand*、estimated audience size（5 档）、website/portfolio、"How will you promote?"、**社交渠道大选择器**（YouTube / X / Newsletter / Blog / TikTok / Instagram / LinkedIn / Podcast / Community / Xiaohongshu / Douyin / Bilibili / WeChat…18 个，`137-partner-after-apply3.png`）、Proof documents（上传 ≤5 文件或加链接，optional）。
- 中国平台齐全是加分项。但对一个 YouTube 创作者，这里的体验是"从 18 个格子里挑你的身份"再逐个填 URL。**粘贴一个主页链接自动识别平台**能把这步从 3 分钟压到 20 秒。
- Audience size 是必填感很强的下拉（占位 "Select range…"），小创作者会卡在"我到底选哪档"的诚实焦虑上——建议标 optional 或允许跳过。

### 2.4 Payout method 步（可选、先跳过是对的）

- 明说 "Optional for now: you only need it before your first payout. Commissions you earn in the meantime are kept."（`139-partner-next3.png`）——**这是整份旅程里对"零钱焦虑"最对的一句话**。
- 方法默认选 PayPal；我们改 Wise + 邮箱。表单按方法变形（Wise email / bank 等），带 legal name / tax ID 可选字段和隐私说明（只有 owner/admin 可见）。
- 与文档的出入：Partner guide 说"Do this first, in Portal → Account → Payout method"，实际向导第 2 步就能填，Account 页也有独立 tab（`151-partner-account3.png`）。文档顺序过时（§4）。

### 2.5 等待审核（Review + Pending Portal）

- Review 步（`141-partner-share3.png`）三项打勾："Profile, channels & proof submitted / Program application recorded / Payout method configured"，并承诺"email as soon as the team approves you"。
- Pending Portal（`142-partner-portal-pending3.png`）信息完整：applied 日期、"reviews each application by hand"、Application summary（25%·12mo / window 90d / hold 30d / Reserved code: patcreator）、Payout method saved (Wise)、"You can update your profile anytime"。
- **空缺**：没有期望时长（"通常 1–2 个工作日"）、没有"审核期间你能先做的事"（预览你的链接长什么样、下载海报预热）。等待页是纯等待。创作者是时间敏感人群，这里每多一分钟空转，流失一分。
- 本次实测还有真实事故：承诺的审批邮件、首单邮件、可结算邮件、打款邮件**一封都没到邮箱**，3 封通知静静躺在 `pgboss.job` 队列里（state=created）。原因是这次用 `pnpm dev` 只起了 app 没起 worker（Docker 正式部署有 worker）。产品问题在于：**Admin 后台没有任何"后台任务健康度"信号，Trial 文档也没提醒 dev 模式需要 worker**——用户会以为系统坏了、自己被忽略。

### 2.6 审批后 Portal 首页

- "Good evening, Pat." + Copy my link 主按钮；Get started 清单（2 of 4 done：Get approved / Add how you get paid / Share your link / Earn a first commission）；四张统计卡；Performance 图；Next payout 卡；Links & codes 卡（LIVE + `?via=patcreator` + Copy + 30 天三数）；Recent commissions 表（`146-partner-home-approved3.png`）。
- 很强。两个小刺：① 审批通过后清单里 "Add how you get paid" 一项在文本上看不出已完成状态（靠样式），建议完成态带 ✓ 和删除线；② 30 天窗口下我们注入的 4 笔销售只算出 1 个 customer / Earned $-66.7%——数据口径正确，但创作者看到负增长箭头在"第一天"会懵，可在首单时把 delta 显示为 "first" 而不是百分比。

### 2.7 Links & codes（`147-partner-links3.png`）

- Ready to post 三件套：referral code（大写展示 PATCREATOR + Copy）、Caption 一键文案（"I've been using Acme Analytics and love it. Use my code PATCREATOR…"）、Download poster (PNG)。
- Your referral link + Build a link（Page 路径 + Channel tag，生成带 QR + Download PNG/SVG + Share on X / Email）。
- **这是对网红最懂的一页**。唯一信任问题：Caption 默认第一人称"我爱用它"——如果创作者还没真用过（多数情况），这句文案让他别扭。给 2–3 句可选语气（已在用 / 正在测评 / 纯链接无表白）。

## 3. 钱的视角（Partner 零钱 × Owner 打钱）

### 3.1 Partner 看到钱

注入 4 笔销售后（3 笔 $12.25 已 approved，1 笔 pending）：

- 首页：Payable balance $36.75；Next payout 卡变 READY，带 minimum 进度条、"Then $12.25 expected on Feb 1, 2027"、Pending/Payable/Paid 三行拆分（`154-partner-home-balance3.png`，图很好）。
- Earnings 页（`155-partner-commissions-money3.png`）：三卡（Payable $36.75 / In hold $12.25 / Paid to date $0）+ 一句大白话预告"$12.25 becomes payable on Jan 7, 2027 and is expected in the payout on Feb 1, 2027"——**把"钱什么时候到"算给他看，这是信任核心，做对了**。下方 Payouts（空态）+ Commissions 表（Created / Type / Sale / Amount / Status / Approves on）。
- 数据口径小怪：首页 "Customers referred 1 / 100% conversion"，但表里明明 4 笔——30 天窗口只算了最近 1 笔 pending 的客户，创作者对比两次要自己拼。建议窗口口径在卡片上标 "30d"（现在只有 Clicks/Earned 标了 30 days，Customers 没标）。

### 3.2 Owner 打钱

- Payouts 页 Ready to pay 卡：$36.75 · 1 partner + "What the next batch contains" 表（Partner / Program / Amount / How = Wise + 邮箱）+ 说明文（下载 CSV → 自己付 → 标 paid → 发 `payout.confirmed`）（`158-owner-payouts-before3.png`）。**打款前预览是这个页面最大的价值。**
- 点 Create payout batch → toast "Payout batch created (1 partner)"，批次列表出现 Pending 行（Mark paid / Mark failed）与 Download CSV（`167-owner-payouts-retry-after.png`）。
- Mark paid 对话框（`169-owner-markpaid-dialog.png`）：标题 "Mark Pat Creator paid"，hint "Pay them first. The partner gets this reference by email." 然后 Cancel / Mark paid。**对话框里没有可见的 reference 输入框**（文本扫描 inputs 为空；我们直接点确认后，Partner 端 Reference 显示为 "—"）。承诺给创作者发 reference，结果没有地方填——链路断点。
- 标Paid 后批次变 Completed，出现 Statement；Partner 端 Earnings 页 Paid to date $36.75、Payouts 表 Paid（Reference — / Statement: View）（`170-owner-after-markpaid.png`、`171-partner-payouts-paid-final.png`）。
- **实测事故 2（与产品无关但值得修）**：水合完成前点击 "Create payout batch" 按钮，页面毫无反应、批次没建、没有任何错误提示。等了 3 秒再点才成功。冷启动（Vercel 首访）时这个窗口真实存在——按钮在 hydration 前应该 disabled 或带 pending 态，现在是"看起来能点、点了没事发生"，最伤信任的失败形态。Login 页同理：domcontentloaded 后立刻提交走原生表单提交，邮件不发、页面刷新，无报错（第一次走查就栽在这里）。

### 3.3 邮件与通知

- 实测收到：双方登录魔术链接邮件（标题带品牌名 "Sign in to Acme Analytics" ✓）。
- 没收到（queued 在 pgboss）：审批通过、首单、佣金可结算、打款完成（共 3 个 notification job + 1 个 webhook-delivery）。如 §2.5 所述，根因是 dev 只起了 app。**建议：Admin 首页/Settings 增加"Background jobs"健康行（队列积压 > 0 时琥珀色提示"worker 未运行或队列积压"），Local trial 文档写明同理。**

## 4. 文档一致性核查（network 站点文档 × 实测）

来源：`betterrewards.network` 首页/Docs 索引/`getting-started-product`/`getting-started-partner`（浏览器实读，截图 `net-*.png`）、仓库 `docs/guides/network.md`、`docs/product/user-stories.md`、`README.md`。

| # | 文档主张 | 实测 | 判定 |
|---|---|---|---|
| 1 | 六步向导：Brand, Billing, First program, Tracking, Payouts, Launch；仅 Brand+First program 必填，其余可跳 | 步骤名/顺序/可跳全对；Launch 显示 "Finish later, go to the dashboard" | ✓ |
| 2 | 模板：SaaS Recurring 20%·12mo、High First Sale 30%、Flat Bounty $50，hold 30d | 完全一致（`06`） | ✓ |
| 3 | Billing 可跳过，但"no commission is recorded until at least one is connected" | Launch 就绪清单同款文案 | ✓（但 UI 允许带伤上线，见 §6） |
| 4 | Payment Links 只需一行 snippet，~15 分钟无代码 | 向导只在备注里提 Payment Links 自动处理，②仍以 Checkout 服务端代码为主画面 | ⚠ 文档承诺 > UI 路径 |
| 5 | Snippet 体积：Docs 索引 "~2.5 KB"，UI 安装页 "3 KB" | 两处数字不一致 | ⚠ 小 |
| 6 | 最低起付示例 "such as usd=50"（决定项） | 向导默认 $25（已生效，藏在 Advanced） | ⚠ 示例与默认值打架 |
| 7 | Join link "cannot change later" | slug 藏在 Advanced terms，UI 无"不可改"提示 | ⚠ |
| 8 | Launch 页：join link / 邀请 / "Connect with OAuth" 连 network | 三件套实测在（`45`），按钮文案与本地 network.md 互证 | ✓ |
| 9 | Network 目录出现条件：公司已审 + 实例 active + 域名验证（`_betterrewards-network.<domain>` TXT 或 `/.well-known/…txt`） | Network 页 UI 同款表述；未做真实连通测试 | ✓（文案一致，未验证链路） |
| 10 | Network 合作方：先批后由对方在 network 点 Share details 才拿到 email；instance 每 2 分钟同步、每日报表 | UI 文案一致（"Applicants share their email only after you approve and they agree"）；同步频率未测 | ✓ 文案 / 未验证 |
| 11 | Partner guide 阶段表：Set up = "Portal → Account → Payout method" | 实际还有 onboarding 第 2 步可选填、Account 内独立 tab | ⚠ guide 顺序过时 |
| 12 | Partner guide：审批邮件含 link+code；首单/可结算/打款都有邮件；打款含 reference | 设计在（队列里有 job），dev 模式未实际投递；打款 reference 填不进去、Partner 端为 "—" | ⚠ 设计对、实测断 |
| 13 | Link builder：Page/Channel tag/QR；Caption 与 Poster PNG | 全部实测在（`147`） | ✓ |
| 14 | 佣金状态 Pending/Approved/Paid/Void 定义 | 与 UI badge、Earnings 页拆分一致 | ✓ |
| 15 | "Products appear here once they connect…verify domain and are approved"（首页 Open programs) | 首页显示 "OPEN PROGRAMS · 0 — The first programs are on their way"（`net-network-home.png`），与 guide 的 browse-and-apply 叙事有落差 | ⚠ 冷启动：目录是空的 |
| 16 | `user-stories.md` O29/P11 清单、O34 打款前可见 ready/held、P9 自定义 code 即时查可用性 | 全部实测在 | ✓ |
| 17 | 官网首页 "Pay everyone in one click through PayPal or Wise, or download a CSV" | 手动 CSV 路径实测通；API 路径未测 | ✓（路径存在） |

结论：**文档可信度异常地高**（17 条里 11 条完全一致）。问题在"最后一公里"：文档承诺的无代码路径、邮件 reference、目录非空——都是真实但 UI 没接住的地方。

## 5. 必须修的事故级问题（非设计偏好）

1. **水合前点击静默失败**（Payout 建批、Login 提交各复现一次）。SSR 页面在 hydration 完成前按钮看起来完全可用。修法：hydration 前按钮 `disabled` + 加载态；或关键动作走原生 form submit 兜底。成本低，信任收益最高。
2. **Mark paid 的 reference 无处填写**，Partner 收到 "—"。对话框加显式 Reference 输入框（可选、placeholder 给 Wise/PayPal 交易号示例），保存进 payout 并渲染到 Partner 端与邮件。
3. **带伤上线**：billing 未连时 Partner 已可拿真链接分享卖货却无佣金。Launch 清单已有警告，但没有门禁。要么门禁（链接先 disabled/测试模式），要么模拟器让 PM 5 分钟内把 billing 变绿（§6.1，推荐后者+前者兜底）。
4. **后台队列健康不可见**：worker 不跑时通知全堵在队列且无人知晓。Admin 加 jobs 健康行；`pnpm dev` 文档加一行 worker 说明。

## 6. 100 倍改进方案（时间×困惑×激活，各 10 倍）

### 6.1 Owner：把"连接"从门槛改成"延后作业"

- **内置 Simulator（最高优先级）**：新实例默认带一个 `Demo billing` 开关。PM 在向导里点一下"用测试数据先看一遍"，立刻可导入产品、造点击、造订单、看佣金、走打款全流程（数据明确标 `SIMULATED`）。第 2 步不再要求 PM 先去 Stripe 后台办手续。等他看懂价值，再引导连真 Stripe（Launch 清单从红变黄："模拟模式运行中 → 去连接 Stripe"）。
- **Billing 步按"你的产品形态"收敛**：Type 选择（Web SaaS / iOS / Android / 多平台）后只突出 1 张主卡，其余折叠。Web PM 的第一屏只看到 Stripe。主卡下加"你也可以先跳过，用模拟数据继续"。
- **Install 步给三条路**：① Payment Links / Pricing Table（一行脚本，勾选后隐藏服务端代码）② Custom Checkout（代码块）③ 已有开发者（复制安装指令）。第 ④ 步"真付款验证"在模拟模式下自动完成；在真模式给"用测试卡付一单（自动退款提示）"的一键清单。
- **Payouts 步对调主次**：主卡 = 手动 CSV 发钱（"Start here — works today, no API keys"），PayPal/Wise API 降为次级卡片并写明何时值得接（Partner 超过 X 人时）。RSA 公钥生成从第 5 步挪到连接流程内。
- **Launch 门禁**：就绪清单任何一项红 → 主按钮文案变"以测试模式启动"且 dashboard 首页顶部挂全宽条；Partner 侧链接在测试模式带水印提示（避免真推广）。全绿才出现大写的"正式启动"仪式（confetti 级别反馈只出现在这里）。
- **Settings 分组**：General / Payout rules / Partner policy / Branding 四 tab；每项 hint 加一行"影响：Partner 在 join 页能看到 X"。Payout day 从 28 选项下拉改成日历格（1–28 一排可点）。

### 6.2 Partner：把"等"变成"预热"，把表单变成"粘贴即完成"

- **渠道录入 URL 优先**：粘贴 YouTube/X/小红书主页链接 → 自动识别平台类型 + 抓取头像/粉丝数（能抓多少算多少，抓不到就纯文本）。18 格选择器降为"识别失败时"的备选。Audience size 改为自动带出或 optional。
- **Pending 页给三件套**：① 预计审核时长（Owner 在 Settings 可设 SLA 文案，默认"1–2 business days"）② "先预览你的链接"（禁用态真实链接预览）③ 可下载的 teaser 海报/caption（审批后一键转正）。等审不再是空窗。
- **Caption 语气三选一**：`I've been using…` / `Testing this week —` / 纯信息版（无第一人称表白）。默认按"纯信息版"更安全。
- **首单时刻**：首页 delta 在样本 < 30 天时显示 "New" 而非 -66.7% 之类百分比；"Customers referred" 补 30d 口径标签，与表格互证。
- **Earnings 语言本地化**：`Payable balance` 换成人话主标题如 "Available to be paid"，`In hold period` label 保留、加一句人话解释（已有 "becomes payable on Jan 7" 句，够好——把这句提前进卡片）。

### 6.3 钱：Owner 打款从"作业"变"一键"，Partner 收款从"等待"变"可预期"

- **Mark paid 对话框**加 Reference 输入（§5.2）+ 一行快捷提示："在 Wise 里付款后把交易号粘进来，Partner 会收到。"
- **Payout day 自动备批**：到期日自动建批并给 Owner 发邮件（"3 位 Partner 共 $X 待打款"，附直达链接）。现在是靠 Owner 自己记着日期进来看。
- **CSV 之外给"逐个复制"**：Ready 表每行一个 Copy（金额+邮箱+reference 备注），对只有 1–3 个 Partner 的小团队比 CSV 更快。
- **Partner 端到账前预告**：Payout 页在批次创建后就显示 "Paid by {company} · reference {ref} · statement"，而不是等标 paid 才出现。状态机：`Preparing → Paying → Paid`（官网 API 路径已有 Submitted 概念，手动路径也该补中间态）。
- **Statement 可下载**（PDF/CSV）——`171` 里的 "View" 已存在，建议注明格式与是否含税号字段（创作者报税用）。

### 6.4 横切

- **Hydration 纪律**（§5.1）：全局规则——服务端渲染的按钮在 hydration 前 `disabled` 且样式无变化，hydration 后启用；关键表单（登录、申请）走真 form POST 兜底（现在 Login 用 `authClient` 纯客户端调用，无 JS = 无登录）。
- **Jobs 健康可视化**（§5.4）：Admin 侧栏或 Dashboard 一行状态：`Background jobs: Healthy · last run 2m ago` / 琥珀 `2 notifications waiting`。
- **Network 连接前预告**：Network 页连接按钮旁加三步时间线（1 点 OAuth → 2 加一条 DNS TXT → 3 勾选要上架的 Program），每步标预计耗时和"谁审核、等多久"。app.betterrewards.network 登录页（`net-network-app-home.png`）本身不错，但 Directory 当前 0 个 program——冷启动期建议在首页把"成为第一批"从文案升格为可点的申请入口，把空目录当卖点而非短板。
- **移动端专项走查**（本次仅桌面）：Join 页 estimator、Partner 首页四卡在窄屏的优先级需单测一轮；创作者九成用手机看 Portal。
- **中文 parity**：语言切换在每页都有；Partner onboarding 的渠道选择器已含中国平台，说明下了功夫——建议补一轮中文全流程走查 + 金额/日期格式核对（本次只测了英文）。

### 6.5 路线图

| 优先级 | 事项 | 预估 | 收益 |
|---|---|---|---|
| P0 | Hydration 前按钮禁用/表单兜底 | 0.5–1d | 消灭假死点击（信任事故） |
| P0 | Mark paid Reference 输入框 + Partner 端展示 | 0.5d | 补齐打款信任链 |
| P0 | Admin jobs 健康行 + dev 文档补 worker | 0.5d | 通知不再静默丢失 |
| P0 | Payouts 步主次对调（手动为主卡） | 0.5d | Owner 第 5 步转化 |
| P1 | Demo billing / Simulator + Launch 门禁 | 3–5d | **最大杠杆**：激活时间从"等 key"变 60 秒 |
| P1 | Install 三路（Payment Links 一行脚本） | 1–2d | 兑现文档"无代码"承诺 |
| P1 | Pending 页：SLA + 链接预览 + teaser 素材 | 1d | 砍等待流失 |
| P1 | 渠道 URL 粘贴识别（平台+名称） | 1–2d | Profile 步 3 分钟 → 20 秒 |
| P1 | Payout day 自动备批 + Owner 提醒邮件 | 1d | 打款不再靠人记性 |
| P2 | Settings 分组、Billing 收敛、Network 三步预告 | 1–2d | 困惑↓ |
| P2 | Caption 三语气、首单 delta 显示、Customers 口径标签 | 0.5d | 细节信任 |
| P2 | 移动端 + 中文全流程走查一轮 | 1d | 覆盖真实设备 |

### 6.6 用什么指标验证"100 倍"

- Owner：`T_setup_to_first_program`、`T_first_program_to_first_partner_application`、向导各步跳出率（查 `audit_events` 已有埋点？建议补 `onboarding.step_*` 事件）。
- Partner：申请完成率、Pending → Approved 后的首链接分享时长（可从 clicks 首条时间差算）、Profile 步耗时分布（渠道选择器是否在流失）。
- 钱：`first_sale → first_payout` 天数、Ready → Paid 天数、Partner 因不知何时到账的咨询量。
- 目标示例：新实例到"看到第一笔（哪怕模拟）佣金" < 2 分钟；Partner 从点 Join 到拿到可分享链接（审批自动开时）< 3 分钟；Owner 从进 Payouts 页到完成一次打款 < 60 秒。

## 7. 证据索引

截图在本目录 `ux-walkthrough-shots/`（42 张）：

- Owner：`01-public-home-fresh`、`04-owner-brand-filled`、`05-owner-billing-stripe`、`06-owner-program-defaults`、`08-owner-install-web`、`09-owner-install-verified`、`44-owner-payouts-step2`、`45-owner-launch2`、`127-owner-dashboard3`、`128-owner-programs3`、`130-owner-settings3`、`131-owner-network3`、`132-owner-install-page3`、`133-owner-stripe3`、`134-public-directory3`。
- Partner：`20-partner-join-page`、`135-partner-apply3-form`、`136-partner-apply3-filled`、`137-partner-after-apply3`、`138-partner-profile3-filled`、`139-partner-next3`、`141-partner-share3`、`142-partner-portal-pending3`、`146-partner-home-approved3`、`147-partner-links3`、`151-partner-account3`、`152-partner-programs3`。
- 钱：`154-partner-home-balance3`、`155-partner-commissions-money3`、`157-partner-analytics-money`、`158-owner-payouts-before3`、`167-owner-payouts-retry-after`、`169-owner-markpaid-dialog`、`170-owner-after-markpaid`、`171-partner-payouts-paid-final`、`172-partner-home-paid-final`。
- Network 站点：`net-network-home`、`net-network-docs-index`、`net-network-doc-product`、`net-network-doc-partner`、`net-network-app-home`。

邮件实测：登录邮件到达（Mailpit）；审批/首单/可结算/打款通知在库内 `pgboss.job`（3× notification + 1× webhook-delivery，state=created）未消费——本次 dev 未起 worker 所致，结论 §5.4。

## 8. 复现方式（下次走查照此）

```sh
docker run -d --name br-ux-audit-pg -e POSTGRES_USER=betterrewards \
  -e POSTGRES_PASSWORD=betterrewards -e POSTGRES_DB=betterrewards \
  -p 55510:5432 postgres:17-alpine
export DATABASE_URL=postgres://betterrewards:betterrewards@localhost:55510/betterrewards
export AUTH_SECRET=$(openssl rand -base64 32)
pnpm db:migrate
node apps/worker/dist/index.mjs create-owner owner@acme.example.com
# 起 app（另起 worker 才能收到通知邮件）:
APP_URL=http://localhost:3000 OWNER_EMAIL=owner@acme.example.com \
EMAIL_TRANSPORT=smtp SMTP_HOST=localhost SMTP_PORT=1025 \
EMAIL_FROM="Rewards <rewards@example.com>" pnpm --filter @betterrewards/app dev
# Mailpit 在 8025；销售注入脚本走 createEarning+approveDueEntries（见 demo.ts 同款）
```

走查脚本要点：`browser.newContext` 隔离 Owner/Partner cookie；魔术链接从 Mailpit API 按 `to:` + Created 时间取；Install 验证用 test page 的 `via` 码在 app 源下开 snippet 页；建批等 hydration（networkidle + 2.5s）再点——这个等待本身就是一条 findings。
