import { describe, expect, it } from 'vitest';
import type { Request } from 'express';
import { xmlToObject } from '../../middleware/xmlContent.js';
import { sendAsOf } from '../sendAs.js';

const req = (body: unknown, type = 'application/json') => ({ body, headers: { 'content-type': type } }) as unknown as Request;
const xml = (value: string) => sendAsOf(req(xmlToObject(`<send><askApproval>${value}</askApproval><note>x</note></send>`), 'application/xml'), 'API').ask;

describe('how a request wants a filing sent', () => {
  it('reads false in XML, which has only text, and asks for anything else', () => {
    expect(xml('false')).toBeUndefined();
    expect(xml('true')).toBe(true);
    expect(xml('no')).toBe(true);
  });

  it('asks in JSON for anything but false itself: a mistake must not send', () => {
    expect(sendAsOf(req({ askApproval: false })).ask).toBeUndefined();
    expect(sendAsOf(req({})).ask).toBeUndefined();
    for (const wrong of ['false', 0, null]) expect(sendAsOf(req({ askApproval: wrong })).ask).toBe(true);
  });

  it('counts one of several as part of a bulk send, never the other way round', () => {
    expect(sendAsOf(req({ several: true })).by).toBe('BULK');
    expect(sendAsOf(req({ several: true }), 'API').by).toBe('API');
  });
});
