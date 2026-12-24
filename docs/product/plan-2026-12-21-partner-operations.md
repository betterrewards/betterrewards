# 推广者运营五项功能：方案和架构

> **历史文档。** 记录当时的计划和结论，和现在的实现不一定一致。现状见 [Architecture](../ARCHITECTURE.md)
> 和 [Glossary](glossary.md)。

2026-12-21。五项：成交通知、推广者分组、导入推广者和客户、素材库、风险提示。

## 一、出发点

不照着别家的功能表做，先问每一项到底要解决什么：

| 功能 | 店主真正要的 | 由此得出的做法 |
|---|---|---|
| 成交通知 | 钱有变动时，在平时待的地方马上知道 | 事件只有一个来源（账本），投递只有一条管道（已有的 Webhook 投递表）。Slack 和 Discord 只是同一条管道的另一种消息格式 |
| 分组 | 一次改一批人的佣金 | 佣金条款多一层继承：个人 → 分组 → 项目。计算规则不变 |
| 导入 | 换平台时，旧链接继续有效，老客户继续算给原来的推广者，而且不多付 | 导入三样东西：人、推广码、客户归属。旧平台的佣金记录**不进账本** |
| 素材库 | 推广者拿来就能发，发出去带的是自己的链接 | 文案里的链接按推广者替换，图片可下载 |
| 风险提示 | 打款之前知道哪里不对劲，由自己决定 | 只给证据，不自动处罚。只用已有的数据算 |

### 不能破坏的规则

1. **账本只记录经支付渠道验证过的付款。** 导入不写 `commission_entries`，不造历史佣金。
2. **已经记下的佣金不变。** 改分组、改条款只影响以后的付款。
3. **通知和账本同进同退。** 事件和佣金在同一个数据库事务里写入：没记账就没通知，记了账就一定有。
4. **不自动处罚。** 风险提示不停用任何人，不扣佣金，也不拦打款。
5. **个人信息不进事件。** 事件只带编号和金额，和现有的 `payout.confirmed` 一致。推广者删除账号后，投递记录里不留名字。
6. **一个实例一家公司。** 不引入多租户，不加新的外部依赖服务，数据仍然只在 Postgres。

## 二、现状（写方案时核对过代码）

- `billing/ledger.ts` 的 `recordEarning` 和 `applyReversal` 是所有支付渠道写佣金的唯一入口。
- `services/webhooks.ts` 有投递表、签名、重试和防内网访问。界面上建的端点固定订阅全部事件，也不能删除。
- `services/terms.ts` 的 `loadPartnerTerms` 是计算佣金时读条款的唯一入口。
- `referrals.source` 已有 `manual` 这个值，但没有任何地方写它。
- `settings.legacyReferralParams` 已支持旧平台的链接参数，例如 `?ref=`。
- **现有的错误：** 推广者有单独佣金时，后台按单独佣金算，推广者门户和通过邮件却显示项目的默认佣金。分组会让这个问题更常见，必须一起修。

## 三、架构

```
支付渠道 ─▶ billing/ledger.ts ──┬─▶ commission_entries
                                └─▶ enqueueWebhookEvent（同一事务）
申请、打款、风险提示 ───────────────▶        │
                                             ▼
                                    webhook_deliveries ─▶ deliverDueWebhooks
                                                            ├ webhook：签名 JSON
                                                            ├ slack：渲染成消息
                                                            └ discord：渲染成消息

佣金条款 = 个人（partner_overrides）→ 分组（partner_groups）→ 项目（programs）
```

纯规则放 `packages/core`，先写单元测试。读写数据库放 `server/services`。界面只通过 `server/fns` 调用。

## 四、第 1 步：成交通知

### 事件

新增三个事件类型：

