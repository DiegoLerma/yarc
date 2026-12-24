// Unicode's CLDR: every other country prints on A4.
const LETTER_COUNTRIES = new Set(['BZ', 'CA', 'CL', 'CO', 'CR', 'GT', 'MX', 'NI', 'PA', 'PH', 'PR', 'SV', 'US', 'VE'])

export const paperUsedIn = (country: string): 'Letter' | 'A4' => (LETTER_COUNTRIES.has(country) ? 'Letter' : 'A4')
