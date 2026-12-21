export const GITHUB_CLOUDFLARE_DEPLOYMENT_MARKDOWN = `# ApexQuant V9 零服务器免费全自动方案 · GitHub Actions 时区/定时与邮箱告警详细教程

> **核心结论（免折腾直接跑）**：
> - 如果您只需要 **每个交易日自动按中国时区跑 V9 (¥10万专注实盘Alpha) 策略 + 每次买卖及时邮件推送提醒**，**直接用「纯 GitHub Actions」即可**！仓库已内置好 \`.github/workflows/apexquant-auto.yml\` 与 \`scripts/runGithubLivePush.ts\`。
> - **关于运行频率选择（1 分钟 vs 5 分钟）**：
>   - **GitHub Actions 官方 \`cron\` 语法硬性限制最小间隔为每 5 分钟**；同时工作流采用 **错峰分钟偏移（\`2,7,12,...,57\`）** 避开整点/半点排队高峰，以 **5 分钟K线（5m）** 检测成交与调仓信号并按 ¥10万 实盘本金独立推送邮件（支持延迟补抓前序未推送成交），私有仓库每月约消耗 **1,380 分钟**（低于 GitHub 2,000 分钟免费额度）。
>   - 如果您强制要求 **严格每 1 分钟精准不延迟触发** 并保留在线看盘控制台，可再用 **Cloudflare Workers 1 分钟 Cron** 唤醒 Altare.gg / Hugging Face Spaces / Cloud Run 容器（内置 45 秒防抖与 429 自动退避，见下方方案 B）。

---

## 一、方案 A：纯 GitHub Actions + 邮箱实时推送（最省心 · 强烈推荐）

### 1. 中国时区（\`Asia/Shanghai\` UTC+8）与运行时间表
GitHub Actions 服务器默认采用 UTC+0 时间，因此工作流已做好两重时区对齐：
- **代码运行时环境变量**：\`TZ: Asia/Shanghai\`（所有日志、交易日期、开收盘阶段与止损触发均严格使用北京时间）。
- **准确映射的北京时间错峰运行时段（每周一至周五 \`09:27–11:32\` 与 \`12:57–15:32\`，每 5 分钟）**：
  - 早盘 \`09:27–11:32 CST\` → UTC \`01:27–01:57\`（\`27,32,...,57 1 * * 1-5\`）、\`02:02–02:57\`（\`2,7,...,57 2 * * 1-5\`）及 \`03:02–03:32\`（\`2,7,...,32 3 * * 1-5\`）
  - 午盘 \`12:57–15:32 CST\` → UTC \`04:57\`（\`57 4 * * 1-5\`）、\`05:02–06:57\`（\`2,7,...,57 5/6 * * 1-5\`）、\`07:02–07:32\`（\`2,7,...,32 7 * * 1-5\`）
  - 收盘清算汇总（真实东八区 \`15:05–16:30 CST\` 自动触发，不受 GitHub 队列延迟误判）：同步完整收盘日线并发送当日持仓/盈亏汇总
  - **午间 \`11:36–12:54 CST\` 及周末自动跳过**，仅在调度延迟时于 \`11:36–12:00\` / \`15:36–16:30 CST\` 自动补抓补推。

### 2. 邮件实时推送机制（每笔成交按 ¥10万 实盘本金独立即时推送）
工作流运行 **v9.0 10万专注实盘Alpha** 时，\`server/pushService.ts\` 与 \`actions/cache\` 会协同确保：
- **开盘前 09:00–09:34 CST**：若存在今日 \`09:36–10:05\` 待执行 BUY / SELL TWAP 调仓指令，**立刻发送开盘执行清单邮件**；
- **盘中实时 09:35–11:35 / 12:55–14:49 CST**：一旦实时行情触发止损（SL）、盘中止盈（TP）或开盘实际成交确认，**按 ¥10万 实盘本金换算股数与成交金额后每笔成交独立发送一封邮件**（含买卖标的、成交金额、仓位占比、盈亏情况、买卖时间）；
- **尾盘与收盘 14:48–16:30 CST**：生成下一交易日最新调仓指令时**立即发送预告清单邮件**，并自动补抓前序遗漏信号；
- **全天候去重记忆**：同一笔成交或同方向同目标仓位指令通过 \`dispatchedKeys\` 缓存去重，**既不错过任何一笔买卖，也绝不重复轰炸**。

### 3. 四步配置流程

#### 第一步：上传本系统代码到您的 GitHub 私有仓库
- 在 GitHub 新建一个 **Private（私有）仓库**（推荐，每月免费 2,000 分钟，且代码私密）。
- 将完整源码推送至 \`main\` 分支（确保包含 \`.github/workflows/apexquant-auto.yml\` 与 \`scripts/runGithubLivePush.ts\`）。

#### 第二步：配置邮箱 SMTP Secrets（Gmail / QQ邮箱二选一）
打开仓库 → **\`Settings\`** → **\`Secrets and variables\`** → **\`Actions\`** → **\`New repository secret\`**，逐一新增：

- **以 Gmail 邮箱推送为例（如推送至您的 Gmail）：**
  1. 先到 Google 账号页面启用 **两步验证（2-Step Verification）** → 搜索 **「应用专用密码 (App Passwords)」** → 生成一个 16 位密码（去掉空格）。
  2. 添加以下 7 个 Secret：
     - \`PUSH_EMAIL_ENABLED\` = \`true\`
     - \`PUSH_SMTP_HOST\` = \`smtp.gmail.com\`
     - \`PUSH_SMTP_PORT\` = \`465\`
     - \`PUSH_SMTP_SECURE\` = \`true\`
     - \`PUSH_SMTP_USER\` = 您的发件 Gmail 邮箱（例如 \`your_account@gmail.com\`）
     - \`PUSH_SMTP_PASS\` = 上一步生成的 **16 位 Google 应用专用密码**
     - \`PUSH_EMAIL_TO\` = 接收交易告警的目标邮箱
- **若改用 QQ 邮箱 / 163 邮箱推送：**
  - QQ 邮箱：\`PUSH_SMTP_HOST\` = \`smtp.qq.com\`，\`PUSH_SMTP_PORT\` = \`465\`，\`PUSH_SMTP_USER\` = QQ 邮箱，\`PUSH_SMTP_PASS\` = QQ 邮箱 POP3/SMTP 授权码。
  - 163 邮箱：\`PUSH_SMTP_HOST\` = \`smtp.163.com\`，\`PUSH_SMTP_PORT\` = \`465\`，\`PUSH_SMTP_PASS\` = 163 客户端授权密码。
- （可选）若同时需要钉钉 / 飞书群通知，可追加 \`PUSH_DINGTALK_ENABLED\`、\`PUSH_DINGTALK_WEBHOOK\`、\`PUSH_DINGTALK_SECRET\` 或 \`PUSH_FEISHU_*\`。

#### 第三步：手动运行一次立即验证收信
1. 打开 GitHub 仓库顶部 **\`Actions\`** 标签页。
2. 左侧选择 **\`ApexQuant V8 Auto Signal & Email Push\`**（首次从 Fork 导入需点一次绿色 \`I understand my workflows, go ahead and enable them\`）。
3. 点击右侧 **\`Run workflow\`** → 保持勾选 \`Force send a test/summary message\` → 点击运行。
4. 约 25 秒跑完后，您的收件箱就会收到 **\`[测试推送] ApexQuant v8.0 旗舰多引擎Alpha\`** HTML + 纯文本对照测试邮件！

---

## 二、方案 B：Cloudflare Workers 每 1 分钟高精度定时器（需配合 Web 服务）

### 为什么后端不能直接放进 Cloudflare Workers？
- Cloudflare 免费版 Worker 单次 HTTP 请求 **CPU 上限仅 10ms、内存 128MB**；而 V8 需要加载并演算 11 年全量 ETF + 个股矩阵回测（单次全算约 5~8 秒），无法直接放进 Worker 本体。
- **最佳实践**：将本 Node.js 全栈服务托管在 **Altare.gg / Hugging Face Spaces / Google Cloud Run**，再用 **Cloudflare Workers Cron**（免费 10 万次/天）严格每 1 分钟调用 \`POST https://您的公网域名/api/live-sync\`，即可获得 **1 分钟零延迟触发 + 在线网页图表控制台**：

\`\`\`javascript
export default {
  async scheduled(event, env, ctx) {
    const TARGET_BASE_URL = "https://您的Web服务公网域名";
    const resp = await fetch(\`\${TARGET_BASE_URL}/api/live-sync\`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}"
    });
    console.log("Live sync status:", resp.status);
  },
  async fetch() {
    return new Response("ApexQuant Cloudflare 1-min Cron Trigger is active.");
  }
};
\`\`\`

Cloudflare Cron 触发器配置（UTC 时间对应北京时间 \`09:00–11:35\` & \`12:55–15:35\`）：
\`\`\`text
*/1 1-2 * * 1-5
0-35/1 3 * * 1-5
55-59/1 4 * * 1-5
*/1 5-6 * * 1-5
0-35/1 7 * * 1-5
\`\`\`

---

## 三、方案对比与选型建议

| 方案 | 是否需信用卡 | 网页看图 | 触发精度 | 推荐场景 |
| :--- | :--- | :--- | :--- | :--- |
| **纯 GitHub Actions（已内置）** | ❌ 不需要 | 无（邮件/群推送） | **每 5 分钟**（免费 2,000 分/月） | **按 V8 开盘/收盘信号自动邮箱推送，零服务器最省事** |
| **Hugging Face / Altare + Cloudflare Cron** | ❌ 不需要 | ✅ 完整网页控制台 | **严格每 1 分钟** | 既要在手机/电脑随时看盘，又要每分钟毫秒级盯盘 |
| **Google Cloud Run + Cloud Scheduler** | ✅ 需外币卡验证 | ✅ 完整网页控制台 | **严格每 1 分钟** | 已有 GCP 账号，追求云原生高可用 |
`;

