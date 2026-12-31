/** What FDA refused of a firm before. It stops nothing: the filer reads it and decides. */
import { useRef, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { pgaApi } from '@/api/client';
import { can } from '@/components/clients/recordForm';
import { useCurrentUser } from '@/hooks/useAuth';
import type { FdaPartyRef, FirmPastRefusals, FirmToCheck } from '@/types/pga';

/** Roles of firms where the goods come from. */
export const ABROAD = new Set(['MF', 'DEQ', 'DFI', 'FDC']);

const LINK = 'rounded-sm font-medium underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
const day = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const month = (iso: string) => new Date(iso).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const profile = (fei: string) => `https://datadashboard.fda.gov/oii/index.htm#firmprofile?FEIu=${fei}`;

const toCheck = ({ party, partyId }: FdaPartyRef): FirmToCheck => {
  const fei = Array.isArray(party.identifiers) ? party.identifiers.find((i) => i?.type === 'FEI')?.value : undefined;
  return { name: party.name, country: party.country, ...(fei && { fei }), ...(partyId && { partyId }) };
};

function usePastRefusals(parties: FdaPartyRef[]) {
  const on = useCurrentUser().data?.features?.fdaPga === true;
  const firms = [...new Map(parties.filter((p) => ABROAD.has(p.role) && p.party?.name && p.party.country).map((p) => [JSON.stringify(toCheck(p)), toCheck(p)])).entries()];
  const keys = firms.map(([key]) => key);
  const asked = useQuery({
    queryKey: ['pga', 'fda-refusals', keys],
    queryFn: async () => { const { firms: found, ...held } = await pgaApi.pastRefusals(firms.map(([, f]) => f)); return { ...held, byFirm: new Map(keys.map((k, i) => [k, found[i]])) }; },
    enabled: on && firms.length > 0,
    // An answer names its firms, so an older one is still right about those.
    placeholderData: keepPreviousData,
    staleTime: 60 * 60_000,
  });
  return { ...asked, found: firms.flatMap(([key, firm]) => { const past = asked.data?.byFirm.get(key); return past ? [{ key, firm, past }] : []; }) };
}

/** Under a firm on the line. */
export function PastRefusalsOf({ firm }: { firm: FdaPartyRef }) {
  const { data, found, isError, refetch } = usePastRefusals([firm]);
  if (isError && !data) return <Failed retry={() => void refetch()} />;
  if (!data?.since || found.length === 0) return null;
  const { firm: asked, past } = found[0];
  return (
    <div className="space-y-1">
      <Notice firm={asked} past={past} since={data.since} />
      {!past.dismissed && <p className="text-xs text-muted-foreground">A past refusal is not an Import Alert.</p>}
    </div>
  );
}

/** In Review: each firm of the entry once, and what we looked at. */
export function PastRefusalsReview({ firms }: { firms: FdaPartyRef[] }) {
  const { data, found, isError, refetch } = usePastRefusals(firms);
  // An earlier answer still stands when asking again failed.
  if (isError && !data) return <Failed retry={() => void refetch()} />;
  if (!data?.since || !data.upTo) return null;
  const { since } = data;
  return (
    <div className="space-y-3 border-t border-border/70 pt-3">
      {found.map(({ key, firm, past }) => (
        <div key={key} className="space-y-0.5">
          <p className="text-[13px] font-medium">{firm.name}</p>
          <Notice firm={firm} past={past} since={since} />
        </div>
      ))}
      <p className="text-xs text-muted-foreground">We compared the makers and shippers with FDA's import refusals from {month(since)} to {day(data.upTo)}. A past refusal is not an Import Alert, and we do not check those.</p>
    </div>
  );
}

function Failed({ retry }: { retry: () => void }) {
  return <p role="alert" className="text-xs text-soon">We could not look up past refusals. <button type="button" className={LINK} onClick={retry}>Try again</button></p>;
}

function Notice({ firm, past, since }: { firm: FirmToCheck; past: FirmPastRefusals; since: string }) {
  const mayEdit = can(useCurrentUser().data?.role).canEdit;
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { partyId } = firm;
  const say = async (what: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await what();
      await cache.invalidateQueries({ queryKey: ['pga', 'fda-refusals'] });
      // The button pressed is gone: what is said now is read next.
      box.current?.focus();
    } catch (err) {
      toast.error((err as { status?: number }).status === 404 ? 'This firm is no longer in your saved firms.' : 'Could not save this. Check your connection and try again.');
    } finally { setBusy(false); }
  };
  const byName = past.match === 'name';
  const more = past.feis.length - past.knownAs.length;
  return (
    <div ref={box} tabIndex={-1} className="space-y-1 text-xs focus:outline-none">
      {past.dismissed ? (
        <p className="text-muted-foreground">
          You said this is not the firm FDA refused goods from.
          {mayEdit && partyId && <> <button type="button" className={LINK} disabled={busy} onClick={() => void say(() => pgaApi.undoNotSameFirm(partyId))}>Undo</button></>}
        </p>
      ) : (
        <>
          <p className="text-soon">FDA refused goods from {byName ? `a firm with the same name in the same country${firm.fei ? ', under another FDA number,' : ''}` : 'this firm'} in {past.shipments} {past.shipments === 1 ? 'shipment' : 'shipments'} since {month(since)}. The latest was on {day(past.latest)}.{byName && ' It may be another firm.'}</p>
          {past.products.length > 0 && <p className="text-muted-foreground">Refused last: {past.products.join('; ').toLowerCase()}</p>}
          <p className="text-muted-foreground">
            On FDA's site: {past.knownAs.map((k, i) => (
              <span key={k.fei}>{i > 0 && '; '}<a className={LINK} href={profile(k.fei)} target="_blank" rel="noreferrer">{[k.name, k.city].filter(Boolean).join(', ')}</a></span>
            ))}{more > 0 && ` and ${more} more`}
          </p>
          {byName && mayEdit && partyId && <button type="button" className={LINK} disabled={busy} onClick={() => void say(() => pgaApi.notSameFirm(partyId, past.feis))}>Not the same firm</button>}
        </>
      )}
    </div>
  );
}
