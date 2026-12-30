import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Loader2 } from '@/components/icons';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { fdaApi } from '@/api/client';
import { decodeProductCode, FDA_PRODUCT_CODE_BUILDER_URL, type ProductCodeOrigin } from './productCode';

/** The first step of the product code picker: find the product, or a whole code already used or seen. */

function Row({ code, text, detail, note }: { code: string; text: string; detail?: string; note?: string }) {
  return (
    <div className="flex w-full flex-col gap-0.5" title={decodeProductCode(code) ?? undefined}>
      <div className="flex items-baseline gap-2">
        <span className="line-clamp-2 text-sm">{text}</span>
        <span className="ml-auto shrink-0 font-mono text-xs text-muted-foreground">{code}</span>
      </div>
      {(detail || note) && (
        <div className="flex items-baseline gap-2 text-[11px] text-muted-foreground">
          {detail && <span className="line-clamp-1">{detail}</span>}
          {note && <span className="ml-auto shrink-0">{note}</span>}
        </div>
      )}
    </div>
  );
}

export function ProductCodeSearch({ program, processing, onPick, onProduct }: {
  program?: string;
  processing?: string;
  /** A whole code. */
  onPick: (code: string, origin: ProductCodeOrigin) => void;
  /** A product whose two middle letters are still to choose. */
  onProduct: (code: string) => void;
}) {
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);

  const { data, isError, isPlaceholderData } = useQuery({
    queryKey: ['fda-product-codes', debounced, program, processing],
    queryFn: () => fdaApi.productCodes({ q: debounced || undefined, program, processing }),
    placeholderData: (previous) => previous,
    staleTime: 5 * 60_000,
  });

  /** What is on screen answers earlier words: it stays to read, but Enter must not pick from it. */
  const pending = isPlaceholderData || q.trim() !== debounced;
  const pick = (code: string, origin: ProductCodeOrigin) => { if (!pending) onPick(code, origin); };
  // A code already listed below needs no line of its own.
  const typed = data?.typed && ![...data.usedBefore, ...data.known].some((h) => h.code === data.typed!.code) ? data.typed : undefined;
  const nothing = data && !typed && !data.usedBefore.length && !data.products.length && !data.known.length;

  return (
    <Command shouldFilter={false}>
      <CommandInput autoFocus value={q} onValueChange={setQ} placeholder="The product, such as tuna, or a code like 16A" />
      {/* One height, never more than the room there is: a list that grows would push the search box off the screen. */}
      <CommandList className="h-72 max-h-[calc(var(--radix-popover-content-available-height)-6rem)]">
        {((!data && !isError) || (nothing && pending)) && (
          <div className="flex items-center gap-2 px-3 py-4 text-xs text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden /> Searching
          </div>
        )}
        {isError && <p className="px-3 py-4 text-xs text-urgent">The search did not work. Try again in a moment.</p>}
        {nothing && !pending && (
          <p className="px-3 py-4 text-xs text-muted-foreground">
            {debounced ? "Nothing in FDA's list for this kind of product matches. Try a simpler word." : "Type what the product is to search FDA's list."}
          </p>
        )}
        {typed && (
          <CommandGroup heading="Your code">
            {typed.valid && typed.industryFits ? (
              <CommandItem value={`typed-${typed.code}`} onSelect={() => pick(typed.code, 'typed')}>
                <Row code={typed.code} text={typed.description ?? decodeProductCode(typed.code) ?? typed.code} note={typed.listed ? undefined : "not in FDA's list"} />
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
              <CommandItem key={h.code} value={`used-${h.code}`} onSelect={() => pick(h.code, 'used-before')}>
                <Row code={h.code} text={h.description ?? 'No FDA description on file'} />
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {data && data.products.length > 0 && (
          <CommandGroup heading="FDA's product list">
            {data.products.map((p) => (
              <CommandItem key={p.code} value={`product-${p.code}`} onSelect={() => (p.complete ? pick(p.code, 'listed') : !pending && onProduct(p.code))}>
                <Row code={p.complete ? p.code : `${p.code.slice(0, 3)}··${p.code.slice(5)}`} text={p.names[0]} detail={[p.industryName, p.className].filter(Boolean).join(' · ')} />
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {data && data.known.length > 0 && (
          <CommandGroup heading="Seen in FDA refusals and Import Alerts">
            {data.known.map((h) => (
              <CommandItem key={h.code} value={`known-${h.code}`} onSelect={() => pick(h.code, 'known')}>
                <Row code={h.code} text={h.description ?? 'No FDA description on file'} />
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
      <div className="border-t px-3 py-2 text-[11px] text-muted-foreground">
        Not finding it?{' '}
        <a href={FDA_PRODUCT_CODE_BUILDER_URL} target="_blank" rel="noreferrer" className="inline-flex items-center gap-0.5 font-medium text-primary hover:underline">
          Open FDA&apos;s Product Code Builder <ExternalLink className="h-3 w-3" aria-hidden />
        </a>
      </div>
    </Command>
  );
}
