/** Where the invoice files live: a private S3 bucket in the platform. */
export interface FileStorage {
  /** A URL that takes one PUT of a file of this type and size until the seconds pass. */
  signUpload(key: string, type: string, bytes: number, seconds: number): Promise<string>;
  /** A URL that downloads the file until the seconds pass. */
  signDownload(key: string, seconds: number): Promise<string>;
  /** The bytes of a file, or null when there is no such file. */
  read(key: string): Promise<Buffer | null>;
  write(key: string, bytes: Buffer, type: string): Promise<void>;
  /** Removes the files. A file that does not exist is not an error. */
  remove(keys: string[]): Promise<void>;
}

/** Makes the stored copy of a photo, without its metadata. Null when the bytes are not an image. */
export type CleanPhoto = (bytes: Buffer) => Promise<Buffer | null>;

export interface ReadInvoice {
  supplier_name: string;
  invoice_number: string;
  issue_date: string;
  total_cents: number;
  lines: { description: string; quantity_milli: number; unit_price_cents: number }[];
}

/** Reads the data of an invoice from its file. Rejects when the provider fails or cannot read it. */
export interface Ocr {
  read(file: { bytes: Buffer; type: string }): Promise<ReadInvoice>;
}
