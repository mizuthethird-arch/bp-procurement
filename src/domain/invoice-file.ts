export const INVOICE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'] as const;

export type InvoiceType = (typeof INVOICE_TYPES)[number];

/** The biggest invoice file, in bytes. */
export const MAX_INVOICE_BYTES = 8 * 1024 * 1024;

/** How long a signed URL works, in seconds. */
export const SIGNED_URL_SECONDS = 600;

/** The width of the stored copy of a photo. */
export const PHOTO_WIDTH = 2000;

const SIGNATURES: Record<InvoiceType, (bytes: Buffer) => boolean> = {
  'image/jpeg': (bytes) => bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/png': (bytes) => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/webp': (bytes) =>
    bytes.subarray(0, 4).equals(Buffer.from('RIFF')) && bytes.subarray(8, 12).equals(Buffer.from('WEBP')),
  'application/pdf': (bytes) => bytes.subarray(0, 5).equals(Buffer.from('%PDF-')),
};

/** True when the first bytes are the signature of the type the upload claims. */
export const matchesType = (type: InvoiceType, bytes: Buffer): boolean => SIGNATURES[type](bytes);

/** The key of the uploaded file and of the checked copy. */
export const uploadKey = (id: string): string => `invoices/${id}/upload`;
export const fileKey = (id: string): string => `invoices/${id}/file`;
