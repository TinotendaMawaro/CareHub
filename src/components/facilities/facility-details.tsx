"use client";

import { useState } from "react";
import { LocateFixed, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { FACILITY_KINDS, facilityApi, type Facility } from "@/lib/facilities";
import { plainError } from "@/lib/document-files";
import { FacilityOptions } from "./facility-select";

const selectCls = "flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
const num = (v: string) => (v.trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export function FacilityDetails({ facility, facilities, onSaved }: { facility: Facility; facilities: Facility[]; onSaved: () => void }) {
  const { toast } = useToast();
  const start = {
    name: facility.name, kind: facility.kind, description: facility.description ?? "", property_type: facility.property_type ?? "", external_id: facility.external_id ?? "",
    max_clients: facility.max_clients?.toString() ?? "", max_staff: facility.max_staff?.toString() ?? "", parent_id: facility.parent_id ?? "", address: facility.address ?? "",
    lat: facility.lat?.toString() ?? "", lng: facility.lng?.toString() ?? "", radius: facility.geofence_radius_m?.toString() ?? "", attributes: facility.attributes,
  };
  const [v, setV] = useState(start);
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<typeof start>) => setV((x) => ({ ...x, ...patch }));
  const dirty = JSON.stringify(v) !== JSON.stringify(start);
  const hasSubs = facilities.some((f) => f.parent_id === facility.id);
  const coordsBad = !!v.lat.trim() !== !!v.lng.trim() || (v.lat.trim() !== "" && (num(v.lat) === null || Math.abs(num(v.lat)!) > 90 || num(v.lng) === null || Math.abs(num(v.lng)!) > 180));

  async function save() {
    setBusy(true);
    try {
      await facilityApi.save(facility.id, {
        name: v.name.trim(), kind: v.kind, description: v.description.trim() || null, property_type: (v.property_type || null) as Facility["property_type"], external_id: v.external_id.trim() || null,
        max_clients: num(v.max_clients), max_staff: num(v.max_staff), parent_id: v.parent_id || null, address: v.address.trim() || null, lat: num(v.lat), lng: num(v.lng), geofence_radius_m: num(v.radius),
        attributes: v.attributes.map((a) => ({ label: a.label.trim(), value: a.value.trim() })).filter((a) => a.label),
      });
      toast({ title: "Facility saved" });
      onSaved();
    } catch (e) { toast({ title: "Could not save", description: plainError(e), variant: "destructive" }); }
    finally { setBusy(false); }
  }
  const locate = () => navigator.geolocation?.getCurrentPosition(
    (p) => set({ lat: p.coords.latitude.toFixed(6), lng: p.coords.longitude.toFixed(6) }),
    () => toast({ title: "Could not read your location", description: "Allow location for this site in your browser, or type the coordinates.", variant: "destructive" }),
    { enableHighAccuracy: true, timeout: 10_000 },
  );
  const text = (id: keyof typeof start, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <div><Label htmlFor={`fd-${id}`}>{label}</Label><Input id={`fd-${id}`} value={v[id] as string} onChange={(e) => set({ [id]: e.target.value })} {...props} /></div>
  );

  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>About</CardTitle></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <div className="sm:col-span-2">{text("name", "Name", { required: true, maxLength: 120 })}</div>
            <div><Label htmlFor="fd-kind">Type</Label><select id="fd-kind" className={selectCls} value={v.kind} onChange={(e) => set({ kind: e.target.value })}>{FACILITY_KINDS.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select></div>
            <div><Label htmlFor="fd-prop">Property</Label><select id="fd-prop" className={selectCls} value={v.property_type} onChange={(e) => set({ property_type: e.target.value as typeof v.property_type })}><option value="">Not set</option><option value="provider_owned">Owned by us</option><option value="rented">Rented</option></select></div>
            {text("max_clients", "Most clients at once", { type: "number", min: 1, placeholder: "No limit" })}
            {text("max_staff", "Most staff at once", { type: "number", min: 1, placeholder: "No limit" })}
            {text("external_id", "Your reference", { maxLength: 80, placeholder: "ID used in another system" })}
            <div><Label htmlFor="fd-parent">Part of</Label><select id="fd-parent" className={selectCls} disabled={hasSubs} title={hasSubs ? "It has sub facilities of its own" : undefined} value={v.parent_id} onChange={(e) => set({ parent_id: e.target.value })}><option value="">Stands on its own</option><FacilityOptions facilities={facilities.filter((f) => !f.parent_id && f.id !== facility.id)} /></select></div>
            <div className="sm:col-span-2"><Label htmlFor="fd-desc">Description</Label><Textarea id="fd-desc" rows={3} maxLength={2000} value={v.description} onChange={(e) => set({ description: e.target.value })} /></div>
          </CardContent>
        </Card>
        <div className="space-y-4">
          <Card>
            <CardHeader><CardTitle>Location</CardTitle><CardDescription>Coordinates let the app check that staff have arrived.</CardDescription></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-3">
              <div className="sm:col-span-3">{text("address", "Address")}</div>
              {text("lat", "Latitude", { inputMode: "decimal", placeholder: "-33.8688" })}
              {text("lng", "Longitude", { inputMode: "decimal", placeholder: "151.2093" })}
              {text("radius", "Allowed distance (m)", { type: "number", min: 20, placeholder: "Usual setting" })}
              {coordsBad && <p className="text-xs text-destructive sm:col-span-3">Enter both a latitude and a longitude, as numbers.</p>}
              <div className="sm:col-span-3"><Button type="button" size="sm" variant="outline" onClick={locate}><LocateFixed className="mr-1.5 h-4 w-4" />I am there now, use my location</Button></div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>More details</CardTitle><CardDescription>Anything else worth keeping, such as alarm company or wifi name. Only the office sees this.</CardDescription></CardHeader>
            <CardContent className="space-y-2">
              {v.attributes.map((a, i) => (
                <div key={i} className="flex gap-2">
                  <Input aria-label="Name of detail" placeholder="Name" value={a.label} onChange={(e) => set({ attributes: v.attributes.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
                  <Input aria-label={a.label || "Value"} placeholder="Value" value={a.value} onChange={(e) => set({ attributes: v.attributes.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
                  <Button type="button" size="icon" variant="ghost" aria-label={`Remove ${a.label || "detail"}`} onClick={() => set({ attributes: v.attributes.filter((_, j) => j !== i) })}><Trash2 className="h-4 w-4" /></Button>
                </div>
              ))}
              <Button type="button" size="sm" variant="outline" onClick={() => set({ attributes: [...v.attributes, { label: "", value: "" }] })}><Plus className="mr-1 h-4 w-4" />Add detail</Button>
            </CardContent>
          </Card>
        </div>
      </div>
      <Button type="submit" disabled={busy || !dirty || coordsBad || !v.name.trim()}>{busy ? "Saving..." : "Save changes"}</Button>
    </form>
  );
}
