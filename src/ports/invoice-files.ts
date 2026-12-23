/** Where the invoice files live: a private S3 bucket in the platform. */
export interface FileStorage {
  /** A path on the host of the panel that takes one PUT of a file of this type and size until the seconds pass. */
  signUpload(key: string, type: string, bytes: number, seconds: number): Promise<string>;
  /** A path on the host of the panel that downloads the file until the seconds pass. */
  signDownload(key: string, seconds: number): Promise<string>;
  /** The bytes of a file, or null when there is no such file. */
  read(key: string): Promise<Buffer | null>;
  write(key: string, bytes: Buffer, type: string): Promise<void>;
  /** Removes the files. A file that does not exist is not an error. */
  remove(keys: string[]): Promise<void>;
}

/** Makes the stored copy of a photo, without its metadata. Null when the bytes are not an image. */
export type CleanPhoto = (bytes: Buffer) => Promise<Buffer | null>;

/** How sure the reading of each field is, from 0 to 100. Null when the provider does not say. */
export interface InvoiceConfidence {
  supplier_name: number | null;
  invoice_number: number | null;
  issue_date: number | null;
  total_cents: number | null;
}

export interface ReadInvoice {
  supplier_name: string;
  invoice_number: string;
  issue_date: string;
  total_cents: number;
  confidence: InvoiceConfidence;
  lines: { description: string; quantity_milli: number; unit_price_cents: number; confidence: number | null }[];
}

/** Reads the data of an invoice from its file. Rejects when the provider fails or cannot read it. */
export interface Ocr {
  read(file: { bytes: Buffer; type: string }): Promise<ReadInvoice>;
}
