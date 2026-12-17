declare module '*.module.css' {
  const classes: Record<string, string>
  export default classes
}

declare module '*.webp' {
  export const mimeType: string
  export const base64: string
}
