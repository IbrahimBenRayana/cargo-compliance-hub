/**
 * The labels a customs broker needs for an import entry, word for word from
 * Appendix A of the DIS Implementation Guide (rev. 55, Aug 28 2026, p. 53 to
 * 90). Left out on purpose: labels marked "for CEEs use only", "internal
 * government use only" or "not for trade use", removed ones, those with data
 * we do not send (CBMA, proof of payment), and drawback, vessel and export.
 * FDA has none: it takes documents through ITACS.
 */
export interface DisLabel {
  label: string;
  /** DocCode: what CBP and the agencies call the document in their requests. */
  code: string;
  /** The agency that owns the document and always sees it. */
  agency: 'CBP' | 'APH';
  name: string;
}

const cbp = (code: string, label: string, name: string): DisLabel => ({ label, code, agency: 'CBP', name });
const aphis = (code: string, label: string, name: string): DisLabel => ({ label, code, agency: 'APH', name });

export const DIS_LABELS: readonly DisLabel[] = [
  cbp('CBP02', 'COMMERCIAL_INVOICE', 'Commercial invoice'),
  cbp('CBP01', 'PACKING_LIST', 'Packing list'),
  cbp('CBP11', 'BILL_OF_LADING', 'Bill of lading'),
  cbp('CBP13', 'PROFORMA_INVOICE', 'Pro forma invoice'),
  cbp('CBP14', 'NON_COMMERCIAL_INVOICE', 'Non-commercial invoice'),
  cbp('CBP12', 'INVOICE_WORKSHEET', 'Invoice worksheet'),
  cbp('CBP20', 'ENTRY_SUMMARY_PACKAGE', 'Entry summary package'),
  cbp('CBP164', 'CERTIFICATION_OF_ORIGIN', 'Certification of origin (free trade agreement)'),
  cbp('CBP45', 'CLFTA_CERT_OF_ORIGIN', 'Certification of origin, Chile'),
  cbp('CBP46', 'SGFTA_CERT_OF_ORIGIN', 'Certification of origin, Singapore'),
  cbp('CBP47', 'AUFTA_CERT_OF_ORIGIN', 'Certification of origin, Australia'),
  cbp('CBP53', 'PETPA_CERT_OF_ORIGIN', 'Certification of origin, Peru'),
  cbp('CBP55', 'KORUS_CERT_OF_ORIGIN', 'Certification of origin, Korea'),
  cbp('CBP56', 'COTPA_CERT_OF_ORIGIN', 'Certification of origin, Colombia'),
  cbp('CBP67', 'CAFTA_DR_CERT_OF_ORIGIN', 'Certification of origin, CAFTA-DR'),
  cbp('CBP59', 'GSP_DECLARATION', 'GSP declaration'),
  cbp('CBP65', 'AGOA_DECLARATION', 'AGOA declaration'),
  cbp('CBP69', 'AGOA_TEXTILE_VISA', 'AGOA textile visa'),
  cbp('CBP10', 'PERMIT', 'Permit'),
  cbp('CBP68', 'STEEL_IMPORT_LICENSE', 'Steel import license'),
  cbp('CBP70', 'SUGAR_CERT_OF_ELIGIBILITY', 'Sugar certificate of eligibility'),
  cbp('CBP71', 'BEEF_EXPORT', 'Beef export certificate'),
  cbp('CBP80', 'ARTICLES_EXPORTED_RETURNED', 'Declaration for articles exported and returned'),
  cbp('CBP107', '9802_IMPORT_DECLARATION', '9802 import declaration'),
  cbp('CBP108', '9802_ASSEMBLER_DECLARATION', '9802 assembler declaration'),
  cbp('CBP97', 'GOODS_MADE_BY_FORCED_LABOR', 'Certificate of origin or declaration on forced labor'),
  cbp('CBP100', 'CULTURAL_PROPERTY', 'Cultural property declaration'),
  cbp('CBP58', 'IP_DECLARATION', 'IP declaration'),
  cbp('CBP16', 'LICENSING_AGREEMENT', 'Licensing agreement'),
  cbp('CBP134', 'ROYALTY_AGREEMENT', 'Royalty agreement'),
  cbp('CBP41', 'COST_SUBMISSION', 'Cost submission'),
  cbp('CBP19', 'SERIAL_NUMBERS', 'Serial numbers'),
  cbp('CBP37', 'PHOTO_OR_IMAGE', 'Photo or image of the goods'),
  cbp('CBP25', 'CBPF_4647', 'Notice to mark or redeliver (Form 4647)'),
  cbp('CBP165', 'CBPF_6051D', 'Detention notice (Form 6051D)'),
  cbp('CBP167', 'IMPORTER_SELF_CERTIFICATION', 'Importer self certification'),
  aphis('APH01', 'APH_CERT_STAT_DOCS', 'APHIS certificate or statement'),
  aphis('APH02', 'APH_SUPPORTING_DOCS', 'APHIS supporting document'),
  aphis('APH03', 'APH_PERMIT_APP_DOCS', 'APHIS permit, application or letter'),
  cbp('CBP03', 'OTHER', 'Other document'),
];

const byLabel = new Map(DIS_LABELS.map((l) => [l.label, l]));
export const disLabel = (label: string): DisLabel | undefined => byLabel.get(label);
