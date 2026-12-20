import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { coAuthorLogins, isOutsidePerson, oncePerAccount } from '../../scripts/thanks.mjs'

const thanked = (...coAuthors: string[]) => coAuthorLogins(coAuthors).filter((login) => isOutsidePerson(login, 'yenebeb'))

describe('A release thanks the people outside the project who wrote some of it', () => {
  test("a co-author of a merge commit is thanked by the account in GitHub's noreply address", () => {
    assert.deepEqual(thanked('Ken Kuang <6948184+sykuang@users.noreply.github.com>'), ['sykuang'])
  })

  test('a person whose name resembles a tool is still thanked', () => {
    assert.deepEqual(thanked('Jules Martin <12+jules-smith@users.noreply.github.com>', 'Devin Gemini <34+cursor-fan@users.noreply.github.com>'), ['jules-smith', 'cursor-fan'])
    assert.equal(isOutsidePerson('jules-smith', 'yenebeb'), true)
  })

  test('an account named twice is thanked once, in the spelling seen first', () => {
    assert.deepEqual(oncePerAccount(['sykuang', 'other', 'SyKuang']), ['sykuang', 'other'])
  })

  test('a co-author with any other address names no account, so is not thanked', () => {
    assert.deepEqual(
      thanked('Ken Kuang <ken@example.com>', 'No Number <someone@users.noreply.github.com>', 'Not A Login <1+some_one*@users.noreply.github.com>', 'not an address at all', ''),
      []
    )
  })

  test('the repo owner is not thanked, whatever the letter case', () => {
    assert.deepEqual(thanked('Yenebeb <19833366+Yenebeb@users.noreply.github.com>'), [])
  })

  test('an AI tool or a bot is never thanked, by address, account or name', () => {
    assert.deepEqual(
      thanked(
        'Claude Fable 5.2 <noreply@anthropic.com>',
        'Claude <81847+claude@users.noreply.github.com>',
        'Copilot <175728472+Copilot@users.noreply.github.com>',
        'copilot-swe-agent[bot] <198982749+copilot-swe-agent[bot]@users.noreply.github.com>',
        'Cursor Agent <cursoragent@cursor.com>',
        'Cursor Agent <1234+someone@users.noreply.github.com>',
        'Codex <199175422+chatgpt-codex-connector[bot]@users.noreply.github.com>',
        'devin-ai-integration[bot] <158243242+devin-ai-integration[bot]@users.noreply.github.com>',
        'google-labs-jules[bot] <161369871+google-labs-jules[bot]@users.noreply.github.com>',
        'dependabot[bot] <49699333+dependabot[bot]@users.noreply.github.com>'
      ),
      []
    )
  })

  test('a PR author that is an AI tool or a bot is not an outside person', () => {
    for (const login of ['claude', 'app/copilot-swe-agent', 'dependabot', 'devin-ai-integration[bot]', 'yenebeb', undefined]) assert.equal(isOutsidePerson(login, 'yenebeb'), false)
    assert.equal(isOutsidePerson('sykuang', 'yenebeb'), true)
  })
})
