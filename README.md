# WebVM — Sahanaz WebVM

**通用前端加壳器 / Universal front-end protector.**

JS 字节码虚拟机虚拟化 + 分块加密壳 + 低请求防爬认证。适用于任意构建产物：纯 HTML、Vue、React、Vite / Webpack / Rollup / esbuild。

> 定位：把低中配自动化分析与爬虫直接挡在门外，把高配对手的成本抬到专业工时级别。不是"不可绕过"的承诺。
>
> 许可：**CC0-1.0**（公有领域，随便用、随便改、不用署名）。

---

## 状态

**v0.6 — 完全自定义 + 全开关真实生效版**

新增与强化（所有配置项不再是摆设，写入管线）：
- **统一配置解析器** `src/config/resolve.js`：优先级 `默认值 → strength 档位预设 → 文件显式改动的字段 → overrides 点路径覆盖`，CLI / packer / Vite / Webpack 插件共用。
- **整组开关可关**：
  - `vm.enabled: false` → 不做 VM 编译，不产出、不注入 `sah-runtime.js`
  - `detectors.mode: "off"` → 不产出、不注入 `sah-guard.js`
  - `shell.integrity.enabled: false` / `shell.enabled: false` → 不写清单（`strength: "off"` 全部关闭，原样输出干净代码）
- **函数选择器生效**：`vm.include` / `vm.exclude`（支持名称/路径与 `*` 通配，`include` 强制纳入）+ `vm.scoreThreshold`（按 AST 规模打分筛选）+ `vm.coverage`（按比例挑选高分函数）。
- **AST 混淆全部实现**：`stringArray`（编码可选）、`controlFlowFlattening`（状态洗牌 + switch 状态机，安全直块自动判断）、`deadCode`（无副作用恒假谓词注入）、`identifierRenaming`（`hex` / `base54` 两种命名生成器）。
- **运行时随机化开关**：`vm.isa.opcodeRandomization`、`vm.handlerDecoys` 关闭时不生成置换表。
- **壳模式**：`shell.loaderStub.inline: true` 直接把运行时内联进 HTML `<script>`。
- **检测器逐项生效**：`detectors.items.*.enabled/weight` 与 `protocol.attest.header` 写入自动初始化的 `sah-guard.js` 并挂载 `fetch` 单飞注入；服务端新增 `createGuardFromConfig(config)` 按 `protocol`（token TTL/cookie 名/header/PoW/风险阈值/响应策略）创建验证器。


| 模块 | 状态 | 位置 |
|---|---|---|
| 全量配置 / 三语 i18n / 五档强度 / 本地面板 | ✅ | `root/sahanaz1337/`, `bin/sah-pack.js` |
| 编译器：BLAKE3-XOF 加密（密钥由常量池派生，不落地）、按函数随机 opcode、闭包 cell 捕获 | ✅ | `src/compiler/index.js` |
| VM 覆盖语法（不再回退以下写法） | ✅ 普通/异步函数、**`function*` 生成器（yield / yield* / 接收 next(v) 值 / 消费者 throw 异常捕获）**、**默认参数值与解构默认值（undefined 触发默认，null 原生抛错）**、**rest 剩余参数与数组剩余解构**、箭头、对象/类方法、闭包共享可变 cell、自引用递归、多层嵌套闭包、for-of/for-in、数组/对象解构、switch、try/catch、this/arguments | `src/compiler/index.js` |
| **nestedVM（VM-in-VM）** | ✅ 外层字节码 VM 执行 mini 解释器字节码 → 解释目标 mini 字节码 | `src/runtime/sah-runtime.js` |
| AST 层混淆（字符串数组 + 标识符重命名） | ✅ | `src/compiler/obfuscate.js` |
| 打包器 / Vite / Webpack 插件 | ✅ | `src/packer/`, `src/plugins/` |
| 检测器 11 项 + 打分 + 客户端 attest | ✅ | `src/runtime/sah-guard.js` |
| 协议服务端：Node（已测试）+ Rust axum（Cargo 单元测试 + CI 编译验证） | ✅ | `src/server/attest.js`, `examples/rust-axum/` |
| 官方 BLAKE3 35 组测试向量验证 | ✅ | `test/vectors/blake3.json` |

**保留的极小边界（回退仅为保守兼容）**：
- 调用参数中的 `...spread` 展开、函数表达式 `eval`/`with` 动态作用域等极少数动态特性仍走原生保留（业务核心函数基本不依赖）
- 解包/默认值在 wrapper 中以占位参数传递，**只执行一次（在 VM 内）**，不会因 wrapper 重复解构导致 getter 副作用执行两次
- VM-in-VM 内层子集面向纯数值/控制流函数（同步、无 upvalue），其余虚拟化函数走完整外层 VM

