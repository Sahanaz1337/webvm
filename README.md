# WebVM — Sahanaz WebVM

**通用前端加壳器 / Universal front-end protector.**

JS 字节码虚拟机虚拟化 + 分块加密壳 + 低请求防爬认证。适用于任意构建产物：纯 HTML、Vue、React、Vite / Webpack / Rollup / esbuild。

> 定位：把低中配自动化分析与爬虫直接挡在门外，把高配对手的成本抬到专业工时级别。不是"不可绕过"的承诺。
>
> 许可：**CC0-1.0**（公有领域，随便用、随便改、不用署名）。

---

## 状态

**v0.7 — 分层式反 LLM / 反 CDP 逆向工程防御版**

按「VM 自卫 + 虚拟调试保护」两层体系落地 10 项防御，全部可通过 `defense.*` 开关与响应策略自定义：

| VM 自卫（5 项） | 实现 | 配置 |
|---|---|---|
| 代码完整性验证 | 启动与执行期校验 VM 自身函数源码摘要 + 已注册函数的字节码/常量/置换表签名；篡改即触发策略 | `defense.vmSelfDefense.integrity` |
| 函数钩子检测 | 检测 `Function.prototype.call/apply/bind/toString`、`Object.getOwnPropertyDescriptor/defineProperty`、`Array.prototype.slice`、`JSON.stringify`、`Error.prepareStackTrace`、VM 自身函数被挂钩 | `defense.vmSelfDefense.hookDetection` |
| 代理与拦截陷阱 | `__sah` API 包在 Proxy 中，访问 `registry`/`unmask`/`key`/`secret`/`emv`/`_getMeta` 或枚举内部键时返回诱饵并命中 `proxyTrap` | `defense.vmSelfDefense.proxyTraps` |
| 调用堆栈验证 | 检测 `Runtime.evaluate`/`puppeteer`/`playwright`/`cdp`/`eval at` 等动态注入帧 | `defense.vmSelfDefense.stackValidation` |
| 代理工作流程中断 | 触发后返回会话内一致但错误的诱饵结果（可配置诱饵计算轮数），并向服务端置 `d` 标记使认证进入挑战/诱饵分支 | `defense.vmSelfDefense.workflowDisruption` |

| 虚拟调试保护（5 项） | 实现 | 配置 |
|---|---|---|
| DevTools 检测与响应 | 窗口尺寸差检测 + 分级响应（`report`/`decoy`/`disrupt`/`deny`），结果写入 attestation bit | `defense.virtualDebug.devtools` |
| 断点中和 | `debugger` 耗时、`Function.prototype.toString` 耗时、VM 执行卡顿三重时序检测（避免无限 debugger 挂起） | `defense.virtualDebug.breakpointNeutralization` |
| 环境指纹识别 | 由 UA/语言/平台/并发数/时区/屏幕等计算指纹，经 `X-SA-Fp` 请求头下发并写入 attestation `fph`；服务端 `bind.fingerprint` 开启时强校验一致性 | `defense.virtualDebug.fingerprint`, `protocol.fingerprintHeader` |
| 诱饵字节码误导 | 编译器在每个函数尾部追加不可达加密诱饵字节码区与伪密钥常量（`__sah_decoy_key_*`），`perm` 含诱饵槽位；静态转储看到诱饵数据，触发保护后执行诱饵区 | `defense.virtualDebug.decoyBytecode`, `vm.isa.handlerDecoys` |
| 反 LLM / 反 CDP 分析防御 | attestation v2 携带 `r`（运行时证明，依赖启动熵 + 实时完整性摘要 + 指纹）与 `t` 时间戳；服务端校验 `r` 存在/新鲜度和 `fph` 绑定，仅靠静态文件离线推算的证明会被 403 拒绝 | `defense.virtualDebug.antiLLM`, `server.createGuardFromConfig` |

**诚实边界**：前端防御的本质是抬高自动化分析与逆向成本，`r` 与指纹绑定阻断"纯离线静态推算"，但不能替代服务端限流/风控；真实浏览器正常访问不会触发诱饵分支（`basic`/`standard` 等对原生函数包装类检测默认仅上报，避免扩展误报）。

