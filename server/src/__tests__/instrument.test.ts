import { expect, it } from 'vitest';
import { withoutBody } from '../instrument.js';

it('what a person typed does not go to the error tracker', () => {
  const event = { message: 'x', request: { url: '/api/v1/clients', data: '{"number":"123-45-6789"}' } };
  expect(withoutBody(event)).toEqual({ message: 'x', request: { url: '/api/v1/clients' } });
  const bare: { message: string; request?: { data?: unknown } } = { message: 'y' };
  expect(withoutBody(bare)).toEqual({ message: 'y' });
});
