const rawPublicAppUrl = (
  import.meta.env.VITE_PUBLIC_APP_URL || 'https://simpleteam.ai.studio'
).trim();

export const PUBLIC_APP_URL =
  rawPublicAppUrl.replace(/\/+$/, '') || 'https://simpleteam.ai.studio';
