const KEY = 'jwtToken';

/**
 * The admin's access token, from where the admin's fetch client keeps it. Read it for every
 * request: it is renewed during a long upload.
 */
export const readToken = (): string | null => {
  const stored = localStorage.getItem(KEY);
  if (stored) return JSON.parse(stored);

  const cookie = document.cookie
    .split(';')
    .map((item) => item.trim())
    .reverse()
    .find((item) => item.startsWith(`${KEY}=`));
  return cookie ? decodeURIComponent(cookie.slice(KEY.length + 1)) : null;
};
