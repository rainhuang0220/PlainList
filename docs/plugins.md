# 插件订阅与运行

市场展示由数据库中的插件及版本清单提供。安装写入当前账号的 `user_plugins` 并更新下载统计。开关、偏好和卸载都限定在当前账号。API 不执行清单中的路径、仓库或启动脚本，启动和退出也不管理外部实例。卸载保留其他人的订阅、插件文件和运行中的服务。主题继续使用清单中的 CSS 变量。

## 从旧版升级

先在有权管理的环境核对已有实例、归属及端口。升级不会接管、清理或更新已有实例。原来的自动下载与 `WIDGET_UPDATE` 开关已移除。请由实例负责人单独管理需要的版本，在确认可用后再开放给用户。占用冲突需核对实例归属和清单地址，启动脚本会报告冲突并退出。

## Focus Bay

默认地址为使用者设备上的 `http://127.0.0.1:8800`。设备所有者可在仓库根目录用 `bash plugins/focus-bay/start.sh` 单独前台运行。首次运行需要 Python、依赖以及模型权重。自定义端口时需同步更新清单，地址限本机回环。新版面板会读取 `/plainlist-ready` 的公开插件标识，旧版服务需要一并更新。浏览器仍需允许本地网络访问和摄像头。仅打开面板时检查服务，不会在登录或安装时调用推理。桌面只给已核对的面板来源开放视频请求，关闭后撤回。麦克风及屏幕捕获保持禁用，系统相机权限仍由使用者决定。

## FishTime

macOS 桌面应用内置本机 FishTime。先在当前账号面板中明确开启，每 3 秒采样前台应用名称，按账号、按天异步写入本机。关闭面板后计时继续，可重新打开面板暂停或停止。退出、禁用或卸载时停止，重新登录后需再次开启。面板中的清除操作仅影响当前账号的新版计时记录和设置。旧的 fishtime-usage.json 无法确认所属账号，升级时不读取、不迁移、不删除。

Web 端使用 `/widget/fishtime/`，其中 `/widget/fishtime/api/` 转向后端。实例会采集运行设备的前台应用活动，只适合在明确授权的设备、受限的访问范围内使用。

| 能力 | 本机桌面 | Web 服务 |
| --- | --- | --- |
| 白名单 | 当前账号停止统计该应用，保留已有用量 | 同一服务的用户共享设置。停止采样，排除已有用量 |
| 限额 | 沿用分钟设置，达到后仅在面板标记，填 0 关闭标记 | 固定版本的 Python 后端按秒比较每日用量，由服务设备发出提醒。界面显示原值和实际单位，不自动换算历史配置 |
| AI 报告 | 不显示配置和报告，不提供密钥接口。首次启动当前账号的本机监测时，从该账号的 settings.json 移除旧 aiConfig | 配置存放在服务端。主动生成时，服务端向配置的模型服务发送用量，可导出报告 PNG |

面板隐藏时取消在途的状态及用量查询，恢复可见时立即刷新。面板的刷新与桌面计时开关独立。本机无图标请求。Python 服务按每批最多 4 个图标兼容旧接口，面板在内存中缓存命中和空结果。若服务在状态中的 `capabilities.icons` 返回 `"batch"`，面板改为向 `api/icons` 提交每批至多 32 个应用名的 `{"names":[...]}`，按名称读取 PNG 数据 URI 或 null。服务可通过 `capabilities.aiReports: false` 隐藏报告功能。

在自有开发环境中准备已审核的 `data/widgets/fishtime` 子模块。旧子模块的 `start.sh` 可能干预其他进程，请直接分开运行后端和前端。后端在子模块根目录运行。

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r backend/requirements.txt
.venv/bin/uvicorn backend.main:app --host 127.0.0.1 --port 8000
```

### 构建两个宿主的前端

在 PlainList 根目录运行。构建器核对子模块提交 `16e59703d2d30ca69202652f3601d41a8076ca01`，只从该提交归档源码，在临时目录应用 [Dashboard 补丁](../apps/web/scripts/fishtime/dashboard.patch) 和 [轮询逻辑](../apps/web/scripts/fishtime/dashboard.js)，复制预装依赖后用 Vite 构建。若依赖尚未准备，可在独立的 FishTime 检出目录中执行 `npm ci --prefix frontend`，再把该目录路径作为构建脚本第二个参数。第三个参数可指定独立输出目录。

```bash
node apps/web/scripts/build-fishtime.cjs electron
node apps/web/scripts/build-fishtime.cjs web
FISHTIME_WEB_DIST="$PWD/.runtime/fishtime-web" node --test apps/web/scripts/fishtime-browser.test.cjs
```

桌面产物随仓库的 `apps/web/electron/fishtime-web` 分发。Web 产物默认生成在 `.runtime/fishtime-web`，使用 `/widget/fishtime/` 作为资源前缀。开发预览可用 `data/widgets/fishtime/frontend/node_modules/.bin/vite preview --outDir .runtime/fishtime-web --port 5174 --host 127.0.0.1 --strictPort`。浏览器测试拦截全部请求，仅使用模拟数据。

本地开发代理见 [vite.config.ts](../apps/web/vite.config.ts)。面板在同源或本机部署时检查 `api/status`。服务恢复后点「重新连接」即可。其他外部或静态插件直接加载其清单中的 iframe 地址。
