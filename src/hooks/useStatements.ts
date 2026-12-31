import { useQuery } from '@tanstack/react-query';
import { cbpTrafficApi, statementsApi } from '@/api/client';
import { useAuthStore } from '@/hooks/useAuth';

const useOn = () => useAuthStore((s) => !!s.user?.features?.cbpStatements);

export function useStatements() {
  return useQuery({ queryKey: ['statements'], queryFn: async () => (await statementsApi.list()).statements, enabled: useOn() });
}
export function useStatement(id: string | undefined) {
  return useQuery({ queryKey: ['statements', id], queryFn: async () => (await statementsApi.get(id!)).statement, enabled: useOn() && !!id });
}
/** The statements an entry is on; empty while the switch is off. */
export function useEntryStatements(abiDocumentId: string) {
  return useQuery({ queryKey: ['statements', 'entry', abiDocumentId], queryFn: async () => (await statementsApi.ofEntry(abiDocumentId)).lines, enabled: useOn() });
}

/** Staff: every statement, whatever the switch says. */
export function useStaffStatements() {
  return useQuery({ queryKey: ['cbp', 'statements'], queryFn: async () => (await cbpTrafficApi.statements()).statements });
}
export function useStaffStatement(id: string | null) {
  return useQuery({ queryKey: ['cbp', 'statements', id], queryFn: async () => (await cbpTrafficApi.statement(id!)).statement, enabled: !!id });
}
