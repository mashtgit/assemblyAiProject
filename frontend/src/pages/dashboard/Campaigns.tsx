import { Plus } from "lucide-react";
import { Button } from "../../theme";

export default function Campaigns() {
  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Кампании</h1>
        <Button size="sm">
          <Plus className="w-4 h-4" /> Новая кампания
        </Button>
      </div>
      <div className="p-6 rounded-xl border border-dashed border-slate-300 text-center text-slate-400">
        Кампаний пока нет. Создайте первую — список номеров, расписание и сценарий агента.
      </div>
    </div>
  );
}