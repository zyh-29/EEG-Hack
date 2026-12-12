export function LowLevel({ value, onChange }: { value: number; onChange: (value: number) => void }) {
  return (
    <label className="block space-y-1.5">
      <span className="flex justify-between text-xs font-medium text-muted">
        Tell me when it is this full or less
        <span className="text-fg">{value}%</span>
      </span>
      <input
        type="range"
        min={10}
        max={80}
        step={5}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-accent"
      />
    </label>
  );
}
