# 期权操作复盘记录工具

一个轻量的本地/在线网页工具，用来记录美股期权交易、补录平仓结果、填写复盘，并查看统计汇总。

## 已有功能

- 新增开仓记录
- 平仓更新与复盘分步处理
- 到期前 14 天 / 7 天 / 当天提醒
- Excel 历史记录导入
- 统计看板
- 批量处理工作台
  - 已过期未补完
  - 待补复盘

## 本地启动

```bash
npm start
```

默认地址：

```text
http://127.0.0.1:3000
```

## Excel 导入

页面内置导入入口，默认读取：

```text
/Users/ruifeng/Downloads/期权操作记录.xlsx
```

当前支持的工作表：

- `收租表`
- `做多表`

导入规则：

- 自动转换 Excel 日期为标准日期
- 自动去重
- 尽量保留原表里的历史盈亏、持有天数、ROC、年化 ROC
- 会把“只有复盘、没有交易字段”的单独复盘行挂到上一笔交易

## 数据存储

当前主存储为 SQLite：

```text
data/app.db
```

兼容旧版 JSON：

```text
data/trades.json
```

首次启动时，如果数据库为空且存在旧版 `trades.json`，服务会自动迁移历史数据到 SQLite。

## GitHub 发布

1. 初始化仓库

```bash
git init
git add .
git commit -m "feat: options review tool"
```

2. 推送到 GitHub

```bash
git remote add origin <your-repo-url>
git branch -M main
git push -u origin main
```

## GitHub Pages

如果你想直接使用 GitHub 的静态托管服务，请启用 `GitHub Pages` 并将发布目录指向：

```text
/docs
```

静态版入口位于：

```text
docs/index.html
```

GitHub Pages 版特点：

- 不依赖 Node 服务端
- 数据保存在当前浏览器 `localStorage`
- 支持浏览器内上传 Excel 导入
- 支持导出 JSON 备份
- 适合个人先在线使用

限制：

- 数据不会自动跨设备同步
- 清空浏览器数据后，本地记录会丢失
- 如果要跨设备共享，后续仍建议回到后端数据库方案

## 在线部署

项目已包含 [Render](https://render.com/) 的部署配置文件 `render.yaml`。

推荐方式：

1. 在 GitHub 创建仓库并推送代码
2. 登录 Render
3. 选择 `New +` -> `Blueprint`
4. 连接 GitHub 仓库
5. Render 会自动识别 `render.yaml` 并创建服务

部署完成后就可以通过公网 URL 访问。

## 持久化说明

当前项目已经从 JSON 文件升级到 SQLite，本地使用会更稳。

Render 配置已经默认挂载持久卷：

- 挂载目录：`/var/data`
- 数据库目录环境变量：`DATA_DIR=/var/data/options-review`

这样服务重建后，SQLite 数据库仍会保留在持久卷中。

注意：

- Render 持久卷不支持 `free` 套餐，所以 `render.yaml` 里使用的是 `starter`
- 如果后面要多实例扩展，建议再升级到 PostgreSQL 这类外部数据库

## 后续建议

- 增加账户维度和多策略标签
- 支持导出 Excel / CSV
- 增加图片复盘和截图附件
- 拆分 API 层，为微信小程序复用做准备
