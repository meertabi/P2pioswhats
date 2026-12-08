import fs from 'node:fs';
import { Readable } from 'node:stream';
import type { Response } from 'express';

// Cloud Run rejects fixed-length HTTP/1 responses above 32 MiB (HTTP 500).
// Bodies above this size are sent WITHOUT Content-Length so Node streams them
// with Transfer-Encoding: chunked, which Cloud Run allows at any size.
export const MAX_FIXED_LENGTH_BYTES = 16 * 1024 * 1024;

export function setLengthIfSmall(
  res: Response,
  length: number | string | null | undefined
): void {
  const n = typeof length === 'string' ? Number.parseInt(length, 10) : length ?? NaN;
  if (Number.isFinite(n) && n >= 0 && n <= MAX_FIXED_LENGTH_BYTES) {
    res.setHeader('Content-Length', String(n));
  }
}

export function streamFileWithoutLargeLength(
  res: Response,
  filePath: string,
  options: { size?: number; includeFileSizeHeader?: boolean } = {}
): void {
  const size = options.size ?? fs.statSync(filePath).size;
  setLengthIfSmall(res, size);
  if (options.includeFileSizeHeader) {
    res.setHeader('X-File-Size', String(size));
  }
  const stream = fs.createReadStream(filePath);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).end();
    } else {
      res.end();
    }
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

export function sendBufferWithoutLargeLength(res: Response, buf: Buffer): void {
  if (buf.length <= MAX_FIXED_LENGTH_BYTES) {
    res.setHeader('Content-Length', String(buf.length));
    res.send(buf);
    return;
  }
  res.setHeader('X-File-Size', String(buf.length));
  const stream = Readable.from(buf);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.status(500).end();
    } else {
      res.end();
    }
  });
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
