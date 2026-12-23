/**
 * CBP CAMIR-Air Appendix B, Message Examples, v1.3 (June 10 2026), copied
 * line for line from CBP's published PDF (pages B-3 to B-17). Each example is
 * the message text that sits between STX and ETX. Used as golden fixtures:
 * every one must parse, and every message we send must rebuild byte for byte
 * (airAms.test.ts for the house set, airAmsCarrierExpress.test.ts for the rest).
 *
 * Known quirks kept as published: several serials fail the mod-7 check
 * (999-12345678, 999-87654321, 999-23234376), one FSI has "CSN//1A-20", and
 * one FSC carries "TXT/AGT – J999" with a typographic dash from the PDF,
 * FRX_SIMPLE has London (LHR) as its U.S. cargo control airport, and
 * FXC_INFORMAL has an 11-digit HTS number. Appendix B has no AGT, ASN 4/7
 * or FSQ/06 example.
 */

const msg = (...lines: string[]) => lines;

/** B-3: simple air waybill, carrier, clearance at carrier's facility. */
export const FRI_SIMPLE = msg(
  'FRI', 'JFKXYZ', '999-12345675', 'WBL/FRA/T1/K10/TOYS', 'ARR/XYZ123/25OCT',
  'SHP/TOTLER TOYS', '/12 VIRGINIA COURT', '/FRANKFURT', '/DE',
  'CNE/TOYS R WE', '/8812 FUN STREET', '/NEW YORK/NY', '/US/12345/123-456-7890',
);

/** B-3: master with permit to proceed and local transfer to a deconsolidator. */
export const FRI_MASTER_PTP = msg(
  'FRI', 'ANCXYZ', '999-12345675-M', 'WBL/NRTJFK/T10/K100/WIDGETS/28OCT', 'ARR/XYZ123/28OCT',
  'SHP/WILLHELMS WIDGETS', '/12 VIRGINIA COURT', '/TOKYO', '/JP',
  'CNE/WORLD OF WIDGETS', '/12345 N. INDUSTRIAL LANE', '/NEW YORK/NY', '/US//123-456-7890',
  'TRN/JFK-D//A123',
);

/** B-4: master, direct arrival. */
export const FRI_MASTER = msg(
  'FRI', 'JFKXYZ', '999-12345678-M', 'WBL/NRT/T1079/K12744/CONSOLIDATION', 'ARR/XYZ818/27MAY',
  'SHP/MORRISON EXPRESS CORP. LTD.', '/12 VIRGINIA COURT', '/TAIPEI', '/TW',
  'CNE/TOTAL LINE INTL', '/2779 HIGH STREET', '/LOS ANGELES', '/US/90045/2135551212',
);

/** B-4: house sent before the master, no CCL and no ARR. The shape we send. */
export const FRI_HOUSE_ADVANCE = msg(
  'FRI', '999-12345678-ABC123456789', 'WBL/NRT/T10/K2.125/WIDGETS',
  'SHP/SPEEDY MANUFACTURING LTD.', '/12 VIRGINIA COURT', '/TAIPEI', '/TW',
  'CNE/TOTAL LINE INTL', '/2779 HIGH STREET', '/LOS ANGELES', '/US/90045/2135551212',
);

/** B-4/B-5: house sent by the incoming carrier, with permit to proceed to ORD. */
export const FRI_HOUSE_CARRIER_PTP = msg(
  'FRI', 'ANCBA', '999-12345673-ABC123456789', 'WBL/NRTORD/T1/K5000/WIDGETS/24MAY', 'ARR/BA812/24MAY',
  'SHP/FAR EAST CO', '/12 VIRGINIA COURT', '/TOKYO', '/JP',
  'CNE/AIR MIDWEST INC', '/8789 MIDWEST DRIVE', '/SOUTH BEND/IN', '/US/82245/312-555-1212',
);

