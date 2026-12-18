// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../lib/api";
import AgentPermissionsPanel from "./AgentPermissionsPanel";

vi.mock("../../lib/api", () => ({
  api: {
    getAgentPermissions: vi.fn(),
    updateAgentPermissions: vi.fn(),
  },
}));

const mocked = api as unknown as {
  getAgentPermissions: ReturnType<typeof vi.fn>;
  updateAgentPermissions: ReturnType<typeof vi.fn>;
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AgentPermissionsPanel", () => {
  it("loads current grants and reflects them in checkboxes", async () => {
    mocked.getAgentPermissions.mockResolvedValue({ actions: ["list_contacts"] });
    render(<AgentPermissionsPanel agentId="a1" onClose={() => {}} />);
    const listContacts = (await screen.findByLabelText("list_contacts")) as HTMLInputElement;
    expect(listContacts.checked).toBe(true);
    expect((screen.getByLabelText("create_contact") as HTMLInputElement).checked).toBe(false);
    expect(mocked.getAgentPermissions).toHaveBeenCalledWith("a1");
  });

  it("saving sends the full selection in registry order and closes", async () => {
    mocked.getAgentPermissions.mockResolvedValue({ actions: ["list_contacts"] });
    mocked.updateAgentPermissions.mockResolvedValue({ actions: [] });
    const onClose = vi.fn();
    render(<AgentPermissionsPanel agentId="a1" onClose={onClose} />);
    await screen.findByLabelText("list_contacts");
    fireEvent.click(screen.getByLabelText("create_contact"));
    fireEvent.click(screen.getByRole("button", { name: /save permissions/i }));
    await vi.waitFor(() => expect(mocked.updateAgentPermissions).toHaveBeenCalledWith("a1", ["list_contacts", "create_contact"]));
    expect(onClose).toHaveBeenCalled();
  });

  it("renders exactly the registry tool names in order", async () => {
    mocked.getAgentPermissions.mockResolvedValue({ actions: [] });
    render(<AgentPermissionsPanel agentId="a1" onClose={() => {}} />);
    const expected = [
      "get_business", "get_business_hours", "list_contacts", "create_contact", "list_services", "list_employees",
      "list_slots", "create_appointment", "reschedule_appointment", "cancel_appointment", "get_vehicle",
    ];
    for (const name of expected) {
      expect(await screen.findByLabelText(name)).toBeTruthy();
    }
    expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(11);
  });

  it("shows an error state and no save form when loading fails", async () => {
    mocked.getAgentPermissions.mockRejectedValue(new Error("HTTP 404: agent not found"));
    render(<AgentPermissionsPanel agentId="a1" onClose={() => {}} />);
    expect(await screen.findByText(/agent not found/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /save permissions/i })).toBeNull();
  });
});
