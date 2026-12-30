import { getSupabaseClient, isSupabaseConfigured } from '../database/supabaseClient';
import { getDesktopBridge } from '../desktop/desktopMode';

export interface LoadedPdfImage {
  dataUrl: string;
  format: 'PNG' | 'JPEG';
  width: number;
  height: number;
}

export function compressImageFileToDataUrl(
  file: File,
  options: { maxDim?: number; preferPng?: boolean; quality?: number } = {}
): Promise<string> {
  const { maxDim = 420, preferPng = true, quality = 0.86 } = options;

  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Impossible de lire le fichier image.'));
    reader.onload = () => {
      const src = typeof reader.result === 'string' ? reader.result : '';
      if (!src) {
        reject(new Error('Fichier image vide.'));
        return;
      }

      const img = new Image();
      img.onerror = () => reject(new Error('Format image non pris en charge.'));
      img.onload = () => {
        const w = img.naturalWidth || 256;
        const h = img.naturalHeight || 256;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(src);
          return;
        }
        ctx.clearRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        const isJpegInput = file.type === 'image/jpeg' || file.type === 'image/jpg';
        const mime = !preferPng || isJpegInput ? 'image/jpeg' : 'image/png';
        resolve(canvas.toDataURL(mime, quality));
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  });
}

export function loadImageForPdf(url?: string): Promise<LoadedPdfImage | null> {
  if (!url || !url.trim()) return Promise.resolve(null);
  const cleanUrl = url.trim();

  return new Promise((resolve) => {
    const img = new Image();
    if (!cleanUrl.startsWith('data:') && !cleanUrl.startsWith('/')) {
      img.crossOrigin = 'anonymous';
    }
    const timer = window.setTimeout(() => resolve(null), 3500);

    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const w = img.naturalWidth || 120;
        const h = img.naturalHeight || 120;
        const maxSide = 400;
        const scale = Math.min(1, maxSide / Math.max(w, h));
        const outW = Math.max(1, Math.round(w * scale));
        const outH = Math.max(1, Math.round(h * scale));

        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.clearRect(0, 0, outW, outH);
        ctx.drawImage(img, 0, 0, outW, outH);
        const dataUrl = canvas.toDataURL('image/png');
        resolve({ dataUrl, format: 'PNG', width: outW, height: outH });
      } catch {
        // Fallback if canvas tainted by external CORS image but URL already data:image/*
        if (cleanUrl.startsWith('data:image/png')) {
          resolve({
            dataUrl: cleanUrl,
            format: 'PNG',
            width: img.naturalWidth || 120,
            height: img.naturalHeight || 120,
          });
        } else if (cleanUrl.startsWith('data:image/jpeg') || cleanUrl.startsWith('data:image/jpg')) {
          resolve({
            dataUrl: cleanUrl,
            format: 'JPEG',
            width: img.naturalWidth || 120,
            height: img.naturalHeight || 120,
          });
        } else {
          resolve(null);
        }
      }
    };

    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(null);
    };

    img.src = cleanUrl;
  });
}

export const STANDARD_PRODUCT_IMG_SIZE = 600;

export interface StandardizedProductImageResult {
  blob: Blob;
  dataUrl: string;
  width: number;
  height: number;
  mimeType: 'image/webp';
}

export interface OnlineProductImageHit {
  id: string;
  title: string;
  imageUrl: string;
  thumbnailUrl: string;
  sourceLabel: string;
  pageUrl?: string;
}

function loadRawImageElement(src: string, crossOrigin?: 'anonymous'): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) {
      img.crossOrigin = crossOrigin;
    }
    const timer = window.setTimeout(() => reject(new Error("Délai dépassé lors du chargement de l'image.")), 9000);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      reject(new Error("Impossible de décoder cette image."));
    };
    img.src = src;
  });
}

/**
 * Standardise toute image produit en carré net 600x600 px WebP sur fond blanc pur #FFFFFF
 * avec centrage proportionnel et amélioration de luminosité.
 */
