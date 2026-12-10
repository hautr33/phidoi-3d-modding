/**
 * TGA decoder (uncompressed type 2/3 & RLE type 10/11, 16/24/32-bit)
 * and 32-bit BGRA TGA encoder for exporting modded skins back into PhiDoiLegend .obj archives.
 */

export function isTgaData(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 18) return false;
  const imageType = bytes[2];
  const bpp = bytes[16];
  const width = bytes[12] | (bytes[13] << 8);
  const height = bytes[14] | (bytes[15] << 8);
  return (
    [1, 2, 3, 9, 10, 11].includes(imageType) &&
    [8, 16, 24, 32].includes(bpp) &&
    width > 0 &&
    height > 0 &&
    width <= 8192 &&
    height <= 8192
  );
}

export function decodeTga(bytes: Uint8Array): ImageData {
  const idLen = bytes[0];
  const colorMapType = bytes[1];
  const imageType = bytes[2];
  const cmapLength = bytes[5] | (bytes[6] << 8);
  const cmapDepth = bytes[7];
  const width = bytes[12] | (bytes[13] << 8);
  const height = bytes[14] | (bytes[15] << 8);
  const bpp = bytes[16];
  const descriptor = bytes[17];
  const topOrigin = (descriptor & 0x20) !== 0;

  let offset = 18 + idLen;
  if (colorMapType === 1) {
    offset += cmapLength * Math.ceil(cmapDepth / 8);
  }

  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);
  const bytesPerPixel = Math.ceil(bpp / 8);

  const writePixel = (dstIdx: number, srcOff: number) => {
    const out = dstIdx * 4;
    if (bpp === 32) {
      rgba[out] = bytes[srcOff + 2];
      rgba[out + 1] = bytes[srcOff + 1];
      rgba[out + 2] = bytes[srcOff];
      rgba[out + 3] = bytes[srcOff + 3];
    } else if (bpp === 24) {
      rgba[out] = bytes[srcOff + 2];
      rgba[out + 1] = bytes[srcOff + 1];
      rgba[out + 2] = bytes[srcOff];
      rgba[out + 3] = 255;
    } else if (bpp === 16) {
      const val = bytes[srcOff] | (bytes[srcOff + 1] << 8);
      rgba[out] = ((val >> 10) & 0x1f) * 8;
      rgba[out + 1] = ((val >> 5) & 0x1f) * 8;
      rgba[out + 2] = (val & 0x1f) * 8;
      rgba[out + 3] = val & 0x8000 ? 255 : 255;
    } else {
      const g = bytes[srcOff];
      rgba[out] = g;
      rgba[out + 1] = g;
      rgba[out + 2] = g;
      rgba[out + 3] = 255;
    }
  };

  if (imageType === 2 || imageType === 3) {
    for (let i = 0; i < pixelCount; i++) {
      if (offset + bytesPerPixel > bytes.byteLength) break;
      writePixel(i, offset);
      offset += bytesPerPixel;
    }
  } else if (imageType === 10 || imageType === 11) {
    let i = 0;
    while (i < pixelCount && offset < bytes.byteLength) {
      const header = bytes[offset++];
      const count = (header & 0x7f) + 1;
      if (header & 0x80) {
        for (let k = 0; k < count && i < pixelCount; k++, i++) {
          writePixel(i, offset);
        }
        offset += bytesPerPixel;
      } else {
        for (let k = 0; k < count && i < pixelCount; k++, i++) {
          writePixel(i, offset);
          offset += bytesPerPixel;
        }
      }
    }
  } else {
    throw new Error(`Unsupported TGA imageType: ${imageType}`);
  }

  if (!topOrigin) {
    // Flip vertically
    const rowBytes = width * 4;
    const tmp = new Uint8ClampedArray(rowBytes);
    for (let y = 0; y < Math.floor(height / 2); y++) {
      const top = y * rowBytes;
      const bot = (height - 1 - y) * rowBytes;
      tmp.set(rgba.subarray(top, top + rowBytes));
      rgba.set(rgba.subarray(bot, bot + rowBytes), top);
      rgba.set(tmp, bot);
    }
  }

  return new ImageData(rgba, width, height);
}

/**
 * Encode ImageData into an uncompressed 32-bit BGRA TGA (top-down origin),
 * compatible with DirectX 9 / D3DXCreateTextureFromFileInMemory in Phi Đội.
 */
export function encodeTga32(img: ImageData): Uint8Array {
  const { width, height, data } = img;
  const pixelCount = width * height;
  const out = new Uint8Array(18 + pixelCount * 4);

  out[2] = 2; // Uncompressed true-color
  out[12] = width & 0xff;
  out[13] = (width >> 8) & 0xff;
  out[14] = height & 0xff;
  out[15] = (height >> 8) & 0xff;
  out[16] = 32; // 32 bpp
  out[17] = 0x28; // top-left origin + 8 alpha bits

  let p = 18;
  for (let i = 0; i < data.length; i += 4) {
    out[p++] = data[i + 2]; // B
    out[p++] = data[i + 1]; // G
    out[p++] = data[i];     // R
    out[p++] = data[i + 3]; // A
  }
  return out;
}