| 事件 | 什么时候 | `data` |
|---|---|---|
| `commission.created` | `recordEarning` 写入一笔佣金 | `entry_id`、`partner_id`、`partner_external_id`、`program_id`、`customer_id`、`first_sale`、`revenue {amount, currency}`、`commission {amount, currency}`、`available_at` |
| `commission.reversed` | `applyReversal` 冲回或作废，且 `eventId` 不为空 | `entry_id`（原佣金）、`partner_id`、`program_id`、`commission {amount, currency}`（负数）、`reason`（`refund` 或 `dispute`）、`full` |
| `partner.applied` | 新申请，或离开、被拒后重新申请，且状态是待审核 | `partner_id`、`program_id` |

- `revenue.currency` 是客户付款的货币，`commission.currency` 是佣金的货币。固定金额的佣金两者可能不同，不能混用。
- 时间一律是 Unix 秒，和 `payout.confirmed` 一致。
- 事件是提醒，不是对账数据。争议胜诉后佣金恢复，不另发事件。对账看账本。文档里写明。
- 写入事件后调用 `deliverWebhooksSoon`，不等 6 小时一次的定时任务。

### 目的地

`webhook_endpoints` 加两列：

- `kind`：`webhook`（默认）、`slack`、`discord`。
- `url_encrypted`：Slack 和 Discord 的完整地址。地址本身就是密钥，谁拿到都能往频道里发消息，所以用 `sealSecret` 加密保存。`url` 列对这两种只存打码后的样子。

规则：

- 只接受 `https://hooks.slack.com/services/…`、`https://discord.com/api/webhooks/…`（含 `discordapp.com`、`ptb.`、`canary.`）。按解析后的主机名和路径判断，不用字符串包含。
- Slack 和 Discord 只能订阅给人看的事件：上面三个、`payout.confirmed`、第 5 步的 `partner.flagged`。`*.updated` 永远不发到聊天里。
- 空的事件列表表示“这一类能收的全部事件”。
- 名字在**发送时**按编号查，不存进投递记录。
- 转义：Slack 转义 `&`、`<`、`>`。Discord 转义 Markdown，并带 `allowed_mentions: { parse: [] }`，防止推广者把名字改成 `@everyone`。内容不超过各平台上限。
- 消息用店主的语言，金额用现有的格式化函数，带一个指向后台对应页面的链接。
- 聊天请求不带签名头。解密失败时投递失败，错误写明需要重新连接，不泄露地址。
- Admin API 只管理 `webhook` 这一类，列表里不出现聊天目的地。

### 其他

- 投递记录现在从不清理。成交事件会让它快速增长，`maintenance` 任务删除 90 天前已结束的记录。
- 界面：Webhook 页改名“通知和 Webhook”，添加时选类型、选事件，可以删除端点（二次确认），测试按钮按类型发送示例消息。

## 五、第 2 步：推广者分组

### 数据

`partner_groups`：`id`、`program_id`、`name`、和 `partner_overrides` 相同的佣金列（都可空，空 = 用项目的）、时间列。约束照抄 `partner_overrides` 的检查；同一项目内名字不区分大小写唯一。

`partners.group_id` 可空。用复合外键 `(group_id, program_id) → partner_groups (id, program_id)`，由数据库保证分组和推广者属于同一个项目。删除分组时，服务先在同一事务里把成员移出。

- 一个推广者在一个项目里最多一个分组。允许多个就得回答“两个分组冲突听谁的”，没有好答案。
- 分组属于项目，因为它继承的是那个项目的条款。

### 计算

core 加纯函数 `layerOverrides(group, partner)`，按字段合并，个人优先。0% 是有效值，不等于“没设置”。`loadPartnerTerms` 返回合并后的 `override`，`planEarning` 不用改。

### 显示

- 服务端提供一个 `effectiveTerms`，推广者门户、入驻页里已加入的项目、通过邮件都用它，修掉第二节说的错误。公开的加入页和目录仍显示项目条款。
- 门户不显示分组名：名字是店主自己用的，可能写着“低质量”。

### 界面

