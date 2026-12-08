# Fix: Windows .exe download fails ("Couldn't download – Something went wrong")

Paste everything below into AI Studio.

---

**Bug:** `GET /api/releases/desktop/download` returns **HTTP 500 with an empty body** for the 53 MB Windows installer. The browser shows "Couldn't download – Something went wrong". The 5 MB Android APK downloads fine.

**Root cause:** the app runs on Google Cloud Run. Cloud Run caps HTTP/1 responses at **32 MiB** whenever the response has a fixed `Content-Length`. Larger responses are replaced with a 500 ("Response size was too large"). Responses sent with `Transfer-Encoding: chunked` (streaming) have no size limit. In `server/appReleases.ts`, `streamAppReleaseDownload()` always sets `Content-Length`, both on the B2 path and on the local-file path.

I verified this against the live site:
- `Range: bytes=0-1048575` → 206 OK
- `Range: bytes=33554432-53436953` (19 MB) → 206 OK
- `Range: bytes=0-33554431` (32 MiB) → 500
- full download → 500

**Fix:** in `server/appReleases.ts` only. Change nothing else.

1. Near the top, add:
```ts
// Cloud Run rejects fixed-length HTTP/1 responses above 32 MiB (HTTP 500).
// Bodies above this size are sent WITHOUT Content-Length so Node streams them
// with Transfer-Encoding: chunked, which Cloud Run allows at any size.
const MAX_FIXED_LENGTH_BYTES = 16 * 1024 * 1024;
function setLengthIfSmall(res: Response, length: number | string | null | undefined): void {
  const n = typeof length === 'string' ? Number.parseInt(length, 10) : length ?? NaN;
  if (Number.isFinite(n) && (n as number) >= 0 && (n as number) <= MAX_FIXED_LENGTH_BYTES) {
    res.setHeader('Content-Length', String(n));
  }
}
```

2. In `streamAppReleaseDownload()`, B2 branch: replace
```ts
const contentLen = b2Res.headers.get('content-length');
if (contentLen) res.setHeader('Content-Length', contentLen);
```
with
```ts
setLengthIfSmall(res, b2Res.headers.get('content-length'));
res.setHeader('X-File-Size', String(record.sizeBytes));
```

3. Local-file branch, 206 range response: replace
`res.setHeader('Content-Length', String(end - start + 1));`
with
`setLengthIfSmall(res, end - start + 1);`

4. Local-file branch, full 200 response: replace
`res.setHeader('Content-Length', String(totalSize));`
with
```ts
setLengthIfSmall(res, totalSize);
res.setHeader('X-File-Size', String(totalSize));
```

5. Keep `Content-Range`, `Accept-Ranges`, `Content-Disposition`, `Content-Type` and the error handling exactly as they are. Don't add compression to this route, because the installer is already compressed.

**Check after deploy:**
`curl -sS -o p2p.exe -w "%{http_code} %{size_download}\n" "https://p2pchats.ai.studio/api/releases/desktop/download"`
must print `200 53436954`, and `sha256sum p2p.exe` must equal the `sha256` shown in `/api/platform/public` → `appReleases.desktop`.

Note: the p2p Android and Windows apps already handle downloads without `Content-Length`, because they use `sizeBytes` from `/api/platform/public` for the progress bar. No app update is needed for this fix.

---

## Part 2 (important): the same bug breaks chat files bigger than 32 MB

`GET /api/attachments/:attachmentId/download` in `server/routes.ts` has the same problem. The website, the Android app and the Windows app all download a chat file with one GET. Any chat file **above 32 MB** (photos/videos/documents, the 100–5000 MB feature) will get the same Cloud Run 500. Fix it the same way:

1. Move the `MAX_FIXED_LENGTH_BYTES` + `setLengthIfSmall()` helper into a small shared file (e.g. `server/httpLimits.ts`) and export it. Import it in `appReleases.ts`, `routes.ts` and `translate.ts`.

2. In the attachments download route, B2 branch: replace
```ts
const contentLen = b2Res.headers.get('content-length');
if (contentLen) res.setHeader('Content-Length', contentLen);
```
with
```ts
setLengthIfSmall(res, b2Res.headers.get('content-length'));
```

3. Same route, local-file branch at the end: replace `res.sendFile(resolved);`, because sendFile always sets Content-Length, with:
```ts
const size = fs.statSync(resolved).size;
setLengthIfSmall(res, size);
res.setHeader('X-File-Size', String(size));
const stream = fs.createReadStream(resolved);
stream.on('error', () => { if (!res.headersSent) res.status(500).end(); else res.end(); });
res.on('close', () => stream.destroy());
stream.pipe(res);
```

4. `server/translate.ts`, translated EPUB download: wherever it does `res.setHeader('Content-Length', String(stat.size)); res.sendFile(outPath);`, use the same createReadStream + `setLengthIfSmall` pattern. Where it does `res.setHeader('Content-Length', String(buf.length)); res.send(buf);`, replace the Content-Length line with `setLengthIfSmall(res, buf.length);`.

**Check:** send yourself a 60 MB file in a chat and download it on the website. It must finish, not fail at 0%.
