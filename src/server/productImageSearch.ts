import dns from 'node:dns/promises';
import net from 'node:net';

export interface ServerOnlineProductImageHit {
  id: string;
  title: string;
  imageUrl: string;
  thumbnailUrl: string;
  sourceLabel: string;
  pageUrl?: string;
}

const SEARCH_CACHE_TTL_MS = 5 * 60 * 1000;
const SEARCH_CACHE_MAX = 100;
const searchCache = new Map<string, { expiresAt: number; hits: ServerOnlineProductImageHit[] }>();

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36';

function getDomainLabel(rawUrl: string | undefined, fallback: string): string {
  if (!rawUrl) return fallback;
  try {
    const host = new URL(rawUrl).hostname.replace(/^www\./i, '').trim();
    return host || fallback;
  } catch {
    return fallback;
  }
}

function isBarcodeQuery(query: string): boolean {
  return /^\d{8,14}$/.test(query.trim());
}

function isAcceptableProductImageUrl(url: string): boolean {
  const clean = url.trim();
  if (!clean.startsWith('https://') && !clean.startsWith('http://')) return false;
  if (/\.svg(\?|$)/i.test(clean)) return false;
  if (/doubleclick\.net|googlesyndication\.com|facebook\.com\/tr/i.test(clean)) return false;
  if (/(alamy|alamyimages|shutterstock|istockphoto|gettyimages|dreamstime|123rf|depositphotos|vecteezy)\./i.test(clean)) {
    return false;
  }
  return true;
}

