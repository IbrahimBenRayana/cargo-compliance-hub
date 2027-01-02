import { describe, expect, it } from 'vitest';
import { DisReadError, readDisAnswer } from '../reader.js';
import { schemaProblems } from './schemaCheck.js';

const HEADER = (id: string, type = 'DocumentSubmission') => `<DIS:MessageID>${id}</DIS:MessageID><DIS:MessageType>${type}</DIS:MessageType><DIS:SentDateTime>2026-12-31T10:04:05-05:00</DIS:SentDateTime><DIS:TransmitterID>ABC</DIS:TransmitterID><DIS:TransmitterSiteCode>3001</DIS:TransmitterSiteCode><DIS:PreparerID>ABC</DIS:PreparerID><DIS:PreparerSiteCode>3001</DIS:PreparerSiteCode>`;
const envelope = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<DIS:MessageEnvelope xmlns:DIS="http://cbp.dhs.gov/DIS"><DIS:MessageHeader>${HEADER('CBP-1', 'DocumentValidationResponse')}<DIS:Comment>CBP</DIS:Comment></DIS:MessageHeader><DIS:MessageBody>${body}</DIS:MessageBody></DIS:MessageEnvelope>`;
const DOC = '<DIS:DocumentID>MCLD-1</DIS:DocumentID><DIS:DocumentLabel>COMMERCIAL_INVOICE</DIS:DocumentLabel><DIS:CompleteFileName>MCLD-1.pdf</DIS:CompleteFileName><DIS:FileExtensionType>PDF</DIS:FileExtensionType>';
const result = (status: string, ...texts: string[]) => `<DIS:ProcessingEvent>INITIAL_VALIDATION</DIS:ProcessingEvent><DIS:ProcessingStatus>${status}</DIS:ProcessingStatus>${texts.map((t) => `<DIS:ProcessingLogText>${t}</DIS:ProcessingLogText>`).join('')}`;
const validation = (message: string, document: string) => envelope(`<DIS:MessageValidationResponse><DIS:MessageLevelResult><DIS:ProcessedMessageHeader>${HEADER('MCL1')}</DIS:ProcessedMessageHeader><DIS:MessageProcessingResult>${message}</DIS:MessageProcessingResult></DIS:MessageLevelResult><DIS:DocumentLevelResult><DIS:ProcessedDocumentHeader>${DOC}</DIS:ProcessedDocumentHeader><DIS:DocumentProcessingResult>${document}</DIS:DocumentProcessingResult></DIS:DocumentLevelResult></DIS:MessageValidationResponse>`);
const review = (inner: string) => envelope(`<DIS:DocumentReviewResponse><DIS:DocumentHeader>${DOC}</DIS:DocumentHeader><DIS:TradeTransaction><DIS:TransactionCategory>SINGLE_TXN</DIS:TransactionCategory></DIS:TradeTransaction><DIS:DocumentReviewResult><DIS:ProcessingEvent>REVIEW</DIS:ProcessingEvent>${inner}</DIS:DocumentReviewResult></DIS:DocumentReviewResponse>`);

const SENT = new Date('2026-12-31T15:04:05Z');

describe('readDisAnswer', () => {
  it('reads a validation that passed', () => {
    const xml = validation(result('PASSED', 'OK'), result('PASSED', 'Document accepted for processing'));
    expect(schemaProblems(xml)).toEqual([]);
    expect(readDisAnswer(xml)).toEqual({ sentAt: SENT, kind: 'validation', messageId: 'MCL1', status: 'PASSED', texts: ['OK'], documents: [{ documentId: 'MCLD-1', status: 'PASSED', texts: ['Document accepted for processing'] }] });
  });

  it('keeps every text of a refusal, readable', () => {
    const answer = readDisAnswer(validation(result('PASSED', 'OK'), result('FAILED', 'Entry &lt;12345678&gt; &amp; filer not found', 'Label &#235;')));
    expect(answer).toMatchObject({ documents: [{ status: 'FAILED', texts: ['Entry <12345678> & filer not found', 'Label ë'] }] });
  });

  it('reads a refusal of the whole message without a document part', () => {
    const xml = envelope(`<DIS:MessageValidationResponse><DIS:MessageLevelResult><DIS:ProcessedMessageHeader>${HEADER('MCL1')}</DIS:ProcessedMessageHeader><DIS:MessageProcessingResult>${result('FAILED', 'Bad header')}</DIS:MessageProcessingResult></DIS:MessageLevelResult></DIS:MessageValidationResponse>`);
    expect(readDisAnswer(xml)).toEqual({ sentAt: SENT, kind: 'validation', messageId: 'MCL1', status: 'FAILED', texts: ['Bad header'], documents: [] });
  });

  it('keeps a refused document of which CBP does not say which', () => {
    const xml = validation(result('PASSED', 'OK'), result('FAILED', 'Bad label')).replace(/<DIS:ProcessedDocumentHeader>.*<\/DIS:ProcessedDocumentHeader>/, '');
    expect(schemaProblems(xml)).toEqual([]);
    expect(readDisAnswer(xml)).toMatchObject({ documents: [{ status: 'FAILED', texts: ['Bad label'] }] });
  });

  it('says so of XML that is valid but cannot be read', () => {
    for (const bad of ['<a>'.repeat(150) + '</a>'.repeat(150), '<constructor>x</constructor>', '<a><__proto__>x</__proto__></a>']) expect(() => readDisAnswer(bad)).toThrow(DisReadError);
  });

  it('reads a review, with and without a reason', () => {
    const rejected = review('<DIS:DocumentReviewStatus>REJECTED</DIS:DocumentReviewStatus><DIS:DocumentReviewComment>Page 2 is black</DIS:DocumentReviewComment><DIS:DocumentRejectReason>POOR_IMAGE_QUALITY</DIS:DocumentRejectReason>');
    expect(schemaProblems(rejected)).toEqual([]);
    expect(readDisAnswer(rejected)).toEqual({ sentAt: SENT, kind: 'review', documentId: 'MCLD-1', fileName: 'MCLD-1.pdf', status: 'REJECTED', comment: 'Page 2 is black', reason: 'POOR_IMAGE_QUALITY' });
    expect(readDisAnswer(review('<DIS:DocumentReviewStatus>UNDER_REVIEW</DIS:DocumentReviewStatus>'))).toEqual({ sentAt: SENT, kind: 'review', documentId: 'MCLD-1', fileName: 'MCLD-1.pdf', status: 'UNDER_REVIEW' });
  });

  it('does not take a status it does not know for a pass', () => {
    expect(readDisAnswer(validation(result('DONE', 'x'), result('', 'y')))).toMatchObject({ status: 'UNKNOWN', documents: [{ status: 'UNKNOWN' }] });
    expect(readDisAnswer(review('<DIS:DocumentReviewStatus>HELD</DIS:DocumentReviewStatus>'))).toMatchObject({ status: 'UNKNOWN' });
  });

  it('reads the older form without the DIS prefix', () => {
    expect(readDisAnswer(validation(result('PASSED', 'OK'), result('PASSED', 'OK')).replaceAll('DIS:', '').replace('xmlns:DIS', 'xmlns'))).toMatchObject({ messageId: 'MCL1', status: 'PASSED' });
  });

  it('refuses entities and document types, other XML and broken XML', () => {
    const passed = validation(result('PASSED', '&x;'), result('PASSED', 'OK'));
    expect(() => readDisAnswer(passed.replace('?>', '?><!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]>'))).toThrow(DisReadError);
    for (const bad of ['', 'A3001ABC', '<a/>', passed.slice(0, 300), envelope('<DIS:Other/>'), envelope('<DIS:MessageValidationResponse/>'), envelope('<DIS:DocumentReviewResponse/>'), 'x'.repeat(5_000_000)]) expect(() => readDisAnswer(bad)).toThrow(DisReadError);
  });
});
