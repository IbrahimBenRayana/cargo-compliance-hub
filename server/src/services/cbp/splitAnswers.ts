/**
 * One CBP message can carry several answers: a block per filer or send, and
 * several filings in a block. Everything after the pull works with one answer
 * per row, so such a message is cut into messages of one answer each, every
 * one in CBP's own envelope. The dispatcher stores them next to the whole
 * message, which stays as received and is not handled itself.
 */
import { parseBatch } from '../../abi-engine/envelope/batch.js';
import { parseAeResponse } from '../../abi-engine/ae/responseParser.js';
import { parseInbondStatus, parseInbondResponseBatch } from '../../abi-engine/inbond/responseParser.js';
import { envelopeKeys } from './inbound.js';

/** What the whole message is matched to once its answers have rows of their own. */
export const SPLIT = 'several_answers';

interface Answers {
  /** The record an answer starts with, as our parsers read it. */
  starts: RegExp;
  /** What an answer is about, for messages where CBP can repeat the start within one. */
  about?: (lines: string[]) => string | undefined;
}
const ANSWERS: Record<string, Answers> = {
  AX: { starts: /^E0 SUMMRY/, about: (lines) => { const s = parseAeResponse(lines)[0]; return s?.entryNumber && `${s.entryFilerCode}${s.entryNumber}`; } },
  SX: { starts: /^SE10/ },
  SO: { starts: /^SO10/ },
  SN: { starts: /^SF10/ },
  SA: { starts: /^SA10/ },
  QT: { starts: /^10/ },
  WT: { starts: /^10/ },
  UC: { starts: /^E1/ },
  NS: { starts: /^(05|10)/, about: (lines) => { const h = parseInbondStatus(lines)[0]?.header; return h?.kind === 'inbond' ? h.inBondNumber : undefined; } },
};

export interface Answer { lines: string[]; userDataTag: string | null }

/** The answers of a message, each as a message of its own; null when there is only one, or it has to stay whole. */
export function splitAnswers(application: string | null, lines: string[]): Answer[] | null {
  const kind = ANSWERS[(application ?? '').trim()];
  if (!kind) return null;
  try {
    // A refusal of the whole message is one answer.
    if (parseBatch(lines).rejected || parseInbondResponseBatch(lines).structureRejects.length > 0) return null;
    const answers = blocksOf(lines).flatMap((block) => sectionsOf(block.body, kind).map((body) => {
      const message = [...block.header, ...body, ...block.trailer];
      return { lines: message, userDataTag: envelopeKeys(message).userDataTag ?? null };
    }));
    // The certification console reads the whole answer to a scenario.
    if (answers.length < 2 || answers.some((a) => a.userDataTag?.startsWith('SCENARIO'))) return null;
    return answers;
  } catch {
    return null; // handled whole, which records why it cannot be read
  }
}

/** The blocks with something in them, each with the envelope around it. */
function blocksOf(lines: string[]): Array<{ header: string[]; body: string[]; trailer: string[] }> {
  const before = lines.filter((l) => l.startsWith('A'));
  const after = lines.filter((l) => l.startsWith('Z'));
  const blocks: Array<{ header: string[]; body: string[]; trailer: string[] }> = [];
  let open: (typeof blocks)[number] | null = null;
  for (const line of lines) {
    if (line.startsWith('B')) blocks.push((open = { header: [...before, line], body: [], trailer: after }));
    else if (line.startsWith('Y')) {
      if (open) open.trailer = [line, ...after];
      open = null;
    } else if (/^[AZ]|^X[01]/.test(line) || line.trim() === '') continue;
    else open?.body.push(line);
  }
  return blocks.filter((b) => b.body.length > 0);
}

function sectionsOf(body: string[], { starts, about }: Answers): string[][] {
  const sections: string[][] = [];
  let started = false;
  for (const line of body) {
    const start = starts.test(line);
    // What comes before the first start belongs to it.
    if (sections.length === 0 || (start && started)) sections.push([line]);
    else sections[sections.length - 1].push(line);
    started ||= start;
  }
  if (!about) return sections;
  const merged: string[][] = [];
  let last: string | undefined;
  for (const section of sections) {
    const subject = about(section);
    if (merged.length > 0 && subject !== undefined && subject === last) merged[merged.length - 1].push(...section);
    else merged.push(section);
    last = subject;
  }
  return merged;
}
