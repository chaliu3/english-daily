# 30 天东南亚差旅英语每日自动训练系统

面向 **马尼拉（Manila）、胡志明市（Ho Chi Minh City）、曼谷（Bangkok）** 差旅场景的每日 15 分钟移动端实战训练系统。

## 目录结构

```text
yinyulianxiauto/
├── config.json                # 起始日期、总天数、Git 推送开关等配置
├── data/curriculum.json       # 30 天完整结构化课程库
├── docs/                      # 静态站点输出目录（用于 GitHub Pages /docs）
│   ├── index.html             # 总目录与本地打卡/收藏统计页
│   ├── days/day-01.html ...   # 每日训练单页（含往期侧滑抽屉）
│   ├── audio/day-01/ ...      # edge-tts 预合成的高质量 MP3 音频
│   └── assets/                # 移动端样式与交互脚本
├── templates/                 # Jinja2 页面模板
├── scripts/
│   ├── generate_daily.py      # 核心每日生成脚本（支持自动补跑与 Git 推送）
│   ├── setup_github.ps1       # 一键安装 Git 并绑定 GitHub 仓库脚本
│   ├── register_task.ps1      # 注册 Windows 每日 10:00 定时任务（含开机补跑）
│   └── preview_lan.py         # 局域网手机预览服务器（备用方案）
└── logs/                      # 每日运行日志
```

## 日常使用与管理命令

1. **手动触发生成当天课程（默认按 `config.json` 中 `start_date` 自动计算天数）**：
   ```powershell
   .\.venv\Scripts\python.exe scripts\generate_daily.py
   ```
2. **局域网手机临时预览（同一 Wi-Fi 下手机可直接访问）**：
   ```powershell
   .\.venv\Scripts\python.exe scripts\preview_lan.py
   ```
3. **绑定 GitHub Pages 仓库并登录推送（首次配置）**：
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\login_and_push.ps1
   ```
   按提示粘贴一次 GitHub Personal Access Token（保存进 Windows 凭据管理器，后续每日 10:00 自动静默推送不再询问密码）。
   推送后在 GitHub 仓库 `Settings -> Pages` 设置：
   - Source：`Deploy from a branch`
   - Branch：`main`，目录：`/docs`
   手机固定收藏地址：`https://chaliu3.github.io/english-daily/`
4. **注册 Windows 每日 10:00 定时任务（含开机补跑）**：
   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\register_task.ps1
   ```
