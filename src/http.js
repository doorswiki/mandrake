// fetch wrapper with optional HTTP(S) proxy support (undici ProxyAgent).
import { ProxyAgent, fetch as undiciFetch } from "undici";

export function createFetch(proxy = "") {
  if (!proxy) return globalThis.fetch;
  // NOTE: ProxyAgent supports http:// and https:// proxies, not socks5://
  const dispatcher = new ProxyAgent(proxy);
  return (url, init = {}) => undiciFetch(url, { ...init, dispatcher });
}
