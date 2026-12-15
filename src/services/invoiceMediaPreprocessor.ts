import { createClientEntityId } from '../utils/shipmentHelpers';

export type MediaRotationDeg = 0 | 90 | 180 | 270;

export type AllowedImageMime = 'image/jpeg' | 'image/png' | 'image/webp';
export type AllowedMediaMime = AllowedImageMime | 'application/pdf';

export interface StagedMediaItem {
  id: string;
  fileName: string;
  kind: 'image' | 'pdf';
  mimeType: AllowedMediaMime;
  originalSizeBytes: number;
  file: File;
  /** ObjectURL в оперативной памяти (только для превью изображений; обязательно освобождать). */
  previewUrl: string | null;
  rotationDeg: MediaRotationDeg;
  pageCount: number;
}

export interface PreparedMediaPayload {
  fileName: string;
  mimeType: AllowedMediaMime;
  dataBase64: string;
  pageOrder: number;
  byteLength: number;
  pageCount: number;
}

export const MEDIA_PREP_LIMITS = {
  maxPhotos: 10,
  maxPdfFiles: 2,
  maxPdfBytes: 12 * 1024 * 1024, // 12 МБ
  maxPdfPages: 15,
  maxTotalDecodedBytes: 14 * 1024 * 1024, // 14 МБ
  maxImageSidePx: 1800,
  jpegQuality: 0.82,
} as const;

