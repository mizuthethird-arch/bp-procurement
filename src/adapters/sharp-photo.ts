import sharp from 'sharp';
import { PHOTO_WIDTH } from '../domain/invoice-file.js';
import type { CleanPhoto } from '../ports/invoice-files.js';

/** Turns a photo into a WebP copy with sharp, which drops the metadata of the original. */
export const cleanPhoto: CleanPhoto = async (bytes) => {
  try {
    return await sharp(bytes).rotate().resize({ width: PHOTO_WIDTH, withoutEnlargement: true }).webp().toBuffer();
  } catch {
    return null;
  }
};