---|---|---|
| 全量配置 / 三语 i18n / 五档强度 / 本地面板 | ✅ | `root/sahanaz1337/`, `bin/sah-pack.js` |
| 编译器：BLAKE3-XOF 加密（密钥由常量池派生，不落地）、按函数随机 opcode、闭包 cell 捕获 | ✅ | `src/compiler/index.js` |
| VM 覆盖语法 | ✅ 普通/异步函数、箭头、对象/类方法、**闭包捕获（共享 cell 可变写回）**、**自引用递归**、**多层嵌套闭包**、**for-of / for-in**、**数组/对象解构（局部/参数）**、switch、try/catch、this/arguments | `src/compiler/index.js` |
| **nestedVM（VM-in-VM）** | ✅ 外层字节码 VM 解释执行 mini 解释器的字节码，再由它解释目标 mini 字节码 | `src/runtime/sah-runtime.js`, `MINI_SRC` |
| AST 层混淆（字符串数组编码 + 局部标识符重命名） | ✅ | `src/compiler/obfuscate.js` |
| 打包器 / Vite / Webpack 插件 | ✅ | `src/packer/`, `src/plugins/` |
| 检测器 11 项 + 打分 + 客户端 attest | ✅ | `src/runtime/sah-guard.js` |
| 协议服务端：Node（已测试）+ Rust axum（Cargo 单元测试 + CI 编译验证） | ✅ | `src/server/attest.js`, `examples/rust-axum/` |
| 官方 BLAKE3 35 组测试向量验证 | ✅ | `test/vectors/blake3.json` |

**保留边界（不影响语义）**：
- 生成器函数（`function*`）和默认参数值解构、`rest` 参数仍自动回退为原函数执行
- VM-in-VM 内层子集为纯数值/控制流函数（无 upvalue、同步），其余函数用外层 VM 虚拟化（也已足够）
- Rust axum 测试在 CI 里由 `cargo test` 编译执行

---|---|---|
| 全量配置 / 三语 i18n / 五档强度 / 本地面板 | ✅ | `root/sahanaz1337/`, `bin/sah-pack.js` |
| 编译器：资格检查、AST → 字节码、异常表、BLAKE3-XOF 加密（密钥不落地）、按函数随机 opcode | ✅ | `src/compiler/index.js` |
| 支持语法 | ✅ 普通/异步函数、箭头函数、对象/类方法、switch、for/while/do-while、try/catch、this/arguments、模板串、逻辑短路、空值合并 | `src/compiler/index.js` |
| 运行时：BLAKE3-XOF 解密 + `perm` 查表 + 异常回卷 + async 挂起恢复 | ✅ | `src/runtime/sah-runtime.js` |
| AST 层混淆：字符串数组编码（UTF-8 安全）+ 局部标识符重命名 | ✅ | `src/compiler/obfuscate.js` |
| 打包器：`dist/` → HTML 注入 runtime/guard、原地打包、SHA-256 清单 | ✅ | `src/packer/index.js` |
| Vite / Webpack 插件 | ✅ | `src/plugins/{vite,webpack}.js` |
| 检测器：11 项（分级）+ 打分 + 客户端 attest hook | ✅ | `src/runtime/sah-guard.js` |
| 协议参考：Node（已测试）+ Rust axum 参考源码 | ✅ Node / 参考 | `src/server/attest.js`, `examples/rust-axum/src/attest.rs` |
| 官方 BLAKE3 测试向量 35 组验证 | ✅ | `test/vectors/blake3.json` |

**仍未实现（诚实说明）**：
- `nestedVM` 双解释器嵌套（配置项开放，运行时尚未做第二解释器）
- 闭包捕获外层变量、自引用递归、`for-of`/`for-in`、解构/展开、生成器的 VM 支持 → 当前自动保留原函数（不破坏语义）
- Rust axum 中间件为参考源码，未在 CI 中编译验证
- 防爬强度本质为“抬成本”，服务端限流/行为检测仍是最终防线

---|---|---|
| 全量配置 / 三语 i18n / 五档强度 / 本地面板 | ✅ | `root/sahanaz1337/`, `bin/sah-pack.js` |
| 编译器：函数资格检查、AST → 字节码、密钥按常量池派生、异常表 | ✅ | `src/compiler/index.js` |
| 运行时：栈式字节码 VM + async 续体（generator 驱动挂起/恢复） | ✅ | `src/runtime/sah-runtime.js` |
| 打包器：`dist/` → HTML 注入 runtime/guard、JS 虚拟化、SHA-256 清单 | ✅ | `src/packer/index.js` |
| 检测器：11 项（低/中/高误报分级）+ 本地打分 + 客户端 attest hook | ✅ | `src/runtime/sah-guard.js` |
| 协议参考实现（Node）：Ed25519 token、服务端重算分、PoW、限流 | ✅ | `src/server/attest.js` |
| ISA 规范 | ✅ | `docs/isa.md` |
| JS ISA 随机化 / nestedVM 到运行时 | ⏳ | M3（当前解释器 opcode 映射固定） |
| BLAKE3-XOF 替换 xorshift 密钥流 | ⏳ | M3 |
| AST 层混淆叠加（字符串数组/CFF/死代码） | ⏳ | M3 |
| Vite / Webpack 插件、Rust axum 中间件 | ⏳ | 后续（当前为 CLI 与 Node 参考实现） |
| 闭包捕获、switch、for-of、生成器、展开/解构的 VM 支持 | ⏳ | M1（当前自动降级为原函数，不破坏语义） |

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

M0 的 JS ISA 表与编译器骨架。设计参考：xollvm 的 VM pass（fetch-decode-execute、随机 opcode、handler 变体、nestedVM）与 VMP 的保护编排（选择性虚拟化、调用边界、运行时自检）。
