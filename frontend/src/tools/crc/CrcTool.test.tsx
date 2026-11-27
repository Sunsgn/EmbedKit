import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import CrcTool from './CrcTool';

describe('CrcTool engineering workflow', () => {
  beforeEach(() => localStorage.clear());
  it('selects a named model and calculates a documented check vector', () => {
    render(<CrcTool />);
    fireEvent.click(screen.getByRole('button', { name: 'UTF-8 文本' }));
    fireEvent.change(screen.getByLabelText('CRC 输入'), { target: { value: '123456789' } });
    fireEvent.change(screen.getByLabelText('CRC 参数模型'), { target: { value: 'crc16-ccitt-false' } });

    expect(screen.getByText('0x29B1')).toBeVisible();
    expect(screen.getByText('0..9（9/9 字节）')).toBeVisible();
  });

  it('keeps valid batch frames when another row is damaged', () => {
    render(<CrcTool />);
    fireEvent.click(screen.getByLabelText('每行一帧批量计算'));
    fireEvent.change(screen.getByLabelText('CRC 输入'), { target: { value: '01 03\nnot-hex\n12 34' } });

    expect(screen.getAllByText('正常')).toHaveLength(2);
    expect(screen.getByText(/HEX 数据必须/)).toBeVisible();
  });

  it('exposes custom parameters and generated C with verification guidance', () => {
    render(<CrcTool />);
    fireEvent.change(screen.getByLabelText('CRC 参数模型'), { target: { value: 'custom' } });
    expect(screen.getByLabelText('CRC 多项式')).toHaveValue('0x8005');
    fireEvent.click(screen.getByText('生成可移植 C 参考实现'));
    expect((screen.getByLabelText('CRC C 代码') as HTMLTextAreaElement).value).toContain('crc_compute');
    expect(screen.getByText(/check 向量/)).toBeVisible();
  });

  it('appends, verifies and saves a reusable CRC preset', () => {
    render(<CrcTool />);
    fireEvent.click(screen.getByRole('button', { name: '追加 CRC' }));
    expect(screen.getByText('01 03 00 00 00 02 C4 0B')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '验证整帧' }));
    fireEvent.change(screen.getByLabelText('CRC 输入'), { target: { value: '01 03 00 00 00 02 C4 0B' } });
    expect(screen.getByText('通过')).toBeVisible();
    fireEvent.change(screen.getByLabelText('CRC 预设名称'), { target: { value: 'Modbus 设备' } });
    fireEvent.click(screen.getByRole('button', { name: '保存预设' }));
    expect(screen.getByText('已保存预设“Modbus 设备”')).toBeVisible();
  });

  it('requires a complete explicit parameter text candidate before applying it', () => {
    render(<CrcTool />);
    fireEvent.click(screen.getByText('从参数文本建立候选模型'));
    const input = screen.getByLabelText('CRC 参数文本');
    fireEvent.change(input, { target: { value: 'Width=16\nPoly=1021' } });
    expect(screen.getByText(/未知项：/)).toBeVisible();
    expect(screen.getByRole('button', { name: '应用完整候选' })).toBeDisabled();
    fireEvent.change(input, { target: { value: 'Name=Imported\nWidth=16\nPoly=1021\nInit=FFFF\nRefIn=false\nRefOut=false\nXorOut=0000' } });
    fireEvent.click(screen.getByRole('button', { name: '应用完整候选' }));
    expect(screen.getByLabelText('CRC 参数模型')).toHaveValue('custom');
    expect(screen.getByLabelText('CRC 多项式')).toHaveValue('0x1021');
    expect(screen.getByText(/请用 check 向量验证/)).toBeVisible();
  });

  it('marks imported parameters verified only after declared catalogue vectors pass', () => {
    render(<CrcTool />);
    fireEvent.click(screen.getByText('从参数文本建立候选模型'));
    fireEvent.change(screen.getByLabelText('CRC 参数文本'), { target: { value: 'Name=MODBUS\nWidth=16\nPoly=8005\nInit=FFFF\nRefIn=true\nRefOut=true\nXorOut=0000\nCheck=4B37\nResidue=0000' } });
    expect(screen.getByText('CRC 参数已通过目录向量验证')).toBeVisible();
    expect(screen.getByText(/期望 0x4B37 \/ 实际 0x4B37 \/ 通过/)).toBeVisible();
  });
});
