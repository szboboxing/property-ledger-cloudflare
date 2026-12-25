# 物业管理台账 · Cloudflare 版 Property Ledger Cloudflare

> 房东的自动记账员，跑在 Cloudflare 免费额度上：**部署一次，全球可访问，0 元服务器**。
> Workers（计算）+ D1（SQLite 数据库）+ R2（收款码图片存储）。

- 在线演示：**https://wuye.boboxing.eu.org**（管理员账号见下方部署步骤，登录后请改密）
- 同系列：[property-ledger-php](https://github.com/szboboxing/property-ledger-php)（PHP + MySQL，免费虚拟主机）｜ [property-ledger](https://github.com/szboboxing/property-ledger)（Docker 版，Blazor + PostgreSQL）｜ [property-ledger-html](https://github.com/szboboxing/property-ledger-html)（单文件 HTML 版，100% 本地）
- 🎁 欢迎访问个人站点 **[szjack.pages.dev](https://szjack.pages.dev)** 有彩蛋哦~

---

## 这是什么

为 **包租公/包租婆/二房东/物业管家** 设计的轻量收租台账，把「签合同 → 每月出账 → 催租收款 → 押金管理 → 经验沉淀」整条链路搬进浏览器。

Cloudflare 版是同系列的第 4 种部署形态：

| | Docker 版 | HTML 版 | PHP 版 | **本版（Cloudflare）** |
|---|---|---|---|---|
| 安装难度 | 需 Docker | 零安装 | 传文件即装 | **5 条命令部署** |
| 数据位置 | 服务器 PostgreSQL | 本机浏览器 | 自己的 MySQL | **Cloudflare D1 + R2** |
| 跨设备访问 | ✅ | ❌（单机） | ✅ | ✅ |
| 服务器成本 | 需常驻机器 | 零 | 免费虚拟主机 | **Cloudflare 免费额度（0 元）** |

## 功能清单

- **房产管理**：多物业、多房间，面积/默认租金/归档状态
- **租客档案**：电话、证件、备注
- **租约全周期**：起租/到期、房屋押金与水电押金分开、付款日、月付/季付、租金递增、生效/失效状态
- **账单自动化**：按周期自动生成（账期从起租日顺延）、逾期天数实时计算、杂费明细、手工补录、账单图片（自带收款码，居中显示）
- **收款管理**：部分收款/批量结清、多种收款方式、收款记录留痕
- **经验库**：签约、退租经验按租约沉淀（富文本编辑：标题 / 加粗 / 列表 / 引用 / 链接）；内容经服务端 + 渲染端双重白名单清洗（DOMParser 独立文档解析），杜绝存储型 XSS
- **多用户与权限**：管理员/普通用户、功能授权、停用账号、改密
- **报表**：按物业 → 按月份汇总，12 个月翻页
- **数据安全**：JSON 快照备份与恢复（与 HTML 版/PHP 版备份格式互通）

## 技术架构

```
浏览器（public/index.html，原生 JS 单页，无框架）
        │  fetch REST  JSON
        ▼
src/index.js（Cloudflare Workers 单文件路由：16 个 action）
        │                │
        ▼                ▼
Cloudflare D1        Cloudflare R2
（SQLite：业务数据）   （收款码原图）
```

- 会话：HMAC 签名 Cookie（HttpOnly + SameSite=Lax，30 天）
- 密码：PBKDF2-SHA256（60000 轮，与 HTML 版格式互通）
- 安全：参数化 SQL、登录失败限流（10 次/10 分钟）、CSP/安全响应头

## 部署（约 5 分钟，全部免费）

前置：一个 Cloudflare 账号 + 本机 [Node.js](https://nodejs.org) 20+。

```bash
# 1. 安装依赖
npm install

# 2. 登录 Cloudflare（浏览器授权）
npx wrangler login

# 3. 创建 D1 数据库，记下返回的 database_id
npx wrangler d1 create property-ledger

# 4. 创建 R2 存储桶
npx wrangler r2 bucket create property-ledger-assets

# 5. 把 database_id 填进 wrangler.jsonc（替换 "把这里替换成你的 D1 database_id"）

# 6. 建表 + 写入默认管理员（admin / admin123）
npx wrangler d1 execute property-ledger --remote --file=./schema.sql
npx wrangler d1 execute property-ledger --remote --file=./seed.sql

# 7. 设置会话签名密钥（任意随机长字符串）
npx wrangler secret put SESSION_SECRET

# 8. 部署
npx wrangler deploy
```

部署完成后会输出 `https://property-ledger.<你的子域>.workers.dev`；国内访问 workers.dev 可能被污染，建议在 Cloudflare 控制台给你的 Worker 绑定自有域名（Workers & Pages → property-ledger → Settings → Domains & Routes → Add Custom Domain）。

> 注意：`seed.sql` 创建的默认管理员为 **admin / admin123**，登录后请立即到「设置 → 修改密码」改掉。

## 文件说明

| 文件 | 作用 |
|---|---|
| `public/index.html` | 前端单页应用（含登录页） |
| `src/index.js` | Workers 后端单文件路由（鉴权 / CRUD / 备份 / R2 上传） |
| `schema.sql` | D1（SQLite）表结构 |
| `seed.sql` | 默认管理员（admin / admin123） |
| `wrangler.jsonc` | Cloudflare 资源绑定配置 |
| `.dev.vars.example` | 本地开发环境变量模板 |

## 数据备份与迁移

登录后进入「设置 → 💾 数据备份与恢复」：

- **页面 JSON 快照（推荐）**：物业/房间/租客/租约/账单/杂费/收款/经验/账号/设置全部打包下载，格式与 HTML 版、PHP 版**完全互通**，三边可互相导入
- **数据库层面**：`npx wrangler d1 export property-ledger --remote` 一行命令导出 .sql

迁移流程：旧站点导出 JSON → 新部署跑完上面 8 步 → 登录新站点「从备份恢复」选择 JSON 即可。

> 从 PHP 版导入的备份中，bcrypt 密码哈希会被自动重置为随机临时密码并弹窗提示；HTML 版（PBKDF2）备份完全兼容，无需任何处理。

## 安全建议

- 登录后立即修改默认密码
- `SESSION_SECRET` 用足够长的随机串（`openssl rand -hex 32` 生成一个）
- 为站点绑定自定义域名后，Cloudflare 自动提供 HTTPS

## 同版本四端对照

| | Docker 版 | HTML 版 | PHP 版 | **Cloudflare 版** |
|---|---|---|---|---|
| 数据 | PostgreSQL | 本地 IndexedDB | MySQL | **D1 + R2** |
| 服务器成本 | 常驻机器 | 0 | 免费虚拟主机 | **0（Cloudflare 免费额度）** |
| 适合场景 | NAS/重度使用 | 单机、隐私优先 | 传统主机党 | **不想买服务器又想跨设备** |

---

物业管理台账 · MIT License