import { useSubscription } from '@/hooks/useBilling';

/** The one sentence a free account sees where others see card or price text. */
export const FREE_PLAN_TEXT = 'Filing is free on your plan.';

/**
 * Is this a free account (every filing price $0)? Those never see card, charge
 * or price text. The server decides, and answers it for every role. While
 * loading, show neither the free nor the charge text.
 */
export function useNoCharge(): { noCharge: boolean; isLoading: boolean } {
  const { data, isLoading } = useSubscription();
  return { noCharge: data?.noCharge === true, isLoading };
}
