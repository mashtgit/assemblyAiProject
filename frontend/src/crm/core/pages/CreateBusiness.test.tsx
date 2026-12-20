// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { crmApi } from "../api";
import CreateBusiness from "./CreateBusiness";

vi.mock("../api", () => ({
  crmApi: { listTemplates: vi.fn(), createBusiness: vi.fn() },
  INDUSTRY_KEYS: ["beauty_salon", "auto_service"],
  industryLabel: (key: string) => key,
}));

const mocked = crmApi as unknown as {
  listTemplates: ReturnType<typeof vi.fn>;
  createBusiness: ReturnType<typeof vi.fn>;
};

const templates = [
  { id: "t1", key: "base", name: "Base", industryKey: "beauty_salon" as const, version: 1, versionId: "v1" },
];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("CreateBusiness timezone", () => {
  it("prefills the browser timezone, allows changing it, and sends it on create", async () => {
    mocked.listTemplates.mockResolvedValue({ templates });
    mocked.createBusiness.mockResolvedValue({
      business: { id: "b1", name: "My Salon", industry: "beauty_salon", config: {}, createdAt: "", updatedAt: "" },
    });
    render(<MemoryRouter><CreateBusiness /></MemoryRouter>);

    fireEvent.click(screen.getByRole("button", { name: "Continue" })); // industry
    fireEvent.click(await screen.findByText("Base")); // pick the template
    fireEvent.click(screen.getByRole("button", { name: "Continue" })); // → details

    const timezone = screen.getByLabelText("Timezone") as HTMLInputElement;
    expect(timezone.value).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(screen.getByText(/detected from your browser/i)).toBeTruthy();

    fireEvent.change(timezone, { target: { value: "America/New_York" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "My Salon" } });
    fireEvent.click(screen.getByRole("button", { name: "Continue" })); // → review

    expect(screen.getByText("America/New_York")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create business" }));
    await waitFor(() =>
      expect(mocked.createBusiness).toHaveBeenCalledWith(
        expect.objectContaining({ name: "My Salon", timezone: "America/New_York" }),
      ),
    );
  });
});
