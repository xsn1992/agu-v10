# AV10 独立盲测与 `<15%` 回撤扫参指南

为了完全不影响现有 `AV10` 实盘推送（`apexquant-auto.yml` 与 `v10LiveHistory.json`），扫参脚本和工作流已完全隔离：

- 脚本：`scripts/auditUniverseSweep.ts`（不修改策略默认参数、不写 `v10LiveHistory.json`）
- 工作流：`.github/workflows/av10-audit-sweep.yml`（仅 `workflow_dispatch` 手动触发，无定时任务）

## 一、建立独立扫参仓库（3 步，与原 `AV10` 完全隔离）

1. 先用 GitHub 按钮把当前代码推送到你的 GitHub（或从原 `AV10` 仓库新建一个独立 **Public** 仓库，如 `AV10-Audit`，Public 仓库享受 **4 vCPU / 16 GB 内存、免费不限分钟数**）。
2. 在新仓库 `AV10-Audit` 里打开 **Actions → AV10 Zero-Lookahead Live Push → 右上角 `...` → Disable workflow**（避免新仓库和原 `AV10` 重复推送实盘消息）。
3. （可选）如果你希望扫完自动把 Top 5 摘要推到手机，在新仓库 **Settings → Secrets and variables → Actions** 添加 `PUSH_DINGTALK_WEBHOOK`（关键词默认 `V10`）。

## 二、启动扫参

打开新仓库 **`Actions` → `AV10 Zero-Bias Audit & Sweep` → `Run workflow`**：

- `use_minute_exec`：默认 `false`（纯日线撮合，4 分片并行约 15–25 分钟出结果）；选中 `true` 则启用真实分钟级分片（更贴近实盘，耗时更长）。
- `enable_dingtalk`：默认 `true`（未配置 Secret 时会自动跳过，不会报错）。
- `commit_results_branch`：默认 `true`（自动把最新报告写入独立的 `audit-results` 分支，不会碰 `main` 分支）。

## 三、扫完后在哪里看结果（4 种方式）

1. **直接看网页表格（最快）**：打开这次运行的 GitHub Actions 页面，滚到 **`Summary`** 区域，即可直接看到：
   - 样本池与幸存者偏差审计表（`BASE_462` / `EXTRA_800` / `COMBINED_1262` / `ETFS_927`）
   - 照妖镜对比表（`1262` / `BASE_462` / `EXTRA_800` / 无 `MAX(20)`）
   - `EXTRA_800` 盲测 Calmar Top 12
   - 低回撤前沿（`<= 15.5%`）
   - 全部候选完整明细
2. **在线永久查看最新报告**：切换到新仓库的 **`audit-results`** 分支，首页 `README.md` 就是完整 Markdown 报告，`audit-results/sweep_results.csv` 可直接用 Excel/在线查看。
3. **下载原始文件**：在 Actions 运行页底部 **`Artifacts`** 下载 **`av10-audit-report`**（保留 90 天），包含 `REPORT.md`、`sweep_results.csv`、`sweep_results.json`、`audit-meta.json`。
4. **手机钉钉通知**：如配置了 `PUSH_DINGTALK_WEBHOOK`，合并完成后会自动推送 `EXTRA_800` Calmar Top 5 与低回撤命中数。
