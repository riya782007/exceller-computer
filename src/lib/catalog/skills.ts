/**
 * Skill tags for field units.
 *
 * A fixed list rather than free text, because "motherboard" and "mother board" and
 * "chip level" typed by three different people would make skill matching useless. Kept
 * in the application rather than a database enum so that adding a tag is a one-line
 * change, not a migration — the fault taxonomy of a repair shop moves every time a new
 * device generation arrives.
 *
 * The tags are the ones that actually change who gets sent, not a full service list.
 * Anyone can swap a RAM stick; almost nobody can reball a GPU.
 */

export interface SkillOption {
  /** Stored in `profiles.skills`. Never change a value once it is in use. */
  value: string
  label: string
  /** Why this tag affects dispatch, shown as help text in the console. */
  note: string
}

export const SKILL_OPTIONS: SkillOption[] = [
  {
    value: 'screen',
    label: 'Screen & display',
    note: 'Panel and hinge replacement, backlight and flex cable faults.',
  },
  {
    value: 'keyboard_trackpad',
    label: 'Keyboard & trackpad',
    note: 'Keyboard, palmrest and trackpad replacement.',
  },
  {
    value: 'battery_charging',
    label: 'Battery & charging',
    note: 'Battery, DC jack and charging circuit faults.',
  },
  {
    value: 'storage_upgrade',
    label: 'Storage & RAM',
    note: 'SSD and memory upgrades, cloning an existing install.',
  },
  {
    value: 'os_software',
    label: 'OS & software',
    note: 'Reinstalls, driver and boot problems, virus removal.',
  },
  {
    value: 'motherboard',
    label: 'Motherboard (chip level)',
    note: 'Component-level board repair. The scarcest skill on the bench.',
  },
  {
    value: 'gpu_reball',
    label: 'GPU reball / BGA',
    note: 'Reballing and BGA rework. Needs the station and the person who can use it.',
  },
  {
    value: 'data_recovery',
    label: 'Data recovery',
    note: 'Recovering from failing drives. Time-critical and unforgiving.',
  },
  {
    value: 'desktop_assembly',
    label: 'Desktop & custom PC',
    note: 'Tower builds, PSU and cooling work.',
  },
  {
    value: 'printer',
    label: 'Printers',
    note: 'Inkjet and laser servicing.',
  },
]

const BY_VALUE = new Map(SKILL_OPTIONS.map((option) => [option.value, option]))

/** Every value the console is allowed to store, for validation. */
export const SKILL_VALUES: string[] = SKILL_OPTIONS.map((option) => option.value)

/**
 * A stored tag turned into something readable.
 *
 * Falls back to the raw value rather than hiding it: a tag written before the catalogue
 * changed is still real information about what somebody can do, and silently dropping it
 * from the screen would make a technician look less capable than they are.
 */
export function skillLabel(value: string): string {
  return BY_VALUE.get(value)?.label ?? value
}

export function skillLabels(values: string[] | null | undefined): string[] {
  return (values ?? []).map(skillLabel)
}
