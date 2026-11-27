import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as browserDownload from "../../services/browserDownload";
import DmaBudgetTool from "./DmaBudgetTool";

describe("DmaBudgetTool workflow", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });
  it("calculates, saves, and exports traceable evidence", async () => {
    const download = vi
      .spyOn(browserDownload, "downloadBrowserText")
      .mockReturnValue({ fileName: "dma.json" });
    render(<DmaBudgetTool />);
    fireEvent.click(
      screen.getByRole("button", { name: "计算 DMA 与缓冲区预算" }),
    );
    await waitFor(() => expect(screen.getByText("分析结果")).toBeVisible());
    expect(
      screen.getByText(/算法 dma-ring-bandwidth-budget v1.0.0/),
    ).toBeVisible();
    fireEvent.change(screen.getByLabelText("保存名称"), {
      target: { value: "串口接收" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("已保存方案"),
    );
    fireEvent.click(screen.getByRole("button", { name: "JSON 证据" }));
    fireEvent.click(screen.getByRole("button", { name: "数据源 CSV" }));
    fireEvent.click(screen.getByRole("button", { name: "Markdown 报告" }));
    expect(download).toHaveBeenCalledTimes(3);
    expect(download.mock.calls[0][0]).toContain('"inputDigest"');
  });
  it("isolates bad CSV rows and clears stale analysis after invalid input", async () => {
    render(<DmaBudgetTool />);
    const csv =
      "id,name,payload_bytes,framing_bytes,samples_per_second,additional_burst_samples,dma_block_bytes\na,ADC,2,0,1000,4,64\nb,坏行,x,0,1,0,64";
    fireEvent.change(screen.getByLabelText("导入 DMA 数据源 CSV"), {
      target: { files: [new File([csv], "sources.csv", { type: "text/csv" })] },
    });
    await waitFor(() =>
      expect(screen.getByText(/已导入 1 个数据源；隔离 1 行/)).toBeVisible(),
    );
    expect(screen.getByLabelText("数据源 1 名称")).toHaveValue("ADC");
    fireEvent.change(screen.getByLabelText("环形缓冲区 B"), {
      target: { value: "0" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "计算 DMA 与缓冲区预算" }),
    );
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "环形缓冲区容量必须是",
      ),
    );
  });
});
