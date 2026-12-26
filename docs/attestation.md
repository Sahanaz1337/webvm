# Node 示例的会话准入

[首页](../README.md) · [配置迁移](configuration.md#迁移到-0120) · [Node 参考实现](../src/server/attest.js)

## 0.12.0 宿主接入

`createGuardFromConfig({ strength: 'max' })` 会按 CLI 的规则展开档位。带 `strength` 或 `overrides` 的项目文件和 `resolveConfigObject(project)` 的结果都可直接传入。省略两者时沿用局部服务端设置的读取方式。下表为新配置生效时的输入约定。

| 设置 | 宿主输入 | 行为 |
| --- | --- | --- |
| `protocol.token.bind.ipPrefix` | `clientIp` | `strong` 和 `max` 默认启用。IPv4 使用 /24，IPv6 使用 /64，IPv4 映射地址按 IPv4 处理 |
| `server.edgeFingerprint.enabled` | `edgeFingerprint` | `max` 默认启用。传入受信任边缘服务提供的稳定标记，最多 256 个 UTF-8 字节。浏览器端不会生成此值 |
| `protocol.token.bind.ua` | `headers['user-agent']` 或 `headers['User-Agent']` | 新模板默认关闭。启用时要求同一个非空值，最多 2048 个 UTF-8 字节 |
| `protocol.attest.maxBytes` | `attestHeader` 和对应的请求头 | 在解码前按 UTF-8 字节计数，默认 2048，支持 1 至 1048576。超过上限会拒绝签票，新会话请求返回 431 |

宿主需要先根据部署的代理链确定客户端地址。守卫只读 `clientIp`，不会从原始转发头或边缘请求头推断可信数据。边缘标记和 User-Agent 都不能只包含空白或带控制字符。缺少必需值时签票抛出异常，`handle` 返回 403。启用绑定后，旧版未绑定的 Cookie 需要重新建立会话。

`server.rateLimit.enabled` 默认启用。每个守卫分别统计完整 IP 地址和会话的请求数，周期从第一次请求起算 60 秒。等价 IPv6 写法和 IPv4 映射地址会合并计数。缺少有效地址时使用共享的 `unknown` 计数，生产接入应始终提供地址。超限时返回 429。

## 严格模式和兼容模式

客户端的 `r`、`t` 和 `fph` 是客户端报告的信号。`r` 沿用原字段名，服务端只检查格式与时间。`fph` 用于检查请求头和报告内容是否一致。这些字段无法证明请求来自真人、特定浏览器或未经修改的代码。配置文件会用于生成浏览器脚本，因此非空 `buildSecret` 被拒绝。

`createGuardFromConfig` 在启用 `defense.enabled`、`defense.virtualDebug.antiLLM.enabled` 和 `requireRuntimeProof` 时要求一次性服务端票据。基础接口 `createGuard` 直接使用传入选项，严格模式需要显式指定 `requireRuntimeProof: true`。静态打包工具不会替应用完成用户认证。

## 受信任的服务端接口

1. 宿主应用先通过自己的身份认证和授权检查，从受信任的会话取得非空 `scope`。每个会话应有独立的作用域。签发接口仅供受信任的服务端代码调用。
2. `guard.issueRuntimeTicket({ method, path, scope, attestHeader, clientIp, edgeFingerprint, headers })` 关联本次方法、完整路径、会话作用域、原始信号和启用的绑定值。`attestHeader` 必须与交给 `handle` 的原始头值一致。
3. 首次请求经 `guard.handle({ method, path, scope, clientIp, edgeFingerprint, headers })` 处理。`headers` 中的 `X-SA-Ticket` 携带上一步签发的票据。绑定不一致、票据缺失、过期或已消费时拒绝授权。未通过检查的请求不会获得会话 Cookie。
4. 已签发的会话 Cookie 可在有效期内重复使用，宿主应用仍要传入同一受信任的 `scope` 和所需的绑定信息，并执行自身的逐请求权限检查。一次性消费仅针对新建会话的票据。

## 兼容模式的挑战设置

严格模式拒绝无票据的新会话，也不会用挑战换取会话。`protocol.pow.enabled` 仅控制兼容模式的挑战流程。关闭时，高风险请求直接返回 403。开启时，`protocol.challenge.status` 控制挑战响应状态码，默认 428，可选 400 至 499。

`protocol.pow.baseDifficulty` 为实际难度，`protocol.pow.maxDifficulty` 为配置上限，两者均限 1 至 32 的整数。所有档位都校验两者关系，超过上限会在配置解析时失败。兼容模式使用服务端配置的难度和本次绑定信息校验挑战。升级时旧版未完成的挑战需要重新申请。

## 范围与部署条件

票据有效期为 `maxAttestAgeMs` 与 60 秒之中的较短者。每个 guard 默认最多保留 4096 张待用票据，可通过 `runtimeTicketLimit` 配置。票据只保存在签发实例的内存中，实例重启会丢弃未使用的票据。多实例需要将签发和消费路由到同一个实例，或由宿主实现共享的原子消费存储。

浏览器产生的信号不会自动获取受信任的票据。既有客户端升级后需要宿主服务接入，否则严格模式会拒绝建立会话。`requireRuntimeSignal` 是仅供旧接口检查字段格式与时间的兼容选项。独立的 Rust 示例未实现本页的 Node 票据接口。服务端回归用例见[会话测试](https://github.com/Sahanaz1337/webvm/blob/main/test/attestation.js)和[设置测试](https://github.com/Sahanaz1337/webvm/blob/main/test/server-options.js)。
