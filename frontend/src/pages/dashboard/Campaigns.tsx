import { Navigate } from "react-router-dom";

// ponytail: legacy route — campaigns -> inbound (Media Streams)
export default function Campaigns() {
  return <Navigate to="/dashboard/inbound" replace />;
}
