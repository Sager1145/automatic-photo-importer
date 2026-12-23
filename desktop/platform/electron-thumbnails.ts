import { nativeImage } from 'electron';
import { fitWithin, type NativeDecoder } from './thumbnails';

/** The app's own picture decoder (Electron's nativeImage), for Windows and Linux where thumbnails.ts has no
 * system decoders of its own. Kept apart from thumbnails.ts so that module stays Electron-free and testable:
 * only the Electron entry points import this. */
const jpegOf = (image: Electron.NativeImage, size: number) => {
  if (image.isEmpty()) return undefined;
  const { width, height } = image.getSize(), fit = fitWithin(width, height, size);
  return (fit ? image.resize({ ...fit, quality: 'good' }) : image).toJPEG(75);
};

/** `shell`: the system thumbnailer (Windows Explorer's: pictures, installed RAW codecs, video posters).
 * `image`: a JPEG/PNG decoded by Chromium. Each resolves undefined when it cannot. */
export const electronNativeDecoder: NativeDecoder = {
  shell: async (file, size) => jpegOf(await nativeImage.createThumbnailFromPath(file, { width: size, height: size }), size),
  image: async (file, size) => jpegOf(nativeImage.createFromPath(file), size),
};
