/** Puts one line's FDA answer on other lines with the same HTS number. The filer ticks them: the same number can be another product. */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import type { DraftItem } from './lineData';

export function FdaCopyDialog({ line, hasNotice, targets, onCopy, onClose }: { line: number; hasNotice: boolean; targets: { line: number; item: DraftItem }[]; onCopy: (lines: number[]) => void; onClose: () => void }) {
  const has = (item: DraftItem) => (item.pga ?? []).some((d) => d.agency === 'FDA');
  const [ticked, setTicked] = useState<number[]>([]);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Copy the FDA data of line {line + 1}</DialogTitle>
          <DialogDescription>These lines have the same HTS number. Tick the ones that are the same product.{hasNotice && ' The Prior Notice number is not copied: give each line its own.'}</DialogDescription>
        </DialogHeader>
        <ul className="divide-y divide-border/70">
          {targets.map((t) => (
            <li key={t.line}>
              <label className="flex cursor-pointer items-start gap-2.5 py-2.5 text-[13px]">
                <Checkbox className="mt-0.5" checked={ticked.includes(t.line)} onCheckedChange={(on) => setTicked((now) => (on === true ? [...now, t.line] : now.filter((l) => l !== t.line)))} />
                <span className="min-w-0">
                  Line {t.line + 1}{(t.item.description || t.item.sku) && `, ${[t.item.description, t.item.sku].filter(Boolean).join(', ')}`}
                  {has(t.item) && <span className="block text-xs text-soon">Its FDA data will be replaced.</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>Cancel</Button>
          <Button type="button" size="sm" disabled={ticked.length === 0} onClick={() => { onCopy(ticked); onClose(); }}>{ticked.length === 0 ? 'Copy' : `Copy to ${ticked.length} ${ticked.length === 1 ? 'line' : 'lines'}`}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
