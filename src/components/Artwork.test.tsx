import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { Artwork } from './Artwork';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('shows the placeholder after a failed load, then retries the cover', () => {
  render(<Artwork proxyBaseUrl="http://127.0.0.1:1/token" coverId="al-1" size={96} alt="Cover" />);
  const cover = 'http://127.0.0.1:1/token/cover/al-1?size=96';
  const image = () => screen.getByAltText('Cover');
  expect(image()).toHaveAttribute('src', cover);

  fireEvent.error(image());
  expect(image()).not.toHaveAttribute('src', cover);
  act(() => void vi.advanceTimersByTime(2_000));
  expect(image()).toHaveAttribute('src', cover);

  // A cover that never loads settles on the placeholder.
  fireEvent.error(image());
  act(() => void vi.advanceTimersByTime(8_000));
  fireEvent.error(image());
  act(() => void vi.advanceTimersByTime(60_000));
  expect(image()).not.toHaveAttribute('src', cover);
});
