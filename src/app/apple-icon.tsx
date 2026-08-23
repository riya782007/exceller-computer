import { ImageResponse } from 'next/og'

/**
 * The home-screen icon for iPhone and iPad.
 *
 * Generated as a PNG rather than reusing the SVG in public/, because iOS ignores SVG
 * touch icons entirely — it falls back to a screenshot of the page, which looks
 * broken next to real apps. Android reads the SVG from the manifest quite happily,
 * so only Apple needs this.
 *
 * 180×180 is the size current iPhones ask for.
 */
export const runtime = 'edge'
export const size = { width: 180, height: 180 }
export const contentType = 'image/png'

export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          // iOS applies its own rounded mask, so this is a full square.
          background: 'linear-gradient(135deg, #1d4ed8 0%, #0f172a 100%)',
        }}
      >
        <svg width="120" height="120" viewBox="0 0 512 512" fill="none">
          <rect
            x="126"
            y="150"
            width="260"
            height="164"
            rx="18"
            stroke="#ffffff"
            strokeWidth="26"
            strokeLinejoin="round"
          />
          <path d="M96 350h320" stroke="#ffffff" strokeWidth="26" strokeLinecap="round" />
          <path
            d="M186 232l38 38 72-76"
            stroke="#60a5fa"
            strokeWidth="30"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
    ),
    size
  )
}