export const CLOUD_RUN_DEPLOYMENT_MARKDOWN = `# ApexQuant V8 全天候量化系统 · Google Cloud Run + Cloud Scheduler 免费自动运行教程

> **结论：完全可以实现！**
> ApexQuant 后端为无状态 Express 服务，已内置 \`PORT\` 自适应（\`process.env.PORT || 3000\`）与上海东八区时区判定（\`Asia/Shanghai\`）。
> 通过 **「Google Cloud Run + Cloud Scheduler（绑定 Asia/Shanghai 1 分钟唤醒 \`/api/live-sync\`）+ \`PUSH_*\` 环境变量」** 即可实现 **零自建服务器、全自动分钟级实盘买卖邮件推送**，且完整落入 GCP 永久免费额度（Always Free）区间！

---

## 一、部署前必知的两项 Cloud Run 架构适配（本代码已全部内置）

1. **用 Cloud Scheduler 接管交易时段 1 分钟唤醒**：
   - \`server.ts\` 已放行 \`app.all('/api/live-sync')\`（同时支持 \`GET\` / \`POST\`）。
   - 交易日（周一至周五）北京时间 **\`09:00–11:35\` 与 \`12:55–15:35\`** 内每 1 分钟由 Cloud Scheduler 发起 HTTP 请求到 \`https://你的服务域名/api/live-sync\`，Cloud Run 会自动唤醒、拉取腾讯/新浪实时批量行情并发送买卖通知邮件；收盘后缩容为 0，**不消耗任何闲置费用**。
2. **用环境变量（\`PUSH_*\`）持久化邮箱与推送密钥**：
   - 由于 Cloud Run 重启会重置容器磁盘，建议直接通过环境变量注入 \`PUSH_EMAIL_ENABLED\`、\`PUSH_SMTP_*\` 等参数。

---

## 二、手把手部署步骤

### 第一步：在项目根目录添加 \`Dockerfile\`
\`\`\`dockerfile
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
ENV TZ=Asia/Shanghai
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build
EXPOSE 8080
CMD ["npm", "start"]
\`\`\`

### 第二步：部署到 Cloud Run 并注入邮箱环境变量
\`\`\`bash
gcloud services enable run.googleapis.com cloudbuild.googleapis.com cloudscheduler.googleapis.com

gcloud run deploy apexquant \\
  --source . \\
  --region us-west1 \\
  --allow-unauthenticated \\
  --memory 1Gi \\
  --min-instances 0 \\
  --max-instances 1 \\
  --timeout 120 \\
  --set-env-vars "NODE_ENV=production,TZ=Asia/Shanghai,PUSH_AUTO_REFRESH=true,PUSH_EMAIL_ENABLED=true,PUSH_SMTP_HOST=smtp.qq.com,PUSH_SMTP_PORT=465,PUSH_SMTP_SECURE=true,PUSH_SMTP_USER=发件邮箱,PUSH_SMTP_PASS=SMTP授权码,PUSH_EMAIL_TO=收件邮箱"
\`\`\`

### 第三步：配置 Cloud Scheduler（精确绑定 \`Asia/Shanghai\` 中国时区）
\`\`\`bash
SERVICE_URL="https://你的CloudRun服务域名"

# 1) 周一至周五 09:00-11:35 & 12:55-15:35 每 1 分钟精确唤醒（接口内部自动精准拦截午休 11:36-12:54）
gcloud scheduler jobs create http apexquant-live-sync \\
  --location us-west1 \\
  --schedule "*/1 9-15 * * 1-5" \\
  --time-zone "Asia/Shanghai" \\
  --uri "\${SERVICE_URL}/api/live-sync" \\
  --http-method POST \\
  --headers "Content-Type=application/json" \\
  --message-body '{}'

# 2) 周一至周五 15:35 收盘同步日线 + ML 演进
gcloud scheduler jobs create http apexquant-daily-close \\
  --location us-west1 \\
  --schedule "35 15 * * 1-5" \\
  --time-zone "Asia/Shanghai" \\
  --uri "\${SERVICE_URL}/api/daily-run" \\
  --http-method POST \\
  --headers "Content-Type=application/json" \\
  --message-body '{}'
\`\`\`
`;

