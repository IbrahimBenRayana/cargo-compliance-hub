/**
 * In-bond wizard, Bills step: multi-line QP71 descriptions, QP72 marks,
 * QP33 references and the 'V' paperless previous in-bond number. Each test
 * edits the draft through the UI, saves, and checks the payload the wizard
 * PATCHes (what the server's buildInbond will see).
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { InbondDetailResponse, InbondFiling, InbondPayloadDraft } from '@/api/client';
import InbondWizard from '../InbondWizard';

const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast: toastMock }));

// Radix Select does not run in jsdom; stand in a native <select> that keeps
// the trigger's id so the wizard's <Label htmlFor> still names it.
vi.mock('@/components/ui/select', () => {
  const SelectTrigger = (_: { id?: string; children?: React.ReactNode }) => null;
  const SelectValue = (_: { placeholder?: string }) => null;
  const SelectContent = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
  const SelectItem = ({ value, children }: { value: string; children?: React.ReactNode }) => (
    <option value={value}>{children}</option>
  );
  const Select = ({
    value,
    onValueChange,
    children,
  }: {
    value?: string;
    onValueChange?: (v: string) => void;
    children?: React.ReactNode;
  }) => {
    let id: string | undefined;
    let options: React.ReactNode = null;
    React.Children.forEach(children, (c) => {
      if (!React.isValidElement(c)) return;
      const props = c.props as { id?: string; children?: React.ReactNode };
      if (c.type === SelectTrigger) id = props.id;
      if (c.type === SelectContent) options = props.children;
    });
    return (
      <select id={id} value={value ?? ''} onChange={(e) => onValueChange?.(e.target.value)}>
        <option value="" />
        {options}
      </select>
    );
  };
  return { Select, SelectTrigger, SelectValue, SelectContent, SelectItem };
});

let detail: InbondDetailResponse;
const update = vi.fn();

const mutation = (fn: ReturnType<typeof vi.fn>) => ({
  mutateAsync: fn,
  mutate: fn,
  isPending: false,
  variables: undefined,
});

// This broker keeps no client files; choosing a client is in chosenClient.test.tsx.
vi.mock('@/hooks/useAuth', () => ({ useCurrentUser: () => ({ data: { role: 'operator', features: {} } }) }));
vi.mock('@/hooks/useInbond', () => ({
  useInbondFiling: () => ({ data: detail, isLoading: false, isError: false, error: null }),
  useCreateInbond: () => mutation(vi.fn()),
  useUpdateInbond: () => mutation(update),
  useBuildInbond: () => mutation(vi.fn()),
}));

const NOW = '2026-12-01T10:00:00.000Z';

function makeFiling(payload: InbondPayloadDraft): InbondFiling {
  return {
    id: 'f1',
    orgId: 'o1',
    createdById: 'u1',
    status: 'DRAFT',
    entryType: '61',
    inbondNumber: '123456785',
    carrierCode: 'ABCD',
    portOfDestination: '2704',
    primaryBill: null,
    payload,
    wireText: null,
    createdAt: NOW,
    updatedAt: NOW,
    events: [],
    cbpState: 'NOT_ON_FILE',
    pendingAction: null,
    filerCode: null,
    rejectionReason: null,
    history: [],
  } as InbondFiling;
}

/** A long-form bill saved before marks existed in the wizard. */
const longFormPayload = (): InbondPayloadDraft => ({
  entryType: '61',
  carrierCode: 'ABCD',
  bills: [
    {
      issuerCode: 'MAEU',
      billNumber: '123456789',
      details: {
        foreignPortOfLading: '57035',
        manifestQuantity: 10,
        manifestUnits: 'CTN',
        weight: 1000,
        weightUnit: 'KG',
        foreignShipper: { name: 'Shipper', addressLine1: '1 Road' },
        consignee: { name: 'Consignee', addressLine1: '2 Road' },
        containers: [
          {
            containerNumber: 'MSKU1234567',
            cargo: [{ commodities: [], descriptions: [{ description: 'COTTON SHIRTS', pieceCount: 10 }] }],
          },
        ],
      },
    },
  ],
});

/** Render the wizard in edit mode and advance to the Bills step. */
async function openBillsStep(payload: InbondPayloadDraft) {
  detail = { filing: makeFiling(payload) } as InbondDetailResponse;
  render(
    <MemoryRouter initialEntries={['/inbond/f1/edit']}>
      <Routes>
        <Route path="/inbond/:id/edit" element={<InbondWizard />} />
        <Route path="/inbond/:id" element={<div>detail page</div>} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: /next/i }));
  await screen.findByText('Bill of lading 1');
  update.mockClear();
}

