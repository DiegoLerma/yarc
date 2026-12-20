// Who a release thanks (scripts/changelog.mjs): people outside the project who wrote some of it.
// Never the repo owner, a bot or an AI tool.

const NOT_A_PERSON =
  /\[bot\]|^app\/|\bbot\b|dependabot|claude|anthropic|copilot|codex|openai|chatgpt|codeium|windsurf|tabnine|aider|cursor[- ]?agent|devin[- ]ai|google-labs-jules|gemini[- ](code|cli)|sweep[- ]ai|amazon[- ]?q\b/i

/**
 * @param {string | undefined} login
 * @param {string} owner
 */
export const isOutsidePerson = (login, owner) => Boolean(login) && login.toLowerCase() !== owner.toLowerCase() && !NOT_A_PERSON.test(login)

// Only GitHub's own noreply address names an account: "<id>+<login>@users.noreply.github.com".
const NAMES_AN_ACCOUNT = /^(.*)<\d+\+([a-z\d](?:[a-z\d-]*[a-z\d])?)@users\.noreply\.github\.com>$/i

/**
 * Each account once, however its login is capitalised; the first spelling stays.
 * @param {string[]} logins
 * @returns {string[]}
 */
export function oncePerAccount(logins) {
  const lowered = logins.map((login) => login.toLowerCase())
  return logins.filter((_login, index) => lowered.indexOf(lowered[index]) === index)
}

/**
 * The GitHub logins among a commit's "Co-authored-by" values ("Name <address>").
 * @param {string[]} coAuthors
 * @returns {string[]}
 */
export function coAuthorLogins(coAuthors) {
  return coAuthors
    .map((coAuthor) => NAMES_AN_ACCOUNT.exec(coAuthor.trim()))
    .filter((named) => named && !NOT_A_PERSON.test(named[1]))
    .map((named) => named[2])
}
