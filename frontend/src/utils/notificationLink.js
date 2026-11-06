const hasControlCharacter = (value) => Array.from(value).some((character) => {
  const code = character.codePointAt(0)
  return code <= 32 || code === 127
})

export const isInternalNotificationPath = (value) => typeof value === 'string' && value.startsWith('/')
  && !value.startsWith('//') && !value.includes('\\') && !hasControlCharacter(value)