export function formatBytesRu(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 Б';
  if (bytes < 1024) return `${Math.round(bytes)} Б`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1)} КБ`;
  return `${(kb / 1024).toFixed(2)} МБ`;
}

/**
 * Определяет MIME-тип файла по file.type и расширению имени (важно для Android Chrome).
 */
export function detectAllowedMediaMime(file: File): AllowedMediaMime | null {
  const type = (file.type || '').toLowerCase().trim();
  if (type === 'image/jpeg' || type === 'image/jpg') return 'image/jpeg';
  if (type === 'image/png') return 'image/png';
  if (type === 'image/webp') return 'image/webp';
  if (type === 'application/pdf') return 'application/pdf';

  const name = (file.name || '').toLowerCase();
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg';
  if (name.endsWith('.png')) return 'image/png';
  if (name.endsWith('.webp')) return 'image/webp';
  if (name.endsWith('.pdf')) return 'application/pdf';

  return null;
}

/**
 * Преобразует Uint8Array в latin1-строку чанками (безопасно для больших PDF на Android Chrome).
 */
function bytesToLatin1(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let chunk = '';
    for (let j = 0; j < slice.length; j++) {
      chunk += String.fromCharCode(slice[j]);
    }
    parts.push(chunk);
  }
  return parts.join('');
}

/**
 * Проверяет сигнатуру %PDF- в первых 1024 байтах.
 */
export function isPdfBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const head = bytesToLatin1(bytes.subarray(0, Math.min(bytes.length, 1024)));
  return head.includes('%PDF-');
}

/**
 * Оценивает число страниц PDF на клиенте до отправки на сервер.
 */
export function countPdfPagesFromBytes(bytes: Uint8Array): number {
  const latin1 = bytesToLatin1(bytes);
  const pageMatches = latin1.match(/\/Type\s*\/Page(?![sA-Za-z0-9])/g);
  const directCount = pageMatches ? pageMatches.length : 0;

  let maxTreeCount = 0;
  const pagesTreeRegex = /\/Type\s*\/Pages\b[\s\S]{0,400}?\/Count\s+(\d+)/g;
  let match: RegExpExecArray | null = pagesTreeRegex.exec(latin1);
  while (match !== null) {
    const countVal = Number(match[1]);
    if (Number.isInteger(countVal) && countVal > maxTreeCount) {
      maxTreeCount = countVal;
    }
    match = pagesTreeRegex.exec(latin1);
  }

  return Math.max(directCount, maxTreeCount, 1);
}

/**
 * Проверяет PDF до добавления в очередь: сигнатура, размер <= 12 МБ, страниц <= 15.
 */
export async function inspectPdfFile(
  file: File
): Promise<{ pageCount: number; byteLength: number }> {
  if (file.size > MEDIA_PREP_LIMITS.maxPdfBytes) {
    throw new Error(
      `PDF «${file.name}» (${formatBytesRu(file.size)}) превышает лимит 12 МБ.`
    );
  }
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (!isPdfBytes(bytes)) {
    throw new Error(`Файл «${file.name}» не является корректным PDF-документом.`);
  }
  const pageCount = countPdfPagesFromBytes(bytes);
  if (pageCount > MEDIA_PREP_LIMITS.maxPdfPages) {
    throw new Error(
      `В PDF «${file.name}» обнаружено ${pageCount} стр. Максимум за одну отправку — ${MEDIA_PREP_LIMITS.maxPdfPages} стр.`
    );
  }
  return { pageCount, byteLength: bytes.length };
}

/**
 * Валидирует и подготавливает выбранные файлы для добавления в RAM-очередь страниц.
 */
export async function stageMediaFiles(
  selectedFiles: File[],
  existingItems: StagedMediaItem[]
): Promise<{ added: StagedMediaItem[]; errors: string[] }> {
  const added: StagedMediaItem[] = [];
  const errors: string[] = [];

  let currentPhotos = existingItems.filter((i) => i.kind === 'image').length;
  let currentPdfs = existingItems.filter((i) => i.kind === 'pdf').length;
  let currentPdfPages = existingItems
    .filter((i) => i.kind === 'pdf')
    .reduce((sum, i) => sum + i.pageCount, 0);

  for (const file of selectedFiles) {
    const mime = detectAllowedMediaMime(file);
    if (!mime) {
      errors.push(
        `Файл «${file.name}» не поддерживается. Выберите фото (JPEG, PNG, WebP) или PDF.`
      );
      continue;
    }

    if (mime === 'application/pdf') {
      if (currentPdfs >= MEDIA_PREP_LIMITS.maxPdfFiles) {
        errors.push(
          `Можно добавить не более ${MEDIA_PREP_LIMITS.maxPdfFiles} PDF-файлов за одну отправку.`
        );
        continue;
      }
      try {
        const info = await inspectPdfFile(file);
        if (currentPdfPages + info.pageCount > MEDIA_PREP_LIMITS.maxPdfPages) {
          errors.push(
            `Добавление «${file.name}» (${info.pageCount} стр.) превысит лимит ${MEDIA_PREP_LIMITS.maxPdfPages} стр. PDF.`
          );
          continue;
        }
        currentPdfs += 1;
        currentPdfPages += info.pageCount;
        added.push({
          id: createClientEntityId(),
          fileName: file.name || `invoice-${currentPdfs}.pdf`,
          kind: 'pdf',
          mimeType: 'application/pdf',
          originalSizeBytes: file.size,
          file,
          previewUrl: null,
          rotationDeg: 0,
          pageCount: info.pageCount,
        });
      } catch (err) {
        errors.push(err instanceof Error ? err.message : `Не удалось проверить PDF «${file.name}».`);
      }
      continue;
    }

    if (currentPhotos >= MEDIA_PREP_LIMITS.maxPhotos) {
      errors.push(
        `Можно загрузить не более ${MEDIA_PREP_LIMITS.maxPhotos} фотографий за одну отправку.`
      );
      continue;
    }

    currentPhotos += 1;
    const previewUrl =
      typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(file)
        : null;

    added.push({
      id: createClientEntityId(),
      fileName: file.name || `photo-${currentPhotos}.jpg`,
      kind: 'image',
      mimeType: mime,
      originalSizeBytes: file.size,
      file,
      previewUrl,
      rotationDeg: 0,
      pageCount: 1,
    });
  }

  return { added, errors };
}

export function revokeStagedPreviewUrls(items: StagedMediaItem[]): void {
  if (typeof URL === 'undefined' || typeof URL.revokeObjectURL !== 'function') {
    return;
  }
  for (const item of items) {
    if (item.previewUrl) {
      try {
        URL.revokeObjectURL(item.previewUrl);
      } catch {
        // Игнорируем уже освобождённые URL
      }
    }
  }
}

/**
 * Кодирует ArrayBuffer в base64 по чанкам без риска переполнения стека на мобильных браузерах.
 */
export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    let chunk = '';
    for (let j = 0; j < slice.length; j++) {
      chunk += String.fromCharCode(slice[j]);
    }
    binary += chunk;
  }
  return btoa(binary);
}

interface DecodedImageSource {
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}

async function decodeImageForCanvas(blob: Blob): Promise<DecodedImageSource> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return {
      source: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup: () => {
        try {
          bitmap.close();
        } catch {
          // ignore
        }
      },
    };
  }

  // Fallback через HTMLImageElement
  const objUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Не удалось декодировать изображение.'));
      el.src = objUrl;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => {
        URL.revokeObjectURL(objUrl);
      },
    };
  } catch (err) {
    URL.revokeObjectURL(objUrl);
    throw err;
  }
}

/**
 * Последовательно масштабирует и поворачивает одно фото на временном <canvas>,
 * сразу освобождая ImageBitmap и память canvas (защита от OOM на Android Chrome).
 */
export async function prepareImageForOcr(
  blob: Blob,
  rotationDeg: MediaRotationDeg = 0,
  maxSidePx: number = MEDIA_PREP_LIMITS.maxImageSidePx,
  quality: number = MEDIA_PREP_LIMITS.jpegQuality
): Promise<{ blob: Blob; mimeType: 'image/jpeg'; width: number; height: number }> {
  if (typeof document === 'undefined') {
    // В среде без DOM возвращаем исходный Blob (используется только в Node-тестах)
    return { blob, mimeType: 'image/jpeg', width: 0, height: 0 };
  }

  const decoded = await decodeImageForCanvas(blob);
  const canvas = document.createElement('canvas');

  try {
    const srcW = decoded.width;
    const srcH = decoded.height;
    const longest = Math.max(srcW, srcH, 1);
    const scale = longest > maxSidePx ? maxSidePx / longest : 1;

    const scaledW = Math.max(1, Math.round(srcW * scale));
    const scaledH = Math.max(1, Math.round(srcH * scale));
    const rotated = rotationDeg === 90 || rotationDeg === 270;

    canvas.width = rotated ? scaledH : scaledW;
    canvas.height = rotated ? scaledW : scaledH;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Браузер не смог выделить 2D-контекст для сжатия фото.');
    }

    // Белый фон, чтобы прозрачные PNG/WebP оставались читаемыми в JPEG
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    if (rotationDeg !== 0) {
      ctx.rotate((rotationDeg * Math.PI) / 180);
    }
    ctx.drawImage(decoded.source, -scaledW / 2, -scaledH / 2, scaledW, scaledH);
    ctx.restore();

    const outBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) {
            resolve(result);
          } else {
            reject(new Error('Не удалось закодировать сжатое изображение в JPEG.'));
          }
        },
        'image/jpeg',
        quality
      );
    });

    return {
      blob: outBlob,
      mimeType: 'image/jpeg',
      width: canvas.width,
      height: canvas.height,
    };
  } finally {
    decoded.cleanup();
    // Явно сбрасываем буфер canvas для немедленного освобождения памяти на Android
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Подготавливает все файлы очереди строго последовательно (по одному),
 * контролируя суммарный размер декодированных данных <= 14 МБ.
 */
export async function prepareStagedFilesSequentially(
  items: StagedMediaItem[],
  onProgress?: (current: number, total: number) => void,
  signal?: AbortSignal
): Promise<{
  files: PreparedMediaPayload[];
  totalDecodedBytes: number;
  totalPages: number;
}> {
  if (items.length === 0) {
    throw new Error('Добавьте хотя бы одно фото или PDF-файл.');
  }

  const photosCount = items.filter((i) => i.kind === 'image').length;
  if (photosCount > MEDIA_PREP_LIMITS.maxPhotos) {
    throw new Error(`Максимум ${MEDIA_PREP_LIMITS.maxPhotos} фото за одну отправку.`);
  }

  const pdfItems = items.filter((i) => i.kind === 'pdf');
  if (pdfItems.length > MEDIA_PREP_LIMITS.maxPdfFiles) {
    throw new Error(`Максимум ${MEDIA_PREP_LIMITS.maxPdfFiles} PDF-файлов за одну отправку.`);
  }

  const totalPdfPages = pdfItems.reduce((sum, i) => sum + i.pageCount, 0);
  if (totalPdfPages > MEDIA_PREP_LIMITS.maxPdfPages) {
    throw new Error(`Превышен лимит страниц PDF (${totalPdfPages} из ${MEDIA_PREP_LIMITS.maxPdfPages}).`);
  }

  const prepared: PreparedMediaPayload[] = [];
  let totalDecodedBytes = 0;
  let totalPages = 0;

  for (let idx = 0; idx < items.length; idx++) {
    if (signal?.aborted) {
      throw Object.assign(new Error('Подготовка файлов отменена.'), { name: 'AbortError' });
    }
    const item = items[idx];
    onProgress?.(idx + 1, items.length);

    if (item.kind === 'pdf') {
      const buf = await item.file.arrayBuffer();
      if (buf.byteLength > MEDIA_PREP_LIMITS.maxPdfBytes) {
        throw new Error(`PDF «${item.fileName}» превышает лимит 12 МБ.`);
      }
      totalDecodedBytes += buf.byteLength;
      if (totalDecodedBytes > MEDIA_PREP_LIMITS.maxTotalDecodedBytes) {
        throw new Error(
          'Общий размер выбранных файлов превышает 14 МБ. Удалите лишние страницы или разделите отправку.'
        );
      }
      totalPages += item.pageCount;
      prepared.push({
        fileName: item.fileName,
        mimeType: 'application/pdf',
        dataBase64: arrayBufferToBase64(buf),
        pageOrder: idx + 1,
        byteLength: buf.byteLength,
        pageCount: item.pageCount,
      });
    } else {
      let outBlob: Blob = item.file;
      let outMime: AllowedMediaMime = item.mimeType;

      if (typeof document !== 'undefined') {
        const compressed = await prepareImageForOcr(
          item.file,
          item.rotationDeg,
          MEDIA_PREP_LIMITS.maxImageSidePx,
          MEDIA_PREP_LIMITS.jpegQuality
        );
        outBlob = compressed.blob;
        outMime = compressed.mimeType;
      }

      const buf = await outBlob.arrayBuffer();
      totalDecodedBytes += buf.byteLength;
      if (totalDecodedBytes > MEDIA_PREP_LIMITS.maxTotalDecodedBytes) {
        throw new Error(
          'Общий размер сжатых файлов превышает 14 МБ. Отправьте документ частями (меньше страниц за раз).'
        );
      }
      totalPages += 1;
      const safeName =
        outMime === 'image/jpeg' && !/\.jpe?g$/i.test(item.fileName)
          ? `${item.fileName.replace(/\.[^.]+$/, '')}.jpg`
          : item.fileName;

      prepared.push({
        fileName: safeName,
        mimeType: outMime,
        dataBase64: arrayBufferToBase64(buf),
        pageOrder: idx + 1,
        byteLength: buf.byteLength,
        pageCount: 1,
      });
    }
  }

  return { files: prepared, totalDecodedBytes, totalPages };
}
