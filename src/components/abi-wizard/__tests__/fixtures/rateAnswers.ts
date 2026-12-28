/**
 * Answers of the rate lookup, recorded on staging on Dec 24 2026 (ocean,
 * formal, entry date 12/29/2026, USD). Trimmed to the fields the check reads;
 * the values are as they arrived. The ones marked INVENTED were never recorded.
 */
import type { DutyCalcItemResult } from '@/api/client';

const recorded = (item: unknown) => item as DutyCalcItemResult;

/** CN 6110202079, $10,000. */
export const CN_SWEATER = recorded({
  "attributes": [],
  "classification": {"name": "WOMN'S/GRLS'PULLOVRS,ETC,OTHER", "hts": "6110202079"},
  "quantity1": 100,
  "quantity1UOM": "DOZ",
  "quantity2": 400,
  "quantity2UOM": "KG",
  "totalDutiable": 10000,
  "charges": 0,
  "duty": 1650,
  "userFee": {"499": 34.64, "501": 12.5, "056": 5.81, "total": 52.95},
  "irTax": 0,
  "adcvdAmount": 0,
  "subheadingDuties": 2000,
  "subheadings": [{"hts": "99038815", "name": "ARTICLE OF CHINA,US NTE 20(R)", "duty": 750, "dutyPercentage": 7.5, "section": "section301", "sectionFamily": "section301ChinaLists", "program": "Section 301 - China (Lists 1-4)", "kind": "DUTY"}, {"hts": "99030531", "name": "PRDTS OF CHINA, NOTE 52", "duty": 1250, "dutyPercentage": 12.5, "section": "section301ForcedLabor", "sectionFamily": "section301ForcedLabor", "program": "Section 301 - Forced Labor", "csms": "69326983", "kind": "DUTY"}],
  "pgaFlags": [],
  "tariffAdjustments": [],
});

/** CN 8507600090, $10,000. */
export const CN_BATTERY = recorded({
  "attributes": {"auto": false, "steel": false, "aluminum": false, "autoparts": true, "copper": false, "derivatedAluminum": false, "derivatedAluminumUS": false, "newDerivatedAluminum": false, "derivatedSteel": false, "derivatedSteelUS": false, "derivatedCopper": false},
  "classification": {"name": "STRGE BATERY,LITHIUM ION,OT", "hts": "8507600090"},
  "quantity1": 500,
  "quantity1UOM": "NO",
  "quantity2": 100,
  "quantity2UOM": "KG",
  "totalDutiable": 10000,
  "charges": 0,
  "duty": 340,
  "userFee": {"499": 34.64, "501": 12.5, "total": 47.14},
  "irTax": 0,
  "adcvdAmount": 0,
  "subheadingDuties": 5000,
  "subheadings": [{"hts": "99039106", "name": "PERM MAGNTS, LITH N EV BATT", "duty": 2500, "dutyPercentage": 25, "section": "section301", "sectionFamily": "section301ChinaFourYearReview", "program": "Section 301 - China (Four-Year Review)", "csms": "63577329", "kind": "DUTY"}, {"hts": "99030590", "name": "ARTS ALU,STL,COP,DER ALU, DER", "duty": 0, "dutyPercentage": 0, "section": "section301ForcedLabor", "sectionFamily": "section301ForcedLabor", "program": "Section 301 - Forced Labor (Section 232 Products Exemption)", "csms": "69326983", "kind": "EXCEPTION"}, {"hts": "99039405", "name": "AUTO PRT, LT TKS, NT33(G)", "duty": 2500, "dutyPercentage": 25, "section": "auto-parts", "sectionFamily": "section232AutosAutoParts", "program": "Section 232 - Automobiles and Auto Parts", "csms": "64916652", "kind": "DUTY"}],
  "pgaFlags": ["FD1"],
  "tariffAdjustments": [{"type": "EXCEPTION_APPLIED", "hts": "9903.05.90", "program": "Section 301 - Forced Labor (Section 232 Products Exemption)", "reason": "The article is already subject to Section 232: 9903.94.05 (Section 232 - Automobiles and Auto Parts).", "basis": "RULE", "csms": "69326983"}, {"type": "CLAIMABLE", "flag": "isAutoPartExempt", "value": true, "label": "Auto parts exemption", "saving": 1250, "reason": "Auto parts exemption: if it applies, claiming it lowers the duty by $1250.00."}],
});

/** CN 9617001000, $10,000. */
export const CN_BOTTLE = recorded({
  "attributes": [],
  "classification": {"name": "VACUUM VESSELS NOT OVR 1 LITER", "hts": "9617001000"},
  "quantity1": 2000,
  "quantity1UOM": "NO",
  "quantity2": 1,
  "quantity2UOM": null,
  "totalDutiable": 10000,
  "charges": 0,
  "duty": 720,
  "userFee": {"499": 34.64, "501": 12.5, "total": 47.14},
  "irTax": 0,
  "adcvdAmount": 0,
  "subheadingDuties": 1250,
  "subheadings": [{"hts": "99030531", "name": "PRDTS OF CHINA, NOTE 52", "duty": 1250, "dutyPercentage": 12.5, "section": "section301ForcedLabor", "sectionFamily": "section301ForcedLabor", "program": "Section 301 - Forced Labor", "csms": "69326983", "kind": "DUTY"}],
  "pgaFlags": ["FD1", "AL1"],
  "tariffAdjustments": [],
});