export async function standardizeProductImageToWebP(
  source: File | string,
  size = STANDARD_PRODUCT_IMG_SIZE
): Promise<StandardizedProductImageResult> {
  let objectUrlToRevoke: string | null = null;
  let img: HTMLImageElement | null = null;

  try {
    if (typeof source === 'string') {
      const clean = source.trim();
      if (!clean) {
        throw new Error("Source d'image vide.");
      }
      if (clean.startsWith('data:image/')) {
        img = await loadRawImageElement(clean);
      } else if (clean.startsWith('https://') || clean.startsWith('http://')) {
        const bridge = getDesktopBridge();
        let loadedFromBridgeOrProxy = false;

        if (bridge?.fetchImageDataUrl) {
          try {
            const ipcRes = await bridge.fetchImageDataUrl(clean);
            if (ipcRes?.ok && ipcRes.dataUrl) {
              img = await loadRawImageElement(ipcRes.dataUrl);
              loadedFromBridgeOrProxy = true;
            }
          } catch {
            // Fallback to direct fetch below
          }
        } else {
          try {
            const proxyUrl = `/api/products/image-proxy?url=${encodeURIComponent(clean)}`;
            const proxyResp = await fetch(proxyUrl, { signal: AbortSignal.timeout(8000) });
            if (proxyResp.ok) {
              const fetchedBlob = await proxyResp.blob();
              objectUrlToRevoke = URL.createObjectURL(fetchedBlob);
              img = await loadRawImageElement(objectUrlToRevoke);
              loadedFromBridgeOrProxy = true;
            }
          } catch {
            // Fallback to direct CORS fetch below
          }
        }

        if (!loadedFromBridgeOrProxy) {
          try {
            const resp = await fetch(clean, { mode: 'cors', signal: AbortSignal.timeout(7000) });
            if (!resp.ok) {
              throw new Error(`HTTP ${resp.status}`);
            }
            const fetchedBlob = await resp.blob();
            objectUrlToRevoke = URL.createObjectURL(fetchedBlob);
            img = await loadRawImageElement(objectUrlToRevoke);
          } catch {
            img = await loadRawImageElement(clean, 'anonymous');
          }
        }
      } else if (clean.startsWith('/')) {
        try {
          const resp = await fetch(clean, { mode: 'cors', signal: AbortSignal.timeout(7000) });
          if (!resp.ok) {
            throw new Error(`HTTP ${resp.status}`);
          }
          const fetchedBlob = await resp.blob();
          objectUrlToRevoke = URL.createObjectURL(fetchedBlob);
          img = await loadRawImageElement(objectUrlToRevoke);
        } catch {
          img = await loadRawImageElement(clean, 'anonymous');
        }
      } else {
        throw new Error('URL image invalide : utilisez https://, http:// ou un fichier local.');
      }
    } else {
      objectUrlToRevoke = URL.createObjectURL(source);
      img = await loadRawImageElement(objectUrlToRevoke);
    }

    if (!img) {
      throw new Error("Impossible de décoder cette image.");
    }

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Contexte graphique 2D indisponible.');
    }

    // Fond blanc pur uniforme (#FFFFFF)
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, size, size);

    const naturalW = img.naturalWidth || size;
    const naturalH = img.naturalHeight || size;
    const safePaddingRatio = 0.86;
    const maxBox = size * safePaddingRatio;
    const scale = Math.min(maxBox / naturalW, maxBox / naturalH);
    const drawW = Math.max(1, Math.round(naturalW * scale));
    const drawH = Math.max(1, Math.round(naturalH * scale));
    const offsetX = Math.round((size - drawW) / 2);
    const offsetY = Math.round((size - drawH) / 2);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.filter = 'brightness(1.05) contrast(1.03) saturate(1.03)';
    ctx.drawImage(img, offsetX, offsetY, drawW, drawH);
    ctx.filter = 'none';

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => {
          if (b) resolve(b);
          else reject(new Error("Échec de conversion en WebP."));
        },
        'image/webp',
        0.86
      );
    });

    const dataUrl = canvas.toDataURL('image/webp', 0.86);

    return {
      blob,
      dataUrl,
      width: size,
      height: size,
      mimeType: 'image/webp',
    };
  } finally {
    if (objectUrlToRevoke) {
      URL.revokeObjectURL(objectUrlToRevoke);
    }
  }
}

