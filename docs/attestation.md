# Node 示例的会话准入

[首页](../README.md) · [配置迁移](configuration.md#迁移到-0110) · [Node 参考实现](../src/server/attest.js)

## 0.11.0 的接口变化

客户端的 `r`、`t` 和 `fph` 是客户端报告的信号。`r` 沿用原字段名，服务端只检查格式与时间。`fph` 用于检查请求头和报告内容是否一致。这些字段无法证明请求来自真人、特定浏览器或未经修改的代码。配置文件会用于生成浏览器脚本，因此非空 `buildSecret` 被拒绝。

`createGuardFromConfig` 在启用 `defense.enabled`、`defense.virtualDebug.antiLLM.enabled` 和 `requireRuntimeProof` 时要求一次性服务端票据。基础接口 `createGuard` 直接使用传入选项，严格模式需要显式指定 `requireRuntimeProof: true`。静态打包工具不会替应用完成用户认证。

## 受信任的服务端接口

1. 宿主应用先通过自己的身份认证和授权检查，从受信任的会话取得非空 `scope`。每个会话应有独立的作用域。签发接口仅供受信任的服务端代码调用。
2. `guard.issueRuntimeTicket({ method, path, scope, attestHeader })` 关联本次方法、完整路径、会话作用域和原始信号。`attestHeader` 必须与交给 `handle` 的原始头值一致。
3. 首次请求经 `guard.handle({ method, path, scope, headers })` 处理。`headers` 中的 `X-SA-Ticket` 携带上一步签发的票据。绑定不一致、票据缺失、过期或已消费时拒绝授权。未通过检查的请求不会获得会话 Cookie。
4. 已签发的会话 Cookie 可在有效期内重复使用，宿主应用仍要传入同一受信任的 `scope` 并执行自身的逐请求权限检查。一次性消费仅针对新建会话的票据。

## 范围与部署条件

票据有效期为 `maxAttestAgeMs` 与 60 秒之中的较短者。每个 guard 默认最多保留 4096 张待用票据，可通过 `runtimeTicketLimit` 配置。票据只保存在签发实例的内存中，实例重启会丢弃未使用的票据。多实例需要将签发和消费路由到同一个实例，或由宿主实现共享的原子消费存储。

浏览器产生的信号不会自动获取受信任的票据。既有客户端升级后需要宿主服务接入，否则严格模式会拒绝建立会话。`requireRuntimeSignal` 是仅供旧接口检查字段格式与时间的兼容选项。独立的 Rust 示例未实现本页的 Node 票据接口。服务端回归用例见 [test/attestation.js](https://github.com/Sahanaz1337/webvm/blob/main/test/attestation.js)。