/** Click "Save draft" and return the payload the wizard PATCHed. */
async function saveAndGetPayload(): Promise<InbondPayloadDraft> {
  fireEvent.click(screen.getByRole('button', { name: 'Save draft' }));
  await waitFor(() => expect(update).toHaveBeenCalled());
  return update.mock.calls.at(-1)![0].payload as InbondPayloadDraft;
}

const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

beforeEach(() => {
  update.mockReset();
  update.mockResolvedValue({ filing: { id: 'f1' } });
  Object.values(toastMock).forEach((fn) => fn.mockReset());
});

describe('InbondWizard, Bills step', () => {
  it('sends a second description line as another QP71 line', async () => {
    await openBillsStep(longFormPayload());

    // Only one line to start, and it cannot be removed.
    expect(screen.queryByRole('button', { name: 'Remove description line 1' })).toBeNull();

    fireEvent.click(screen.getAllByRole('button', { name: 'Add line' })[0]);
    type(screen.getByLabelText(/Description line 2/), 'MENS 100% COTTON');
    type(screen.getAllByLabelText(/Piece count/)[0], '6');
    type(screen.getAllByLabelText(/Piece count/)[1], '4');
    type(screen.getAllByLabelText('Unit')[1], 'ctn');

    const payload = await saveAndGetPayload();
    expect(payload.bills![0].details!.containers![0].cargo![0].descriptions).toEqual([
      { description: 'COTTON SHIRTS', pieceCount: 6 },
      { description: 'MENS 100% COTTON', pieceCount: 4, manifestUnitCode: 'CTN' },
    ]);
  });

  it('drops a blank extra description line on save', async () => {
    await openBillsStep(longFormPayload());
    fireEvent.click(screen.getAllByRole('button', { name: 'Add line' })[0]);
    expect(screen.getByLabelText(/Description line 2/)).toBeInTheDocument();

    const payload = await saveAndGetPayload();
    expect(payload.bills![0].details!.containers![0].cargo![0].descriptions).toEqual([
      { description: 'COTTON SHIRTS', pieceCount: 10 },
    ]);
  });

  it('shows a marks line by default (also for new containers) and saves it', async () => {
    await openBillsStep(longFormPayload());

    const marks = screen.getByLabelText(/Marks line 1/);
    expect(marks).toHaveValue('');
    type(marks, 'n/m');

    fireEvent.click(screen.getByRole('button', { name: /Add container/ }));
    expect(screen.getAllByLabelText(/Marks line 1/)).toHaveLength(2);

    const payload = await saveAndGetPayload();
    const containers = payload.bills![0].details!.containers!;
    expect(containers[0].cargo![0].marksAndNumbers).toEqual(['N/M']);
    // The new container's blank marks line is not sent as an empty record.
    expect(containers[1].cargo?.[0]?.marksAndNumbers ?? []).toEqual([]);
  });

  it('saves a QP33 reference with qualifier CR and drops empty reference rows', async () => {
    await openBillsStep(longFormPayload());

    fireEvent.click(screen.getByRole('button', { name: 'Add reference' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add reference' }));
    fireEvent.change(screen.getAllByLabelText('Qualifier')[0], { target: { value: 'CR' } });
    type(screen.getAllByLabelText('Reference')[0], 'ref-778899');

    const payload = await saveAndGetPayload();
    expect(payload.bills![0].references).toEqual([{ qualifier: 'CR', value: 'REF-778899' }]);
  });

  it('flags a FEN pedimento that is not exactly 15 digits', async () => {
    await openBillsStep({ entryType: '61', bills: [{ issuerCode: 'ABCD', billNumber: '1' }] });

    fireEvent.click(screen.getByRole('button', { name: 'Add reference' }));
    fireEvent.change(screen.getByLabelText('Qualifier'), { target: { value: 'FEN' } });
    const value = screen.getByLabelText('Reference');
    type(value, '26391640123456');

    expect(screen.getByText(/exactly 15 digits/)).toBeInTheDocument();
    expect(value).toHaveAttribute('aria-invalid', 'true');

    type(value, '263916401234567');
    expect(screen.queryByText(/exactly 15 digits/)).toBeNull();
    expect(value).not.toHaveAttribute('aria-invalid');
  });

  it("accepts a 'V' paperless previous in-bond number", async () => {
    await openBillsStep({ entryType: '61', bills: [{ issuerCode: 'ABCD', billNumber: '1' }] });

    const prev = screen.getByLabelText('Previous in-bond number');
    type(prev, 'vzz-123 456/78');
    expect(prev).toHaveValue('VZZ12345678');

    const payload = await saveAndGetPayload();
    expect(payload.bills![0].previousInBondNumber).toBe('VZZ12345678');
  });
});
