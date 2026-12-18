// Comparison document for the adaptive editor column and table wrapping E2E suite (#121).
// Covers mixed CJK/English prose, a 9-column service table, a URL-only wrapping table,
// an unbroken inline-code scrolling table, a short TypeScript fence, and a closing paragraph.
// Text matches the prototype document used to select the column formula.

// 120 unbroken alphanumeric characters after the origin so the link can only wrap
// via `overflow-wrap: anywhere` rather than at slash or hyphen boundaries.
const LONG_URL = `https://example.com/${"a1b2c3d4e5f6".repeat(10)}`

// 92-character unbroken inline-code token so the table's min-content exceeds the
// 1280px (sidebar-open) column once cells use `overflow-wrap: break-word`, forcing
// horizontal scroll inside `.omd-block-body` while keeping the page scroller still.
const LONG_CODE_TOKEN =
  "GATEWAY_MIGRATION_IDEMPOTENCY_TOKEN_VERIFICATION_CHECKSUM_2026_12_18_PROD_CLUSTER_ALPHA_0001"

export const COLUMN_WIDTH_DOC: string = [
  "# 接口网关迁移方案",
  "",
  "本文记录 oh-my-md 团队把旧版网关迁移到新架构的过程。迁移目标是降低延迟、统一鉴权，并让每个服务都能独立发布。This section mixes English terms such as rate limiting, circuit breaker and observability, which is typical for technical notes written by Chinese developers.",
  "",
  "## 一、服务清单",
  "",
  "下表列出了需要迁移的核心服务，以及它们当前的负责人、状态和备注信息。",
  "",
  "| 服务名称 | 负责人 | 当前状态 | 日均请求量 | 平均延迟 | 依赖组件 | 上线窗口 | 回滚方案 | 备注说明 |",
  "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  "| 用户中心 user-center | 张三 | 已迁移 | 1,200 万 | 38 ms | Redis、MySQL | 周二 02:00–04:00 | 切回旧网关路由表 | 需要在迁移后两周内持续观察登录成功率和 token 刷新失败率 |",
  "| 订单服务 order-service | 李四 | 灰度中 | 860 万 | 52 ms | Kafka、PostgreSQL | 周四 01:00–03:00 | 按租户回退灰度比例 | 灰度比例 30%，回滚预案已演练两次，下一步扩大到 60% |",
  "| 支付网关 payment-gateway | 王五 | 未开始 | 420 万 | 95 ms | 第三方支付 SDK | 待定 | 双写对账后再切换 | 需要先完成证书轮换和签名算法升级，并与第三方确认回调地址 |",
  "| 搜索服务 search | 赵六 | 已迁移 | 2,300 万 | 120 ms | Elasticsearch | 周一 03:00–05:00 | 保留旧集群一周 | 冷启动时延较高，计划增加索引预热和查询缓存 |",
  "",
  "## 二、迁移步骤",
  "",
  "1. 在新网关中注册路由，并保持旧网关同时可用。",
  "2. 按 5% → 30% → 100% 的比例逐步切流，每一档至少观察 24 小时。",
  "3. 全量后保留旧网关一周，确认无异常再下线。",
  "",
  "```ts",
  "export function routeWeight(service: string, stage: number): number {",
  "  const stages = [0.05, 0.3, 1]",
  "  return stages[Math.min(stage, stages.length - 1)]",
  "}",
  "```",
  "",
  "## 三、长字段示例",
  "",
  "| 类型 | 长链接示例 | 适用场景说明 |",
  "| --- | --- | --- |",
  `| 长链接 | [${LONG_URL}](${LONG_URL}) | 链接应在单元格内换行 |`,
  "",
  "| 类型 | 长代码示例 | 适用场景说明 |",
  "| --- | --- | --- |",
  `| 长代码 | \`${LONG_CODE_TOKEN}\` | 超长代码在表格内横向滚动 |`,
  "",
  "迁移完成后，所有服务的鉴权都统一由网关处理，业务服务只需要读取请求头中的用户身份即可。",
  "",
].join("\n")
