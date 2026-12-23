import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeS3 {
  url: string;
  files: Map<string, Buffer>;
  requests: { method: string; url: string }[];
  stop(): Promise<void>;
}

const bodyOf = async (req: IncomingMessage): Promise<Buffer> => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

/** A small S3 server in memory: path-style PUT, GET and DeleteObjects, enough to test the storage adapter. */
export async function startFakeS3(bucket: string): Promise<FakeS3> {
  const files = new Map<string, Buffer>();
  const requests: FakeS3['requests'] = [];
  const prefix = `/${bucket}/`;
  const server: Server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? '/', 'http://fake');
      requests.push({ method: String(req.method), url: req.url ?? '' });
      const key = decodeURIComponent(url.pathname.slice(prefix.length));
      const body = await bodyOf(req);
      if (req.method === 'POST' && url.searchParams.has('delete')) {
        for (const match of body.toString().matchAll(/<Key>([^<]*)<\/Key>/g)) files.delete(match[1] as string);
        res.writeHead(200, { 'content-type': 'application/xml' }).end('<DeleteResult></DeleteResult>');
        return;
      }
      if (req.method === 'PUT') {
        files.set(key, body);
        res.writeHead(200, { etag: '"fake"' }).end();
        return;
      }
      const found = files.get(key);
      if (found === undefined) {
        res
          .writeHead(404, { 'content-type': 'application/xml' })
          .end('<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>');
        return;
      }
      res.writeHead(200, { 'content-length': found.length }).end(found);
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    files,
    requests,
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}
