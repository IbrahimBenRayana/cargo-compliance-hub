/** What FDA refused of a firm before, beside the firm and in Review (docs/specs/fda-pga.md, "Past refusals of a firm"). */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Toaster } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ABIDocumentDraft } from '@/api/client';
import type { FdaPartyRef, FirmPastRefusals } from '@/types/pga';

const api = vi.hoisted(() => ({ on: true, role: 'operator', ask: vi.fn(), notSame: vi.fn(), undo: vi.fn() }));
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { role: api.role, features: { fdaPga: api.on } } }) }));
vi.mock('@/api/client', () => ({ pgaApi: { pastRefusals: api.ask, notSameFirm: api.notSame, undoNotSameFirm: api.undo, check: vi.fn(async () => ({ issues: [] })), fdaHints: vi.fn(async () => ({ hinted: [] })) } }));

import { FdaReview } from '../FdaReview';
import { PastRefusalsOf } from '../PastRefusals';

const MAKER: FdaPartyRef = { role: 'MF', partyId: 'p1', party: { name: 'Seoul Seaweed', country: 'KR', identifiers: [{ type: 'DUNS', value: '123456789' }, { type: 'FEI', value: '3001234567' }] } };
const BY_NUMBER: FirmPastRefusals = { match: 'number', shipments: 4, latest: '2026-12-01', products: ['SEAWEED', 'LAVER'], knownAs: [{ fei: '3001234567', name: 'Seoul Seaweed Co., Ltd.', city: 'Seoul' }], feis: ['3001234567'], dismissed: false };
const BY_NAME: FirmPastRefusals = { ...BY_NUMBER, match: 'name', shipments: 1, knownAs: [...BY_NUMBER.knownAs, { fei: '3009', name: 'SEOUL SEAWEED', city: null }], feis: ['3001234567', '3009', '3010'] };
const answer = (...firms: (FirmPastRefusals | null)[]) => ({ since: '2024-01-02', upTo: '2026-12-23', firms });

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const beside = (firm: FdaPartyRef) => wrap(<PastRefusalsOf firm={firm} />);
const review = (...lines: FdaPartyRef[][]) => wrap(<FdaReview draft={{ manifest: [{ invoices: [{ items: lines.map((parties) => ({ htsNumber: '2008996100', description: 'Snack', pga: [{ agency: 'FDA', program: 'FOO', data: { productCode: '', countryOfProduction: 'KR', parties } }] })) }] }] } as unknown as ABIDocumentDraft} />);

beforeEach(() => { vi.clearAllMocks(); api.on = true; api.role = 'operator'; api.notSame.mockResolvedValue({}); api.undo.mockResolvedValue({}); });

