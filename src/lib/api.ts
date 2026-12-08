let authToken: string | null = null;
let adminToken: string | null = null;

export function setAuthToken(token: string | null): void {
  authToken = token;
}

export function getAuthToken(): string | null {
  return authToken;
}

export function setAdminToken(token: string | null): void {
  adminToken = token;
}

export function getAdminToken(): string | null {
  return adminToken;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }

  const res = await fetch(`/api${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let errMsg = `Request failed (${res.status})`;
    try {
      const json = (await res.json()) as { error?: string };
      if (json.error) errMsg = json.error;
    } catch {
      // Ignore parse failure
    }
    if (
      res.status === 401 &&
      typeof window !== 'undefined' &&
      !path.startsWith('/auth/login') &&
      !path.startsWith('/auth/register')
    ) {
      window.dispatchEvent(new CustomEvent('p2p:unauthorized', { detail: { path } }));
    }
    throw new ApiError(errMsg, res.status);
  }

  return (await res.json()) as T;
}

export async function adminApiRequest<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (adminToken) {
    headers.set('Authorization', `Bearer ${adminToken}`);
  }

  const res = await fetch(`/api${path}`, {
    ...options,
    headers,
    credentials: 'include',
  });

  if (!res.ok) {
    let errMsg = `Admin request failed (${res.status})`;
    try {
      const json = (await res.json()) as { error?: string };
      if (json.error) errMsg = json.error;
    } catch {
      // Ignore parse failure
    }
    throw new ApiError(errMsg, res.status);
  }

  return (await res.json()) as T;
}

export interface DownloadProgressInfo {
  loaded: number;
  total: number | null;
  percent: number | null;
}

export async function apiDownloadBufferWithProgress(
  path: string,
  onProgress?: (info: DownloadProgressInfo) => void
): Promise<ArrayBuffer> {
  const headers = new Headers();
  headers.set('X-Requested-With', 'XMLHttpRequest');
  if (authToken) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  const res = await fetch(`/api${path}`, { headers, credentials: 'include' });
  if (!res.ok) {
    let errMsg = `Failed to download encrypted attachment (${res.status}).`;
    try {
      const parsed = (await res.json()) as { error?: string };
      if (parsed.error) errMsg = parsed.error;
    } catch {
      // Ignore non-JSON error body
    }
    throw new ApiError(errMsg, res.status);
  }

  const contentLenHeader = res.headers.get('Content-Length') || res.headers.get('X-File-Size');
  const parsedTotal = contentLenHeader ? Number.parseInt(contentLenHeader, 10) : NaN;
  const total = Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : null;

  if (!res.body || typeof res.body.getReader !== 'function') {
    const buf = await res.arrayBuffer();
    onProgress?.({ loaded: buf.byteLength, total: buf.byteLength, percent: 100 });
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value && value.byteLength > 0) {
      chunks.push(value);
      loaded += value.byteLength;
      const percent = total ? Math.min(100, Math.round((loaded / total) * 100)) : null;
      onProgress?.({ loaded, total, percent });
    }
  }

  onProgress?.({ loaded, total: total || loaded, percent: 100 });

  const combined = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined.buffer;
}

export async function apiDownloadBuffer(path: string): Promise<ArrayBuffer> {
  return apiDownloadBufferWithProgress(path);
}

export function apiUploadWithProgress<T>(
  path: string,
  formData: FormData,
  onProgress?: (percent: number) => void
): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api${path}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Requested-With', 'XMLHttpRequest');
    if (authToken) {
      xhr.setRequestHeader('Authorization', `Bearer ${authToken}`);
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable && onProgress) {
        onProgress(Math.round((evt.loaded / evt.total) * 100));
      }
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText) as T);
        } catch {
          reject(new ApiError('Invalid server response.', xhr.status));
        }
      } else {
        let errMsg = `Upload failed (${xhr.status})`;
        try {
          const parsed = JSON.parse(xhr.responseText) as { error?: string };
          if (parsed.error) errMsg = parsed.error;
        } catch {
          // Ignore
        }
        reject(new ApiError(errMsg, xhr.status));
      }
    };

    xhr.onerror = () => reject(new ApiError('Network error during encrypted upload.', 0));
    xhr.send(formData);
  });
}
