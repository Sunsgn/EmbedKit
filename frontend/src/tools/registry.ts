import { lazy } from 'react';
import { Activity, BatteryCharging, Binary, Braces, Bug, Bus, Cable, CircuitBoard, FileCode2, FileDigit, FileSearch, FileWarning, Files, Gauge, Hash, KeyRound, Map as MapIcon, Microchip, Network, Replace, ScrollText, Timer } from 'lucide-react';
import type { ToolDefinition } from './types';

const loadBasic = <K extends 'FloatConverter' | 'UartCalculator'>(name: K) => lazy(() => import('../features/toolbox/BasicTools').then(module => ({ default: module[name] })));
export const toolRegistry: ToolDefinition[] = [
  { apiVersion: 1, id: 'number', version: '1.1.0', title: '进制、字节序与位域', description: '批量转换、掩码与字节重排', detail: '支持任意长度整数进制转换、8 至 64 位位域分析，以及常用 16/32 位字节序批量转换与报告导出。', category: 'conversion', keywords: ['进制', '字节序', '位域', '掩码', '批量'], requiresAgent: false, icon: Binary, component: lazy(() => import('./number/NumberTool')) },
  { apiVersion: 1, id: 'crc', version: '1.1.0', title: 'CRC 与字节序', description: '自定义CRC、批量校验与C代码', detail: '支持常用CRC模型、自定义参数、字节范围、批量帧、大小端线序和可移植C参考实现。', category: 'protocol', keywords: ['CRC', '校验', '字节序', '批量'], requiresAgent: false, icon: Hash, component: lazy(() => import('./crc/CrcTool')) },
  { apiVersion: 1, id: 'crypto', version: '1.0.0', title: '加解密与签名', description: 'AES、DES、3DES与国密算法', detail: '本地执行AES、DES、3DES、SM2、SM3和SM4，支持常用模式、编码、签名验签与标准向量自检。', category: 'conversion', keywords: ['AES', 'DES', '3DES', 'SM2', 'SM3', 'SM4', '国密', '加密', '解密', '签名'], requiresAgent: false, icon: KeyRound, component: lazy(() => import('./crypto/CryptoTool')) },
  { apiVersion: 1, id: 'float', version: '1.0.0', title: 'IEEE 754 Float32', description: '浮点位模式与字节序', detail: '查看浮点数的位模式及大端、小端字节序。', category: 'conversion', keywords: ['浮点', 'IEEE754'], requiresAgent: false, icon: Replace, component: loadBasic('FloatConverter') },
  { apiVersion: 1, id: 'uart', version: '1.0.0', title: 'UART 传输时间', description: '帧格式、吞吐量和耗时', detail: '根据波特率与帧格式计算有效吞吐量和理论传输时间。', category: 'calculation', keywords: ['UART', '波特率', '耗时'], requiresAgent: false, icon: Gauge, component: loadBasic('UartCalculator') },
  { apiVersion: 1, id: 'can', version: '1.1.0', title: 'CAN 帧与负载分析', description: '单帧时序、周期报文集合与总线负载', detail: '分析经典 CAN 标准帧和扩展帧，并从真实 CSV 报文清单计算理论最坏平均负载、同步突发窗口与逐报文贡献。', category: 'protocol', keywords: ['CAN', 'DLC', '总线', '负载', '周期报文'], requiresAgent: false, icon: CircuitBoard, component: lazy(() => import('./can/CanTool')) },
  { apiVersion: 1, id: 'timer', version: '1.1.0', title: '定时器 / PWM', description: '寄存器核算与目标频率反求', detail: '核算 PSC、ARR、CCR，并按目标频率、占空比、误差和分辨率枚举边沿/中心对齐候选。', category: 'calculation', keywords: ['定时器', 'PWM', 'PSC', 'ARR'], requiresAgent: false, icon: Timer, component: lazy(() => import('./timer/TimerTool')) },
  { apiVersion: 1, id: 'adc', version: '1.1.0', title: 'ADC 与分压', description: '量化、容差、采样建立与校准', detail: '计算 ADC/分压电压范围、源阻抗、采样 RC 风险、两点校准及电阻功耗。', category: 'calculation', keywords: ['ADC', '分压', '电压'], requiresAgent: false, icon: Activity, component: lazy(() => import('./adc/AdcTool')) },
  { apiVersion: 1, id: 'battery-budget', version: '1.0.0', title: '电池续航与功耗预算', description: '工作状态、供电效率、容量降额与峰值压降', detail: '按电池包、电源轨、负载状态和峰值并发建立可复现功耗预算，计算典型与最坏续航，隔离 CSV 坏行并导出审计证据。', category: 'calculation', keywords: ['电池', '续航', '功耗', '低功耗', '容量', '峰值电流'], requiresAgent: false, icon: BatteryCharging, component: lazy(() => import('./battery-budget/BatteryBudgetTool')) },
  { apiVersion: 1, id: 'i2c-budget', version: '1.0.0', title: 'I²C 上拉与时序裕量', description: '上拉窗口、RC 上升、漏电与实测波形核对', detail: '根据总线电容、器件 VOL/IOL、上拉容差和漏电计算电阻范围，并按标准或自定义时序限制核对计算值与真实波形证据。', category: 'calculation', keywords: ['I2C', 'I²C', '上拉电阻', '时序', '上升时间', 'VOL', 'IOL'], requiresAgent: false, icon: Cable, component: lazy(() => import('./i2c-budget/I2cBudgetTool')) },
  { apiVersion: 1, id: 'ihex', version: '1.0.0', title: 'Intel HEX', description: '记录校验、地址与 BIN 导出', detail: '校验 Intel HEX 记录、解析扩展地址并生成空洞填充为 FF 的 BIN。', category: 'firmware', keywords: ['HEX', '固件', 'BIN'], requiresAgent: false, icon: FileCode2, component: lazy(() => import('./ihex/IntelHexTool')) },
  { apiVersion: 1, id: 'bin', version: '1.0.0', title: 'BIN 文件', description: '大小、CRC 和内容概览', detail: '在浏览器本地分析二进制文件的大小、CRC32、空白比例和头尾字节。', category: 'firmware', keywords: ['BIN', '固件', 'CRC'], requiresAgent: false, icon: Binary, component: lazy(() => import('./bin/BinaryTool')) },
  { apiVersion: 1, id: 'map', version: '1.0.0', title: 'MAP 快速分析', description: '内存、模块、风险和优化', detail: '复用通用 MAP 解析器，快速查看格式、覆盖率、Flash/RAM 和优化建议。', category: 'analysis', keywords: ['MAP', '内存', '优化'], requiresAgent: false, icon: MapIcon, component: lazy(() => import('./map/MapTool')) },
  { apiVersion: 1, id: 'modbus', version: '1.0.0', title: 'Modbus RTU / TCP', description: '请求生成、响应解析与校验', detail: '生成常用功能码请求，校验 RTU CRC 与 TCP MBAP，并解析正常和异常响应。', category: 'protocol', keywords: ['Modbus', 'RTU', 'TCP', '寄存器'], requiresAgent: false, icon: Network, component: lazy(() => import('./modbus/ModbusTool')) },
  { apiVersion: 1, id: 'frame', version: '2.3.0', title: '协议文档与帧解析', description: '协议框架识别、帧模板、组帧与批量拆包', detail: '可独立保存手工帧模板，也可在本地提取 PDF、DOCX、XLSX 和文本建立协议模型；支持组帧、严格错误定位、连续日志拆包及 CSV、Markdown、JSON 证据导出。', category: 'protocol', keywords: ['协议文档', '协议框架', '帧模板', '批量', '协议帧', 'PDF', 'DOCX', 'XLSX', '字段解码', 'SUM8', 'XOR8', 'CRC', '拆包'], requiresAgent: false, icon: Braces, component: lazy(() => import('./frame/FrameTool')) },
  { apiVersion: 1, id: 'hardfault', version: '1.0.0', title: 'Cortex-M HardFault', description: '堆栈、SCB 状态与故障证据', detail: '解析异常堆栈和 CFSR/HFSR，提取故障地址、原因证据与 ELF 定位输入。', category: 'analysis', keywords: ['HardFault', 'CFSR', 'HFSR', '堆栈'], requiresAgent: false, icon: Bug, component: lazy(() => import('./hardfault/HardFaultTool')) },
  { apiVersion: 1, id: 'fault-investigation', version: '1.0.0', title: '故障调查', description: '日志、构建产物、地址证据与修复复测', detail: '串联 HardFault、ELF/DWARF、MAP、CMSIS-SVD 和测试记录，保存冲突、可信度、未知项与可审计报告。', category: 'analysis', keywords: ['故障', 'HardFault', 'ELF', 'MAP', 'SVD', '复测'], requiresAgent: false, icon: FileWarning, component: lazy(() => import('./fault-investigation/FaultInvestigationTool')) },
  { apiVersion: 1, id: 'srec', version: '1.0.0', title: 'Motorola SREC', description: '记录校验、地址与 BIN 导出', detail: '解析 S1/S2/S3 数据及计数、终止记录，校验并导出空洞填充为 FF 的 BIN。', category: 'firmware', keywords: ['SREC', 'S19', 'Motorola', '固件'], requiresAgent: false, icon: FileDigit, component: lazy(() => import('./srec/SrecTool')) },
  { apiVersion: 1, id: 'firmware', version: '1.0.0', title: '固件合并与比较', description: '基地址、重叠策略与差异区间', detail: '按基地址合并 BIN 分段，检查冲突并比较连续差异区间、大小与 CRC32。', category: 'firmware', keywords: ['固件', '合并', '比较', 'BIN'], requiresAgent: false, icon: Files, component: lazy(() => import('./firmware/FirmwareTool')) },
  { apiVersion: 1, id: 'svd', version: '1.1.0', title: 'CMSIS-SVD 寄存器', description: '外设、派生寄存器、字段与地址', detail: '本地解析 SVD 与 derivedFrom 继承，检索寄存器/字段，解码转储并导出位置证据。', category: 'analysis', keywords: ['SVD', 'CMSIS', '寄存器', '位域'], requiresAgent: false, icon: Microchip, component: lazy(() => import('./svd/SvdTool')) },
  { apiVersion: 1, id: 'dbc', version: '1.0.0', title: 'CAN DBC 解码', description: '消息、信号、位序与物理值', detail: '本地导入 DBC，检索消息和信号，按 Intel/Motorola 位序解码帧并导出结果。', category: 'protocol', keywords: ['CAN', 'DBC', '信号', 'Motorola'], requiresAgent: false, icon: Bus, component: lazy(() => import('./dbc/DbcTool')) },
  { apiVersion: 1, id: 'elf', version: '1.0.0', title: 'ELF / AXF 分析', description: '架构、段、节区、符号与 DWARF 能力', detail: '分析已有 ELF、AXF 或 OUT 构建产物，不重新编译；输出入口、内存布局、符号与源码定位能力证据。', category: 'analysis', keywords: ['ELF', 'AXF', 'DWARF', '符号', '地址'], requiresAgent: true, icon: FileSearch, component: lazy(() => import('./elf/ElfTool')) },
  { apiVersion: 1, id: 'communication-log', version: '1.0.0', title: '通信日志分析', description: '导入、清洗与核对 RX/TX 原始证据', detail: '本地导入 TXT 或 CSV 通信日志，隔离损坏行，保留方向、时间、字节与原始行证据；不依赖项目、设备或 Local Agent。', category: 'analysis', keywords: ['通信日志', '串口日志', 'RX', 'TX', 'CSV', 'HEX'], requiresAgent: false, icon: ScrollText, component: lazy(() => import('./communication-log/CommunicationLogTool')) },
];

export function findTool(id: string | undefined) { return id ? toolRegistry.find(tool => tool.id === id) ?? null : null; }

export function validateToolRegistry(registry = toolRegistry) {
  const ids = new Set<string>(), errors: string[] = [];
  for (const tool of registry) {
    if (tool.apiVersion !== 1) errors.push(`${tool.id}: unsupported apiVersion ${tool.apiVersion}`);
    if (!tool.id.trim()) errors.push('Tool id must not be empty');
    else if (ids.has(tool.id)) errors.push(`${tool.id}: duplicate tool id`);
    ids.add(tool.id);
  }
  return errors;
}
