import { describe, expect, it } from 'vitest'
import { isShareLive, osmEmbedUrl, osmPinUrl, pingAgeLabel } from '@/lib/geo/live-map'

describe('isShareLive', () => {
  it('is live only while the window is in the future', () => {
    const now = Date.parse('2026-08-24T10:00:00.000Z')
    expect(isShareLive('2026-08-24T10:01:00.000Z', now)).toBe(true)
    expect(isShareLive('2026-08-24T09:59:00.000Z', now)).toBe(false)
    expect(isShareLive(null, now)).toBe(false)
    expect(isShareLive('not-a-date', now)).toBe(false)
  })
})

describe('pingAgeLabel', () => {
  it('uses words a customer can act on', () => {
    const now = Date.parse('2026-08-24T10:00:00.000Z')
    expect(pingAgeLabel('2026-08-24T09:59:55.000Z', now)).toBe('just now')
    expect(pingAgeLabel('2026-08-24T09:59:20.000Z', now)).toBe('40 seconds ago')
    expect(pingAgeLabel('2026-08-24T09:58:00.000Z', now)).toBe('2 minutes ago')
  })
})

describe('osm urls', () => {
  it('embed a pin without an API key', () => {
    const url = osmEmbedUrl({ latitude: 28.6193, longitude: 77.0331 })
    expect(url.startsWith('https://www.openstreetmap.org/export/embed.html?')).toBe(true)
    expect(url).toContain('marker=28.6193%2C77.0331')
    expect(url).not.toMatch(/key=/i)
  })

  it('open the same pin on OSM itself', () => {
    const url = osmPinUrl({ latitude: 28.6193, longitude: 77.0331 })
    expect(url).toContain('mlat=28.6193')
    expect(url).toContain('mlon=77.0331')
  })
})
