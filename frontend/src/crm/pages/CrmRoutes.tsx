import { Route, Routes } from "react-router-dom";
import CrmBusiness from "./CrmBusiness";
import CrmBusinesses from "./CrmBusinesses";

export default function CrmRoutes() {
  return (
    <Routes>
      <Route index element={<CrmBusinesses />} />
      <Route path=":businessId" element={<CrmBusiness />} />
    </Routes>
  );
}
