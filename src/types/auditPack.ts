/** Days as YYYY-MM-DD, both included. */
export interface PackQuery { client?: string; first?: string; last?: string }
/** `problem`: why there can be no pack, in words. */
export interface PackSize { filings: number; documents: number; bytes: number; problem: string | null }
