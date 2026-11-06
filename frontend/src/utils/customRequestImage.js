export function isSelectedAiCustomRequestImage(imageUrl) {
  const filename = String(imageUrl || '').split(/[?#]/, 1)[0].split('/').pop()
  return /^ai-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpe?g|webp)$/i.test(filename)
}
