import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { ThemeMode } from '../types/index.ts';
import { apiRequest, getAuthToken } from '../lib/api.ts';

interface ThemeContextValue {
  theme: ThemeMode;
  setTheme: (next: ThemeMode, options?: { syncServer?: boolean }) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'light',
  setTheme: () => {},
  toggleTheme: () => {},
});

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem('p2p_theme');
      if (saved === 'dark' || saved === 'light') return saved;
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        return 'dark';
      }
    } catch {
      // Fallback
    }
    return 'light';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
    } else {
      root.classList.remove('dark');
      root.style.colorScheme = 'light';
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', theme === 'dark' ? '#111B21' : '#00A884');
    }
    try {
      localStorage.setItem('p2p_theme', theme);
    } catch {
      // Ignore storage failures
    }
  }, [theme]);

  const setTheme = useCallback((next: ThemeMode, options?: { syncServer?: boolean }) => {
    setThemeState(next);
    try {
      localStorage.setItem('p2p_theme', next);
      if (options?.syncServer === false) {
        return;
      }
      localStorage.setItem('p2p_theme_dirty', '1');
    } catch {
      if (options?.syncServer === false) return;
    }

    if (getAuthToken()) {
      apiRequest('/settings', {
        method: 'PUT',
        body: JSON.stringify({ theme: next }),
      })
        .then(() => {
          try {
            localStorage.removeItem('p2p_theme_dirty');
          } catch {
            // Ignore
          }
        })
        .catch(() => {});
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: ThemeMode = prev === 'light' ? 'dark' : 'light';
      try {
        localStorage.setItem('p2p_theme', next);
        localStorage.setItem('p2p_theme_dirty', '1');
      } catch {
        // Ignore
      }
      if (getAuthToken()) {
        apiRequest('/settings', {
          method: 'PUT',
          body: JSON.stringify({ theme: next }),
        })
          .then(() => {
            try {
              localStorage.removeItem('p2p_theme_dirty');
            } catch {
              // Ignore
            }
          })
          .catch(() => {});
      }
      return next;
    });
  }, []);

  return (
    <ThemeContext.Provider value={{ theme, setTheme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  return useContext(ThemeContext);
}
