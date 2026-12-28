/** A page opened by a click starts at the top (found in the Dec 25 rehearsal: an entry opened halfway down). */
import { it, expect, vi } from 'vitest';
import { act, render } from '@testing-library/react';
import { MemoryRouter, useNavigate } from 'react-router-dom';
import { ScrollToTop } from '../AppLayout';

it('goes to the top for a new page, not for Back, a redirect, or a link to a section', () => {
  const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  let go = (_to: string | number, _o?: { replace: boolean }) => {};
  const Probe = () => { go = useNavigate() as typeof go; return null; };
  render(<MemoryRouter initialEntries={['/list']}><ScrollToTop /><Probe /></MemoryRouter>);
  expect(scroll).not.toHaveBeenCalled();
  act(() => go('/entry'));
  expect(scroll).toHaveBeenCalledTimes(1);
  act(() => go('/entry?step=review')); // same page
  act(() => go(-1));
  act(() => go(-1));
  act(() => go('/other', { replace: true }));
  act(() => go('/entry#cbp'));
  expect(scroll).toHaveBeenCalledTimes(1);
  scroll.mockRestore();
});
