/** Who gets a staged change: DASHBOARD_V2, SHIPMENTS_V2, MANIFEST_QUERY_NATIVE, DOC_EXTRACTION, CLIENT_FILES, RELEASE_FIRST, CBP_STATEMENTS. Setting one to off is its rollback. APPROVALS only decides who can turn approvals on. */
export function seesRollout(setting: 'off' | 'staff' | 'all', isPlatformAdmin: boolean): boolean {
  return setting === 'all' || (setting === 'staff' && isPlatformAdmin);
}