/** CN 7610100010, $10,000. */
export const CN_WINDOW = recorded({
  "attributes": {"steel": false, "aluminum": true, "autoparts": false, "copper": false, "derivatedAluminum": true, "derivatedSteel": false, "derivatedCopper": false, "derivatedSteelUS": false, "derivatedAluminumUS": true, "auto": false, "newDerivativeAluminumMetal": true},
  "classification": {"name": "ALUM STRUC; WINDOWS/WIN FRAMES", "hts": "7610100010"},
  "quantity1": 1500,
  "quantity1UOM": "KG",
  "quantity2": 1,
  "quantity2UOM": null,
  "totalDutiable": 10000,
  "charges": 0,
  "duty": 570,
  "userFee": {"499": 34.64, "501": 12.5, "total": 47.14},
  "irTax": 0,
  "adcvdAmount": 0,
  "subheadingDuties": 5750,
  "subheadings": [{"hts": "99038815", "name": "ARTICLE OF CHINA,US NTE 20(R)", "duty": 750, "dutyPercentage": 7.5, "section": "section301", "sectionFamily": "section301ChinaLists", "program": "Section 301 - China (Lists 1-4)", "kind": "DUTY"}, {"hts": "99030590", "name": "ARTS ALU,STL,COP,DER ALU, DER", "duty": 0, "dutyPercentage": 0, "section": "section301ForcedLabor", "sectionFamily": "section301ForcedLabor", "program": "Section 301 - Forced Labor (Section 232 Products Exemption)", "csms": "69326983", "kind": "EXCEPTION"}, {"hts": "99038202", "name": "ALU, STL, COP,DER ALU, DER STL", "duty": 5000, "dutyPercentage": 50, "section": "aluminum", "sectionFamily": "section232MetalsConsolidated", "program": "Section 232 - Steel, Aluminum and Copper", "csms": "68253075", "kind": "DUTY"}],
  "pgaFlags": [],
  "tariffAdjustments": [{"type": "EXCEPTION_APPLIED", "hts": "9903.05.90", "program": "Section 301 - Forced Labor (Section 232 Products Exemption)", "reason": "The article is already subject to Section 232: 9903.82.02 (Section 232 - Steel, Aluminum and Copper).", "basis": "RULE", "csms": "69326983"}],
});

/** VN 9403509080, $10,000. */
export const VN_DRESSER = recorded({
  "attributes": [],
  "classification": {"name": "OTHER WOODEN BEDROOM FURNITURE", "hts": "9403509080"},
  "quantity1": 50,
  "quantity1UOM": "NO",
  "quantity2": 1,
  "quantity2UOM": null,
  "totalDutiable": 10000,
  "charges": 0,
  "duty": 0,
  "userFee": {"499": 34.64, "501": 12.5, "total": 47.14},
  "irTax": 0,
  "adcvdAmount": 0,
  "subheadingDuties": 1250,
  "subheadings": [{"hts": "99030584", "name": "PRDTS OF VIETNAM, NTE 52", "duty": 1250, "dutyPercentage": 12.5, "section": "section301ForcedLabor", "sectionFamily": "section301ForcedLabor", "program": "Section 301 - Forced Labor", "csms": "69326983", "kind": "DUTY"}],
  "pgaFlags": ["EP7", "AL1", "CP1"],
  "tariffAdjustments": [],
});

/** IT 6110202079, $600,000. */
export const IT_SWEATER = recorded({
  "attributes": [],
  "classification": {"name": "WOMN'S/GRLS'PULLOVRS,ETC,OTHER", "hts": "6110202079"},
  "quantity1": 1000,
  "quantity1UOM": "DOZ",
  "quantity2": 4000,
  "quantity2UOM": "KG",
  "totalDutiable": 600000,
  "charges": 0,
  "duty": 99000,
  "userFee": {"499": 670.86, "501": 750, "056": 58.1, "total": 1478.96},
  "irTax": 0,
  "adcvdAmount": 0,
  "subheadingDuties": 0,
  "subheadings": [{"hts": "99030538", "name": "PRDT OF MEMBER STATE OF THE EU", "duty": 0, "dutyPercentage": 0, "section": "section301ForcedLabor", "sectionFamily": "section301ForcedLabor", "program": "Section 301 - Forced Labor", "csms": "69326983", "kind": "EXCEPTION"}],
  "pgaFlags": [],
  "tariffAdjustments": [{"type": "EXCEPTION_APPLIED", "hts": "9903.05.38", "program": "Section 301 - Forced Labor", "reason": "No additional duty under Section 301 - Forced Labor (0% heading).", "basis": "RULE", "csms": "69326983"}],
});

/**
 * INVENTED: the battery answered as "not an auto part". Only its totals were
 * recorded (40.9%, $4,090 duty, $47.14 fees); the two numbers are the ones the
 * hand check gives (9903.91.06 at 25%, 9903.05.31 at 12.5%).
 */
export const CN_BATTERY_NOT_AUTO = recorded({
  ...CN_BATTERY,
  subheadingDuties: 3750,
  subheadings: [CN_BATTERY.subheadings[0], CN_BOTTLE.subheadings[0]],
  tariffAdjustments: [],
});
