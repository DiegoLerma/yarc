const LONGEST_TYPED_SEARCH = 100

/** What somebody wrote or got in a message rather than typed as a search: private until they choose to search for it. */
export const looksLikeAMessage = (text: string): boolean => text.length > LONGEST_TYPED_SEARCH || text.includes('://') || /[\r\n]/.test(text.trim())
