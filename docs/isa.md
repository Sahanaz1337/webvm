# JS ISA v0.1

栈式字节码虚拟机，配局部槽位数组（参数按顺序占前 N 个槽位）。所有函数共享同一解释器运行时 `__sah`；每个函数体替换为 `__sah.exec(id, arguments, this)`。

## 编码格式

- 字节码：一维整数数组（opcode + 内联操作数）。
- 常量池 `consts`：字符串、数字、对象键名。
- 加密：**BLAKE3-XOF** 密钥流（4 字节一个字）逐字 XOR，实现见 `src/crypto/blake3.js`（通过官方 35 组测试向量）。
- **密钥不落地**：`key32 = BLAKE3(consts + params + name)`，密钥流 `BLAKE3-XOF("webvm-bc|name|params", key=key32)`。
  篡改常量池/函数名/参数表 → 密钥变化 → 解出垃圾指令，**没有 `if(tampered)` 检查点**（已在测试中验证）。
- **opcode 按函数随机化**：每个函数的 opcode 编号经独立洗牌置换，运行时 `perm[localOp] -> semanticOp` 映射；`perm` 尾部含诱饵槽位（永不执行）。
- 异常表：`handlers: [{ start, end, handler, stack }]`，异常时回卷栈并跳入 handler。
- 合格函数类型：`FunctionDeclaration` / `FunctionExpression` / `ArrowFunctionExpression` / `ObjectMethod` / `ClassMethod`。
- 新增指令（序号 59–63）：`CLOSURE`（59，操作数 fnId/count 后接 (kind,index) 对，kind 0=父局部槽 cell，1=父 upvalue cell）、`UPVAL_LOAD`（60）、`UPVAL_STORE`（61）、`FOR_START`（62，kind 0=for-of，1=for-in）、`FOR_STEP`（63，iterSlot/valueSlot）。
- 序号 64–68：`JMP_IF_NOT_UNDEF`（64，栈顶非 undefined 则跳，支持 `a = 默认` 仅在 undefined 生效）、`REST_ARGS`（65，从 arguments 取第 k 个起切出数组）、`SLICE_FROM`（66，从数组第 k 项切片，用于解构 rest）、`YIELD`（67，向调用者产出值并接收下次 next(v) 输入）、`YIELD_STAR`（68，委托迭代器）。
- **生成器协议**：`fn.isGenerator` 时 `exec` 返回由内部 generator 驱动器包装的迭代器，完整支持 `.next(v)` / `.throw(e)` / `.return()` / 可迭代协议；包装器外层用 `return yield* __sah.exec(...)` 原生代理所有迭代器方法。
- 闭包通过**共享 cell 对象** `{v}` 实现跨层读写（父函数捕获槽位自动装箱为 cell，`cellSlots` 在帧初始化时包装）；wrapper 把最外层自由变量以 `{v: name}` 单元数组传入（第 4 个参数）。因此共享闭包、计数器、自引用递归、多层嵌套捕获均可进 VM。
- **nestedVM（真正的 VM-in-VM）**：对满足内层子集（纯数值/控制流、无 upvalue、同步）的函数，编译出独立的 mini 字节码（三字段定长指令 `op, a, b`），运行时由外层字节码 VM 执行 **mini 解释器自身的字节码**（`sahMiniVM` 也被编译成字节码并注册），再由内层 mini 解释器执行目标 mini 字节码——两层解释器都是运行时解释执行，不是简单封装调用。

## 操作码表

