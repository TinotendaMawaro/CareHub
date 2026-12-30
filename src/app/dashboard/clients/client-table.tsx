"use client";

import Link from "next/link";
import { Archive, ArchiveRestore, CalendarDays, Eye, MoreHorizontal, Pencil, Tags, Trash2 } from "lucide-react";
import { ClientStatusBadge } from "@/components/clients/client-status-badge";
import { showDate } from "@/components/clients/client-journey";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Pager, usePaged } from "@/components/ui/pager";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ageFrom } from "@/lib/age";
import { profileHealth, timeInStatus, type ClientAttention } from "@/lib/client-lifecycle";
import type { Client } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ClientTableProps {
  clients: Client[];
  attention: Map<string, ClientAttention> | null;
  archivedView: boolean;
  timeZone: string;
  emptyText: string;
  selected: Set<string>;
  onSelected: (ids: Set<string>) => void;
  onEdit: (c: Client) => void;
  onViewDetails: (c: Client) => void;
  onViewSchedule: (c: Client) => void;
  onStatus: (c: Client) => void;
  onArchive: (c: Client) => void;
  onRestore: (c: Client) => void;
  onDelete: (c: Client) => void;
}

export default function ClientTable(p: ClientTableProps) {
  const { clients, attention, archivedView, selected, onSelected } = p;
  const paged = usePaged(clients, 20, clients.length);
  const pageIds = paged.rows.map((c) => c.id);
  const onPage = pageIds.filter((id) => selected.has(id)).length;
  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(selected);
    ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
    onSelected(next);
  };
  const next = (iso: string) => new Date(iso).toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: p.timeZone });

  return (
    <>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-10"><Checkbox aria-label="Select everyone on this page" checked={onPage > 0 && (onPage === pageIds.length || "indeterminate")} onCheckedChange={(v) => toggle(pageIds, v === true)} /></TableHead>
            <TableHead>Client</TableHead>
            <TableHead>Status</TableHead>
            <TableHead className="hidden md:table-cell">Age</TableHead>
            <TableHead className="hidden lg:table-cell">Contact</TableHead>
            {!archivedView && <TableHead className="hidden sm:table-cell">Next shift</TableHead>}
            {!archivedView && <TableHead className="hidden md:table-cell">Profile</TableHead>}
            <TableHead className="text-right"><span className="sr-only">Actions</span></TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {clients.length === 0 && <TableRow><TableCell colSpan={8} className="py-10 text-center text-muted-foreground">{p.emptyText}</TableCell></TableRow>}
          {paged.rows.map((c) => {
            const a = attention?.get(c.id);
            const health = profileHealth(c, a);
            return (
              <TableRow key={c.id} data-state={selected.has(c.id) ? "selected" : undefined}>
                <TableCell><Checkbox aria-label={`Select ${c.fullName}`} checked={selected.has(c.id)} onCheckedChange={(v) => toggle([c.id], v === true)} /></TableCell>
                <TableCell>
                  <Link href={`/dashboard/clients/${c.id}`} className="flex items-center gap-3 font-medium hover:underline">
                    <Avatar className="hidden h-9 w-9 sm:flex"><AvatarImage src={c.profilePictureUrl || undefined} alt="" /><AvatarFallback>{c.firstName.charAt(0)}</AvatarFallback></Avatar>
                    <span>{c.fullName}{a?.fundIssue && !archivedView && <span className="block text-xs font-normal text-amber-700 dark:text-amber-300">{a.fundIssue}</span>}{a?.careIssue && !archivedView && <span className="block text-xs font-normal text-sky-700 dark:text-sky-300">{a.careIssue}</span>}</span>
                  </Link>
                </TableCell>
                <TableCell>
                  <ClientStatusBadge status={c.status} archived={archivedView} />
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {archivedView ? showDate(c.archivedAt!) : c.statusEnd ? `Back ${showDate(c.statusEnd)}` : timeInStatus(c.statusChangedAt)}
                  </span>
                </TableCell>
                <TableCell className="hidden tabular-nums md:table-cell">{ageFrom(c.dateOfBirth) ?? <span className="text-muted-foreground">Not set</span>}</TableCell>
                <TableCell className="hidden max-w-[14rem] lg:table-cell"><span className="block truncate">{c.phone || c.email || <span className="text-muted-foreground">Not set</span>}</span><span className="block truncate text-xs text-muted-foreground">{c.address}</span></TableCell>
                {!archivedView && <TableCell className="hidden whitespace-nowrap sm:table-cell">{a?.nextShiftAt ? next(a.nextShiftAt) : <span className="text-muted-foreground">None</span>}</TableCell>}
                {!archivedView && (
                  <TableCell className="hidden md:table-cell">
                    <div className="flex items-center gap-2" title={health.missing.length ? `Missing: ${health.missing.join(", ")}` : "Everything is filled in"}>
                      <span aria-hidden className="h-1.5 w-16 overflow-hidden rounded-full bg-muted"><span className={cn("block h-full rounded-full", health.percent >= 80 ? "bg-emerald-500" : health.percent >= 50 ? "bg-amber-500" : "bg-rose-500")} style={{ width: `${health.percent}%` }} /></span>
                      <span className="text-xs tabular-nums">{health.percent}%<span className="sr-only"> complete</span></span>
                    </div>
                  </TableCell>
                )}
                <TableCell className="text-right">
                  {archivedView && <Button size="sm" variant="outline" onClick={() => p.onRestore(c)}><ArchiveRestore className="mr-1.5 h-4 w-4" />Restore</Button>}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button size="icon" variant="ghost" aria-label={`Actions for ${c.fullName}`}><MoreHorizontal className="h-4 w-4" /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => p.onViewDetails(c)}><Eye className="mr-2 h-4 w-4" />Quick view and team</DropdownMenuItem>
                      <DropdownMenuItem onClick={() => p.onViewSchedule(c)}><CalendarDays className="mr-2 h-4 w-4" />Schedule</DropdownMenuItem>
                      {!archivedView && <DropdownMenuItem onClick={() => p.onEdit(c)}><Pencil className="mr-2 h-4 w-4" />Edit details</DropdownMenuItem>}
                      {!archivedView && <DropdownMenuItem onClick={() => p.onStatus(c)}><Tags className="mr-2 h-4 w-4" />Change status</DropdownMenuItem>}
                      <DropdownMenuSeparator />
                      {archivedView
                        ? <DropdownMenuItem className="text-destructive" onClick={() => p.onDelete(c)}><Trash2 className="mr-2 h-4 w-4" />Delete forever</DropdownMenuItem>
                        : <DropdownMenuItem onClick={() => p.onArchive(c)}><Archive className="mr-2 h-4 w-4" />Archive</DropdownMenuItem>}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <div className="px-4 pb-3"><Pager {...paged.pager} /></div>
    </>
  );
}
