import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ABIDocumentDraft } from '@/api/client';
import Step4Manifest from '../Step4Manifest';
import { validateAbiDraft } from '../Step6Review';
import { validateStep4 } from '../validators';
import { QUANTITY_UOM } from '@/data/abiEnums';

let latest: ABIDocumentDraft;
function Harness({ initial }: { initial: ABIDocumentDraft }) {
  const [draft, setDraft] = useState(initial);
  latest = draft;
  return <Step4Manifest value={draft} onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))} />;
}
const type = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('Step 4 bills', () => {
  it('keeps the house bill the same as the master while the master is typed', () => {
    render(<Harness initial={{ modeOfTransport: '11' }} />);
    for (const v of ['1', '12', '123456789']) type(/^Master BOL/, v);
    expect(latest.manifest?.[0].bill).toMatchObject({ mBOL: '123456789', hBOL: '123456789' });
    type(/^House BOL/, 'LEH260068');
    type(/^Master BOL/, '1234567890');
    expect(latest.manifest?.[0].bill?.hBOL).toBe('LEH260068');
  });

  it('shows what CBP will receive, from the carrier and issuer typed', () => {
    render(<Harness initial={{ modeOfTransport: '11', manifest: [{ bill: { mBOL: '123456789', hBOL: 'LEH260068' }, carrier: { code: 'MAEU' } }] }} />);
    expect(screen.getByText('CBP will receive master bill MAEU 123456789.')).toBeTruthy();
    type(/^House bill issuer/, 'dmal');
    expect(screen.getByText('CBP will receive master bill MAEU 123456789 and house bill DMAL LEH260068.')).toBeTruthy();
  });
});

describe('a house bill with the master\'s number', () => {
  const bill = (extra: object) => ({ modeOfTransport: '11', manifest: [{ bill: { mBOL: '123456789', hBOL: '123456789', ...extra }, carrier: { code: 'MAEU' } }] }) as unknown as ABIDocumentDraft;
  it('keeps the issuer field on a house bill, and shows both bills', () => {
    render(<Harness initial={bill({ type: 'H' })} />);
    expect(screen.getByText('CBP will receive master bill MAEU 123456789.')).toBeTruthy();
    type(/^House bill issuer/, 'ABCD');
    expect(screen.getByText('CBP will receive master bill MAEU 123456789 and house bill ABCD 123456789.')).toBeTruthy();
    type(/^House bill issuer/, 'MAEU');
    expect(screen.getByText('CBP will receive master bill MAEU 123456789.')).toBeTruthy();
    expect(screen.getByLabelText(/^House bill issuer/)).toBeTruthy();
  });
  it('asks nothing more of a plain master bill', () => {
    render(<Harness initial={bill({ type: 'M' })} />);
    expect(screen.queryByLabelText(/^House bill issuer/)).toBeNull();
  });
});

describe('vessel name', () => {
  it('is asked for on a vessel entry, up to the 20 characters CBP takes', () => {
    render(<Harness initial={{ modeOfTransport: '11', manifest: [{ carrier: { code: 'MAEU' } }] } as unknown as ABIDocumentDraft} />);
    expect(validateStep4(latest)['carrier.vesselName']).toBe('Required for vessel entries');
    expect(validateAbiDraft(latest).missing).toContain('Vessel name');
    type(/^Vessel name/, 'Example Star');
    expect(latest.manifest?.[0].carrier).toEqual({ code: 'MAEU', vesselName: 'EXAMPLE STAR' });
    expect(validateStep4(latest)['carrier.vesselName']).toBeUndefined();
  });
  it('stops on a longer one carried from an ISF', () => {
    const d = { modeOfTransport: '11', manifest: [{ carrier: { code: 'MAEU', vesselName: 'EXAMPLE STAR OF THE PACIFIC' } }] } as unknown as ABIDocumentDraft;
    expect(validateStep4(d)['carrier.vesselName']).toBe('CBP takes 20 characters. Shorten the name.');
    expect(validateAbiDraft(d).missing).toContain('Vessel name (20 characters at most)');
  });
  it('is not asked for by air', () => {
    render(<Harness initial={{ modeOfTransport: '40' }} />);
    expect(screen.queryByLabelText(/^Vessel name/)).toBeNull();
    expect(validateStep4(latest)['carrier.vesselName']).toBeUndefined();
  });
});

describe('manifest quantity unit (Appendix B, Units of Measure)', () => {
  const label = (code: string) => QUANTITY_UOM.find((o) => o.value === code)?.label;
  it('names each code as CBP does', () => {
    expect([label('CT'), label('CR'), label('PAL'), label('DR'), label('RL'), label('RO'), label('PKG'), label('PK')])
      .toEqual(['CT — Carton', 'CR — Crate', 'PAL — Pallet', 'DR — Drum', 'RL — Reel', 'RO — Roll', 'PKG — Package', 'PK — Pack']);
    // CTN is a content ton to CBP; the others are not in the list.
    for (const code of ['CTN', 'PLT', 'DRM', 'SET', 'AMM']) expect(label(code)).toBeUndefined();
  });

  const unit = (quantityUOM: string) => ({ manifest: [{ quantity: '10', quantityUOM }] }) as unknown as ABIDocumentDraft;
  it('takes two-letter codes, and asks again about a code CBP does not list', () => {
    expect(validateStep4(unit('CT')).quantityUOM).toBeUndefined();
    expect(validateStep4(unit('CTN')).quantityUOM).toBe('CTN is not one of CBP\'s packaging codes. Choose again.');
    expect(validateAbiDraft(unit('CTN')).missing).toContain('Manifest quantity unit (CTN is not one of CBP\'s packaging codes)');
    render(<Harness initial={unit('CTN')} />);
    expect(screen.getByText('CTN (choose again)')).toBeTruthy();
  });
});
