import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { NumericRange } from '../queryEngine';
import { RangeFilter } from '../RangeFilter';

const BOUNDS = { min: 0, max: 100 };

function setup(initial: NumericRange) {
  const onChange = vi.fn<(range: NumericRange) => void>();
  function Harness() {
    const [value, setValue] = useState(initial);
    return (
      <RangeFilter
        label="Duration"
        bounds={BOUNDS}
        value={value}
        onChange={(range) => {
          onChange(range);
          setValue(range);
        }}
      />
    );
  }
  render(<Harness />);
  return {
    user: userEvent.setup(),
    onChange,
    min: screen.getByRole('slider', { name: 'Duration minimum slider' }),
    max: screen.getByRole('slider', { name: 'Duration maximum slider' }),
  };
}

describe('RangeFilter slider', () => {
  it('renders one named thumb per bound with its current value', () => {
    const { min, max } = setup({ min: 20, max: 80 });
    expect(screen.getAllByRole('slider')).toHaveLength(2);
    expect(min).toHaveAttribute('aria-valuenow', '20');
    expect(max).toHaveAttribute('aria-valuenow', '80');
  });

  it('Home on the minimum thumb clears only the minimum', async () => {
    const { user, onChange, min } = setup({ min: 20, max: 80 });
    min.focus();
    await user.keyboard('{Home}');
    expect(onChange).toHaveBeenLastCalledWith({ min: null, max: 80 });
  });

  it('End on the maximum thumb clears only the maximum', async () => {
    const { user, onChange, max } = setup({ min: 20, max: 80 });
    max.focus();
    await user.keyboard('{End}');
    expect(onChange).toHaveBeenLastCalledWith({ min: 20, max: null });
  });

  it('End on the maximum thumb leaves an unfiltered range unfiltered', async () => {
    const { user, onChange, max } = setup({ min: null, max: null });
    max.focus();
    await user.keyboard('{End}');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('arrow keys adjust the focused bound', async () => {
    const { user, onChange, min, max } = setup({ min: 20, max: 80 });
    max.focus();
    await user.keyboard('{ArrowLeft}');
    expect(onChange).toHaveBeenLastCalledWith({ min: 20, max: 79 });
    min.focus();
    await user.keyboard('{ArrowRight}');
    expect(onChange).toHaveBeenLastCalledWith({ min: 21, max: 79 });
  });
});
