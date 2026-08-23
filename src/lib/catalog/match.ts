import { SERVICES, type DeviceType, type ServiceItem } from './services'

/**
 * Maps what a customer actually says to a catalogued service.
 *
 * Exeller's customers write in English, Hindi and Roman-script Hinglish, often in
 * one sentence ("screen toot gaya hai, display flicker kar raha"). Matching only
 * on the English catalog terms missed most of them, so each service carries
 * additional signal words in all three.
 *
 * Shared by the visitor agent's `lookup_services` tool and the offer
 * recommendation strip. It lives here rather than in either caller because a
 * second copy of this table would drift, and a drifted table means the agent
 * quotes one service while the page recommends another.
 */
const MULTILINGUAL_SIGNALS: Record<string, string[]> = {
  'laptop-screen-replacement': ['screen', 'display', 'crack', 'flicker', 'line', 'स्क्रीन', 'डिस्प्ले', 'टूटी', 'toot'],
  'laptop-battery-replacement': ['battery', 'charge', 'charging', 'swollen', 'बैटरी', 'चार्ज', 'फूल', 'phool'],
  'laptop-charging-port-repair': ['charging port', 'charger', 'charge', 'चार्जर', 'चार्जिंग'],
  'laptop-keyboard-replacement': ['keyboard', 'key', 'कीबोर्ड', 'पानी'],
  'laptop-hinge-repair': ['hinge', 'lid', 'body crack', 'हिंज'],
  'laptop-motherboard-repair': ['motherboard', 'mainboard', 'no power', 'no boot', 'liquid', 'मदरबोर्ड', 'चालू नहीं', 'पानी'],
  'ssd-upgrade': ['ssd', 'slow', 'speed', 'hang', 'storage', 'धीमा', 'स्लो'],
  'ram-upgrade': ['ram', 'memory', 'browser tabs', 'रैम', 'मेमोरी'],
  'os-install-virus-removal': ['virus', 'malware', 'windows', 'os', 'वायरस', 'पॉपअप'],
  'data-recovery': ['data', 'file', 'recovery', 'drive', 'डेटा', 'फाइल', 'रिकवरी'],
  'corporate-it-amc': ['amc', 'office', 'business', 'corporate', 'ऑफिस', 'कंपनी'],
  'custom-pc-build': ['gaming pc', 'custom pc', 'workstation', 'गेमिंग', 'पीसी'],
}

/**
 * Signals that the device may be dangerous to keep using. Surfaced separately
 * because the right response is "stop using it and come in", not a price band —
 * a swelling lithium cell is a fire risk, not a quote opportunity.
 */
const HAZARD_SIGNALS = [
  'swollen', 'swelling', 'bulging', 'burning smell', 'burnt', 'smoke', 'smoking',
  'spark', 'sparking', 'shock', 'overheat', 'very hot', 'water', 'liquid', 'spilled', 'spill',
  'फूल', 'phool', 'जल', 'धुआं', 'पानी', 'garam', 'गरम',
]

export interface ServiceMatch {
  service: ServiceItem
  /** How many distinct signals matched — used only to order results. */
  score: number
}

function normalise(text: string): string {
  return text.toLocaleLowerCase('en-IN')
}

/**
 * Ranked service matches for a free-text fault description.
 *
 * Ordered by how many signals matched, so "laptop screen cracked and battery not
 * charging" puts both forward with the stronger match first, rather than
 * whichever happens to come first in the catalog.
 */
export function matchServices(text: string, deviceType?: DeviceType | null): ServiceMatch[] {
  const normalised = normalise(text)
  if (normalised.trim().length === 0) return []

  const matches: ServiceMatch[] = []

  for (const service of SERVICES) {
    if (deviceType && !service.deviceTypes.includes(deviceType)) continue

    const terms = [
      service.name,
      service.slug.replace(/-/g, ' '),
      ...service.symptoms,
      ...(MULTILINGUAL_SIGNALS[service.slug] ?? []),
    ]

    const hits = new Set<string>()
    for (const term of terms) {
      const needle = normalise(term)
      if (needle.length >= 2 && normalised.includes(needle)) hits.add(needle)
    }

    if (hits.size > 0) matches.push({ service, score: hits.size })
  }

  return matches.sort((a, b) => b.score - a.score)
}

/** Convenience wrapper for callers that only need the services. */
export function matchedServices(text: string, deviceType?: DeviceType | null): ServiceItem[] {
  return matchServices(text, deviceType).map((match) => match.service)
}

/** True when the description suggests the device is unsafe to keep using. */
export function looksHazardous(text: string): boolean {
  const normalised = normalise(text)
  return HAZARD_SIGNALS.some((signal) => normalised.includes(normalise(signal)))
}
