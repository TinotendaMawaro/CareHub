"use client";

import { useState } from "react";
import { RequestList } from "@/components/family/request-list";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

export default function RequestsPage() {
  const [tab, setTab] = useState("open");
  return (
    <div className="space-y-4">
      <div><h1 className="text-2xl font-semibold font-headline">Family requests</h1><p className="text-sm text-muted-foreground">Visits, changes and messages families send from the app.</p></div>
      <Tabs value={tab} onValueChange={setTab}><TabsList><TabsTrigger value="open">Waiting</TabsTrigger><TabsTrigger value="done">Answered</TabsTrigger></TabsList></Tabs>
      <RequestList key={tab} open={tab === "open"} />
    </div>
  );
}
