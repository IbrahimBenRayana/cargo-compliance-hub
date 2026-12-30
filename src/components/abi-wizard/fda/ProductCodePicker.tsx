import { useState } from 'react';
import { ChevronsUpDown } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { ProductCodeParts } from './ProductCodeParts';
import { ProductCodeSearch } from './ProductCodeSearch';
import { decodeProductCode, nameOfCode, useProductCode, type ProductCodeOrigin } from './productCode';

/**
 * The FDA product code for one entry line (FDA PGA spec, "Where FDA data
 * enters the wizard", step 3), in two steps: find the product in FDA's own
 * list, then say how it is packed and processed. This org's past codes come
 * first. A well-formed code FDA's list does not have can still be typed.
 */
export function ProductCodePicker({ program, processing, value, onChange, error, id }: {
  program?: string;
  processing?: string;
  value?: string;
  onChange: (code: string, origin: ProductCodeOrigin) => void;
  error?: string;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  /** The product whose middle letters are being chosen; undefined until the user moves between the steps. */
  const [product, setProduct] = useState<string | null>();
  const now = useProductCode(value).data?.detail;
  // A code already chosen opens on its packaging and process, where it has any.
  const step = product === undefined && value && now && (now.subclasses.length || now.processes.length) ? value : product;

  const choose = (code: string, origin: ProductCodeOrigin) => {
    onChange(code, origin);
    show(false);
  };
  const show = (next: boolean) => {
    setProduct(undefined);
    setOpen(next);
  };
  const errorId = id ? `${id}-error` : undefined;

  return (
    <div className="space-y-1.5">
      <Popover open={open} onOpenChange={show}>
        <PopoverTrigger asChild>
          <Button
            id={id}
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className={cn('h-auto min-h-9 w-full justify-between px-3 py-1.5 text-left font-normal', !value && 'text-muted-foreground', error && 'border-urgent')}
          >
            <span className="flex min-w-0 flex-col">
              {value ? (
                <>
                  <span className="font-mono text-sm">{value}</span>
                  <span className="truncate text-[11px] text-muted-foreground">{now ? nameOfCode(now) : decodeProductCode(value)}</span>
                </>
              ) : (
                <span className="truncate">Search by product or code</span>
              )}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[min(34rem,calc(100vw-2rem))] p-0" align="start">
          {step
            ? <ProductCodeParts key={step} code={step} onUse={(code) => choose(code, 'listed')} onBack={() => setProduct(null)} />
            : <ProductCodeSearch program={program} processing={processing} onPick={choose} onProduct={setProduct} />}
        </PopoverContent>
      </Popover>
      {error && <p id={errorId} className="text-xs text-urgent">{error}</p>}
    </div>
  );
}
