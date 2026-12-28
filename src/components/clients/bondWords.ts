/** What a bond is for, and CBP's usual lowest amounts (A Guide for the Public: How CBP Sets Bond Amounts, February 2024). */
import type { Bond } from '@/types/client';

export const ACTIVITIES: Record<Bond['activity'], string> = {
  '1': 'Importing and entry', '1A': 'Drawback refunds', '2': 'Custodian of goods', '3': 'International carrier', '3A': 'Containers and other instruments of international traffic', '4': 'Foreign trade zone operator', '16': 'ISF only',
};
export const dollars = (amount: number) => `$${amount.toLocaleString('en-US')}`;

const LOWEST: Partial<Record<`${Bond['type']} ${Bond['activity']}`, number>> = { 'CONTINUOUS 1': 50_000, 'CONTINUOUS 1A': 50_000, 'CONTINUOUS 16': 50_000, 'SINGLE 16': 10_000 };
export const lowest = (type: string, activity: string): number | undefined => LOWEST[`${type} ${activity}` as keyof typeof LOWEST];