---

**v0.6 — 完全自定义 + 全开关真实生效版**

- **统一配置解析器** `src/config/resolve.js`：优先级 `默认值 → strength 档位预设 → 文件显式改动的字段 → overrides 点路径覆盖`，CLI / packer / Vite / Webpack 插件共用；当前 **184 项配置**全部写入管线。
- **整组开关可关**：`vm.enabled: false` 不产出/注入 VM 运行时；`detectors.mode: "off"` 不产出/注入 guard；`shell.integrity.enabled: false` 不写清单（`strength: "off"` 原样输出干净代码）。
- **函数选择器**：`vm.include` / `vm.exclude`（名称/路径 + `*` 通配）、`vm.scoreThreshold`、`vm.coverage`。
- **AST 混淆**：`stringArray`（编码可选）、`controlFlowFlattening`、`deadCode`、`identifierRenaming`（`hex` / `base54`）。
- **壳模式**：`shell.loaderStub.inline: true` 运行时内联进 HTML；`polymorphicPerBuild` 每次构建生成不同构建标签。

| 模块 | 状态 | 位置 |
|---|---|---|
| 全量配置 / 三语 i18n / 五档强度 / 本地面板 | ✅ 184 项，本地面板自动按 Schema 渲染 | `root/sahanaz1337/`, `bin/sah-pack.js` |
| 编译器：BLAKE3-XOF 加密（密钥由常量池派生，不落地）、按函数随机 opcode、诱饵字节码、闭包 cell 捕获 | ✅ | `src/compiler/index.js` |
| VM 覆盖语法 | ✅ 普通/异步/**生成器（yield / yield* / next(v) / 消费者 throw）**、**默认参数与解构默认值**、**rest 参数与解构剩余**、箭头、对象/类方法、闭包共享 cell、自引用递归、多层嵌套闭包、for-of/for-in、数组/对象解构、switch、try/catch、this/arguments | `src/compiler/index.js` |
| **nestedVM（VM-in-VM）** | ✅ 外层字节码 VM 解释 mini 解释器字节码 → 解释目标 mini 字节码 | `src/runtime/sah-runtime.js` |
| 分层防御运行时（VM 自卫 5 项 + 虚拟调试保护 5 项） | ✅ | `src/runtime/sah-defense.js`, `src/runtime/sah-guard.js` |
| AST 层混淆（字符串数组 / CFF / 死代码 / 标识符重命名） | ✅ | `src/compiler/obfuscate.js` |
| 打包器 / Vite / Webpack 插件 | ✅ | `src/packer/`, `src/plugins/` |
| 检测器 18 项 + 打分 + 低请求客户端 attest v2 | ✅ | `src/runtime/sah-guard.js` |
| 协议服务端：Node（已测试）+ Rust axum（Cargo 单元测试 + CI 编译验证） | ✅ | `src/server/attest.js`, `examples/rust-axum/` |
| 官方 BLAKE3 35 组测试向量验证 | ✅ | `test/vectors/blake3.json` |

**保留的极小边界（回退仅为保守兼容）**：
- 调用参数中的 `...spread` 展开、函数表达式 `eval`/`with` 动态作用域等极少数动态特性仍走原生保留
- 解包/默认值在 wrapper 中以占位参数传递，**只执行一次（在 VM 内）**
- VM-in-VM 内层子集面向纯数值/控制流函数（同步、无 upvalue），其余虚拟化函数走完整外层 VM

---

## 设计骨架

```
编译期（CLI / Vite / Webpack）
  AST → 作用域分析 → 函数选择器 → IR → 槽位分配 → 字节码
      → 硬化（随机 opcode / handler 变体 / 诱饵 / 分段加密）
      → 函数体替换为 __vm_enter(fnId, ...) → loader stub + 加密 chunk

运行期
  loader stub 解密 → 完整性自检 → 检测器本地打分
      → 首次请求顺带 X-SA-Attest（整个会话只带一次）
      → 服务端签发 Ed25519 token → 后续请求 0 额外请求
      → 高风险才触发 PoW 挑战（1 次）
```

**请求预算**：正常用户额外请求 = 0，全生命周期按会话计费，不轮询、不心跳、不逐事件上报。

---

## 配置

所有配置文件位于 `root/sahanaz1337/`：

| 文件 | 用途 |
|---|---|
| `sah.config.full.json` | 全量配置模板：133 个选项显式写出 + 默认值 |
| `sah.config.schema.json` | 选项定义：路径 / 类型 / 默认值 / 枚举 / 范围 |
| `sah.profiles.json` | 五档强度映射（`off` ~ `max`） |
| `i18n/ZH_CN.json` | 简体中文标签与枚举对照 |
| `i18n/TW_ZH.json` | 繁体中文标签与枚举对照 |
| `i18n/Eng.json` | 英文标签与枚举对照 |

### 使用

```bash
# 生成项目配置（从全量模板复制）
sah-pack init

# 校验
sah-pack validate

# 查看解析后的保护计划
sah-pack plan

# 真正打包：input/dist -> output（虚拟化 JS + 注入 runtime/guard）
sah-pack build
# 临时改档位打包（不改配置文件）
sah-pack build --strength max

# 测试
npm test

# 打开本地配置面板（滑块选强度 + 全量高级选项）
sah-pack ui
```

配置文件只有一个必填字段：

```json
{ "strength": "standard" }
```

其余选项全部开放，显式写出的值覆盖档位推导；`overrides` 可做点路径级覆盖。

### 强度档位

| 档位 | VM 覆盖 | 混淆 | 检测器 | 壳/加密 | 误报 |
|---|---|---|---|---|---|
| `off` | 无 | 无 | 无 | 无 | 无 |
| `basic` | 仅核心 | 字符串数组 + 重命名 | 低误报 | 压缩 + 基础完整性 | 极低 |
| `standard` | 核心 + 敏感 | + 控制流平坦化 + 死代码 | 低 + 中误报 | + chunk 加密 + loader | 低 |
| `strong` | 大部分业务 | + nestedVM | + 行为熵 | + 多态 stub + 无检查点完整性 | 中 |
| `max` | 除胶水层全覆盖 | 全开 | 全开（含高误报） | 全开 + 每构建多态 | 中–高 |

---

## 仓库结构

```
webvm/
├─ bin/sah-pack.js             CLI（init / validate / plan / build / ui）
├─ src/
│  ├─ compiler/index.js        AST → 字节码编译器 + 资格选择器
│  ├─ runtime/sah-runtime.js   字节码 VM 运行时（__sah）
│  ├─ runtime/sah-guard.js     检测器 + 打分 + 客户端 attest
│  ├─ packer/index.js          dist 打包与 HTML 注入
│  └─ server/attest.js         Node 参考服务端（Ed25519 / PoW / 限流）
├─ test/{run.js,e2e.js}        单元 + 端到端测试
├─ root/sahanaz1337/           配置与 i18n（唯一真相源）
│  ├─ sah.config.full.json
│  ├─ sah.config.schema.json
│  ├─ sah.profiles.json
│  └─ i18n/{ZH_CN,TW_ZH,Eng}.json
├─ docs/architecture.md        架构与协议设计
├─ LICENSE                     CC0-1.0
└─ package.json
```

---

## 下一步

当前已覆盖 JS ISA、编译器/解释器、闭包/生成器/默认值/rest、nestedVM、AST 混淆、低请求协议、分层反 LLM/反 CDP 防御与 184 项配置。后续方向：调用处 `...spread` 与 `eval`/`with` 的 VM 化、更多 handler 变体与多引擎轮换、Rust axum 防御头校验与诱饵响应对齐。设计参考：xollvm 的 VM pass（fetch-decode-execute、随机 opcode、handler 变体、nestedVM）与 VMP 的保护编排（选择性虚拟化、调用边界、运行时自检）。
