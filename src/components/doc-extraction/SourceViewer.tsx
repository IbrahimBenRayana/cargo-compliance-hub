/** Where a value came from: the page, with the place it was read from marked. */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { extractionsApi } from '@/api/client';
import { Skeleton } from '@/components/ui/skeleton';
import type { ExtractionCandidate, ExtractionDocument } from '@/types/extraction';
import { documentName } from './fields';

export function SourceViewer({ extractionId, candidate, documents, fieldLabel }: {
  extractionId: string; candidate: ExtractionCandidate | null; documents: ExtractionDocument[]; fieldLabel?: string;
}) {
  const doc = candidate ? documents.find((d) => d.id === candidate.source.documentId) : undefined;
  const page = candidate?.source.page;
  const image = useQuery({
    queryKey: ['extraction-page', extractionId, doc?.id, page],
    queryFn: () => extractionsApi.pageImage(extractionId, doc!.id, page!),
    enabled: !!doc && !!page,
    staleTime: Infinity,
    retry: false,
  });
  // The image needs the session to fetch, so it is shown from a local object URL.
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!image.data) { setUrl(null); return undefined; }
    const next = URL.createObjectURL(image.data);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [image.data]);

  if (!candidate || !doc) {
    return <p className="p-5 text-[13px] text-muted-foreground">Select a field to see where its value was read.</p>;
  }
  return (
    <figure className="flex h-full min-h-0 flex-col">
      <figcaption className="border-b border-border/70 px-4 py-3">
        <p className="truncate text-[13px] font-medium">{documentName(doc)}, page {page}</p>
        <p className="truncate text-[12.5px] text-muted-foreground">{doc.fileName}</p>
        <p className="mt-1.5 text-[12.5px] text-muted-foreground">
          {fieldLabel ? `${fieldLabel}, as printed: ` : 'As printed: '}
          <span className="font-mono text-foreground">{candidate.asPrinted}</span>
          {candidate.source.label && <> under <span className="text-foreground">{candidate.source.label}</span></>}
        </p>
      </figcaption>
      <div className="min-h-0 flex-1 overflow-auto bg-muted/40 p-3">
        {image.isLoading && <Skeleton className="aspect-[8.5/11] w-full" />}
        {image.isError && <p className="p-3 text-[13px] text-muted-foreground">There is no page image for this file.</p>}
        {url && (
          <div className="relative">
            <img src={url} alt={`Page ${page} of ${doc.fileName}`} className="block w-full border border-border/70 bg-white" />
            {candidate.source.boxes.map(([left, top, right, bottom], i) => (
              <span
                // The mark sits a little outside the text so the text itself stays readable.
                key={i} aria-hidden data-testid="source-mark"
                className="pointer-events-none absolute rounded-[2px] bg-[hsl(var(--soon-tint))]/50 outline outline-2 outline-[hsl(var(--soon-fg))] motion-safe:transition-all motion-safe:duration-150"
                style={{ left: `${left * 100 - 0.4}%`, top: `${top * 100 - 0.2}%`, width: `${(right - left) * 100 + 0.8}%`, height: `${(bottom - top) * 100 + 0.4}%` }}
              />
            ))}
          </div>
        )}
      </div>
    </figure>
  );
}