/** B-7: amend the consignee of a simple shipment. */
export const FRC_CONSIGNEE = msg(
  'FRC', 'ORDKLM', '999-12345678', 'WBL/AMS/T1/L50/SEAT BELT RETRACTOR', 'ARR/KLM123/17JUN',
  'CNE/NIPPON CAR DEALER', '/345 N. INDUSTRIAL LANE', '/CHICAGO/IL', '/US//123-456-7890', 'RFA/03',
);

/** B-7: delete all previous transfer detail. */
export const FRC_TRN_CANCEL = msg(
  'FRC', 'JFKDL', '999-87654321', 'WBL/FRA/T5/K10/GLASS INSULATOR', 'ARR/DL002/12JUL', 'TRN/000', 'RFA/03',
);

/** B-7: amend waybill data of a simple shipment. */
export const FRC_WAYBILL = msg(
  'FRC', 'JFKTWA', '999-12345678', 'WBL/CKS/T1079/K12744/WIDGETS', 'ARR/TWA101/27MAY', 'RFA/06',
);

/** B-7: amend airport of origin of a house air waybill. */
export const FRC_HOUSE_ORIGIN = msg(
  'FRC', 'JFKDL', '999-12345673-01924361', 'WBL/ORY/T4/K105/SHOES', 'ARR/DL001/15FEB', 'RFA/18',
);

/** B-8: simple shipment, domestic in-bond transfer ANC to JFK under a 9-digit in-bond number. */
export const FRI_TRANSFER_INBOND = msg(
  'FRI', 'ANCXYZ', '999-12345675', 'WBL/FRA/T1/K10/TOYS', 'ARR/XYZ123/25OCT',
  'SHP/TOTLER TOYS', '/12 VIRGINIA COURT', '/FRANKFURT', '/DE',
  'CNE/TOYS R WE', '/8812 FUN STREET', '/NEW YORK/NY', '/US/12345/123-456-7890',
  'TRN/JFK-D//970000006', 'CSD//123000-USD',
);

/** B-8: consolidation transferred in-bond to ORD aboard onward carrier UAL. */
export const FRI_TRANSFER_ONWARD = msg(
  'FRI', 'JFKBA', '999-12345675-M', 'WBL/FRA/T1079/K12744/CONSOL', 'ARR/BA0818/27DEC',
  'SHP/MORRISON EXPRESS CORP. LTD.', '/12 VIRGINIA COURT', '/FRANKFURT', '/DE',
  'CNE/TOTAL LINE INTL', '/2779 HIGH STREET', '/LOS ANGELES', '/US/90045/2135551212',
  'TRN/ORD-D/UAL/970000006', 'CSD//4500-USD',
);

/** B-11: delete the air waybill of a simple shipment. */
export const FRX_SIMPLE = msg('FRX', 'LHRPAA', '999-12345678', 'ARR/PAA708/13NOV', 'RFA/01/REMARKS');

/** B-12: delete part B of a split shipment. */
export const FRX_PART = msg('FRX', 'JFKTWA', '999-12345678-M', 'ARR/TWA001/06NOV-B', 'RFA/07');

/** B-9: express house, informal entry with CED and CSD. CBP's example values the goods in JPY. */
export const FXI_INFORMAL = msg(
  'FXI', 'ANCFDX', '999-12345678-23456789', 'WBL/TYO/T1/K10/TOYS', 'ARR/FDX0078/25OCT', 'CED/11/90012345678',
  'SHP/TOTLER TOYS', '/123 MAIN STREET', '/TOKYO', '/JP',
  'CNE/TOYS R WE', '/8812 FUN STREET', '/NEW YORK/NY', '/US/12345/123-456-7890',
  'CSD/JP/1000-JPY/4001210020',
);

/** B-9: express house without CED or CSD (CBP answers FER 188, express record incomplete). */
export const FXI_NO_CED = msg(
  'FXI', 'ANCFDX', '999-12345678-12345678', 'WBL/TYO/T1079/K12744/SOCK SHIPMENT', 'ARR/FDX818/27MAY',
  'SHP/TOTLER TOYS', '/123 MAIN STREET', '/TOKYO', '/JP',
  'CNE/TOYS R WE', '/8812 FUN STREET', '/NEW YORK/NY', '/US/90045/2135551212',
);