export async function standardizeOnlineProductHitToWebP(
  hit: OnlineProductImageHit,
  size = STANDARD_PRODUCT_IMG_SIZE
): Promise<StandardizedProductImageResult> {
  try {
    return await standardizeProductImageToWebP(hit.imageUrl, size);
  } catch (primaryErr) {
    if (hit.thumbnailUrl && hit.thumbnailUrl !== hit.imageUrl) {
      return await standardizeProductImageToWebP(hit.thumbnailUrl, size);
    }
    throw primaryErr;
  }
}

const CLIENT_SEARCH_CACHE_TTL_MS = 3 * 60 * 1000;
const clientSearchCache = new Map<string, { expiresAt: number; hits: OnlineProductImageHit[] }>();

async function searchOpenFactsBrowserFallback(
  host: string,
  sourceLabel: string,
  cleanQuery: string,
  seenUrls: Set<string>
): Promise<OnlineProductImageHit[]> {
  const out: OnlineProductImageHit[] = [];
  try {
    const url = `https://${host}/cgi/search.pl?search_terms=${encodeURIComponent(
      cleanQuery
    )}&search_simple=1&action=process&json=1&page_size=6&fields=code,product_name,brands,image_front_url,image_url,image_front_small_url`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return out;
    const data = await res.json();
    const products = Array.isArray(data?.products) ? data.products : [];
    for (let i = 0; i < products.length; i++) {
      const p = products[i];
      const imgUrl = (p?.image_front_url || p?.image_url || '').trim();
      const thumbUrl = (p?.image_front_small_url || imgUrl).trim();
      if (!imgUrl.startsWith('https://') || seenUrls.has(imgUrl)) continue;
      seenUrls.add(imgUrl);
      out.push({
        id: `${sourceLabel}-${p?.code || i}`,
        title: [p?.product_name, p?.brands].filter(Boolean).join(' · ') || cleanQuery,
        imageUrl: imgUrl,
        thumbnailUrl: thumbUrl,
        sourceLabel,
      });
    }
  } catch {
    // Ignorer si l'API externe ne répond pas
  }
  return out;
}

