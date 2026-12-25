# Architecture

## 1. 目标与边界

WebVM 是一个**通用前端加壳器**：输入任意构建产物（`dist/`），输出经过保护的前端资源。

保护对象与强度：

| 目标 | 手段 | 强度 |
|---|---|---|
| HTML | 压缩、去注释、loader 注入 | 低（结构必须给浏览器） |
| CSS | 压缩、类名映射（保守模式） | 低–中 |
| JS / TS | AST 混淆 + 字节码 VM + 加密 + 自检 | 高（核心） |
| Vue / React | 构建后产物即 JS，直接进 JS 管线 | 高 |
| WASM | 仅外层壳 / 完整性 | 低 |

**边界**：浏览器没有 PE loader。所谓"壳" = loader stub + 加密分块 + 运行时解密 + VM 保护 JS。
**天花板**：装 stealth 的真 Chrome + 人工操作仍可通过；客户端一切可见，VM 只抬高成本。最终裁决在服务端。

---

## 2. 编译期管线

```
AST (Babel)
 → 作用域分析（绑定 / 闭包 / this / 类字段）
 → 函数选择器（大小、敏感度、是否纯逻辑、是否 async 打分）
 → 自定义 IR（SSA-lite）
 → 槽位分配（参数 / 局部 / 闭包 upvalue / 临时）
 → 字节码发射（JS ISA）
 → 硬化：随机 opcode 映射 → handler 变体 + 诱饵 → 寄存器 XOR → 分段 BLAKE3 加密
 → 函数体替换为 __vm_enter(fnId, args...)
 → loader stub + 加密 chunk 打包
```

### 与 xollvm / VMP 的对应

| 来源 | 借鉴 | 二改 |
|---|---|---|
| xollvm VM pass | fetch-decode-execute、随机 opcode、引擎池、变形引擎、handler 变体、nestedVM | 去 LLVM 化，补 JS 语义（属性、闭包、异常、async） |
| VMP | 选择性虚拟化、`icCallvm` 调用边界、runtime/载荷分离、自检 | 调用点级切进 VM，不做整文件虚拟化 |
| BLAKE3 | 单向派生 | `key = BLAKE3(payload_hash)`，密钥不落地，篡改 → 解出垃圾（无检查点） |

---

## 3. 运行期

```
loader stub → 解密 chunk → 完整性自检（密钥重建）→ 检测器本地采集打分
```

检测器分层（默认只记分，不硬崩）：

| 级别 | 检测器 | 默认 |
|---|---|---|
| low | webdriver、Headless UA、plugins、isTrusted、envConsistency | 开 |
| mid | cdp、stealthOverride、behaviorEntropy | 开（只记分） |
| high | devtools、debuggerTiming、stackCheck | 关 |

---

## 4. 协议：低请求防爬

原则：零轮询、一次一签、请求顺带、本地算分、按需挑战。

| 场景 | 额外请求 |
|---|---|
| 正常用户（有效 token） | 0 |
| 新会话首访 | 0（首次业务请求带 `X-SA-Attest`，响应 `Set-Cookie` 发 token） |
| token 过期 | 0（业务响应头续签） |
| 高风险 | 1（PoW 挑战重试一次） |

```
POST /api/xxx
X-SA-Attest: <base64(紧凑信号包, <2KB)>
→ 200 + Set-Cookie: __sa_t=<Ed25519 token>; HttpOnly; Secure; SameSite=Lax

token 载荷: { v, sid, iat, exp, risk, fph, ua, ip_prefix, jti }
后续请求: Cookie 自动携带 + X-SA-Fp 短头
高风险:   428 + X-SA-Challenge: <nonce>.<difficulty> → 本地 BLAKE3 PoW → 重试原请求
```

服务端：无状态验签（不查库）+ 服务端重算分（不信客户端 score）+ 限流 + 可选边缘指纹。
响应分档：`allow / challenge / decoy / deny`。

---

## 5. 配置

唯一真相源：`root/sahanaz1337/`

- `sah.config.full.json` — 全量选项显式写出（133 项）
- `sah.config.schema.json` — 类型 / 默认值 / 枚举
- `sah.profiles.json` — `off / basic / standard / strong / max` 五档映射
- `i18n/{ZH_CN,TW_ZH,Eng}.json` — 三语标签与枚举对照

`strength` 只是一键预设；任何显式值或 `overrides` 覆盖它。面板（`sah-pack ui`）只做两件事：选强度 + 展开高级项。

---

## 6. 里程碑

| 阶段 | 内容 |
|---|---|
| v0.1 | 配置系统 + CLI + 本地面板（当前） |
| M0 | JS ISA 表 + 编译器骨架 + 同步函数 VM |
| M1 | 闭包 / this / 属性访问 / 异常表 |
| M2 | async/await 续体栈 |
| M3 | 硬化层：randISA、BLAKE3 加密、handler 变体/诱饵、nestedVM |
| M4 | 检测器 + 打分 + 响应策略 |
| M5 | 兼容性语料 + 误报率报告 |
