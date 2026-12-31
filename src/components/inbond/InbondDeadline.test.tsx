import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { DeadlineCell, DeadlineNote } from './InbondDeadline';

describe('the next deadline of an in-bond', () => {
  it('says what, by when and how long', () => {
    render(<DeadlineNote deadline={{ kind: 'TRANSIT', due: '20270203', left: 3 }} />);
    expect(screen.getByRole('region', { name: 'Next deadline' })).toHaveTextContent('Arrive by Feb 3, 2027: 3 days left');
    expect(screen.getByText(/60 by barge/)).toBeInTheDocument();
  });

  it.each([
    [{ kind: 'REPORT', due: '20270114', left: 1 }, 'Report to CBP by Jan 14, 2027: 1 working day left'],
    [{ kind: 'EXPORT', due: '20270119', left: 0 }, 'Export by Jan 19, 2027: today'],
    [{ kind: 'EXPORT', due: '20270119', left: -2 }, 'Export by Jan 19, 2027: 2 days late'],
    [{ kind: 'ENTRY', due: '20270119', left: -2 }, 'Enter the goods by Jan 19, 2027: date passed'],
  ] as const)('%o', (deadline, text) => {
    render(<DeadlineNote deadline={deadline} />);
    expect(screen.getByRole('region')).toHaveTextContent(text);
  });

  it('shows nothing without one', () => {
    const { container } = render(<DeadlineNote deadline={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('leaves an entry date that passed out of the list', () => {
    render(<DeadlineCell deadline={{ kind: 'ENTRY', due: '20270119', left: -2 }} />);
    expect(screen.getByText('—')).toBeInTheDocument();
  });
});
