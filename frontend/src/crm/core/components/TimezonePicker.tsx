import { useMemo } from "react";

const DEFAULT_CLASS = "w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm";

/** Searchable IANA timezone input backed by a native <datalist> (no extra deps). */
export default function TimezonePicker({ value, onChange, id = "business-timezone", className = DEFAULT_CLASS }: {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  className?: string;
}) {
  const zones = useMemo(() => Intl.supportedValuesOf("timeZone"), []);
  return (
    <>
      <input
        id={id}
        list={`${id}-list`}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={className}
        placeholder="Europe/Kyiv"
      />
      <datalist id={`${id}-list`}>
        {zones.map((zone) => <option key={zone} value={zone} />)}
      </datalist>
    </>
  );
}
