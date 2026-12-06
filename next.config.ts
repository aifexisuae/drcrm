import type { NextConfig } from 'next'

const config: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  // Statement uploads go through a server action; Vercel's request limit is 4.5 MB.
  // staleTimes: pages already visited re-open instantly from the browser's copy for 30 s (any save or action refreshes it).
  experimental: { serverActions: { bodySizeLimit: '4.4mb' }, staleTimes: { dynamic: 30, static: 180 } },
  serverExternalPackages: ['exceljs', 'ssh2', 'ssh2-sftp-client'],
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains; preload' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
        { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
      ],
    }]
  },
}
export default config
