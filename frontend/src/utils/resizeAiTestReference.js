export async function resizeAiTestReference(file, maxSide = 510) {
  if (!(file instanceof File)) throw new Error('Vui lòng chọn một ảnh tham khảo.');
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Ảnh tham khảo cần ở định dạng JPG, PNG hoặc WEBP.');
  }
  if (file.size > 5 * 1024 * 1024) throw new Error('Ảnh tham khảo tối đa 5MB.');
  if (typeof createImageBitmap !== 'function') throw new Error('Trình duyệt hiện tại không hỗ trợ thu nhỏ ảnh thử nghiệm.');

  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, maxSide / bitmap.width, maxSide / bitmap.height);
    const width = Math.max(1, Math.floor(bitmap.width * scale));
    const height = Math.max(1, Math.floor(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('Không thể xử lý ảnh trên trình duyệt này.');
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise((resolve, reject) => {
      canvas.toBlob((value) => value ? resolve(value) : reject(new Error('Không thể chuyển ảnh tham khảo.')), 'image/jpeg', 0.88);
    });
    if (width >= 512 || height >= 512) throw new Error('Ảnh thử nghiệm phải nhỏ hơn 512×512 pixel.');
    return new File([blob], 'ai-reference.jpg', { type: 'image/jpeg', lastModified: Date.now() });
  } finally {
    bitmap.close?.();
  }
}
