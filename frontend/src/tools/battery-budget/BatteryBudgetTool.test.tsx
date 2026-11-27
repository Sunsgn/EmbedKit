import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as browserDownload from "../../services/browserDownload";
import BatteryBudgetTool from "./BatteryBudgetTool";

describe("BatteryBudgetTool workflow", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("offers a beginner quick estimate with common units and keeps advanced inputs collapsed", async () => {
    render(<BatteryBudgetTool />);
    expect(screen.getByText("快速估算")).toBeVisible();
    expect(screen.getByLabelText("电池容量 mAh")).toHaveValue(2400);
    expect(screen.getByLabelText("休眠电流 μA")).toHaveValue(15);
    expect(screen.getByText(/高级工程设置/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "快速计算续航" }));
    await waitFor(() => expect(screen.getByText("计算结果")).toBeVisible());
    expect(screen.getByRole("status")).toHaveTextContent("快速估算完成");
  });

  it("calculates a traceable budget and exports all evidence formats", async () => {
    const download = vi
      .spyOn(browserDownload, "downloadBrowserText")
      .mockReturnValue({ fileName: "battery-budget.json" });
    render(<BatteryBudgetTool />);

    fireEvent.click(screen.getByRole("button", { name: "计算功耗与续航" }));
    await waitFor(() => expect(screen.getByText("计算结果")).toBeVisible());
    expect(screen.getByText("典型续航")).toBeVisible();
    expect(screen.getByText(/算法 battery-energy-budget v1.0.0/)).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: "JSON 证据" }));
    fireEvent.click(screen.getByRole("button", { name: "负载 CSV" }));
    fireEvent.click(screen.getByRole("button", { name: "Markdown 报告" }));
    expect(download).toHaveBeenCalledTimes(3);
    expect(download.mock.calls[0][0]).toContain('"inputDigest"');
    expect(download.mock.calls[1][0]).toContain("worst_wh_per_day");
    expect(download.mock.calls[2][0]).toContain("能力边界");
  });

  it("reports invalid input and clears stale results", async () => {
    render(<BatteryBudgetTool />);
    fireEvent.click(screen.getByRole("button", { name: "计算功耗与续航" }));
    await waitFor(() => expect(screen.getByText("计算结果")).toBeVisible());

    fireEvent.change(screen.getByLabelText("高级目标续航 天"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "计算功耗与续航" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("目标续航必须是"),
    );
    expect(screen.queryByText("计算结果")).not.toBeInTheDocument();
  });

  it("saves, restores, and deletes a reusable local scenario", async () => {
    render(<BatteryBudgetTool />);
    fireEvent.change(screen.getByLabelText("保存名称"), {
      target: { value: "现场节点" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("已保存方案"),
    );

    fireEvent.change(screen.getByLabelText("方案名称"), {
      target: { value: "临时修改" },
    });
    fireEvent.change(screen.getByLabelText("本地方案"), {
      target: {
        value: (
          screen.getByRole("option", { name: "现场节点" }) as HTMLOptionElement
        ).value,
      },
    });
    expect(screen.getByLabelText("方案名称")).toHaveValue("低功耗设备");
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    expect(
      screen.queryByRole("option", { name: "现场节点" }),
    ).not.toBeInTheDocument();
  });

  it("imports valid CSV rows and isolates bad rows with original line evidence", async () => {
    render(<BatteryBudgetTool />);
    fireEvent.click(screen.getByText(/高级工程设置/));
    const csv = [
      "id,name,input_mode,rail_id,contribution_mode,exclusive_group_id,schedule_kind,duty_fraction,duration_seconds,events_per_day,current_typical_a,current_maximum_a",
      "sensor,传感器,rail-current,rail-3v3,incremental-load,,event,,0.2,24,0.001,0.002",
      "bad,坏行,bad-mode,,incremental-load,,continuous,,,,0.1,0.2",
    ].join("\n");
    fireEvent.change(screen.getByLabelText("导入负载 CSV"), {
      target: { files: [new File([csv], "loads.csv", { type: "text/csv" })] },
    });

    await waitFor(() =>
      expect(screen.getByText(/已导入 1 项负载；隔离 1 行/)).toBeVisible(),
    );
    expect(screen.getByText("CSV 隔离行 1 条")).toBeVisible();
    expect(screen.getByLabelText("负载 1 名称")).toHaveValue("传感器");
  });
});
