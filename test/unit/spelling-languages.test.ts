import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spellingLanguages } from '../../src/main/core/spelling-languages.ts'

const DICTIONARIES = ['de', 'de-DE', 'en', 'en-GB', 'en-US', 'es', 'es-ES', 'nl', 'pl', 'pt-BR']

test('spelling is checked in the computer’s languages, by region where there is a dictionary for it', () => {
  assert.deepEqual(spellingLanguages(['nl-NL', 'en-US'], DICTIONARIES), ['nl', 'en-US'])
  assert.deepEqual(spellingLanguages(['de-AT', 'en-IE'], DICTIONARIES), ['de', 'en'])
  assert.deepEqual(spellingLanguages(['pt-BR'], DICTIONARIES), ['pt-BR'])
})

test('two regions of a language share its one dictionary', () => {
  assert.deepEqual(spellingLanguages(['es-CO', 'es-PE'], DICTIONARIES), ['es'])
})

test('a language without a dictionary is left out', () => {
  assert.deepEqual(spellingLanguages(['ja-JP', 'pl-PL'], DICTIONARIES), ['pl'])
  assert.deepEqual(spellingLanguages(['ja-JP'], DICTIONARIES), [])
})
