import { DeleteObjectsCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { FileStorage } from '../ports/invoice-files.js';

export interface S3Settings {
  /** Where the service reaches the bucket, for example http://seaweedfs:8333. */
  endpoint: string;
  /** The address the signed URLs are for. The proxy of the panel serves their path with this host. */
  publicEndpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const clientFor = (settings: S3Settings, endpoint: string): S3Client =>
  new S3Client({
    endpoint,
    region: 'us-east-1',
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey },
  });

/** The signed URL without its host, so it works on whatever address the panel was opened. */
const onTheSameHost = (signed: string): string => {
  const { pathname, search } = new URL(signed);
  return pathname + search;
};

/** The invoice files on any S3 API: SeaweedFS in Part 1. */
export function createS3Storage(settings: S3Settings): FileStorage {
  const inside = clientFor(settings, settings.endpoint);
  const outside = clientFor(settings, settings.publicEndpoint);
  const { bucket } = settings;

  return {
    async signUpload(key, type, bytes, seconds) {
      const put = new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: type, ContentLength: bytes });
      return onTheSameHost(
        await getSignedUrl(outside, put, { expiresIn: seconds, signableHeaders: new Set(['content-type']) }),
      );
    },

    async signDownload(key, seconds) {
      const get = new GetObjectCommand({ Bucket: bucket, Key: key, ResponseContentDisposition: 'attachment' });
      return onTheSameHost(await getSignedUrl(outside, get, { expiresIn: seconds }));
    },

    async read(key) {
      try {
        const object = await inside.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        const body = object.Body as { transformToByteArray(): Promise<Uint8Array> };
        return Buffer.from(await body.transformToByteArray());
      } catch (error) {
        if (error instanceof Error && error.name === 'NoSuchKey') return null;
        throw error;
      }
    },

    async write(key, bytes, type) {
      await inside.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: type }));
    },

    async remove(keys) {
      if (keys.length === 0) return;
      await inside.send(
        new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.map((Key) => ({ Key })), Quiet: true } }),
      );
    },
  };
}
