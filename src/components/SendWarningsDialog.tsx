import { useEffect, useState } from 'react';
import { SendAnywayDialog } from '@/components/abi-wizard/SendAnywayDialog';
import { onWarningsQuestion, type WarningsQuestion } from '@/lib/sendWarnings';

/** What the client's file says against an ISF: go back, or send it anyway. */
export function SendWarningsDialog() {
  const [question, setQuestion] = useState<WarningsQuestion | null>(null);
  useEffect(() => onWarningsQuestion(setQuestion), []);
  return <SendAnywayDialog warnings={question?.warnings ?? null} about={question?.about} asking={question?.asking} onCancel={() => question?.answer(false)} onSendAnyway={() => question?.answer(true)} />;
}