export async function searchOnlineProductImages(query: string): Promise<OnlineProductImageHit[]> {
  const cleanQuery = query.trim();
  if (cleanQuery.length < 2) return [];

  const cacheKey = cleanQuery.toLowerCase();
  const cached = clientSearchCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.hits;
  }

  // 1. Desktop Electron multi-site search (IPC Node.js sans CORS)
  const bridge = getDesktopBridge();
  if (bridge?.searchProductImages) {
    try {
      const desktopHits = await bridge.searchProductImages(cleanQuery);
      if (Array.isArray(desktopHits) && desktopHits.length > 0) {
        clientSearchCache.set(cacheKey, {
          expiresAt: Date.now() + CLIENT_SEARCH_CACHE_TTL_MS,
          hits: desktopHits,
        });
        return desktopHits;
      }
    } catch {
      // Poursuivre avec le fallback navigateur ci-dessous
    }
  }

  // 2. Web Backend multi-site search (/api/products/image-search)
  if (!bridge) {
    try {
      const resp = await fetch(`/api/products/image-search?q=${encodeURIComponent(cleanQuery)}`, {
        signal: AbortSignal.timeout(9000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as { hits?: OnlineProductImageHit[] };
        if (Array.isArray(data?.hits) && data.hits.length > 0) {
          clientSearchCache.set(cacheKey, {
            expiresAt: Date.now() + CLIENT_SEARCH_CACHE_TTL_MS,
            hits: data.hits,
          });
          return data.hits;
        }
      }
    } catch {
      // Poursuivre avec le fallback navigateur ci-dessous
    }
  }

  // 3. Fallback direct navigateur multi-catalogues (Open Food / Beauty / Products Facts + Wikimedia)
  const seenUrls = new Set<string>();
  const [offHits, obfHits, opfHits, wikiHits] = await Promise.all([
    searchOpenFactsBrowserFallback('world.openfoodfacts.org', 'openfoodfacts.org', cleanQuery, seenUrls),
    searchOpenFactsBrowserFallback('world.openbeautyfacts.org', 'openbeautyfacts.org', cleanQuery, seenUrls),
    searchOpenFactsBrowserFallback('world.openproductsfacts.org', 'openproductsfacts.org', cleanQuery, seenUrls),
    (async (): Promise<OnlineProductImageHit[]> => {
      const out: OnlineProductImageHit[] = [];
      try {
        const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(
          cleanQuery
        )}&gsrlimit=6&prop=imageinfo&iiprop=url|mime|dimensions&iiurlwidth=600&format=json&origin=*`;
        const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) return out;
        const data = await res.json();
        const pages = data?.query?.pages ? (Object.values(data.query.pages) as Array<Record<string, unknown>>) : [];
        for (const page of pages) {
          const infoList = Array.isArray(page.imageinfo) ? (page.imageinfo as Array<Record<string, unknown>>) : [];
          const info = infoList[0];
          if (!info) continue;
          const mime = String(info.mime || '');
          const width = Number(info.width || 0);
          if (!/^image\/(jpeg|jpg|png|webp)$/i.test(mime) || width < 180) continue;
          const imgUrl = String(info.thumburl || info.url || '').trim();
          if (!imgUrl.startsWith('https://') || seenUrls.has(imgUrl)) continue;
          seenUrls.add(imgUrl);
          const rawTitle = String(page.title || cleanQuery).replace(/^File:/i, '').replace(/\.[^.]+$/, '');
          out.push({
            id: `wiki-${String(page.pageid || rawTitle)}`,
            title: rawTitle.slice(0, 70),
            imageUrl: imgUrl,
            thumbnailUrl: imgUrl,
            sourceLabel: 'commons.wikimedia.org',
          });
        }
      } catch {
        // Ignorer si Wikimedia ne répond pas
      }
      return out;
    })(),
  ]);

  const fallbackResults = [...obfHits, ...offHits, ...opfHits];
  if (fallbackResults.length < 10) {
    fallbackResults.push(...wikiHits);
  }
  const finalHits = fallbackResults.slice(0, 20);
  if (finalHits.length > 0) {
    clientSearchCache.set(cacheKey, {
      expiresAt: Date.now() + CLIENT_SEARCH_CACHE_TTL_MS,
      hits: finalHits,
    });
  }
  return finalHits;
}

export async function uploadProductImageToSupabaseStorage(
  tenantId: string,
  productId: string,
  blob: Blob
): Promise<{ publicUrl: string | null; error?: string }> {
  try {
    const supabase = getSupabaseClient();
    if (!isSupabaseConfigured() || !supabase) {
      return { publicUrl: null, error: 'Supabase non configuré (image enregistrée localement en WebP).' };
    }

    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session) {
      return { publicUrl: null, error: 'Session cloud non active (image conservée en WebP local).' };
    }

    const cleanTenant = tenantId.replace(/[^a-zA-Z0-9_-]/g, '');
    const cleanProd = productId.replace(/[^a-zA-Z0-9_-]/g, '');
    const filePath = `${cleanTenant}/${cleanProd}-${Date.now()}.webp`;

    const { error: uploadError } = await supabase.storage
      .from('product-images')
      .upload(filePath, blob, {
        contentType: 'image/webp',
        cacheControl: '31536000',
        upsert: true,
      });

    if (uploadError) {
      return { publicUrl: null, error: uploadError.message };
    }

    const { data: pub } = supabase.storage.from('product-images').getPublicUrl(filePath);
    return { publicUrl: pub?.publicUrl || null };
  } catch (err) {
    return {
      publicUrl: null,
      error: err instanceof Error ? err.message : 'Erreur upload Supabase Storage',
    };
  }
}

