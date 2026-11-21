export const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  // ▶ Play の iframe は別オリジンだが、こちらを他サイトの iframe に埋め込まれるのは防ぐ
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  // connect-src 'self' は同じオリジンの ws: にも一致する
  'Content-Security-Policy': [
    "default-src 'self'",
    "connect-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    'frame-src http://127.0.0.1:* http://localhost:*',
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
}
