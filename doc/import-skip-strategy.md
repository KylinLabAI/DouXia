# Import Skip Strategy — 增量导入优化

## 背景

DouXia 支持从多个 AI 聊天平台导入对话（Doubao、Yuanbao、DeepSeek、ChatGPT 等）。用户可能有几百个对话，全量导入耗时太长，需要增量导入：只导入新增或有变化的对话，跳过未改变的。

## 核心问题：update_time 不可靠

实测发现，平台 API 返回的 `update_time` **不一定在新消息发送后更新**。

以 Doubao 为例：
- `/im/chain/recent_conv`（cmd:3200）返回的 conversation 对象**不包含 `update_time` 字段**
- 侧边栏 React Fiber 里的 `update_time` 是页面加载时的快照，**不会因为当前会话中新发的消息而更新**
- 即使重启 app 重新加载页面，服务端返回的 `update_time` 仍可能是旧值

**结论：不能依赖 `update_time` 判断对话是否有新消息。**

## 最终策略：侧边栏顺序 + 消息数校验

### 原则

1. **侧边栏顺序即优先级** — 所有主流 AI 聊天平台的侧边栏列表都是**最近活跃的在前**，这个顺序由平台 UX 保证，比任何 API 字段都可靠
2. **消息数是变化的唯一可靠指标** — 对话有新消息 ↔ 消息总数增加
3. **第一个未变化的对话 = 安全终止点** — 侧边栏顺序保证它后面的所有对话更旧，也不会有新消息

### 算法

```
conversations = 获取侧边栏对话列表（保持原始顺序，不排序）

for each conversation in conversations:
    existing = DB.find(conversation.id)

    if existing 不存在 or existing.message_count == 0:
        → 全量导入（新对话）
        continue

    if existing 数据损坏（如所有消息 role 相同）:
        → 全量重新导入
        continue

    api_max_index = 快速 API 调用（limit=1，取最新一条消息的 index_in_conv）

    if api_max_index > existing.max_msg_index:
        → 有新消息，重新导入（同时更新 max_msg_index）
        continue
    else:
        → max_index 一致，对话未变化
        → 后面的对话更旧，也不会有变化 → break
```

**注意：** `index_in_conv` ≠ 消息数量。Doubao 的消息索引有间隔（系统消息、重新生成、删除等），所以必须 **index 对 index 比较**，不能用 `message_count` 对比 `index_in_conv`。DB 需要额外存储 `max_msg_index` 字段。

### 性能分析

| 场景 | API 调用次数 | 说明 |
|------|------------|------|
| 无新消息 | 1 次 | 第 1 个对话 limit=1 查询，匹配 → break |
| 前 3 个有新消息 | 4 次 | 3 次 limit=1 发现变化 + 第 4 个匹配 → break |
| 全部都是新对话 | N 次 | 每个都是新的，无法 break（首次导入） |

每次 limit=1 的 API 请求只传输 1 条消息元数据，开销极小。

### 与 update_time 策略的对比

| 维度 | update_time 策略 | 消息数策略（当前） |
|------|-----------------|-------------------|
| 可靠性 | ❌ 平台 API 不一定更新 | ✅ 消息数只增不减 |
| 侧边栏依赖 | 需要 sort，覆盖原始顺序 | 保持原始顺序，利用平台 UX |
| 额外开销 | 无 | 每个已有对话 1 次 limit=1 请求 |
| break 安全性 | ❌ 排序依据不可靠 | ✅ 基于平台侧边栏顺序保证 |

## 适用范围

此策略适用于所有满足以下条件的 AI 聊天平台：

1. **侧边栏按最近活跃排序** — Doubao ✅ / Yuanbao ✅ / DeepSeek ✅ / ChatGPT ✅
2. **有 API 可查询单个对话的消息数或最新消息 index** — 不需要下载全部消息
3. **消息只增不删**（或删除是极少见的操作，可忽略）

如果某平台能提供**可靠的 `update_time`**，可以作为 message count 检查之前的快速预判：
- `update_time` 不同 → 直接 rescrape（省掉 limit=1 请求）
- `update_time` 相同 → 仍需 message count 校验（防止 update_time 不更新的情况）

## 实现参考

- Doubao: `src/main/ipc.ts` — `capture:import-all` handler
- 快速查询 API: `/im/chain/single`（cmd:3100），`limit: 1`，取 `index_in_conv` 最大值