| 值 | 名称 | 操作数 | 说明 |
|---|---|---|---|
| 0 | `PUSH_K` | constIdx / slot | 压入常量池常量 K[i] |
| 1 | `PUSH_UNDEF` | - | 压入 undefined |
| 2 | `PUSH_NULL` | - | 压入 null |
| 3 | `PUSH_TRUE` | - | 压入 true |
| 4 | `PUSH_FALSE` | - | 压入 false |
| 5 | `LOAD_ARG` | constIdx / slot | 读取槽位 a[i] |
| 6 | `STORE_ARG` | constIdx / slot | 弹出并写入槽位 |
| 7 | `LOAD_LOCAL` | constIdx / slot | 读取局部槽位 |
| 8 | `STORE_LOCAL` | constIdx / slot | 弹出并写入局部槽位 |
| 9 | `POP` | - | 弹栈 |
| 10 | `DUP` | - | 复制栈顶 |
| 11 | `SWAP` | - | 交换栈顶两项 |
| 12 | `ADD` | - | a+b（含字符串拼接） |
| 13 | `SUB` | - | a-b |
| 14 | `MUL` | - | a*b |
| 15 | `DIV` | - | a/b |
| 16 | `MOD` | - | a%b |
| 17 | `POW` | - | Math.pow(a,b) |
| 18 | `BIT_AND` | - | a & b |
| 19 | `BIT_OR` | - | a | b |
| 20 | `BIT_XOR` | - | a ^ b |
| 21 | `SHL` | - | a << b |
| 22 | `SHR` | - | a >> b |
| 23 | `USHR` | - | a >>> b |
| 24 | `LT` | - | a < b |
| 25 | `GT` | - | a > b |
| 26 | `LE` | - | a <= b |
| 27 | `GE` | - | a >= b |
| 28 | `EQ` | - | a == b |
| 29 | `NEQ` | - | a != b |
| 30 | `SEQ` | - | a === b |
| 31 | `SNEQ` | - | a !== b |
| 32 | `IN` | - | a in b |
| 33 | `INSTANCEOF` | - | a instanceof b |
| 34 | `NEG` | - | -a |
| 35 | `NOT` | - | !a |
| 36 | `BIT_NOT` | - | ~a |
| 37 | `TYPEOF` | - | typeof a |
| 38 | `VOID` | - | void a |
| 39 | `JMP` | target | 无条件跳转 pc=t |
| 40 | `JMP_IF_FALSE` | target | 弹出条件，假则跳 |
| 41 | `JMP_IF_TRUE` | target | 弹出条件，真则跳 |
| 42 | `JMP_IF_NULLISH` | target | 栈顶为 null/undefined 则跳（保留栈顶值） |
| 43 | `CALL` | argc | f(...args) |
| 44 | `CALL_METHOD` | argc | obj[k](...args) |
| 45 | `NEW` | argc | Reflect.construct(C,args) |
| 46 | `RET` | - | 弹出并返回 |
| 47 | `GET_PROP` | constIdx / slot | obj[name] |
| 48 | `SET_PROP` | constIdx / slot | obj[name]=v |
| 49 | `GET_ELEM` | - | obj[k] |
| 50 | `SET_ELEM` | - | obj[k]=v |
| 51 | `NEW_ARRAY` | argc | 弹出 n 个元素组成数组 |
| 52 | `NEW_OBJECT` | - | 压入 {} |
| 53 | `OBJECT_SET` | - | obj[k]=v 后把 obj 压回栈顶 |
| 54 | `THROW` | - | 抛出栈顶异常 |
| 55 | `AWAIT` | - | 挂起并 yield Promise（恢复后压入结果） |
| 56 | `LOAD_THIS` | - | 压入 thisArg |
| 57 | `PUSH_ARGUMENTS` | - | 压入实参数组副本 |
| 58 | `GET_GLOBAL` | constIdx | 读取全局对象属性 |

## 调用边界（VMP `icCallvm` 思路）

仅虚拟化**通过资格检查**的函数：参数全为简单标识符、无自由变量（闭包捕获的外层变量会跳过）、不含嵌套函数/类/with/解构/展开/switch 等未建模语法。
未通过资格检查的函数保持原样执行（自动降级），保证兼容性优先。

资格检查在编译器内抛出 `Unsupported` 实现，选择器捕获后跳过该函数。

## 分层防御扩展（v0.7）

- 编译器在每条函数真实指令序列之后追加**不可达诱饵字节码区**（`meta.decoy = { offset, count, constStart, fakeN }`），填充伪密钥常量 `__sah_decoy_key_*`；`perm` 表额外包含诱饵槽位，使静态反编译难以区分真实逻辑与诱饵。
- 运行时 `sah-defense.js` 在 `exec` 前执行完整性/钩子/堆栈/DevTools/断点时序检查；任一策略到达 `decoy` / `disrupt` / `deny` 时切换诱饵结果，保证会话内一致但语义错误。
- 认证头升级为 v2：`{ v: 2, b: bits, t: Date.now(), fph: fingerprint, r: runtimeProof, d?: 1 }`。服务端 `createGuardFromConfig` 按 `defense.virtualDebug.antiLLM.requireRuntimeProof` 与 `protocol.token.bind.fingerprint` 校验运行时证明、时效与指纹绑定。
