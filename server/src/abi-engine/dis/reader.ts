/**
 * CBP's answers from DIS (Implementation Guide rev. 55, p. 42 to 51).
 *
 * Validation comes first and covers basic checks only: PASSED is "received",
 * never "accepted". A review may follow, much later, or never.
 *
 * Elements are found by name whatever their prefix: CBP changed its prefixes
 * once (guide p. 94) and asks receivers to ignore what they do not know.
 */
import { XMLParser, XMLValidator } from 'fast-xml-parser';

export type DisCheck = 'PASSED' | 'FAILED' | 'UNKNOWN';
export type DisReview = 'ACCEPTED' | 'REJECTED' | 'UNDER_REVIEW' | 'UNKNOWN';

export type DisAnswer = { /** By CBP's clock, when it says so. */ sentAt?: Date } & (
  | { kind: 'validation'; /** Ours. */ messageId: string; status: DisCheck; texts: string[]; documents: Array<{ /** CBP may leave out which. */ documentId?: string; status: DisCheck; texts: string[] }> }
  | { kind: 'review'; /** Ours. */ documentId: string; fileName?: string; status: DisReview; comment?: string; reason?: string });

export class DisReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DisReadError';
  }
}

/** Answers repeat our header, never the file. */
const MAX_LENGTH = 4 * 1024 * 1024;
const LISTS = new Set(['DocumentLevelResult', 'ProcessingLogText']);

const parser = new XMLParser({ ignoreAttributes: true, ignoreDeclaration: true, removeNSPrefix: true, parseTagValue: false, trimValues: true, htmlEntities: true, isArray: (name) => LISTS.has(name) });

type Tree = Record<string, unknown>;
const at = (node: unknown, ...path: string[]): unknown => path.reduce<unknown>((n, key) => (n && typeof n === 'object' && !Array.isArray(n) ? (n as Tree)[key] : undefined), node);
const text = (node: unknown, ...path: string[]): string | undefined => {
  const v = at(node, ...path);
  return typeof v === 'string' && v !== '' ? v : undefined;
};
const list = (node: unknown, ...path: string[]): unknown[] => {
  const v = at(node, ...path);
  return Array.isArray(v) ? v : [];
};
const oneOf = <T extends string>(v: string | undefined, known: readonly T[]): T | 'UNKNOWN' => known.find((k) => k === v?.toUpperCase()) ?? 'UNKNOWN';

const check = (result: unknown): { status: DisCheck; texts: string[] } => ({
  status: oneOf(text(result, 'ProcessingStatus'), ['PASSED', 'FAILED']),
  texts: [text(result, 'ProcessingStatusSummaryText'), ...list(result, 'ProcessingLogText')].filter((t): t is string => typeof t === 'string' && t !== ''),
});

/** The parser refuses more than the validator does, such as very deep nesting. */
function parse(xml: string): unknown {
  try {
    return parser.parse(xml);
  } catch (err) {
    throw new DisReadError(`The answer cannot be read: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** Throws DisReadError when it is not an answer we can use. */
export function readDisAnswer(xml: string): DisAnswer {
  if (xml.length > MAX_LENGTH) throw new DisReadError('The answer is too long');
  // CBP uses neither, and both can make a reader fetch files or run out of memory.
  if (/<!(DOCTYPE|ENTITY)/i.test(xml)) throw new DisReadError('The answer has a document type');
  if (XMLValidator.validate(xml) !== true) throw new DisReadError('The answer is not valid XML');
  const envelope = at(parse(xml), 'MessageEnvelope');
  const body = at(envelope, 'MessageBody');
  const time = new Date(text(envelope, 'MessageHeader', 'SentDateTime') ?? NaN);
  const sent = Number.isNaN(time.getTime()) ? {} : { sentAt: time };

  const validation = at(body, 'MessageValidationResponse');
  if (validation !== undefined) {
    const messageId = text(validation, 'MessageLevelResult', 'ProcessedMessageHeader', 'MessageID');
    if (!messageId) throw new DisReadError('The validation does not say which message it is about');
    return {
      ...sent,
      kind: 'validation',
      messageId,
      ...check(at(validation, 'MessageLevelResult', 'MessageProcessingResult')),
      documents: list(validation, 'DocumentLevelResult').map((d) => {
        const documentId = text(d, 'ProcessedDocumentHeader', 'DocumentID');
        return { ...(documentId && { documentId }), ...check(at(d, 'DocumentProcessingResult')) };
      }),
    };
  }

  const review = at(body, 'DocumentReviewResponse');
  if (review !== undefined) {
    const documentId = text(review, 'DocumentHeader', 'DocumentID');
    if (!documentId) throw new DisReadError('The review does not say which document it is about');
    const fileName = text(review, 'DocumentHeader', 'CompleteFileName');
    const comment = text(review, 'DocumentReviewResult', 'DocumentReviewComment');
    const reason = text(review, 'DocumentReviewResult', 'DocumentRejectReason');
    return {
      ...sent,
      kind: 'review',
      documentId,
      ...(fileName && { fileName }),
      status: oneOf(text(review, 'DocumentReviewResult', 'DocumentReviewStatus'), ['ACCEPTED', 'REJECTED', 'UNDER_REVIEW']),
      ...(comment && { comment }),
      ...(reason && { reason }),
    };
  }
  throw new DisReadError('The message is not an answer from DIS');
}
