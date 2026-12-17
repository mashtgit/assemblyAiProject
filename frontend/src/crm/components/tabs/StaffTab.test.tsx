// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { crmApi } from "../../api";
import { EmployeesSection } from "./StaffTab";

vi.mock("../../api", () => ({
  crmApi: {
    listEmployees: vi.fn(),
    listServices: vi.fn(),
    createEmployee: vi.fn(),
    updateEmployee: vi.fn(),
    deleteEmployee: vi.fn(),
  },
}));

const mocked = crmApi as unknown as {
  listEmployees: ReturnType<typeof vi.fn>;
  listServices: ReturnType<typeof vi.fn>;
  createEmployee: ReturnType<typeof vi.fn>;
};

const services = [
  { id: "s1", businessId: "b1", name: "Manicure", durationMinutes: 45, createdAt: "", updatedAt: "" },
  { id: "s2", businessId: "b1", name: "Pedicure", durationMinutes: 60, createdAt: "", updatedAt: "" },
];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("EmployeesSection service assignment", () => {
  it("renders service checkboxes and submits selected serviceIds", async () => {
    mocked.listEmployees.mockResolvedValue({ employees: [] });
    mocked.listServices.mockResolvedValue({ services });
    mocked.createEmployee.mockResolvedValue({
      employee: {
        id: "e1", businessId: "b1", name: "Anna", specialization: null,
        services: [{ serviceId: "s1" }], createdAt: "", updatedAt: "",
      },
    });
    render(<EmployeesSection businessId="b1" />);

    const manicure = (await screen.findByLabelText("Manicure")) as HTMLInputElement;
    expect(manicure.type).toBe("checkbox");
    expect(screen.getByLabelText("Pedicure")).toBeTruthy();

    fireEvent.click(manicure);
    fireEvent.change(screen.getByLabelText("Employee name"), { target: { value: "Anna" } });
    fireEvent.click(screen.getByRole("button", { name: /add employee/i }));

    await waitFor(() =>
      expect(mocked.createEmployee).toHaveBeenCalledWith(
        "b1",
        expect.objectContaining({ name: "Anna", serviceIds: ["s1"] }),
      ),
    );
  });

  it("shows derived availability status in the table", async () => {
    mocked.listEmployees.mockResolvedValue({
      employees: [
        { id: "e1", businessId: "b1", name: "Anna", specialization: null, services: [{ serviceId: "s1" }], createdAt: "", updatedAt: "" },
        { id: "e2", businessId: "b1", name: "Ivan", specialization: null, services: [], createdAt: "", updatedAt: "" },
      ],
    });
    mocked.listServices.mockResolvedValue({ services });
    render(<EmployeesSection businessId="b1" />);

    expect(await screen.findByText("Available")).toBeTruthy();
    expect(screen.getByText("Not available")).toBeTruthy();
    // Anna's bound service name is shown in the Services column.
    expect(screen.getByText("Manicure")).toBeTruthy();
  });
});
