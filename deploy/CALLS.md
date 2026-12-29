# 语音 / 视频通话部署说明

通话功能只在 `feature/calls` 分支上，确认完成后才合并、部署。

## 组成

- 前端：`baileys-voip` 引擎（4 MB WASM，首次通话或页面空闲时按需加载）+ Web Audio / WebCodecs 采集播放。
- 后端：`MD.Message.Client` 的 `/ws/udp-relay`（UDP 中转网关），`dotnet publish` 时随服务一起发布，无需额外运行时。
- 前置服务：`server.py` 已把 `/ws/` 前缀转发到后端，不需要改动。

## 部署步骤

1. 正常执行 `bash deploy/deploy.sh`（会同时发布后端，`/ws/udp-relay` 随之生效）。
2. 服务器出站 UDP 必须可用（目标为 WhatsApp 媒体中继的 3478 / 3480 端口）。
3. 验证：登录后打开 `wss://<站点>/ws/udp-relay?token=…&session=…`，发送 `{"t":"open","ip":"1.1.1.1","port":3478}`，
   应收到 `{"t":"open","ok":true}`（网关只做握手，不会真的转发到该地址以外的主机）。

## 必须启用 HTTPS

浏览器只在安全上下文（HTTPS 或 localhost）下开放 `getUserMedia`。当前线上是 `http://8.218.183.79/`，
通话按钮会被自动隐藏、接听时提示“通话需要 HTTPS”。可选方案：

- 公网 IP 证书：Let's Encrypt 近期已开始为公网 IPv4 签发短期证书（ACME `shortlived` 配置，有效期很短、必须自动续期，
  以官方说明为准），或使用 ZeroSSL 的 IP 证书；统一用 Caddy 做自动申请与续期，再反代到 `server.py`（80 → 改为仅监听 127.0.0.1）。
- 绑定域名 + 免费 DV 证书（certbot / Caddy），成本最低、最稳妥。

启用后把站点地址改为 `https://`，`server.py` 的 `/ws/udp-relay` 会以 `wss://` 访问。

## 账号类型差异与风险

- 扫码登录的账号（WhatsApp Web 身份）：走 WhatsApp Web 自己的通话流程，媒体经浏览器数据通道直连中继，无需网关。
- 协议号（手机身份登录）：中继只接受 UDP，经网关转发；信令需要按手机客户端的形状修正（见 `protocol/calls.ts`）。
  **实测该路径存在封号风险**（本地联调时一个测试号在第三次拨打后被封），因此默认关闭，需在设置中打开「允许协议号通话」。
