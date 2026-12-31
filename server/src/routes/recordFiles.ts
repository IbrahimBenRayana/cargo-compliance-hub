/** One signed document on a record: taking it in, and giving it back. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Request, Response } from 'express';
import { fileTypeFromFile } from 'file-type';
import multer from 'multer';
import { withoutSsn } from '../services/clients/clientRecords.js';
import type { Answer } from '../services/clients/clients.js';
import { uploadsDir } from '../services/docExtraction/store.js';
import type { StoredFile } from '../services/documents/filingDocuments.js';
import { contentDispositionAttachment } from '../utils/httpHeaders.js';

const READABLE: Record<string, string> = { 'application/pdf': '.pdf', 'image/jpeg': '.jpg', 'image/png': '.png' };
const WRONG_TYPE = 'Only PDF, JPEG and PNG files can be added.';
const upload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => { fs.mkdirSync(uploadsDir(), { recursive: true }); cb(null, uploadsDir()); },
    // Nothing that was typed reaches a path.
    filename: (_req, file, cb) => cb(null, `${crypto.randomBytes(16).toString('hex')}${READABLE[file.mimetype]}`),
  }),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, cb) => (file.mimetype in READABLE ? cb(null, true) : cb(new Error(WRONG_TYPE))),
}).single('file');

/** `missing` is asked before the file is taken in. `keep` stores it; a file it does not keep is deleted again. */
export async function takeFile(req: Request, res: Response, missing: () => Promise<Answer | null>, keep: (file: StoredFile) => Promise<Answer & { kept: boolean }>): Promise<Answer> {
  const gone = await missing();
  if (gone) return gone;
  const refused = await new Promise<Answer | null>((done) => {
    upload(req, res, (err: unknown) => {
      if (!err) return done(null);
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') return done({ httpStatus: 413, body: { error: 'This file is over the 10 MB limit.' } });
      return done({ httpStatus: 400, body: { error: err instanceof Error && err.message === WRONG_TYPE ? WRONG_TYPE : 'The upload could not be read. Try again.' } });
    });
  });
  const file = req.file;
  if (refused || !file) return refused ?? { httpStatus: 400, body: { error: 'Choose a file.' } };
  let kept = false;
  try {
    // What the file is comes from its content, not from what the browser says.
    const type = (await fileTypeFromFile(file.path))?.mime;
    if (!type || !(type in READABLE)) return { httpStatus: 400, body: { error: WRONG_TYPE } };
    // The browser sends the name as UTF-8; multer reads it as Latin-1.
    const name = Array.from(Buffer.from(file.originalname, 'latin1').toString('utf8')).slice(-255).join('') || 'file';
    const { kept: stored, ...answer } = await keep({ path: file.path, storedAs: file.filename, name, type, size: file.size });
    kept = stored;
    return answer;
  } finally {
    if (!kept) await fs.promises.unlink(file.path).catch(() => undefined);
  }
}

export function sendFile(res: Response, doc: { storagePath: string; fileName: string } | null): void {
  const stored = doc && path.join(uploadsDir(), doc.storagePath);
  if (!doc || !stored || !fs.existsSync(stored)) { res.status(404).json({ error: 'File not found' }); return; }
  // Saved, never opened under our own address.
  res.setHeader('Content-Disposition', contentDispositionAttachment(withoutSsn(doc.fileName)));
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  fs.createReadStream(stored).on('error', () => res.destroy()).pipe(res);
}
