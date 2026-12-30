function shellQuote(s: string): string {
  return "'" + String(s).replace(/'/g, "'\\''") + "'";
}

/** Builds a copy-pasteable cURL command from a captured network entry. */
export function buildCurl(network: any): string {
  const n = network || {};
  let url = String(n.url || '');
  const method = String(n.method || 'GET').toUpperCase();
  if (url && !/^[a-z]+:\/\//i.test(url)) url = 'http://localhost' + (url.charAt(0) === '/' ? url : '/' + url);
  const parts: string[] = ['curl'];
  if (method !== 'GET' || n.requestBody) parts.push('-X', method);
  const headers: Record<string, any> = n.requestHeaders && typeof n.requestHeaders === 'object' ? n.requestHeaders : {};
  let hasContentType = false;
  for (const k of Object.keys(headers)) {
    const v = headers[k];
    if (v === undefined || v === null || v === '') continue;
    const lk = k.toLowerCase();
    if (lk === 'content-length' || lk === 'host' || lk === 'connection' || lk === ':authority' || lk === ':method' || lk === ':path' || lk === ':scheme') continue;
    if (lk === 'content-type') hasContentType = true;
    const vals = Array.isArray(v) ? v : [v];
    for (const vv of vals) parts.push('-H', shellQuote(k + ': ' + vv));
  }
  if (n.requestBody !== undefined && n.requestBody !== null && n.requestBody !== '') {
    const body = typeof n.requestBody === 'string' ? n.requestBody : JSON.stringify(n.requestBody);
    if (!hasContentType && /^\s*[\[{]/.test(body)) parts.push('-H', shellQuote('content-type: application/json'));
    parts.push('--data-raw', shellQuote(body));
  }
  parts.push(shellQuote(url));
  return parts.join(' ');
}