describe('beside a firm', () => {
  it('says what FDA refused of the firm with its number, and where to read more', async () => {
    api.ask.mockResolvedValue(answer(BY_NUMBER));
    beside(MAKER);
    expect(await screen.findByText('FDA refused goods from this firm in 4 shipments since January 2024. The latest was on Dec 1, 2026.')).toBeTruthy();
    expect(api.ask).toHaveBeenCalledWith([{ name: 'Seoul Seaweed', country: 'KR', fei: '3001234567', partyId: 'p1' }]);
    expect(screen.getByText(/Refused last: seaweed; laver/)).toBeTruthy();
    expect(screen.getByText(/A past refusal is not an Import Alert/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Seoul Seaweed Co., Ltd., Seoul/ }).getAttribute('href')).toBe('https://datadashboard.fda.gov/oii/index.htm#firmprofile?FEIu=3001234567');
    expect(screen.queryByRole('button', { name: 'Not the same firm' })).toBeNull();
  });

  it('says that a match by name may be another firm, and forgets it when told so', async () => {
    api.ask.mockResolvedValueOnce(answer(BY_NAME)).mockResolvedValue(answer({ ...BY_NAME, dismissed: true }));
    beside(MAKER);
    expect(await screen.findByText(/^FDA refused goods from a firm with the same name in the same country, under another FDA number, in 1 shipment since January 2024\. .* It may be another firm\.$/)).toBeTruthy();
    expect(screen.getByText(/and 1 more/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Not the same firm' }));
    expect(await screen.findByText(/You said this is not the firm FDA refused/)).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toMatch(/^You said this is not/));
    expect(api.notSame).toHaveBeenCalledWith('p1', ['3001234567', '3009', '3010']);
    expect(screen.queryByText(/It may be another firm/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(api.undo).toHaveBeenCalledWith('p1'));
  });

  it('keeps what it found when asking again fails, and says when a firm is no longer saved', async () => {
    api.ask.mockResolvedValueOnce(answer(BY_NAME)).mockRejectedValue(new Error('offline'));
    wrap(<><Toaster /><PastRefusalsOf firm={MAKER} /></>);
    fireEvent.click(await screen.findByRole('button', { name: 'Not the same firm' }));
    await waitFor(() => expect(api.ask).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/It may be another firm/)).toBeTruthy();
    expect(screen.queryByText(/could not look up/)).toBeNull();
    api.notSame.mockRejectedValue(Object.assign(new Error('gone'), { status: 404 }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Not the same firm' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Not the same firm' }));
    expect(await screen.findByText('This firm is no longer in your saved firms.')).toBeTruthy();
  });

  it('offers no such choice for a firm that is not saved, nor to a viewer', async () => {
    api.ask.mockResolvedValue(answer(BY_NAME));
    const { unmount } = beside({ ...MAKER, partyId: undefined, party: { ...MAKER.party, identifiers: undefined } });
    await screen.findByText(/It may be another firm/);
    expect(screen.getByText(/in the same country in 1 shipment /)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    unmount();
    api.role = 'viewer';
    beside(MAKER);
    await screen.findByText(/It may be another firm/);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('asks only for firms where the goods come from', () => {
    beside({ ...MAKER, role: 'FD1' });
    expect(api.ask).not.toHaveBeenCalled();
  });
});

describe('in Review', () => {
  it('names each firm once, and says what was looked at', async () => {
    api.ask.mockResolvedValue(answer(BY_NUMBER, null));
    review([MAKER, { ...MAKER, role: 'DEQ' }], [MAKER, { role: 'DEQ', party: { name: 'Busan Export', country: 'KR' } }, { role: 'FD1', party: { name: 'Importer LLC', country: 'US' } }]);
    expect(await screen.findAllByText(/^FDA refused goods from this firm in 4 shipments/)).toHaveLength(1);
    expect(api.ask).toHaveBeenCalledTimes(1);
    expect(api.ask.mock.calls[0][0].map((f: { name: string }) => f.name)).toEqual(['Seoul Seaweed', 'Busan Export']);
    expect(screen.getByText(/We compared the makers and shippers with FDA's import refusals from January 2024 to Dec 23, 2026\. A past refusal is not an Import Alert, and we do not check those\./)).toBeTruthy();
  });

  it('does not fall over a line another program wrote', async () => {
    api.ask.mockResolvedValue(answer(BY_NUMBER));
    review([null, { role: 'MF' }, { role: 'MF', party: { name: 'Seoul Seaweed', country: 'KR', identifiers: 'none' } }] as unknown as FdaPartyRef[]);
    expect(await screen.findByText(/^FDA refused goods from this firm/)).toBeTruthy();
  });

  it('says so when it could not look, and nothing when we hold no refusals', async () => {
    api.ask.mockRejectedValueOnce(new Error('offline'));
    const { unmount } = review([MAKER]);
    expect(await screen.findByText(/We could not look up past refusals/)).toBeTruthy();
    unmount();
    api.ask.mockResolvedValue({ since: null, upTo: null, firms: [null] });
    review([MAKER]);
    await waitFor(() => expect(api.ask).toHaveBeenCalledTimes(2));
    expect(screen.queryByText(/refusals/)).toBeNull();
  });
});
