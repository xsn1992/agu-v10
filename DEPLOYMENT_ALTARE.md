# ApexQuant 全天候量化系统 · Altare.gg 部署指南（Node.js 语言容器首选）

> **语言容器（Node.js）vs 操作系统（Ubuntu 24.04）结论**：
> 结合 Altare.gg 面板，「**编程语言 → Node.js**」是最省内存、最快捷、最贴合本系统架构的首选；仅当需要挂载 Swap 或部署 Nginx 反代时改选 `Ubuntu 24.04`。

---

## 方案一：Altare.gg「编程语言 → Node.js」部署（强烈推荐）

1. **创建实例**：在 Altare.gg「编程语言」中选择 **`Node.js`**（Node 22 LTS）。
2. **上传代码**：将项目除 `node_modules/` 和 `.git/` 外的源码打包上传并解压至容器根目录（或配置 Git 拉取）。
3. **设置启动参数与环境变量**：
   - 环境变量：`NODE_ENV=production`、`TZ=Asia/Shanghai`
   - 安装与构建（首次或更新代码后在 Console 执行一次）：
     ```bash
     npm install && npm run build
     ```
   - 启动命令（Startup Command）：
     ```bash
     npm start
     ```
   - `server.ts` 已自动兼容 Altare 分配的 `PORT` / `SERVER_PORT` 与默认 `3000` 端口，且内部时区显式锁定 `Asia/Shanghai`。
4. **开机核验**：启动后访问分配域名/端口，进入「策略总览」填写钉钉 / 飞书 / Webhook / 邮箱并点击「保存推送配置」与「发送测试推送」。交易日 **09:00–11:35 / 12:55–15:35** 将每 1 分钟自动刷新推送。

---

## 方案二：Altare.gg「Ubuntu 24.04」持久化系统部署（需 Swap / Nginx 时选用）

```bash
sudo timedatectl set-timezone Asia/Shanghai || ln -sf /usr/share/zoneinfo/Asia/Shanghai /etc/localtime
sudo apt-get update && sudo apt-get install -y curl git build-essential ca-certificates
if [ ! -f /swapfile ]; then
  sudo fallocate -l 1536M /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
  echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
fi
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs && sudo npm install -g pm2

cd /opt/apexquant
npm ci && npm run build
NODE_ENV=production TZ=Asia/Shanghai PORT=3000 pm2 start npx --name "apexquant" -- tsx server.ts
pm2 save && pm2 startup
```
