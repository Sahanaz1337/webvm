# 配置字段索引

[首页](../README.md) · [升级指南](configuration.md#迁移到-0150) · [原始字段表](../root/sahanaz1337/sah.config.schema.json)

运行 `node scripts/option-reference.js` 可以从字段表重新生成本页。每个字段只列一次。默认值来自基础模板，各档位的合并结果见 `plan --json`。

用途说明字段由哪部分读取。受上级开关限制的配置、仅用于描述的字段，以及服务端参数，都不能用来推断某个文件已转换。通过 `build --json` 查看实际结果。

| 用途 | 字段数 |
| --- | ---: |
| 项目设置 | 4 |
| 仅作描述或界面显示 | 4 |
| 构建工具 | 29 |
| 浏览器 | 43 |
| 浏览器与服务端 | 21 |
| Node 服务端 | 25 |
| 旧版保留项，当前忽略 | 60 |

## 项目设置

| 字段 | 说明 | 模板默认值 |
| --- | --- | --- |
| `strength` | 保护强度 | `"standard"` |
| `input` | 输入目录 | `"dist"` |
| `output` | 输出目录 | `"dist-protected"` |
| `overrides` | 高级覆盖 | `{}` |

## 仅作描述或界面显示

| 字段 | 说明 | 模板默认值 |
| --- | --- | --- |
| `version` | 版本 | `"1.0.0"` |
| `locale` | 语言 | `"ZH_CN"` |
| `target.framework` | 目标框架 | `"auto"` |
| `target.mode` | 接入方式 | `"cli"` |

## 构建工具

| 字段 | 说明 | 模板默认值 |
| --- | --- | --- |
| `target.includeScripts` | 参与转换的脚本路径 | `[]` |
| `target.excludeScripts` | 保留原样的脚本路径 | `[]` |
| `shell.enabled` | 允许生成文件清单 | `true` |
| `shell.loaderStub.inline` | 内联运行时脚本 | `false` |
| `shell.loaderStub.polymorphicPerBuild` | 加入随机构建注释 | `true` |
| `shell.integrity.enabled` | 完整性清单 | `true` |
| `vm.enabled` | 启用 VM | `true` |
| `vm.coverage` | 候选函数选取比例 | `1` |
| `vm.scoreThreshold` | 函数评分阈值 | `0` |
| `vm.include` | 强制包含 | `[]` |
| `vm.exclude` | 排除根候选函数 | `[]` |
| `vm.nested.enabled` | 启用嵌套虚拟化 | `true` |
| `vm.isa.opcodeRandomization` | 随机 opcode 映射 | `true` |
| `vm.isa.enginePoolSize` | 同步解释器引擎池大小 | `1` |
| `vm.isa.handlerVariants` | 随机 handler 变体数 | `1` |
| `vm.isa.handlerDecoys` | 诱饵 handler | `true` |
| `vm.isa.superOps` | 运行时合并相邻指令 | `false` |
| `vm.antiDebugTiming.enabled` | 反调试计时门 | `false` |
| `ast.stringArray.enabled` | 字符串数组加密 | `true` |
| `ast.stringArray.encoding` | 字符串编码 | `"xor-base64"` |
| `ast.stringArray.threshold` | 字符串阈值 | `3` |
| `ast.controlFlowFlattening.enabled` | 控制流平坦化 | `true` |
| `ast.controlFlowFlattening.threshold` | 平坦化阈值 | `0.75` |
| `ast.deadCode.enabled` | 死代码注入 | `true` |
| `ast.deadCode.rate` | 死代码比例 | `0.2` |
| `ast.identifierRenaming.enabled` | 标识符重命名 | `true` |
| `ast.identifierRenaming.generator` | 命名生成器 | `"hex"` |
| `ast.selfDefending.enabled` | 自卫 | `true` |
| `defense.virtualDebug.decoyBytecode.enabled` | 诱饵字节码 | `true` |

## 浏览器

| 字段 | 说明 | 模板默认值 |
| --- | --- | --- |
| `detectors.mode` | 检测模式 | `"score"` |
| `detectors.items.webdriver.enabled` | Webdriver 检测 · 启用 | `true` |
| `detectors.items.headlessUA.enabled` | Headless UA · 启用 | `true` |
| `detectors.items.plugins.enabled` | 插件特征 · 启用 | `true` |
| `detectors.items.isTrusted.enabled` | 事件可信 · 启用 | `true` |
| `detectors.items.envConsistency.enabled` | 环境一致性 · 启用 | `true` |
| `detectors.items.cdp.enabled` | CDP 检测 · 启用 | `true` |
| `detectors.items.stealthOverride.enabled` | Stealth 覆盖检测 · 启用 | `true` |
| `detectors.items.behaviorEntropy.enabled` | 行为熵 · 启用 | `true` |
| `detectors.items.devtools.enabled` | DevTools 检测 · 启用 | `false` |
| `detectors.items.debuggerTiming.enabled` | 断点计时 · 启用 | `false` |
| `detectors.items.stackCheck.enabled` | 调用栈校验 · 启用 | `false` |
| `defense.enabled` | 启用分层防御总开关 | `true` |
| `defense.response` | 全局防御响应 | `"perCheck"` |
| `defense.vmSelfDefense.integrity.enabled` | 代码完整性验证 | `true` |
| `defense.vmSelfDefense.integrity.mode` | 完整性失败响应 | `"decoy"` |
| `defense.vmSelfDefense.integrity.checkInterval` | 完整性检查间隔(ms) | `250` |
| `defense.vmSelfDefense.hookDetection.enabled` | 函数钩子检测 | `true` |
| `defense.vmSelfDefense.hookDetection.mode` | 钩子检测响应 | `"report"` |
| `defense.vmSelfDefense.hookDetection.checkInterval` | 钩子检测间隔(ms) | `1000` |
| `defense.vmSelfDefense.proxyTraps.enabled` | 代理与拦截陷阱 | `true` |
| `defense.vmSelfDefense.proxyTraps.mode` | 代理陷阱响应 | `"decoy"` |
| `defense.vmSelfDefense.stackValidation.enabled` | 调用堆栈验证 | `true` |
| `defense.vmSelfDefense.stackValidation.mode` | 堆栈验证响应 | `"report"` |
| `defense.vmSelfDefense.stackValidation.checkInterval` | 堆栈验证间隔(ms) | `500` |
| `defense.vmSelfDefense.workflowDisruption.enabled` | 代理工作流程中断 | `true` |
| `defense.vmSelfDefense.workflowDisruption.mode` | 流程中断响应 | `"decoy"` |
| `defense.vmSelfDefense.workflowDisruption.decoyCycles` | 诱饵计算轮数 | `2` |
| `defense.virtualDebug.devtools.enabled` | DevTools 检测 | `true` |
| `defense.virtualDebug.devtools.response` | DevTools 响应 | `"report"` |
| `defense.virtualDebug.devtools.checkInterval` | DevTools 检测间隔(ms) | `500` |
| `defense.virtualDebug.devtools.sizeDelta` | 窗口尺寸差阈值 | `200` |
| `defense.virtualDebug.breakpointNeutralization.enabled` | 断点中和 | `true` |
| `defense.virtualDebug.breakpointNeutralization.thresholdMs` | debugger 耗时阈值(ms) | `120` |
| `defense.virtualDebug.breakpointNeutralization.toStringThresholdMs` | toString 耗时阈值(ms) | `10` |
| `defense.virtualDebug.breakpointNeutralization.maxExecMs` | VM 执行卡顿阈值(ms) | `2000` |
| `defense.virtualDebug.breakpointNeutralization.response` | 断点中和响应 | `"report"` |
| `detectors.items.vmIntegrity.enabled` | vmIntegrity 检测器 | `true` |
| `detectors.items.fnHook.enabled` | fnHook 检测器 | `true` |
| `detectors.items.proxyTrap.enabled` | proxyTrap 检测器 | `true` |
| `detectors.items.stackFrame.enabled` | stackFrame 检测器 | `true` |
| `detectors.items.devtoolsActive.enabled` | devtoolsActive 检测器 | `true` |
| `detectors.items.antiLLM.enabled` | antiLLM 检测器 | `true` |

## 浏览器与服务端

| 字段 | 说明 | 模板默认值 |
| --- | --- | --- |
| `detectors.items.webdriver.weight` | Webdriver 检测 · 权重 | `30` |
| `detectors.items.headlessUA.weight` | Headless UA · 权重 | `30` |
| `detectors.items.plugins.weight` | 插件特征 · 权重 | `10` |
| `detectors.items.isTrusted.weight` | 事件可信 · 权重 | `15` |
| `detectors.items.envConsistency.weight` | 环境一致性 · 权重 | `20` |
| `detectors.items.cdp.weight` | CDP 检测 · 权重 | `35` |
| `detectors.items.stealthOverride.weight` | Stealth 覆盖检测 · 权重 | `25` |
| `detectors.items.behaviorEntropy.weight` | 行为熵 · 权重 | `25` |
| `detectors.items.devtools.weight` | DevTools 检测 · 权重 | `40` |
| `detectors.items.debuggerTiming.weight` | 断点计时 · 权重 | `30` |
| `detectors.items.stackCheck.weight` | 调用栈校验 · 权重 | `20` |
| `protocol.attest.header` | Attest 请求头 | `"X-SA-Attest"` |
| `protocol.fingerprintHeader.enabled` | 启用指纹头 | `true` |
| `protocol.fingerprintHeader.name` | 指纹头名 | `"X-SA-Fp"` |
| `defense.virtualDebug.antiLLM.enabled` | 浏览器信号 | `true` |
| `detectors.items.vmIntegrity.weight` | vmIntegrity 权重 | `45` |
| `detectors.items.fnHook.weight` | fnHook 权重 | `35` |
| `detectors.items.proxyTrap.weight` | proxyTrap 权重 | `30` |
| `detectors.items.stackFrame.weight` | stackFrame 权重 | `25` |
| `detectors.items.devtoolsActive.weight` | devtoolsActive 权重 | `35` |
| `detectors.items.antiLLM.weight` | antiLLM 权重 | `40` |

## Node 服务端

| 字段 | 说明 | 模板默认值 |
| --- | --- | --- |
| `protocol.token.ttlSeconds` | Token 有效期(秒) | `600` |
| `protocol.token.bind.fingerprint` | 绑定指纹 | `true` |
| `protocol.token.bind.ua` | 绑定 User-Agent | `false` |
| `protocol.token.bind.ipPrefix` | 绑定客户端网段（IPv4 /24、IPv6 /64） | `false` |
| `protocol.token.cookie.name` | Cookie 名 | `"__sa_t"` |
| `protocol.token.cookie.secure` | Secure | `true` |
| `protocol.token.cookie.sameSite` | SameSite | `"Lax"` |
| `protocol.attest.maxBytes` | 信号请求头上限（字节） | `2048` |
| `protocol.pow.enabled` | 启用兼容模式挑战 | `true` |
| `protocol.pow.baseDifficulty` | 基础难度 | `18` |
| `protocol.pow.maxDifficulty` | 挑战难度上限 | `24` |
| `protocol.challenge.status` | 挑战响应状态码 | `428` |
| `protocol.risk.medium` | 中风险阈值 | `60` |
| `protocol.risk.high` | 高风险阈值 | `80` |
| `protocol.risk.critical` | 极高风险阈值 | `95` |
| `protocol.response.low` | 低风险响应 | `"allow"` |
| `protocol.response.medium` | 中风险响应 | `"challenge"` |
| `protocol.response.high` | 高风险响应 | `"decoy"` |
| `protocol.response.critical` | 极高风险响应 | `"deny"` |
| `server.rateLimit.enabled` | 启用请求限流 | `true` |
| `server.rateLimit.perTokenPerMinute` | 每 token 每分钟 | `120` |
| `server.rateLimit.perIpPerMinute` | 每 IP 每分钟 | `60` |
| `server.edgeFingerprint.enabled` | 绑定宿主提供的边缘标记 | `false` |
| `defense.virtualDebug.antiLLM.requireRuntimeProof` | 要求服务端一次性票据 | `true` |
| `defense.virtualDebug.antiLLM.maxAttestAgeMs` | 信号有效时间（毫秒） | `90000` |

## 旧版保留项，当前忽略

旧项目出现这些键时，解析器会提示并移除。非空 `buildSecret` 直接报错。

| 旧字段 | 原用途 |
| --- | --- |
| `shell.chunkEncryption.enabled` | 启用分块加密 |
| `shell.chunkEncryption.algorithm` | 加密算法 |
| `shell.chunkEncryption.keyDerivation` | 密钥派生 |
| `shell.chunkEncryption.segmentSize` | 分段大小 |
| `shell.chunkEncryption.rotatePerChunk` | 逐块轮换密钥 |
| `shell.loaderStub.enabled` | 启用 loader stub |
| `shell.loaderStub.minify` | 压缩 stub |
| `shell.integrity.mode` | 完整性模式 |
| `shell.integrity.blockSize` | 校验块大小 |
| `shell.nestedVm.enabled` | 启用嵌套 VM |
| `shell.nestedVm.functions` | 嵌套 VM 函数列表 |
| `shell.csp.mode` | CSP 模式 |
| `vm.nested.threshold` | 嵌套阈值 |
| `vm.isa.metamorphic` | 变形引擎 |
| `vm.isa.threadedDispatch` | 线索化分发 |
| `vm.isa.keyedDispatch` | IP 键控分发 |
| `vm.registers.indexXor` | 寄存器索引 XOR |
| `vm.registers.valueXor` | 寄存器值 XOR |
| `vm.bytecodeEncryption.enabled` | 启用字节码加密 |
| `vm.bytecodeEncryption.algorithm` | 字节码加密算法 |
| `vm.bytecodeEncryption.segmentSize` | 字节码分段大小 |
| `vm.async.enabled` | 支持 async/await |
| `vm.exceptions.enabled` | 支持异常表 |
| `ast.sourceMap` | 输出 source map |
| `detectors.sampleIntervalMs` | 采样间隔(ms) |
| `detectors.items.webdriver.tier` | Webdriver 检测 · 误报等级 |
| `detectors.items.headlessUA.tier` | Headless UA · 误报等级 |
| `detectors.items.plugins.tier` | 插件特征 · 误报等级 |
| `detectors.items.isTrusted.tier` | 事件可信 · 误报等级 |
| `detectors.items.envConsistency.tier` | 环境一致性 · 误报等级 |
| `detectors.items.cdp.tier` | CDP 检测 · 误报等级 |
| `detectors.items.stealthOverride.tier` | Stealth 覆盖检测 · 误报等级 |
| `detectors.items.behaviorEntropy.tier` | 行为熵 · 误报等级 |
| `detectors.items.devtools.tier` | DevTools 检测 · 误报等级 |
| `detectors.items.debuggerTiming.tier` | 断点计时 · 误报等级 |
| `detectors.items.stackCheck.tier` | 调用栈校验 · 误报等级 |
| `protocol.token.refresh` | 续签方式 |
| `protocol.token.algorithm` | 签名算法 |
| `protocol.token.cookie.httpOnly` | HttpOnly |
| `protocol.attest.singleFlight` | 单飞 |
| `protocol.pow.algorithm` | PoW 算法 |
| `protocol.pow.adaptive` | 自适应难度 |
| `protocol.pow.nonceHmac` | 服务端 HMAC nonce |
| `protocol.serverScore.recompute` | 服务端重算分 |
| `protocol.serverScore.trustClientScore` | 信任客户端分数 |
| `protocol.risk.low` | 低风险阈值 |
| `server.verify.stateless` | 无状态验签 |
| `server.decoy.enabled` | 诱饵响应 |
| `runtime.requestBudget` | 请求预算 |
| `runtime.beacon.enabled` | 卸载上报 |
| `defense.virtualDebug.fingerprint.enabled` | 环境指纹识别 |
| `defense.virtualDebug.fingerprint.headerName` | 指纹请求头名 |
| `defense.virtualDebug.decoyBytecode.decoyCount` | 诱饵条数 |
| `defense.virtualDebug.antiLLM.buildSecret` | 旧版字段（已停用） |
| `detectors.items.vmIntegrity.tier` | vmIntegrity 误报等级 |
| `detectors.items.fnHook.tier` | fnHook 误报等级 |
| `detectors.items.proxyTrap.tier` | proxyTrap 误报等级 |
| `detectors.items.stackFrame.tier` | stackFrame 误报等级 |
| `detectors.items.devtoolsActive.tier` | devtoolsActive 误报等级 |
| `detectors.items.antiLLM.tier` | antiLLM 误报等级 |
