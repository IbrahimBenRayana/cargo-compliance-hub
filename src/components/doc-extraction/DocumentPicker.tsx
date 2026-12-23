/** Choosing the shipment's documents: drop them or pick them, see what was chosen, start reading. */
import { useId, useRef, useState } from 'react';
import { FileText, Upload, X } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { MAX_FILES, refusal } from './pickerRules';

const fileSize = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

export function DocumentPicker({ onRead, onCancel, busy, error }: {
  onRead: (files: File[]) => void; onCancel: () => void; busy?: boolean; error?: string | null;
}) {
  const [files, setFiles] = useState<File[]>([]);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const hintId = useId();
  const problem = refusal(files);

  const add = (more: FileList | File[] | null) => {
    if (!more) return;
    // The same file chosen twice is one file.
    setFiles((prev) => [...prev, ...Array.from(more).filter((f) => !prev.some((p) => p.name === f.name && p.size === f.size))]);
  };

  return (
    <div className="space-y-4 p-5 sm:p-6">
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}
        className={cn('rounded-lg border border-dashed px-5 py-8 text-center transition-colors duration-150', over ? 'border-primary bg-muted/60' : 'border-border')}
      >
        <Upload className="mx-auto h-5 w-5 text-muted-foreground" aria-hidden />
        <p className="mt-2 text-[14px] font-medium">Drop the bill of lading, commercial invoice and packing list here</p>
        <p id={hintId} className="mt-1 text-[12.5px] text-muted-foreground">PDF, JPEG, PNG or WebP. Up to {MAX_FILES} files, 10 MB each. Scans cannot be read yet.</p>
        <input
          ref={input} type="file" multiple accept=".pdf,.jpg,.jpeg,.png,.webp" className="sr-only" tabIndex={-1} aria-hidden
          onChange={(e) => { add(e.target.files); e.target.value = ''; }}
        />
        <Button type="button" variant="outline" size="sm" className="mt-4" aria-describedby={hintId} onClick={() => input.current?.click()}>
          Choose files
        </Button>
      </div>

      {files.length > 0 && (
        <ul aria-label="Chosen documents" className="divide-y divide-border/70 rounded-lg border border-border/70">
          {files.map((f) => (
            <li key={`${f.name}-${f.size}`} className="flex items-center gap-3 px-3 py-2">
              <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-[13.5px]">{f.name}</span>
              <span className="shrink-0 text-[12.5px] tabular-nums text-muted-foreground">{fileSize(f.size)}</span>
              <Button type="button" variant="ghost" size="sm" className="h-7 w-7 shrink-0 p-0" aria-label={`Remove ${f.name}`} onClick={() => setFiles((prev) => prev.filter((p) => p !== f))}>
                <X className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </li>
          ))}
        </ul>
      )}

      {(problem || error) && <p role="alert" className="text-[13px] text-urgent">{problem ?? error}</p>}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[12.5px] text-muted-foreground">You review every value before it reaches the form. Nothing is sent to CBP.</p>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" onClick={onCancel} disabled={busy}>Cancel</Button>
          <Button type="button" onClick={() => onRead(files)} disabled={busy || files.length === 0 || !!problem}>
            {busy ? 'Uploading…' : files.length > 1 ? `Read ${files.length} documents` : 'Read documents'}
          </Button>
        </div>
      </div>
    </div>
  );
}
