"use client";

// Design Brand of an OEM item. It's filled from the product database (the design code's brand), and a
// brand that came from there is locked: the pencil unlocks it for typing. One that's missing, or was
// typed by someone, is open to edit.

import { useRef, useState } from "react";
import { PencilIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function DesignBrandField({ rowNo, value, source, disabled, onChange, dataRow, dataCol, onKeyDown }: {
  rowNo: number;
  value: string;
  source?: "catalog" | "user" | null;
  /** not an OEM item */
  disabled: boolean;
  onChange: (brand: string) => void;
  dataRow?: number;
  dataCol?: number;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  const [unlocked, setUnlocked] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const locked = !disabled && !!value.trim() && source !== "user" && !unlocked;

  return (
    <div className="flex items-center gap-1">
      <input
        ref={input}
        data-row={dataRow}
        data-col={dataCol}
        value={value}
        readOnly={locked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onBlur={() => setUnlocked(false)} // left unchanged: locked again
        onKeyDown={onKeyDown}
        placeholder={disabled ? "—" : "e.g. geister (required)"}
        title={locked ? "From the product database. Click the pencil to change it for this order." : undefined}
        aria-label={`Design brand for row ${rowNo}`}
        className={cn(
          "h-7 w-full min-w-0 text-[11px] border rounded px-1.5 bg-background disabled:opacity-40 disabled:cursor-not-allowed",
          locked && "bg-muted/40 cursor-default",
          !disabled && !value.trim() ? "border-destructive" : "border-input",
        )}
      />
      {locked && (
        <Button
          type="button" variant="ghost" size="icon" className="h-7 w-7 shrink-0"
          title="Change the design brand" aria-label={`Change the design brand of row ${rowNo}`}
          onClick={() => { setUnlocked(true); setTimeout(() => input.current?.select(), 0); }}
        >
          <PencilIcon className="w-3 h-3" />
        </Button>
      )}
    </div>
  );
}
