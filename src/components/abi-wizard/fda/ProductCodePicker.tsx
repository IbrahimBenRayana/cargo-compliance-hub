import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronsUpDown, ExternalLink, Loader2 } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { fdaApi, type FdaProductCodeHit } from '@/api/client';
import { cn } from '@/lib/utils';
import { decodeProductCode, FDA_PRODUCT_CODE_BUILDER_URL, type ProductCodeOrigin } from './productCode';

/**
 * The FDA product code for one entry line (FDA PGA spec, "Where FDA data
 * enters the wizard", step 3). Searches the codes we know from FDA's own
 * refusal and Import Alert data, this org's past codes first, limited to the
 * industries FDA allows for the line's program. FDA publishes no code list,
 * so a typed code that is well formed and fits the program is accepted and
 * marked not yet seen, and FDA's Product Code Builder is one click away.
 */

function Hit({ hit, note }: { hit: FdaProductCodeHit; note?: string }) {
  return (
    <div className="flex w-full flex-col gap-0.5" title={decodeProductCode(hit.code) ?? undefined}>
      <div className="flex items-baseline gap-2">
        <span className="font-mono text-xs">{hit.code}</span>
        {note && <span className="ml-auto text-[11px] text-muted-foreground">{note}</span>}
      </div>
      <span className="line-clamp-2 text-[11px] text-muted-foreground">{hit.description ?? 'No FDA description on file'}</span>
    </div>
  );
}

export function ProductCodePicker({
  program,
  processing,
  value,
  onChange,
  error,
  id,
}: {
  program?: string;
  processing?: string;
  value?: string;
  onChange: (code: string, origin: ProductCodeOrigin) => void;
  error?: string;
  id?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  const [picked, setPicked] = useState<FdaProductCodeHit | null>(null);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  const { data, isFetching } = useQuery({
    queryKey: ['fda-product-codes', debounced, program, processing],
    queryFn: () => fdaApi.productCodes({ q: debounced || undefined, program, processing }),
    enabled: open,
    staleTime: 5 * 60_000,
  });

  const choose = (code: string, origin: ProductCodeOrigin, hit?: FdaProductCodeHit) => {
    setPicked(hit ?? null);
    onChange(code, origin);
    setQ('');
    setOpen(false);
  };

  const typed = data?.typed;
  const description = picked?.code === value ? picked?.description : null;
  const errorId = id ? `${id}-error` : undefined;

  return (
    <div className="space-y-1.5">
      <Popover open={open} onOpenChange={setOpen}>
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
                  <span className="truncate text-[11px] text-muted-foreground">{description ?? decodeProductCode(value)}</span>
                </>
              ) : (
                <span className="truncate">Search by product or code</span>
              )}
            </span>
            <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden />
          </Button>
        </PopoverTrigger>
        <PopoverContent className="w-[min(34rem,calc(100vw-2rem))] p-0" align="start">
          <Command shouldFilter={false}>
            <CommandInput value={q} onValueChange={setQ} placeholder="Words like 'canned tuna', or a code like 16A" />
            <CommandList className="max-h-[320px]">
              {isFetching && !data ? (
                <div className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground">
                  <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> Searching
                </div>
              ) : (
                <>
                  <CommandEmpty>No known code matches. Type the full 7-character code, or build it in FDA&apos;s tool below.</CommandEmpty>
                  {typed && !typed.known && (
                    <CommandGroup heading="Your code">
                      {typed.valid && typed.industryFits ? (
                        <CommandItem value={`typed-${typed.code}`} onSelect={() => choose(typed.code, 'typed')}>
                          <Hit hit={{ code: typed.code, description: decodeProductCode(typed.code), industry: typed.code.slice(0, 2), sources: [] }} note="not yet seen" />
                        </CommandItem>
                      ) : (
                        <p className="px-3 py-2 text-xs text-urgent">
                          {typed.valid
                            ? `Industry ${typed.code.slice(0, 2)} is not one FDA allows for this program.`
                            : 'Not a valid FDA product code: 2 digits, class, subclass, process indicator, then 2 characters.'}
                        </p>
                      )}
                    </CommandGroup>
                  )}
                  {data && data.usedBefore.length > 0 && (
                    <CommandGroup heading="Used before">
                      {data.usedBefore.map((h) => (
                        <CommandItem key={h.code} value={`used-${h.code}`} onSelect={() => choose(h.code, 'used-before', h)}>
                          <Hit hit={h} />
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  )}
                  {data && data.known.length > 0 && (
                    <CommandGroup heading="Known FDA codes">
                      {data.known.map((h) => (
                        <CommandItem key={h.code} value={`known-${h.code}`} onSelect={() => choose(h.code, 'known', h)}>
                          <Hit hit={h} />
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  )}
                </>
              )}
            </CommandList>
            <div className="border-t px-3 py-2 text-[11px] text-muted-foreground">
              FDA publishes no full code list.{' '}
              <a href={FDA_PRODUCT_CODE_BUILDER_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline">
                Build it in FDA&apos;s Product Code Builder <ExternalLink className="h-3 w-3" aria-hidden />
              </a>
            </div>
          </Command>
        </PopoverContent>
      </Popover>
      {error && <p id={errorId} className="text-xs text-urgent">{error}</p>}
    </div>
  );
}
