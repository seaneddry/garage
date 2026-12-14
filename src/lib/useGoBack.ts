import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';

/** Parent screens for paths that open directly (from a notification, link or Home Screen). */
const PARENTS: [RegExp, string][] = [
  [/^\/trips\/claim\//, '/trips'],
  [/^\/trips\/.+/, '/trips'],
  [/^\/book/, '/reminders'],
  [/^\/reminders\/.+/, '/reminders'],
  [/^\/settings\/places\/.+/, '/settings/places'],
  [/^\/settings\/.+/, '/settings'],
  [/^\/workshops\/.+/, '/workshops'],
  [/^\/history\/.+/, '/history'],
];

/**
 * Back that always lands somewhere. A screen opened straight from a notification has no
 * screen behind it, and navigate(-1) then does nothing, leaving Save stuck on "Saving…".
 */
export function useGoBack() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  return useCallback(
    (fallback?: string) => {
      const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
      if (idx > 0) {
        navigate(-1);
        return;
      }
      const parent = fallback ?? PARENTS.find(([re]) => re.test(pathname))?.[1] ?? '/';
      navigate(parent, { replace: true });
    },
    [navigate, pathname],
  );
}
