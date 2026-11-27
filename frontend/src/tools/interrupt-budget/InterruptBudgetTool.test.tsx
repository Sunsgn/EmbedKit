import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as browserDownload from "../../services/browserDownload";
import InterruptBudgetTool from "./InterruptBudgetTool";
import { parseInterruptSourcesCsv } from "./interruptBudgetIo";
describe("InterruptBudgetTool workflow", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });
  it("calculates, saves, exports, and rejects invalid input", async () => {
    const download = vi
      .spyOn(browserDownload, "downloadBrowserText")
      .mockReturnValue({ fileName: "interrupt.json" });
    render(<InterruptBudgetTool />);
    fireEvent.click(screen.getByRole("button", { name: "计算中断预算" }));
    await waitFor(() => expect(screen.getByText("分析结果")).toBeVisible());
    expect(screen.getByText(/fixed-priority-interrupt-rta/)).toBeVisible();
    fireEvent.change(screen.getByLabelText("保存名称"), {
      target: { value: "控制环" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("已保存方案"),
    );
    fireEvent.click(screen.getByRole("button", { name: "JSON" }));
    expect(download).toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("中断栈预算 B"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "计算中断预算" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("中断栈预算必须是"),
    );
  });
  it("isolates invalid CSV rows deterministically", () => {
    const parsed = parseInterruptSourcesCsv(
      "id,name,priority,typical_rate_hz,maximum_rate_hz,typical_execution_us,maximum_execution_us,maximum_critical_us,stack_frame_bytes,deadline_us\na,IRQ,1,10,20,1,2,0,64,100\nb,坏行,x,1,2,1,2,0,64,100",
    );
    expect(parsed.sources).toHaveLength(1);
    expect(parsed.diagnostics).toHaveLength(1);
  });
});