- 推广者页加标签：推广者、分组、风险（第 5 步）。
- 分组页：新建、改名、改条款、删除、人数。保存和删除前写明“只影响以后的付款”。
- 推广者列表：按分组筛选；多选后批量移入分组（一次最多 500 个，必须同一项目）。
- 推广者详情：显示当前分组和最终生效的条款，每一项注明来自个人、分组还是项目。
- 把详情页 `OverrideCard` 的字段抽成共用组件，两处复用。

## 六、第 3 步：导入

### 导入什么

1. **推广者**：名字、邮箱、推广码（可多个）、外部编号、分组名、单独的佣金百分比。
2. **客户归属**：客户编号、属于哪个推广者（邮箱或推广码）、首次付款日期。

不导入旧佣金和旧打款。旧平台上没付清的钱在旧平台付清，页面上说明。

### 为什么要首次付款日期

`first_payment` 和 `fixed_months` 从客户的第一笔佣金算起。如果不知道客户以前付过款，“只算首次付款”的项目会再付一次，“12 个月”会重新算 12 个月。所以 `referrals` 加一列 `earned_since`，`recordEarning` 取它和账本里第一笔佣金中较早的那个。没有日期的行照样导入，但预览里明确写出有几行，并说明会当作新客户计算。

`listEntries` 的“续费”标记和 `first_sale` 也要考虑这一列。

### 流程

上传或粘贴 CSV → 对应列名 → 预览 → 确认导入。

- 列名自动猜，用户可以改。不声称支持某个平台的导出格式，因为没有验证过。
- 预览和导入用**同一个** `planImport`，导入时在事务里重新算一遍，不信任浏览器传回的预览结果。
- 每一行要么全部导入，要么不导入并给出行号和原因。正确的行照常导入，错误的行可以下载成 CSV。
- 可以重复执行：已有的推广者不改状态、不改名、不改佣金，只补缺少的推广码。已有归属的客户**绝不**改归属。
- 一次最多 2,000 行、1 MB。分批写入，不逐行查询。
- 推广码不区分大小写。和别人的码冲突、格式不对、文件内重复，都算错误。
- 客户编号按支付渠道拼成 `customer_key`，必须复用各渠道已有的函数，不自己拼。只支持 Stripe、Paddle、Polar、Creem、Dodo。
- 导入的推广者直接是已通过。项目有折扣时，折扣码逐个调用支付渠道创建，放进新队列 `promotion-code`，不在请求里做。
- 可选：填写旧链接的参数名（调用现有的 `addLegacyParams`）；给新导入的人发通过邮件，默认不勾选。
- 每次导入记一条审计日志，只记数量。

页面：`/admin/partners/import`，从推广者列表的“导入”按钮进入。

## 七、第 4 步：素材库

`program_materials`：`id`、`program_id`、`kind`（`image`、`text`、`link`）、`title`、`body`、`url`、图片的类型、大小、哈希、时间列，用检查约束保证每种类型的字段完整。图片字节放单独的 `program_material_files`，和 `brand_logos` 的理由一样：读列表时不带出图片。

- 文案支持 `{link}` 和 `{code}`，门户里换成推广者自己的。没有 `{link}` 的文案，复制时不自动加东西，但后台编辑时提醒。替换是纯函数，放在客户端安全的 `lib`。
- 链接类型是店主网站上的某个页面，门户给出带 `?via=` 的版本，复用现有的链接函数。必须和项目目标网址同一个网站（含子域名），否则推广者的点击记不上，保存时拒绝。
- 图片：PNG、JPEG、WebP，按文件头判断，最大 2 MB。每个项目最多 50 条素材。不接受 SVG。
- 图片接口 `/api/materials/$id`：店主、管理员，或在该项目里已通过的推广者可以读。其他人一律 404。响应头照抄 `api/partner-proofs/$id.ts`，可以用 `private` 缓存加 ETag。
- 现有的“推广说明”（`promoNotes`）保留，作为规则和说明；素材是可以直接发的内容。门户里说明在上，素材在下。
- 后台：项目页加标签“项目、素材”，页面 `/admin/materials`。侧边栏不加新项。

