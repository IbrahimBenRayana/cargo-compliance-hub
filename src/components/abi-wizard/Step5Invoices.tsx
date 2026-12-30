/**
 * Step 5 — Invoices & Items.
 *
 * Each manifest contains one or more invoices; each invoice contains one or
 * more items. Older drafts may hold metal percentages and exemption flags the
 * form no longer asks for (CBP never received them); they stay in the draft.
 */
import { useRef } from 'react';
import { Plus, Trash2, Users } from '@/components/icons';
import type {
  ABIDocumentDraft,
  ABIInvoice,
  ABIItem,
  ABIParty,
  AbiDocument,
  HtsUnitsByNumber,
} from '@/api/client';
import { PARTY_TYPES, SPI_CLAIM_CODES, WEIGHT_UOM } from '@/data/abiEnums';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {
  COUNTRIES,
  ComboboxField,
  DateField,
  SelectField,
  TextField,
  US_STATES,
  currencyOptions,
} from './shared';
import { ImportLinesDialog } from './ImportLinesDialog';
import { AdCvdCasesEditor } from './AdCvdCasesEditor';
import { QuantityField } from './QuantityField';
import { chargesExpected, currencyDiffers } from './validators';
import { Ch99Picker } from './Ch99Picker';
import { FdaLinePanel } from './fda/FdaLinePanel';
import type { DraftItem } from './fda/lineData';
import { useFda } from './fda/useFda';

interface Props {
  value: ABIDocumentDraft;
  onChange: (patch: ABIDocumentDraft) => void;
  doc?: AbiDocument;
  errors?: Record<string, string>;
  htsUnits?: HtsUnitsByNumber;
}

type PartialInvoice = Partial<ABIInvoice>;
type PartialItem = Partial<ABIItem>;
type PartialParty = Partial<ABIParty>;

const emptyItem = (currency = 'USD'): PartialItem => ({
  sku: '',
  htsNumber: '',
  description: '',
  origin: { country: '' },
  values: { currency } as ABIItem['values'],
  quantity1: '',
  weight: { gross: '', uom: 'K' },
  parties: [],
});

const emptyInvoice = (): PartialInvoice => ({
  purchaseOrder: '',
  invoiceNumber: '',
  exportDate: '',
  countryOfExport: '',
  currency: 'USD',
  items: [emptyItem() as ABIItem],
});

