# 计划写入和旧数据核对

## 升级顺序

1. 在准备升级的数据库上备份，并记录各账号的计划数及打卡数。确认迁移所需的用户表及外键类型与 001 一致。
2. 新库和存量库均按仓库标准流程执行 `npm run db:migrate`，确认 `schema_migrations` 已登记 `013_plan_operations.sql`，且 `SHOW CREATE TABLE plan_operations` 中的主键为 `(user_id, operation_id)`。迁移 013 只建表，不回填、去重或变更计划和打卡。该命令还会执行项目其他待应用的迁移，执行前请一并核对。
3. 先升级 API，再升级客户端。旧客户端可继续单条创建，不带请求标识的每次请求均按独立创建处理。新版客户端会为重试复用标识，同一账号同一标识若内容变化会返回 HTTP 409。收据只记录请求摘要及新计划 ID，保留收据才能在重试时防止重复写入。
4. 用测试账号核对同日同名的两项任务分别可见、可单独打卡。连续读取两次后确认计划 ID、打卡状态和实际用时保持一致。重复发送相同操作时，新增计划数只应计算一次。

## 核对同名旧记录

以下只读查询适用于 MySQL 8。将问号绑定到需要核对的账号 ID。结果包含旧版按名称归并时可能发生冲突的记录。不同时间、说明、预计用时和打卡历史都可能意味着独立计划。查询结果仅供核对。

```sql
WITH named AS (
  SELECT id, user_id, type, name, time, duration_minutes, scheduled_date,
         COUNT(*) OVER (
           PARTITION BY user_id, type,
                        IF(type = 'todo', scheduled_date, NULL),
                        BINARY REGEXP_REPLACE(name, '[[:space:]]+', '')
         ) AS same_name_count
    FROM plans
   WHERE user_id = ?
)
SELECT p.id, p.type, p.name, p.scheduled_date, p.time, p.duration_minutes,
       p.same_name_count, COUNT(c.id) AS check_rows,
       COALESCE(SUM(c.done), 0) AS done_count, SUM(c.actual_minutes) AS actual_minutes
  FROM named p
  LEFT JOIN checks c ON c.plan_id = p.id
 WHERE p.same_name_count > 1
 GROUP BY p.id, p.type, p.name, p.scheduled_date, p.time, p.duration_minutes, p.same_name_count
 ORDER BY p.type, p.scheduled_date, p.name, p.time, p.id;
```

同名记录默认全部保留。手动添加时，点击确认会单独创建，点击取消会保留表单，可修改或沿用原计划。速记默认跳过名称、提醒时间、说明和时长均相同的习惯，可勾选另建。此版本不提供自动合并，旧版本已删除的 ID 也无法由此迁移恢复。需要还原历史数据时请先核对独立备份，避免覆盖新打卡。不要在仍有旧版执行“读取时合并”的 API 实例上验证或写入同名记录。

## 批量替换与回退

速记默认仅追加。勾选清空后，可在最终确认前取消勾选或在确认框中取消，均不会删除任何记录。服务器只处理所选账号、本日、预览一致的未完成任务，保留习惯、已完成项和含历史打卡或实际用时的任务。遇到冲突会整批拒绝，需刷新后核对。确认提交后没有自动撤销。若响应丢失，在原会话使用相同内容重试。更换会话或重新载入前请先核对服务器结果。

回退客户端或 API 时保留新表和迁移登记。旧版 API 会在读取时合并同名记录，有丢失数据风险。应使用保留只读查询逻辑的版本，回退前在备份副本核对上述冲突报告。停止使用新端点不会撤销已提交的替换。