/** B-10: express house amendment, informal entry. CBP's example carries an 11-digit HTS. */
export const FXC_INFORMAL = msg(
  'FXC', 'ANCFDX', '023-12345678-23456789', 'WBL/TYO/T1/K10/TOYS', 'ARR/FDX0078/25OCT', 'CED/11/90012345678',
  'SHP/TOTLER TOYS', '/123 MAIN STREET', '/TOKYO', '/JP',
  'CNE/TOYS R WE', '/8812 FUN STREET', '/NEW YORK/NY', '/US/12345/123-456-7890',
  'CSD/JP/850-USD/98765432109', 'RFA/03',
);

/** B-10: amend the waybill line of an express house. */
export const FXC_WAYBILL = msg('FXC', 'ANCFDX', '999-12345678-23456789', 'WBL/TYO/T100/K1000/CONDENSER', 'ARR/FDX0078/12DEC', 'RFA/21');

/** B-11: cancel the previous CED line. */
export const FXC_CED_CANCEL = msg('FXC', 'ANCFDX', '999-12345678-23456789', 'WBL/TYO/T100/K1000/CONDENSER', 'ARR/FDX0078/12DEC', 'CED/000', 'RFA/21');

/** B-11: delete an express house shipment. */
export const FXX_HOUSE = msg('FXX', 'ORDKLM', '999-12345678-123456789', 'ARR/KLM123/17JUN', 'RFA/03');

/** B-12: flight departure ("wheels-up"), KLM 325 arriving 25DEC, liftoff 24DEC 1430 GMT. */
export const FDM_DEPARTURE = msg('FDM', 'DEP/KLM325/25DEC/24DEC1430');

/** B-12: delete an express house; cargo terminal operator is a FIRMS-style code. */
export const FXX_HOUSE_REMARKS = msg('FXX', 'JFKA123', '999-12345673-01924361', 'ARR/DL001/15FEB', 'RFA/03/REMARKS');

/** B-13: FSN, general examination. */
export const FSN_GENERAL_EXAM = msg('FSN', 'MIAKLM', '999-23234376', 'ARR/KLM325/01APR', 'CSN/1C-20/01APR1430/0158232873876');
/** B-13: FSN, intensive examination. */
export const FSN_INTENSIVE_EXAM = msg('FSN', 'MIAKLM', '999-23234376', 'ARR/KLM325/01APR', 'CSN/1A-20/01APR1430/0158232873876');
/** B-13: FSN, intensive exam concluded. */
export const FSN_EXAM_DONE = msg('FSN', 'MIAKLM', '999-23234376', 'ARR/KLM325/01APR', 'CSN/1B-20/02APR1440/0158232873876');
/** B-13: FSN from trade, in-bond arrival (ASN3). Not a message we send; must still parse. */
export const FSN_ASN3 = msg('FSN', 'MIAKLM', '999-23234376', 'ARR/KLM325/01APR', 'ASN3');

/** B-14: FSI to an ABI filer, general examination. */
export const FSI_GENERAL_EXAM = msg('FSI', 'MIAKLM', '999-23234376', 'ARR/KLM325/01APR', 'CSN/1C-20/01APR1430/0158232873876');
/** B-14: FSI, intensive examination, with CBP's own doubled slash. */
export const FSI_INTENSIVE_EXAM = msg('FSI', 'MIAKLM', '999-23234376', 'ARR/KLM325/01APR', 'CSN//1A-20/01APR1430/0158232873876');
/** B-14: FSI, intensive exam concluded. */
export const FSI_EXAM_DONE = msg('FSI', 'MIAKLM', '999-23234376', 'ARR/KLM325/01APR', 'CSN/1B-20/02APR1440/0158232873876');

