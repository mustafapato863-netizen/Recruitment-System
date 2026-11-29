import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { ThemeProvider, useTheme } from './ThemeContext';

function ThemeProbe() {
  const { theme, effectiveTheme, toggleTheme } = useTheme();
  return <button type="button" onClick={toggleTheme}>{theme}:{effectiveTheme}</button>;
}

describe('ThemeProvider', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
    document.documentElement.classList.remove('dark');
  });

  it('enforces Light mode even when toggled or when dark storage keys are present', async () => {
    localStorage.setItem('rf-theme', 'dark');
    render(<ThemeProvider><ThemeProbe /></ThemeProvider>);
    expect(screen.getByRole('button')).toHaveTextContent('light:light');
    expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    expect(document.documentElement).not.toHaveClass('dark');
    fireEvent.click(screen.getByRole('button'));
    await waitFor(() => expect(localStorage.getItem('recruitflow.theme')).toBe('light'));
    expect(screen.getByRole('button')).toHaveTextContent('light:light');
    window.dispatchEvent(new StorageEvent('storage', { key: 'recruitflow.theme', newValue: 'dark' }));
    expect(screen.getByRole('button')).toHaveTextContent('light:light');
  });
});
