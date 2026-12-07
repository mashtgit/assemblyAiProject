import { useParams } from "react-router-dom";

// Placeholder for the business workspace (tabs land in the next task).
export default function CrmBusiness() {
  const { businessId } = useParams();
  return (
    <div>
      <h1 className="text-2xl font-bold">Business</h1>
      <p className="mt-2 text-slate-400">{businessId}</p>
    </div>
  );
}