## 八、第 5 步：风险提示

### 提示的种类

| 种类 | 依据 | 触发条件 |
|---|---|---|
| `shared_payout` | 收款信息 | 两个不同账号的 PayPal、Wise 邮箱、银行账号或支付宝账号相同 |
| `disposable_email` | 邮箱域名 | 在一次性邮箱域名表里（CC0 许可，随代码保存，注明来源和日期） |
| `paid_search` | 点击的落地页网址 | 一个自然月内，至少 5 次非机器人点击带 `gclid`、`gbraid`、`wbraid`、`msclkid`，或 `utm_medium` 是 `cpc`、`ppc`、`paid_search` |
| `self_referral` | 已有的 `referral.self_blocked` 审计记录 | 一个自然月内至少 1 次 |

- 不用 `fbclid`：普通的 Facebook 帖子也带它。
- 收款信息是加密的。扫描时在内存里解密、规范化、比较，**不新存指纹**：不用回填，换密钥也不受影响，数据库泄露也不会多暴露什么。证据里只写对方的推广者编号，绝不写收款信息。
- `other` 类型和自由文本的收款信息不比较，格式不可靠。
- 这些是提示，不是结论：家人可能共用收款账号，店主也可能允许投广告。文案要这样写。

### 数据

`risk_flags`：`id`、`partner_id`、`kind`、`subject`、`status`（`open`、`dismissed`、`confirmed`、`cleared`）、`evidence`、`first_seen_at`、`last_seen_at`、`resolved_at`、`resolved_by`、`note`。`(partner_id, kind, subject)` 唯一。

`subject` 决定什么算同一件事：`shared_payout` 是对方的推广者账号，`disposable_email` 是域名，另外两种是月份。这样忽略过的提示不会再弹，换了人或到了下个月会重新提示。

- 新队列 `risk-sweep`，每 6 小时一次，和现有任务同一时间，不额外唤醒数据库。后台也可以点“立即检查”。
- 收款信息或邮箱改掉后，未处理的 `shared_payout`、`disposable_email` 自动变成 `cleared`。按月的两种不自动清除。
- 已删除的账号不检查，它们的提示随删除一起删掉。
- 新出现的提示发 `partner.flagged` 事件，`data` 只有 `flag_id`、`partner_id`、`program_id`、`kind`。

### 界面

- `/admin/partners/risk`：默认只看未处理的，每条写清楚证据和建议，操作是“忽略”（可写备注）和“停用推广者”（调用现有的 `setPartnerStatus`，提示变成 `confirmed`，二次确认）。
- 推广者详情页显示它的未处理提示。
- 打款页：待打款的人有未处理提示时，显示标记并链接过去。不拦截。

## 九、数据库迁移

每步一个迁移，都只加表、加列，不改旧数据，不锁大表。旧版本代码能在新结构上运行，托管实例逐个升级时不会出错。

## 十、怎么算完成

- core 的每条规则有单元测试；每个服务有真实 Postgres 的集成测试；每个新页面进入 `e2e/app`。
- 必测的反例：事务回滚后没有事件；重复投递同一笔付款只有一个事件；`@everyone` 不触发提醒；个人 0% 不被分组覆盖；跨项目移入分组被拒绝；客户重复导入不改归属；“只算首次付款”的老客户导入后不再付；别的项目的推广者读不到图片；收款信息不出现在提示、日志和事件里。
- 中英文文案齐全，390 和 1280 宽度都检查过，不横向溢出。
- `pnpm verify`、应用构建、`build:cf`、浏览器测试全部通过。

## 十一、不做

自动处罚、自动扣佣金、IP 或设备指纹、多级分组、按分组区分素材、视频素材、导入旧佣金、Slack 应用授权安装（用 Incoming Webhook 就够）。
