import { useState } from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { ABIDocumentDraft } from '@/api/client';
import Step4Manifest from '../Step4Manifest';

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
