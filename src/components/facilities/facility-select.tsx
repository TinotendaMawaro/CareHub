import { facilityTree, type Facility } from "@/lib/facility-rules";

/** Facilities as options, sub facilities indented under the one they belong to. */
export function FacilityOptions({ facilities }: { facilities: Facility[] }) {
  return <>{facilityTree(facilities).map((f) => <option key={f.id} value={f.id}>{f.sub ? "\u00a0\u00a0\u00a0" : ""}{f.name}</option>)}</>;
}

/** Where a shift at a facility takes place. */
export function AddressChoice({ value, onChange, facility, clientAddress, disabled, name }: { value: boolean; onChange: (useSite: boolean) => void; facility: Facility | undefined; clientAddress?: string; disabled?: boolean; name: string }) {
  return (
    <fieldset className="grid gap-2 text-sm sm:grid-cols-2" disabled={disabled}>
      <legend className="sr-only">Address for the shift</legend>
      {([[true, "Use facility address", facility?.address], [false, "Keep the client's address", clientAddress]] as const).map(([v, label, address]) => (
        <label key={label} className="flex min-w-0 cursor-pointer items-start gap-2 rounded-md border p-2.5 has-[:checked]:border-primary has-[:checked]:bg-primary/5">
          <input type="radio" name={name} className="mt-1 accent-primary" checked={value === v} onChange={() => onChange(v)} />
          <span className="min-w-0">{label}<span className="block break-words text-xs text-muted-foreground">{address || (v ? "No address saved for this facility" : "As saved on the client")}</span></span>
        </label>
      ))}
    </fieldset>
  );
}