export const ALTARE_DEPLOYMENT_MARKDOWN = `# ApexQuant V8 全天候量化系统 · Altare.gg 服务器部署教程（Node.js 语言容器首选）

> **为什么直接选「编程语言 → Node.js」？**
> ApexQuant 全栈原生基于 Node.js + TypeScript，省去 Ubuntu 后台常驻开销且支持每 1 分钟精准守护进程，内置 \`TZ=Asia/Shanghai\`（东八区），即使宿主机在海外 UTC 时区也能精准在 **周一至周五 09:00–11:35 / 12:55–15:35** 自动触发实盘监视与买卖邮件推送。

---

## Altare.gg Node.js 容器部署 4 步指南

1. **创建实例**：选择 **编程语言 → Node.js 22**。
2. **上传/拉取代码**：绑定 Git 仓库 \`main\` 分支，或打包不含 \`node_modules/\` 的源码上传解压至容器目录。
3. **环境变量与启动命令**：
   - Install/Build Command：\`npm install && npm run build\`
   - Startup Command：\`npm start\`
   - Variables（含中国时区与 Gmail/QQ 邮件配置）：
     \`\`\`env
     NODE_ENV=production
     TZ=Asia/Shanghai
     PUSH_AUTO_REFRESH=true
     PUSH_EMAIL_ENABLED=true
     PUSH_SMTP_HOST=smtp.qq.com
     PUSH_SMTP_PORT=465
     PUSH_SMTP_SECURE=true
     PUSH_SMTP_USER=发件邮箱
     PUSH_SMTP_PASS=SMTP应用专用密码或授权码
     PUSH_EMAIL_TO=收件邮箱
     \`\`\`
4. **启动验收**：点击 Start 后打开面板，进入「实盘买卖自动推送接口」勾选通道点击「发送测试推送」，之后每个交易日 **09:00–11:35 / 12:55–15:35（午休 11:36–12:54 自动暂停）** 每 1 分钟自动盯盘并及时发送交易邮件。
`;

