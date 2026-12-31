/** Saving a record kept on a client: what was refused, and trying again. */
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import type { ClientRecordsApi } from '@/api/client';
import { useRecordChange } from '@/hooks/useClients';
import { shownAs } from '@/lib/openRecord';

export const FILE_TYPES = 'application/pdf,image/jpeg,image/png';
export const can = (role: string) => ({ canEdit: role !== 'viewer', isAdmin: role === 'admin' || role === 'owner' });

type Errors = Record<string, string>;
/** By field: "power.signedOn" is signedOn. */
const errorsOf = (body: any): Errors => Object.fromEntries((body?.issues ?? []).map((i: { field: string; message: string }) => [i.field.split('.').slice(0, 2).pop(), i.message]));
const messageOf = (err: any) => (err?.body?.code === 'INVALID' ? 'Not saved. Check the fields marked below.' : err?.body?.error || 'Not saved. Check your connection and try again.');

/** One change, and what is wrong with it: next to its field, and in words at the top. */
export function useRefusal() {
  const [errors, setErrors] = useState<Errors>({});
  const [refusal, setRefusal] = useState('');
  return {
    errors, refusal, setRefusal,
    /** Undefined when it was refused. */
    async attempt<T>(change: () => Promise<T>): Promise<T | undefined> {
      setErrors({}); setRefusal('');
      try {
        return await change();
      } catch (err: any) {
        setErrors(errorsOf(err?.body));
        setRefusal(messageOf(err));
        return undefined;
      }
    },
  };
}

/** Saves the details and then the file. Trying again after either failed never adds a second record. */
export function useRecordForm<R extends { id: string; version: number }, I>({ clientId, api, record, input, done, onClose }: {
  clientId: string; api: Pick<ClientRecordsApi<R, I>, 'name' | 'add' | 'update' | 'addFile'> & { cacheKey?: (ownerId: string) => string[] }; record?: R; input: I; done: string; onClose: () => void;
}) {
  const [saved, setSaved] = useState(record);
  const newId = useRef(crypto.randomUUID());
  const [file, setFile] = useState<File>();
  const { errors, refusal, setRefusal, attempt } = useRefusal();
  const save = useRecordChange(clientId, api, () => (saved ? api.update(clientId, saved.id, shownAs(saved), input) : api.add(clientId, newId.current, shownAs({ version: 1 }), input)));
  const upload = useRecordChange(clientId, api, (to: { id: string; file: File }) => api.addFile(clientId, to.id, to.file));

  const onSubmit = async () => {
    const kept = await attempt(() => save.mutateAsync(undefined));
    if (!kept) return;
    setSaved(kept);
    if (file) {
      try {
        await upload.mutateAsync({ id: kept.id, file });
      } catch (err: any) {
        setRefusal(`The details are saved, but the file was not added. ${err?.body?.error || 'Check your connection and try again.'}`);
        return;
      }
    }
    toast.success(done);
    onClose();
  };
  return { errors, setFile, shell: { refusal, onRefuse: setRefusal, busy: save.isPending || upload.isPending, onSubmit, onClose } };
}
