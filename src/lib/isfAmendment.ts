/** One field an amendment changes, as shown to the person sending it. Empty `to` means it is removed. */
export interface IsfChange { label: string; from: string; to: string }
