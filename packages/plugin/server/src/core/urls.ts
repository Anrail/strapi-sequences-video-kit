/** The local provider returns relative URLs; `serverUrl` (`server.url`) may be empty. */
export const absoluteUrl = (url: string, serverUrl: string): string => {
  if (/^https?:\/\//i.test(url) || !serverUrl) return url;
  return `${serverUrl.replace(/\/+$/, '')}/${url.replace(/^\/+/, '')}`;
};
