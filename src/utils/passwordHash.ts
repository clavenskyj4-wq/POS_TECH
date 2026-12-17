function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function hashWithWebCryptoPbkdf2(password: string, existingSaltHex?: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Cryptographie navigateur indisponible pour hacher le mot de passe.');
  }
  const saltBytes = existingSaltHex
    ? hexToBytes(existingSaltHex)
    : globalThis.crypto.getRandomValues(new Uint8Array(16));
  const enc = new TextEncoder();
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await globalThis.crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes.buffer as ArrayBuffer,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  const hashHex = bytesToHex(new Uint8Array(bits));
  return `pbkdf2$${bytesToHex(saltBytes)}$${hashHex}`;
}

export async function hashPasswordSecure(password: string): Promise<string> {
  const trimmed = password.trim();
  if (trimmed.length < 6) {
    throw new Error('Le mot de passe doit contenir au moins 6 caractères.');
  }

  if (typeof window !== 'undefined' && window.posTechDesktop?.hashPassword) {
    try {
      const desktopHash = await window.posTechDesktop.hashPassword(trimmed);
      if (desktopHash) return desktopHash;
    } catch {
      // Fallback below
    }
  }

  if (typeof window === 'undefined' || window.location.protocol !== 'file:') {
    try {
      const res = await fetch('/api/auth/hash-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: trimmed }),
      });
      if (res.ok) {
        const data = (await res.json()) as { hash?: string };
        if (data.hash) return data.hash;
      }
    } catch {
      // Offline fallback below
    }
  }

  return hashWithWebCryptoPbkdf2(trimmed);
}

export async function verifyPasswordSecure(
  password: string,
  storedHash: string
): Promise<boolean> {
  if (!password || !storedHash) return false;
  const trimmed = password.trim();

  if (storedHash.startsWith('scrypt$')) {
    if (typeof window !== 'undefined' && window.posTechDesktop?.verifyPassword) {
      try {
        return await window.posTechDesktop.verifyPassword(trimmed, storedHash);
      } catch {
        return false;
      }
    }
    if (typeof window === 'undefined' || window.location.protocol !== 'file:') {
      try {
        const res = await fetch('/api/auth/verify-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password: trimmed, hash: storedHash }),
        });
        if (res.ok) {
          const data = (await res.json()) as { valid?: boolean };
          return Boolean(data.valid);
        }
      } catch {
        return false;
      }
    }
    return false;
  }

  if (storedHash.startsWith('pbkdf2$')) {
    const parts = storedHash.split('$');
    if (parts.length !== 3) return false;
    const [, saltHex, expectedHash] = parts;
    const derived = await hashWithWebCryptoPbkdf2(trimmed, saltHex);
    const derivedHash = derived.split('$')[2] || '';
    return constantTimeEqualHex(derivedHash, expectedHash);
  }

  return false;
}
