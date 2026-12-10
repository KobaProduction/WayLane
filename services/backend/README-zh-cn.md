# WayLane Backend

项目所有者：**KobaProduction**。WayLane 是 Koba 基础设施的独立 VPN 管理面板，源自 PasarGuard Panel；保留原作者署名及 AGPL-3.0 许可义务。

**当前实现：** FastAPI 后端、基于 WSS 的 Agent/Node 控制、订阅管理、核心配置及 BlazeCore 集成。当前管理界面为本仓库 `services/frontend` 中的 React/TypeScript 应用；Vue 3 尚未实现。

**进行中：** BlazeCore 类型化编辑器、可复用预设、TLS 资源和 Stable 0.1.26 发布前的真实网络流量验收。WayLane 默认不依赖任何第三方商业 VPN Core；可选外部授权集成需要单独配置及验证。

来源和许可证请参见 [UPSTREAM.md](UPSTREAM.md) 与 [LICENSING.md](LICENSING.md)。
