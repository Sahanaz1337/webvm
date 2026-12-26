# JavaScript 字节码指令表

[构建流程](architecture.md) · [编译器](../src/compiler/index.js) · [运行时](../src/runtime/sah-runtime.js)

本表依据当前分支的 `OPS` 定义，列出 0 至 71 共 72 条语义指令。编译器与解释器共享这份定义。函数定义中的局部编号可能与表内编号不同。

## 执行模型

运行时按函数建立执行帧，用栈保存中间值，使用参数、局部槽位和闭包引用保存变量。常量池存放字面量和属性名。异常表用于恢复栈深度并转入处理代码。生成器通过迭代器暂停和恢复，异步函数由 Promise 驱动继续执行。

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
| 8 | `STORE_LOCAL` | slot | 弹出并写入局部槽位。负数操作数表示为 `~slot` 创建独立的词法绑定 |
| 9 | `POP` | - | 弹栈 |
| 10 | `DUP` | - | 复制栈顶 |
| 11 | `SWAP` | - | 交换栈顶两项 |
| 12 | `ADD` | - | a+b（含字符串拼接） |
| 13 | `SUB` | - | a-b |
| 14 | `MUL` | - | a*b |
| 15 | `DIV` | - | a/b |
| 16 | `MOD` | - | a%b |
| 17 | `POW` | - | `a ** b`，保留原生 Number 和 BigInt 的运算规则 |
| 18 | `BIT_AND` | - | a & b |
| 19 | `BIT_OR` | - | a &#124; b |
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
| 44 | `CALL_METHOD` | argc | 兼容旧版按属性键调用方法的指令 |
| 45 | `NEW` | argc | 使用给定实参调用构造器 |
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
| 59 | `CLOSURE` | fnId, count, 捕获项 | 根据函数与捕获列表创建闭包 |
| 60 | `UPVAL_LOAD` | index | 读取外层共享变量 |
| 61 | `UPVAL_STORE` | index | 弹出并写回外层共享变量 |
| 62 | `FOR_START` | kind | 为 for-of 或 for-in 构造迭代状态 |
| 63 | `FOR_STEP` | iterSlot, valueSlot | 读取下一项并更新循环状态 |
| 64 | `JMP_IF_NOT_UNDEF` | target | 栈顶值已定义时跳转 |
| 65 | `REST_ARGS` | start | 收集剩余参数 |
| 66 | `SLICE_FROM` | start | 收集数组解构的剩余项 |
| 67 | `YIELD` | - | 产出值并等待下一次恢复 |
| 68 | `YIELD_STAR` | - | 将迭代委托给另一可迭代对象 |
| 69 | `CALL_RECEIVER` | argc | 使用求值实参前取得的方法和原接收对象调用函数 |
| 70 | `UPDATE_VALUE` | flags | 执行数值更新，依次压入表达式结果和待写回的新值 |
| 71 | `POS` | - | 一元正号 `+x`，对 BigInt 或 Symbol 抛出 TypeError |

`UPDATE_VALUE` 的最低位为 1 时自增，为 0 时自减。第 2 位为 1 时取前置结果，为 0 时取后置结果。执行一次数值转换，保留 Number 或 BigInt 类型。随后的局部变量或闭包写入只消耗新值。

## 迭代和暂停

计数循环 `for (let …; …; …)` 在首次判断之前及每次更新之前复制被闭包捕获的循环变量。`continue` 也先复制再更新。同一轮创建的闭包共享该轮绑定。循环体内的词法声明与 `catch` 参数会在重新进入时创建独立绑定。

`argumentCount` 记录源形参个数，限制实参写入局部槽位的范围。解构变量从所有形参之后开始分配。额外实参仍可由 `arguments` 和剩余参数读取。包装器保留默认值与剩余参数的位置以匹配 `Function.length`，默认表达式由运行时执行一次。

`FOR_START` 取得迭代器并保存它的 `next`，`FOR_STEP` 逐次读取结果。`for…of` 循环体提前退出时按从内到外的顺序关闭迭代器。`continue`、自然耗尽或当前迭代器取值失败时，不额外调用该迭代器的 `return`。`for…in` 遵循原生属性枚举顺序及原型链遮蔽规则。闭包捕获循环头声明的 `let` 或 `const` 时每轮获得独立绑定，`var` 共享原绑定。

同步生成器的 `yield*` 由宿主转发 `next`、`throw` 和 `return`。异步生成器在单层 VM 中执行。函数包装器区分 `await`、`yield` 和 `yield*`，等待中的值由包装器恢复，只有显式产出的值才交给调用方。`for await…of` 仍走原生回退路径。含新指令的脚本须与同一次构建的运行时一起部署。

## 语义与回退

闭包和迭代见[闭包测试](https://github.com/Sahanaz1337/webvm/blob/main/test/closures.js)。生成器、默认值、解构和剩余参数见[生成器测试](https://github.com/Sahanaz1337/webvm/blob/main/test/generators.js)。编译器按函数判断语法支持情况，遇到未支持的构造时保留原生执行路径。部分普通调用及方法调用中的展开参数由内层执行。直接 `eval` 和 `with` 的受限形式保留原生词法操作，其他形式保留整个脚本。动态作用域脚本都跳过 AST 重写。其余函数的 AST 处理由项目配置决定。参见[函数统计](architecture.md#函数统计)。

## 内层执行

内层指令使用三个字一组的独立格式。其解释器自身由外层编译器编译。`await` 只在执行到相应指令时交出控制权，恢复时保留原操作栈和共享变量。局部变量按调用创建，闭包只持有所捕获的变量。下表列出本版涉及的内层编号，编号与上方外层指令表相互独立。

| 编号 | 作用 |
| --- | --- |
| 23 | 丢弃表达式结果 |
| 24–26 | 静态属性、计算属性与全局读取 |
| 27 | 按捕获关系创建闭包 |
| 28–30 | 抛出、等待、返回 |
| 31–34 | 建立实参数组、追加参数、展开迭代器、调用或构造 |
| 35–36 | 复制栈顶、压入 `undefined` |
| 37 | 在原词法环境中执行保留的直接求值 |
| 38 | 对象名称查找及屏蔽检查，必要时回到原词法环境 |

## 相邻指令合并

`vm.isa.superOps` 启用时，解释器可以把 `LOAD_LOCAL` 和紧随的 `GET_PROP`、`LOAD_LOCAL`、`PUSH_K` 或 `RET` 放在同一次分发中执行。合并仅在执行时进行，保持指令编号、求值顺序和异常所在的指令位置。`__sah.executionStats().fusedPairs` 记录实际合并次数。

## 随机 handler 变体与诱饵字节码

`vm.isa.handlerVariants`（1 至 8）为每个语义操作码分配多套随机局部编号，并在编译发射指令时随机选择变体索引写入 `meta.vmap`。解释器解码后按变体索引分派至语义等价的独立 handler 实现，`__sah.executionStats().variantHits` 与各引擎的 `variantHits` 统计实际执行的变体指令分布。

启用 `defense.virtualDebug.decoyBytecode.enabled` 且发生诱饵响应时，运行时会解密并从 `meta.decoy.offset` 起真实执行栈安全的诱饵字节码区域（单层和嵌套定义均保留该区域），并由 `workflowDisruption.mode` 决定输出会话一致诱饵（`decoy`）、动态漂移与探测面污染（`disrupt`）或硬中断拒绝（`deny`）。`__sah.executionStats()` 中的 `decoyExecutions` 与 `decoySteps` 记录实际执行的诱饵次数与步数。