async function searchDuckDuckGoImages(query: string): Promise<ServerOnlineProductImageHit[]> {
  try {
    const searchUrl = `https://duckduckgo.com/?q=${encodeURIComponent(query)}&iax=images&ia=images`;
    const pageResp = await fetch(searchUrl, {
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        'Accept-Language': 'fr-FR,fr;q=0.9,en;q=0.8',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!pageResp.ok) return [];
    const html = await pageResp.text();
    const vqdMatch = html.match(/vqd=([0-9-]+)|vqd["']?\s*[:=]\s*["']([^"']+)/);
    const vqd = vqdMatch?.[1] || vqdMatch?.[2];
    if (!vqd) return [];

    const apiUrl = `https://duckduckgo.com/i.js?l=fr-fr&o=json&q=${encodeURIComponent(
      query
    )}&vqd=${encodeURIComponent(vqd)}&f=,,,,,&p=1`;
    const apiResp = await fetch(apiUrl, {
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Referer: 'https://duckduckgo.com/',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(4500),
    });
    if (!apiResp.ok) return [];
    const data = (await apiResp.json()) as {
      results?: Array<{
        title?: string;
        image?: string;
        thumbnail?: string;
        url?: string;
        source?: string;
        width?: number;
        height?: number;
      }>;
    };

    const items = Array.isArray(data?.results) ? data.results : [];
    const out: ServerOnlineProductImageHit[] = [];
    for (let i = 0; i < items.length && out.length < 18; i++) {
      const item = items[i];
      const imgUrl = String(item?.image || '').trim();
      const thumbUrl = String(item?.thumbnail || imgUrl).trim();
      if (!isAcceptableProductImageUrl(imgUrl)) continue;
      if ((item?.width && item.width < 120) || (item?.height && item.height < 120)) continue;

      const domain = getDomainLabel(item?.url, getDomainLabel(imgUrl, 'Web'));
      out.push({
        id: `web-${i}-${Buffer.from(imgUrl).toString('base64').slice(0, 12)}`,
        title: String(item?.title || query).trim().slice(0, 90),
        imageUrl: imgUrl,
        thumbnailUrl: thumbUrl.startsWith('https://') || thumbUrl.startsWith('http://') ? thumbUrl : imgUrl,
        sourceLabel: domain,
        pageUrl: typeof item?.url === 'string' ? item.url : undefined,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function searchOpenFactsCatalog(
  baseHost: string,
  sourceLabel: string,
  query: string,
  useSearchAlicious = false
): Promise<ServerOnlineProductImageHit[]> {
  try {
    const hits: ServerOnlineProductImageHit[] = [];
    const barcodeMode = isBarcodeQuery(query);

    if (barcodeMode) {
      const barcodeUrl = `https://${baseHost}/api/v2/product/${encodeURIComponent(
        query.trim()
      )}.json?fields=code,product_name,brands,image_front_url,image_url,image_front_small_url`;
      const res = await fetch(barcodeUrl, {
        headers: { 'User-Agent': 'POS_TECH/1.0 (product-lookup)' },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          product?: {
            code?: string;
            product_name?: string;
            brands?: string;
            image_front_url?: string;
            image_url?: string;
            image_front_small_url?: string;
          };
        };
        const p = data?.product;
        const imgUrl = String(p?.image_front_url || p?.image_url || '').trim();
        if (imgUrl && isAcceptableProductImageUrl(imgUrl)) {
          const thumbUrl = String(p?.image_front_small_url || imgUrl).trim();
          hits.push({
            id: `${sourceLabel}-bc-${p?.code || query}`,
            title: [p?.product_name, p?.brands].filter(Boolean).join(' · ') || query,
            imageUrl: imgUrl,
            thumbnailUrl: thumbUrl || imgUrl,
            sourceLabel,
          });
        }
      }
    }

    if (useSearchAlicious) {
      const salUrl = `https://search.openfoodfacts.org/search?q=${encodeURIComponent(query)}&page_size=6`;
      const res = await fetch(salUrl, {
        headers: { 'User-Agent': 'POS_TECH/1.0 (product-lookup)' },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          hits?: Array<{
            code?: string;
            product_name?: string;
            brands?: string[];
            image_front_url?: string;
            image_url?: string;
            image_front_small_url?: string;
          }>;
        };
        const products = Array.isArray(data?.hits) ? data.hits : [];
        for (let i = 0; i < products.length; i++) {
          const p = products[i];
          const imgUrl = String(p?.image_front_url || p?.image_url || '').trim();
          if (!imgUrl || !isAcceptableProductImageUrl(imgUrl)) continue;
          const thumbUrl = String(p?.image_front_small_url || imgUrl).trim();
          const brands = Array.isArray(p?.brands) ? p.brands.join(', ') : '';
          hits.push({
            id: `${sourceLabel}-${p?.code || i}`,
            title: [p?.product_name, brands].filter(Boolean).join(' · ') || query,
            imageUrl: imgUrl,
            thumbnailUrl: thumbUrl || imgUrl,
            sourceLabel,
          });
        }
      }
      return hits;
    }

    const cgiUrl = `https://${baseHost}/cgi/search.pl?search_terms=${encodeURIComponent(
      query
    )}&search_simple=1&action=process&json=1&page_size=6&fields=code,product_name,brands,image_front_url,image_url,image_front_small_url`;
    const res = await fetch(cgiUrl, {
      headers: { 'User-Agent': 'POS_TECH/1.0 (product-lookup)' },
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) return hits;
    const data = (await res.json()) as {
      products?: Array<{
        code?: string;
        product_name?: string;
        brands?: string;
        image_front_url?: string;
        image_url?: string;
        image_front_small_url?: string;
      }>;
    };
    const products = Array.isArray(data?.products) ? data.products : [];
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      const imgUrl = String(p?.image_front_url || p?.image_url || '').trim();
      if (!imgUrl || !isAcceptableProductImageUrl(imgUrl)) continue;
      const thumbUrl = String(p?.image_front_small_url || imgUrl).trim();
      hits.push({
        id: `${sourceLabel}-${p?.code || i}`,
        title: [p?.product_name, p?.brands].filter(Boolean).join(' · ') || query,
        imageUrl: imgUrl,
        thumbnailUrl: thumbUrl || imgUrl,
        sourceLabel,
      });
    }
    return hits;
  } catch {
    return [];
  }
}

async function searchWikimediaCommonsFallback(query: string): Promise<ServerOnlineProductImageHit[]> {
  try {
    const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
      query
    )}&gsrlimit=6&prop=imageinfo&iiprop=url|mime|dimensions&iiurlwidth=600&format=json&origin=*`;
    const res = await fetch(url, {
      headers: { 'User-Agent': 'POS_TECH/1.0 (product-lookup)' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      query?: { pages?: Record<string, { pageid?: number; title?: string; imageinfo?: Array<Record<string, unknown>> }> };
    };
    const pages = data?.query?.pages ? Object.values(data.query.pages) : [];
    const hits: ServerOnlineProductImageHit[] = [];
    for (const page of pages) {
      const info = Array.isArray(page.imageinfo) ? page.imageinfo[0] : undefined;
      if (!info) continue;
      const mime = String(info.mime || '');
      const width = Number(info.width || 0);
      if (!/^image\/(jpeg|jpg|png|webp)$/i.test(mime) || width < 180) continue;
      const imgUrl = String(info.thumburl || info.url || '').trim();
      if (!isAcceptableProductImageUrl(imgUrl)) continue;
      const rawTitle = String(page.title || query).replace(/^File:/i, '').replace(/\.[^.]+$/, '');
      hits.push({
        id: `wiki-${String(page.pageid || rawTitle)}`,
        title: rawTitle.slice(0, 70),
        imageUrl: imgUrl,
        thumbnailUrl: imgUrl,
        sourceLabel: 'commons.wikimedia.org',
      });
    }
    return hits;
  } catch {
    return [];
  }
}

export async function searchOnlineProductImagesServer(rawQuery: string): Promise<ServerOnlineProductImageHit[]> {
  const query = rawQuery.trim().slice(0, 120);
  if (query.length < 2) return [];

  const cacheKey = query.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.hits;
  }

  const [ddgRes, offRes, obfRes, opfRes, wikiRes] = await Promise.allSettled([
    searchDuckDuckGoImages(query),
    searchOpenFactsCatalog('world.openfoodfacts.org', 'openfoodfacts.org', query, true),
    searchOpenFactsCatalog('world.openbeautyfacts.org', 'openbeautyfacts.org', query, false),
    searchOpenFactsCatalog('world.openproductsfacts.org', 'openproductsfacts.org', query, false),
    searchWikimediaCommonsFallback(query),
  ]);

  const ddgHits = ddgRes.status === 'fulfilled' ? ddgRes.value : [];
  const offHits = offRes.status === 'fulfilled' ? offRes.value : [];
  const obfHits = obfRes.status === 'fulfilled' ? obfRes.value : [];
  const opfHits = opfRes.status === 'fulfilled' ? opfRes.value : [];
  const wikiHits = wikiRes.status === 'fulfilled' ? wikiRes.value : [];

  const seenUrls = new Set<string>();
  const merged: ServerOnlineProductImageHit[] = [];

  const pushUnique = (hit: ServerOnlineProductImageHit) => {
    const key = hit.imageUrl.trim();
    if (!key || seenUrls.has(key)) return;
    seenUrls.add(key);
    merged.push(hit);
  };

  // Interleave verified Open*Facts catalog packshots with live multi-site web results
  const catalogHits = [...obfHits, ...offHits, ...opfHits];
  const maxLen = Math.max(catalogHits.length, ddgHits.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < ddgHits.length) pushUnique(ddgHits[i]);
    if (i < catalogHits.length && i < 4) pushUnique(catalogHits[i]);
  }
  for (const hit of catalogHits) pushUnique(hit);

  // Add Wikimedia Commons only as a fallback when commercial/product hits are sparse
  if (merged.length < 10) {
    for (const hit of wikiHits) pushUnique(hit);
  }

  const finalHits = merged.slice(0, 24);

  if (searchCache.size >= SEARCH_CACHE_MAX) {
    const firstKey = searchCache.keys().next().value;
    if (firstKey) searchCache.delete(firstKey);
  }
  searchCache.set(cacheKey, {
    expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
    hits: finalHits,
  });

  return finalHits;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((n) => Number(n));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 127) return true; // 127.0.0.0/8 loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && parts[2] === 2) return true; // TEST-NET-1
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
  if (a >= 224) return true; // multicast & reserved
  return false;
}

function isPrivateOrReservedIp(ip: string): boolean {
  const clean = ip.trim().toLowerCase();
  if (net.isIPv4(clean)) {
    return isPrivateOrReservedIpv4(clean);
  }
  if (net.isIPv6(clean)) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('::ffff:')) {
      const mapped = clean.slice('::ffff:'.length);
      if (net.isIPv4(mapped)) return isPrivateOrReservedIpv4(mapped);
    }
    if (clean.startsWith('fe8') || clean.startsWith('fe9') || clean.startsWith('fea') || clean.startsWith('feb')) {
      return true; // fe80::/10 link-local
    }
    if (clean.startsWith('fc') || clean.startsWith('fd')) {
      return true; // fc00::/7 ULA private
    }
    if (clean.startsWith('ff')) {
      return true; // ff00::/8 multicast
    }
    return false;
  }
  return true;
}

async function validatePublicHttpUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Protocole image non autorisé.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Identifiants URL interdits.');
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!hostname || hostname.toLowerCase() === 'localhost') {
    throw new Error('Hôte local interdit.');
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error('Adresse IP privée interdite.');
    }
    return parsed;
  }
  const resolved = await dns.lookup(hostname, { all: true });
  if (!resolved.length) {
    throw new Error('Hôte introuvable.');
  }
  for (const addr of resolved) {
    if (isPrivateOrReservedIp(addr.address)) {
      throw new Error('Adresse distante non publique interdite.');
    }
  }
  return parsed;
}

const ALLOWED_IMAGE_MIME_RE = /^image\/(jpeg|jpg|png|webp|gif|avif|bmp|x-icon|vnd\.microsoft\.icon)/i;
const MAX_PROXY_BYTES = 6 * 1024 * 1024;

export async function fetchSafeExternalImage(
  rawUrl: string
): Promise<{ buffer: Buffer; contentType: string }> {
  let currentUrl = await validatePublicHttpUrl(rawUrl);

  for (let hop = 0; hop <= 3; hop++) {
    const resp = await fetch(currentUrl.toString(), {
      method: 'GET',
      redirect: 'manual',
      headers: {
        'User-Agent': DEFAULT_USER_AGENT,
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5',
      },
      signal: AbortSignal.timeout(7000),
    });

    if (resp.status >= 300 && resp.status < 400) {
      const location = resp.headers.get('location');
      if (!location || hop === 3) {
        throw new Error('Trop de redirections.');
      }
      const nextUrl = new URL(location, currentUrl).toString();
      currentUrl = await validatePublicHttpUrl(nextUrl);
      continue;
    }

    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }

    const contentType = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!ALLOWED_IMAGE_MIME_RE.test(contentType)) {
      throw new Error(`Type de fichier non supporté (${contentType || 'inconnu'}).`);
    }

    const contentLength = Number(resp.headers.get('content-length') || 0);
    if (contentLength > MAX_PROXY_BYTES) {
      throw new Error('Image trop volumineuse (max 6 Mo).');
    }

    const arrayBuf = await resp.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_PROXY_BYTES) {
      throw new Error('Taille image invalide.');
    }

    return {
      buffer: Buffer.from(arrayBuf),
      contentType,
    };
  }

  throw new Error('Impossible de télécharger cette image.');
}
