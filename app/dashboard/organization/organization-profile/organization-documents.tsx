"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  listOrganizationDocuments, uploadOrganizationDocument, renameOrganizationDocument,
  deleteOrganizationDocument, getOrganizationDocumentUrl, type OrgDocument,
} from "@/server/organization-document";
import { FileTextIcon, PlusIcon, TrashIcon, EyeIcon, PencilIcon, CheckIcon } from "lucide-react";

const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

// The company's own PDFs (price lists, company profile, ...): each can be attached to a quotation, and is added after its pages
export function OrganizationDocuments({ canEdit }: { canEdit: boolean }) {
  const [docs, setDocs] = useState<OrgDocument[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const input = useRef<HTMLInputElement>(null);

  const load = () => listOrganizationDocuments().then(setDocs).catch((e) => toast.error(e.message));
  useEffect(() => { load(); }, []);

  async function onPick(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      await uploadOrganizationDocument(fd);
      toast.success("Document uploaded");
      await load();
    } catch (e: any) { toast.error(e.message); }
    finally { setBusy(false); if (input.current) input.current.value = ""; }
  }

  return (
    <div className="bg-background border border-border rounded-xl overflow-hidden col-span-2">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border bg-muted/20">
        <div className="flex items-center gap-2">
          <FileTextIcon className="w-3.5 h-3.5 text-muted-foreground" />
          <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">Custom documents</span>
        </div>
        {canEdit && (
          <>
            <input ref={input} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(e) => onPick(e.target.files?.[0])} />
            <Button type="button" size="sm" variant="outline" className="gap-1.5 h-7 text-xs" disabled={busy} onClick={() => input.current?.click()}>
              <PlusIcon className="w-3 h-3" />{busy ? "Uploading…" : "Upload PDF"}
            </Button>
          </>
        )}
      </div>
      <div className="p-4 space-y-2">
        <p className="text-[11px] text-muted-foreground">Upload your own PDFs (price list, company profile, brochures…). On a quotation, tick the ones to attach under “Attached Documents”: they are added after the quotation pages.</p>
        {docs === null ? (
          <p className="text-xs text-muted-foreground">Loading…</p>
        ) : docs.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2">No custom documents yet.</p>
        ) : docs.map((d) => (
          <div key={d.id} className="flex items-center gap-3 rounded-lg border border-border px-3 py-2">
            <FileTextIcon className="w-4 h-4 text-muted-foreground shrink-0" />
            <div className="min-w-0 flex-1">
              {editing === d.id ? (
                <Input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} className="h-7 text-xs max-w-sm"
                  onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setEditing(null); }}
                  onBlur={async () => {
                    if (editing !== d.id) return;
                    setEditing(null);
                    if (draft.trim() && draft.trim() !== d.name) { try { await renameOrganizationDocument(d.id, draft); await load(); } catch (e: any) { toast.error(e.message); } }
                  }} />
              ) : (
                <div className="text-sm font-medium truncate">{d.name}</div>
              )}
              <div className="text-[11px] text-muted-foreground truncate">{d.fileName} · {size(d.fileSize)} · {new Date(d.createdAt).toLocaleDateString("en-MY", { day: "2-digit", month: "short", year: "numeric" })}</div>
            </div>
            <Button type="button" size="icon" variant="ghost" className="h-7 w-7" title="View"
              onClick={async () => { try { window.open(await getOrganizationDocumentUrl(d.id), "_blank"); } catch (e: any) { toast.error(e.message); } }}><EyeIcon className="w-3.5 h-3.5" /></Button>
            {canEdit && (
              <>
                <Button type="button" size="icon" variant="ghost" className="h-7 w-7" title="Rename" onClick={() => { setEditing(d.id); setDraft(d.name); }}>
                  {editing === d.id ? <CheckIcon className="w-3.5 h-3.5" /> : <PencilIcon className="w-3.5 h-3.5" />}
                </Button>
                <Button type="button" size="icon" variant="ghost" className="h-7 w-7 text-destructive" title="Delete"
                  onClick={async () => {
                    if (!confirm(`Delete “${d.name}”? Quotations that attached it will no longer include it.`)) return;
                    try { await deleteOrganizationDocument(d.id); await load(); } catch (e: any) { toast.error(e.message); }
                  }}><TrashIcon className="w-3.5 h-3.5" /></Button>
              </>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