/** B-15: FSQ for current status, and CBP's answer: record not complete. */
export const FSQ_STATUS = msg('FSQ', 'JFKPA', '999-12345675', 'FSQ/02');
export const FSC_INCOMPLETE = msg('FSC', 'JFKPA', '999-12345675', 'ARR/PA0100/24OCT', 'FSC/04', 'TXT/MISSING SHP CNE');

/** B-15: FSQ for routing, and the routing answer. */
export const FSQ_ROUTING = msg('FSQ', 'JFKPA', '999-12345675', 'FSQ/01');
export const FSC_ROUTING = msg('FSC', 'JFKPA', '999-12345675', 'ARR/PA0100/24OCT', 'FSC/08', 'TXT/ARR-ANC PTP-ORD INB-ORDJFK-A');

/** B-15: routing answer for a split bill. */
export const FSC_SPLIT = msg(
  'FSC', 'JFKPA', '999-12345675', 'ARR/PA016/24SEP', 'FSC/02', 'TXT/BILL IS SPLIT',
  '/A-PA016/23SEP', '/B-PA014/23SEP', '/C-PA016/24SEP',
);

/** B-15 to B-17: FSQ/05 for part A, and the five FSC messages CBP answers with. */
export const FSQ_SINGLE_BILL = msg('FSQ', 'LAXZZ', '999-12345675-A', 'FSQ/05');
export const FSC_SINGLE_BILL_RUN = msg(
  'FSC', 'LAXZZ', '999-12345675-A', 'ARR/ZZ0100/24OCT', 'FSC/08', 'TXT/ARR-LAX PTP-SFO INB-SFOORD T50',
  'FSC', 'LAXZZ', '999-12345675-A', 'ARR/ZZ0100/24OCT', 'FSC/04', 'TXT/MISSING SHP',
  'FSC', 'LAXZZ', '999-12345675-A', 'ARR/ZZ0100/24OCT', 'FSC/07', 'TXT/ACTIVE CPB HOLD',
  'FSC', 'LAXZZ', '999-12345675-A', 'ARR/ZZ0100/24OCT', 'FSC/09', 'TXT/AGT – J999',
  'FSC', 'LAXZZ', '999-12345675-A', 'ARR/ZZ0100/24OCT', 'FSC/10',
  'WBL/KHHSFO/T50/K680.0/SHOES/24OCT', '/SOCKS', 'ARR/ZZ0100/24OCT-A/B10/K50.0',
  'TRN/ORD-D//97000006', 'TRN/ORD-D//J999',
);

/** Every example on pages B-3 to B-17 (FRI/FRC/FRX, FXI/FXC/FXX, FDM, FSN/FSI, FSQ/FSC). */
export const ALL_EXAMPLES: Record<string, string[]> = {
  FRI_SIMPLE, FRI_MASTER_PTP, FRI_MASTER, FRI_HOUSE_ADVANCE, FRI_HOUSE_CARRIER_PTP,
  FRC_CONSIGNEE, FRC_TRN_CANCEL, FRC_WAYBILL, FRC_HOUSE_ORIGIN,
  FRI_TRANSFER_INBOND, FRI_TRANSFER_ONWARD, FRX_SIMPLE, FRX_PART,
  FXI_INFORMAL, FXI_NO_CED, FXC_INFORMAL, FXC_WAYBILL, FXC_CED_CANCEL, FXX_HOUSE, FDM_DEPARTURE, FXX_HOUSE_REMARKS,
  FSN_GENERAL_EXAM, FSN_INTENSIVE_EXAM, FSN_EXAM_DONE, FSN_ASN3,
  FSI_GENERAL_EXAM, FSI_INTENSIVE_EXAM, FSI_EXAM_DONE,
  FSQ_STATUS, FSC_INCOMPLETE, FSQ_ROUTING, FSC_ROUTING, FSC_SPLIT, FSQ_SINGLE_BILL,
};