function ConfirmDelete({
  label,
  onConfirm,
  description,
}: {
  label: string;
  onConfirm: () => void;
  description: string;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="text-destructive hover:text-destructive h-7 px-2"
        >
          <Trash2 className="h-3.5 w-3.5 mr-1" /> {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {label.toLowerCase()}?</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Remove</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function Step5Invoices({ value, onChange, doc, errors = {}, htsUnits = {} }: Props) {
  const manifest = (value.manifest?.[0] || {}) as NonNullable<
    ABIDocumentDraft['manifest']
  >[number];
  const invoices: PartialInvoice[] = (manifest.invoices || []) as PartialInvoice[];

  const writeManifest = (
    patch: Partial<NonNullable<ABIDocumentDraft['manifest']>[number]>,
  ) => {
    const rest = value.manifest ? value.manifest.slice(1) : [];
    onChange({
      manifest: [
        { ...manifest, ...patch } as (typeof manifest),
        ...rest,
      ] as ABIDocumentDraft['manifest'],
    });
  };

  const setInvoices = (next: PartialInvoice[]) =>
    writeManifest({
      invoices: next as NonNullable<typeof manifest.invoices>,
    });

  const updateInvoice = (idx: number, patch: PartialInvoice) => {
    const next = [...invoices];
    next[idx] = { ...next[idx], ...patch };
    setInvoices(next);
  };

  const addInvoice = () =>
    setInvoices([...invoices, emptyInvoice() as PartialInvoice]);
  const removeInvoice = (idx: number) =>
    setInvoices(invoices.filter((_, i) => i !== idx));

  const updateItem = (
    invIdx: number,
    itemIdx: number,
    patch: PartialItem,
  ) => {
    const inv = invoices[invIdx];
    const items = (inv?.items || []).slice() as PartialItem[];
    items[itemIdx] = { ...items[itemIdx], ...patch };
    updateInvoice(invIdx, { items: items as ABIItem[] });
  };

  const addItem = (invIdx: number) => {
    const inv = invoices[invIdx];
    const items = ((inv?.items || []) as PartialItem[]).concat([emptyItem(inv?.currency)]);
    updateInvoice(invIdx, { items: items as ABIItem[] });
  };

  const removeItem = (invIdx: number, itemIdx: number) => {
    const inv = invoices[invIdx];
    const items = ((inv?.items || []) as PartialItem[]).filter(
      (_, i) => i !== itemIdx,
    );
    updateInvoice(invIdx, { items: items as ABIItem[] });
  };

  const fda = useFda(value);
  /** The first line of each invoice, as CBP numbers them. */
  const firstLine = (invIdx: number) => invoices.slice(0, invIdx).reduce((sum, inv) => sum + (inv?.items?.length ?? 0), 0);
  // A firm can be loading while somebody types: change the lines of that moment.
  const linesNow = useRef<(change: (item: DraftItem, line: number) => DraftItem) => void>(() => {});
  linesNow.current = (change) => setInvoices(invoices.map((inv, i) => ({ ...inv, items: (inv?.items ?? []).map((item, k) => change(item as DraftItem, firstLine(i) + k)) as ABIItem[] })));

  const updateParty = (
    invIdx: number,
    itemIdx: number,
    partyIdx: number,
    patch: PartialParty,
  ) => {
    const item = (invoices[invIdx]?.items?.[itemIdx] || {}) as PartialItem;
    const parties = ((item.parties || []) as PartialParty[]).slice();
    parties[partyIdx] = { ...parties[partyIdx], ...patch };
    updateItem(invIdx, itemIdx, { parties: parties as ABIParty[] });
  };

  const addParty = (invIdx: number, itemIdx: number) => {
    const item = (invoices[invIdx]?.items?.[itemIdx] || {}) as PartialItem;
    const current = (item.parties || []) as PartialParty[];
    // Offer the next party CBP asks for on a line.
    const type = (['manufacturer', 'seller', 'buyer'] as const).find((t) => !current.some((p) => p?.type === t)) ?? 'manufacturer';
    const parties = current.concat([{ type, name: '' } as PartialParty]);
    updateItem(invIdx, itemIdx, { parties: parties as ABIParty[] });
  };

  const removeParty = (invIdx: number, itemIdx: number, partyIdx: number) => {
    const item = (invoices[invIdx]?.items?.[itemIdx] || {}) as PartialItem;
    const parties = ((item.parties || []) as PartialParty[]).filter(
      (_, i) => i !== partyIdx,
    );
    updateItem(invIdx, itemIdx, { parties: parties as ABIParty[] });
  };

  // Ensure at least one empty invoice exists so users have something to fill in.
  if (invoices.length === 0) {
    return (
      <div className="space-y-4">
        <div className="text-sm text-muted-foreground">
          No invoices yet. Add the first invoice to begin entering line items.
        </div>
        {errors.invoices && <p role="alert" className="text-xs text-urgent">{errors.invoices}</p>}
        <Button onClick={addInvoice}>
          <Plus className="h-4 w-4 mr-1.5" /> Add invoice
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold">Invoices & Items</h3>
          <p className="text-xs text-muted-foreground">
            One invoice per commercial invoice; one item per HTS line on each
            invoice.
          </p>
        </div>
        <Button onClick={addInvoice} size="sm">
          <Plus className="h-3.5 w-3.5 mr-1" /> Add invoice
        </Button>
      </div>

      <div className="space-y-6">
        {invoices.map((inv, invIdx) => (
          <Card key={invIdx} className="border-border/60">
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="text-sm font-semibold flex items-center gap-2">
                  <Badge variant="secondary">Invoice {invIdx + 1}</Badge>
                  {inv.invoiceNumber && (
                    <span className="text-muted-foreground text-xs font-normal">
                      · {inv.invoiceNumber}
                    </span>
                  )}
                </CardTitle>
                {invoices.length > 1 && (
                  <ConfirmDelete
                    label="Remove invoice"
                    description={`This will delete invoice ${invIdx + 1} and all of its items. This cannot be undone.`}
                    onConfirm={() => removeInvoice(invIdx)}
                  />
                )}
              </div>
            </CardHeader>
            <CardContent className="space-y-6">
              {/* Invoice header fields */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                <TextField
                  label="Purchase Order"
                  required
                  value={inv.purchaseOrder || ''}
                  onChange={(v) => updateInvoice(invIdx, { purchaseOrder: v })}
                  maxLength={35}
                  error={errors[`invoices.${invIdx}.purchaseOrder`]}
                />
                <TextField
                  label="Invoice Number"
                  required
                  value={inv.invoiceNumber || ''}
                  onChange={(v) => updateInvoice(invIdx, { invoiceNumber: v })}
                  maxLength={35}
                  error={errors[`invoices.${invIdx}.invoiceNumber`]}
                />
                <DateField
                  label="Export Date"
                  required
                  value={inv.exportDate || ''}
                  onChange={(v) => updateInvoice(invIdx, { exportDate: v })}
                  error={errors[`invoices.${invIdx}.exportDate`]}
                />
                <SelectField
                  label="Related Parties"
                  required
                  value={inv.relatedParties || ''}
                  placeholder="Choose Yes or No"
                  onChange={(v) =>
                    updateInvoice(invIdx, { relatedParties: v as 'Y' | 'N' })
                  }
                  options={[
                    { value: 'N', label: 'No, unrelated buyer and seller' },
                    { value: 'Y', label: 'Yes, related parties' },
                  ]}
                  hint="Declare 'Yes' when buyer and seller are related under 19 CFR 152.102(g) (e.g. an intercompany purchase from a parent or affiliate). This flags the entry for CBP valuation review; transaction value must still be arm's-length."
                  error={errors[`invoices.${invIdx}.relatedParties`]}
                />
                <ComboboxField
                  label="Country of Export"
                  required
                  value={inv.countryOfExport || ''}
                  onChange={(v) => updateInvoice(invIdx, { countryOfExport: v })}
                  options={COUNTRIES}
                  placeholder="Search countries…"
                  searchPlaceholder="Type a country, ISO code, or alias…"
                  error={errors[`invoices.${invIdx}.countryOfExport`]}
                />
                <SelectField
                  label="Invoice Currency"
                  required
                  value={inv.currency || 'USD'}
                  // The lines are in the invoice's currency; a rate stored on an older draft goes with the change.
                  onChange={(v) => updateInvoice(invIdx, {
                    currency: v,
                    exchangeRate: undefined,
                    items: (inv.items || []).map((it) => ({ ...it, values: { ...it.values, currency: v, exchangeRate: undefined } })) as ABIItem[],
                  })}
                  note={inv.currency && inv.currency !== 'USD' ? "Converted to dollars at CBP's certified rate for the export date." : undefined}
                  options={currencyOptions(inv.currency)}
                  error={errors[`invoices.${invIdx}.currency`]}
                />
              </div>

              {/* Items */}
              <div className="border-t pt-4">
                <div className="flex items-center justify-between mb-3">
                  <h4 className="text-[13px] font-semibold text-muted-foreground">
                    Line Items ({(inv.items || []).length})
                  </h4>
                  <div className="flex items-center gap-2">
                    <ImportLinesDialog
                      docId={doc?.id}
                      invoiceIndex={invIdx}
                      onImport={(imported) =>
                        updateInvoice(invIdx, {
                          items: [
                            ...((inv.items || []) as ABIItem[]),
                            ...imported,
                          ],
                        })
                      }
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => addItem(invIdx)}
                    >
                      <Plus className="h-3.5 w-3.5 mr-1" /> Add item
                    </Button>
                  </div>
                </div>
                {errors[`invoices.${invIdx}.items`] && (
                  <p role="alert" className="text-xs text-urgent">{errors[`invoices.${invIdx}.items`]}</p>
                )}
                <div className="space-y-4">
                  {((inv.items || []) as PartialItem[]).map((item, itemIdx) => {
                    const hts = (item.htsNumber || '').replace(/\D/g, '');
                    const units = htsUnits[hts];
                    const itemPath = `invoices.${invIdx}.items.${itemIdx}`;
                    const htsError =
                      errors[`${itemPath}.htsNumber`] ??
                      (item.htsNumber && hts.length !== 10
                        ? 'HTS number must be exactly 10 digits'
                        : undefined);
                    return (
                      <div
                        key={itemIdx}
                        className="rounded-lg border bg-muted/10 p-4 space-y-4"
                      >
                        <div className="flex items-center justify-between">
                          <Badge variant="outline" className="text-xs">
                            Item {itemIdx + 1}
                          </Badge>
                          {(inv.items || []).length > 1 && (
                            <ConfirmDelete
                              label="Remove item"
                              description={`This will delete item ${itemIdx + 1} from invoice ${invIdx + 1}.`}
                              onConfirm={() => removeItem(invIdx, itemIdx)}
                            />
                          )}
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                          <TextField
                            label="SKU / Part #"
                            required
                            value={item.sku || ''}
                            onChange={(v) =>
                              updateItem(invIdx, itemIdx, { sku: v })
                            }
                            maxLength={35}
                            error={errors[`${itemPath}.sku`]}
                          />
                          <TextField
                            label="HTS Number"
                            required
                            value={item.htsNumber || ''}
                            onChange={(v) =>
                              updateItem(invIdx, itemIdx, {
                                htsNumber: v.replace(/\D/g, '').slice(0, 10),
                              })
                            }
                            placeholder="1234567890"
                            maxLength={10}
                            error={htsError}
                            hint="10 digits, no dashes."
                          />
                          <TextField
                            label="Description"
                            required
                            value={item.description || ''}
                            onChange={(v) =>
                              updateItem(invIdx, itemIdx, { description: v })
                            }
                            maxLength={60}
                            error={errors[`${itemPath}.description`]}
                          />
                          <ComboboxField
                            label="Country of Origin"
                            required
                            value={item.origin?.country || ''}
                            onChange={(v) =>
                              updateItem(invIdx, itemIdx, {
                                origin: { country: v },
                              })
                            }
                            options={COUNTRIES}
                            placeholder="Search countries…"
                            searchPlaceholder="Type a country, ISO code, or alias…"
                            error={errors[`${itemPath}.origin.country`]}
                          />
                          <SelectField
                            label="Trade program claim"
                            value={item.spiClaimCode || ''}
                            onChange={(v) =>
                              updateItem(invIdx, itemIdx, { spiClaimCode: v || undefined })
                            }
                            options={[{ value: '', label: 'None' }, ...SPI_CLAIM_CODES]}
                            error={errors[`${itemPath}.spiClaimCode`]}
                            hint="USMCA, FTA or other preference this line qualifies for. The duty uses the program's rate."
                          />
                          {currencyDiffers(inv, item) && (
                            <SelectField
                              label="Item Currency"
                              required
                              value={item.values?.currency || 'USD'}
                              onChange={(v) =>
                                updateItem(invIdx, itemIdx, {
                                  values: { ...item.values, currency: v, exchangeRate: undefined } as ABIItem['values'],
                                })
                              }
                              options={currencyOptions(item.values?.currency)}
                              error={errors[`${itemPath}.values.currency`]}
                            />
                          )}
                          <TextField
                            label="Total Value of Goods"
                            required
                            value={
                              item.values?.totalValueOfGoods !== undefined
                                ? String(item.values.totalValueOfGoods)
                                : ''
                            }
                            onChange={(v) =>
                              updateItem(invIdx, itemIdx, {
                                values: {
                                  ...(item.values || {
                                    currency: inv.currency || 'USD',
                                  }),
                                  totalValueOfGoods:
                                    v === '' ? undefined : Number(v),
                                } as ABIItem['values'],
                              })
                            }
                            type="number"
                            hint={`In ${item.values?.currency || 'USD'}.`}
                            note={item.values?.totalValueOfGoods === 0 ? 'CBP will receive a value of $0 for this line.' : undefined}
                            error={errors[`${itemPath}.values.totalValueOfGoods`]}
                          />
                          <TextField
                            label="Freight and Insurance Charges"
                            value={item.chargesUsd !== undefined ? String(item.chargesUsd) : ''}
                            onChange={(v) => updateItem(invIdx, itemIdx, { chargesUsd: v === '' ? undefined : Number(v) })}
                            type="number"
                            hint="Freight, insurance and other costs for this line, without duty. Whole U.S. dollars."
                            note={chargesExpected(value.entryType, item) && item.chargesUsd === undefined ? 'CBP asks for this on lines over $1,250. If you leave it blank, CBP receives $0.' : undefined}
                            error={errors[`${itemPath}.chargesUsd`]}
                          />
                          <QuantityField
                            index={0}
                            units={units}
                            required
                            value={item.quantity1 || ''}
                            onChange={(v) => updateItem(invIdx, itemIdx, { quantity1: v })}
                            placeholder={units === null ? '500 KG' : undefined}
                            hint={units === null
                              ? "We have no reporting unit for this HTS number. Type CBP's unit code after the quantity."
                              : 'The unit comes from the HTS number.'}
                            error={errors[`${itemPath}.quantity1`]}
                          />
                          {(units?.length === 2 || item.quantity2) && (
                            <QuantityField
                              index={1}
                              units={units}
                              required={units?.length === 2}
                              value={item.quantity2 || ''}
                              onChange={(v) => updateItem(invIdx, itemIdx, { quantity2: v || undefined })}
                              hint="This HTS number is reported in two units."
                              error={errors[`${itemPath}.quantity2`]}
                            />
                          )}
                          <div className="grid grid-cols-2 gap-3">
                            <TextField
                              label="Gross Weight"
                              required
                              value={item.weight?.gross || ''}
                              onChange={(v) =>
                                updateItem(invIdx, itemIdx, {
                                  weight: {
                                    ...(item.weight || { uom: 'K' }),
                                    gross: v,
                                  } as ABIItem['weight'],
                                })
                              }
                              type="number"
                              error={errors[`${itemPath}.weight.gross`]}
                            />
                            <SelectField
                              label="Weight UOM"
                              required
                              value={item.weight?.uom || 'K'}
                              onChange={(v) =>
                                updateItem(invIdx, itemIdx, {
                                  weight: {
                                    ...(item.weight || { gross: '' }),
                                    uom: v,
                                  } as ABIItem['weight'],
                                })
                              }
                              options={WEIGHT_UOM}
                            />
                          </div>
                        </div>

                        <Ch99Picker
                          value={item.additionalHtsNumbers}
                          onChange={(additionalHtsNumbers) => updateItem(invIdx, itemIdx, { additionalHtsNumbers })}
                          error={errors[`${itemPath}.additionalHtsNumbers`]}
                        />

                        {value.entryType === '03' && (
                          <AdCvdCasesEditor
                            cases={item.adCvdCases}
                            onChange={(adCvdCases) => updateItem(invIdx, itemIdx, { adCvdCases })}
                            errors={errors}
                            path={itemPath}
                          />
                        )}

                        {fda.on && <FdaLinePanel draft={value} line={firstLine(invIdx) + itemIdx} item={item} fda={fda} onLines={(change) => linesNow.current(change)} />}

                        {/* Parties per item */}
                        <div className="border-t pt-3">
                          <div className="flex items-center justify-between mb-2">
                            <h5 className="text-xs font-semibold flex items-center gap-1.5">
                              <Users className="h-3.5 w-3.5 text-muted-foreground" />
                              Parties
                            </h5>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => addParty(invIdx, itemIdx)}
                            >
                              <Plus className="h-3.5 w-3.5 mr-1" /> Add party
                            </Button>
                          </div>
                          {errors[`${itemPath}.parties`] && (
                            <p role="alert" className="text-xs text-urgent mb-2">{errors[`${itemPath}.parties`]}</p>
                          )}
                          <div className="space-y-3">
                            {((item.parties || []) as PartialParty[]).map(
                              (p, pIdx) => {
                                const partyIsUS = (p.country || '').toUpperCase() === 'US';
                                return (
                                <div
                                  key={pIdx}
                                  className="rounded-md border bg-background p-3 space-y-3"
                                >
                                  <div className="flex items-center justify-between">
                                    <Badge
                                      variant="secondary"
                                      className="text-xs"
                                    >
                                      Party {pIdx + 1}
                                    </Badge>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className="text-destructive h-7 px-2"
                                      onClick={() =>
                                        removeParty(invIdx, itemIdx, pIdx)
                                      }
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                    </Button>
                                  </div>
                                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                                    <SelectField
                                      label="Party Type"
                                      required
                                      value={p.type || ''}
                                      onChange={(v) =>
                                        updateParty(invIdx, itemIdx, pIdx, {
                                          type: v as ABIParty['type'],
                                        })
                                      }
                                      options={PARTY_TYPES}
                                    />
                                    <TextField
                                      label="Name"
                                      value={p.name || ''}
                                      onChange={(v) =>
                                        updateParty(invIdx, itemIdx, pIdx, {
                                          name: v,
                                        })
                                      }
                                      maxLength={35}
                                    />
                                    <TextField
                                      label="Tax ID"
                                      value={p.taxId || ''}
                                      onChange={(v) =>
                                        updateParty(invIdx, itemIdx, pIdx, {
                                          taxId: v,
                                        })
                                      }
                                      maxLength={20}
                                    />
                                    <TextField
                                      label="Address"
                                      value={p.address || ''}
                                      onChange={(v) =>
                                        updateParty(invIdx, itemIdx, pIdx, {
                                          address: v,
                                        })
                                      }
                                      maxLength={35}
                                    />
                                    <TextField
                                      label="City"
                                      value={p.city || ''}
                                      onChange={(v) =>
                                        updateParty(invIdx, itemIdx, pIdx, {
                                          city: v,
                                        })
                                      }
                                      maxLength={35}
                                    />
                                    {partyIsUS ? (
                                      <SelectField
                                        label="State"
                                        value={p.state || ''}
                                        onChange={(v) =>
                                          updateParty(invIdx, itemIdx, pIdx, {
                                            state: v,
                                          })
                                        }
                                        options={US_STATES}
                                      />
                                    ) : (
                                      <TextField
                                        label="State / Province"
                                        value={p.state || ''}
                                        onChange={(v) =>
                                          updateParty(invIdx, itemIdx, pIdx, {
                                            state: v,
                                          })
                                        }
                                        maxLength={20}
                                      />
                                    )}
                                    <TextField
                                      label="Postal Code"
                                      value={p.postalCode || ''}
                                      onChange={(v) =>
                                        updateParty(invIdx, itemIdx, pIdx, {
                                          postalCode: v,
                                        })
                                      }
                                      maxLength={10}
                                    />
                                    <ComboboxField
                                      label="Country"
                                      value={p.country || ''}
                                      onChange={(v) =>
                                        updateParty(invIdx, itemIdx, pIdx, {
                                          country: v,
                                        })
                                      }
                                      options={COUNTRIES}
                                      placeholder="Search countries…"
                                      searchPlaceholder="Type a country, ISO code, or alias…"
                                    />
                                  </div>
                                </div>
                              );})}
                            {(!item.parties || item.parties.length === 0) && (
                              <p className="text-xs text-muted-foreground italic">
                                No parties added yet.
                              </p>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
