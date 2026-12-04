# 硬件与PCB项目事实

| 类别 | 项目值 | 状态 | 来源/位置 | 适用版本 |
|---|---|---|---|---|
| EDA及版本 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| 原理图/PCB/BOM权威文件 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| 板卡版本和变体 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| EBOM/MBOM/变体矩阵及发布状态 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| 器件库、封装库版本和批准状态 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| AVL/替代料及批准状态 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| 当前ECO/ECN及生效批次 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| 电源输入、功耗和时序 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| 处理器及关键器件完整MPN | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| 电压域和接口 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| 安全/隔离/环境等级 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| PCB层叠、材料、铜厚 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| 制造能力和网络类 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| 阻抗、长度、间距规则来源 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| SI/PI/DFM/DFA/DFT/专项可靠性适用性矩阵 | NOT_EVALUATED | UNKNOWN | UNKNOWN | UNKNOWN |
| 专项门禁输入、负责人、状态和证据 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| ERC/DRC执行方式 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| Gerber独立回读工具 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |
| 真实板卡验证方式 | UNKNOWN | UNKNOWN | UNKNOWN | UNKNOWN |

AI不能访问真实EDA数据库时，PCB工作状态最高为`PLAN_ONLY`；只有独立回读证据才能进入最终制造输出判定。缺制造商/完整MPN、变体装配状态、批准库/AVL或存在字段冲突时，BOM不得进入`PROCUREMENT_READY`；权威链、EBOM/MBOM对账或ECO未闭环时不得进入`PRODUCTION_RELEASED`。
