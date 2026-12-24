export interface TypedText {
  text: boolean
  password: boolean
}

// By what the user edited, never by comparing with defaultValue: React copies every letter there.
export const FIND_TYPED_TEXT = `(() => {
  const typed = { text: false, password: false }
  const lookIn = (root) => {
    for (const element of root.querySelectorAll('*')) {
      if (element.shadowRoot) lookIn(element.shadowRoot)
      if (!element.matches(':read-write')) continue
      const isField = element.matches('input, textarea')
      if (!isField && element.parentElement?.isContentEditable) continue
      const inSearchBox = element.closest('search, [role=search], [role=searchbox], [type=search], input[role=combobox]')
      if (inSearchBox) continue
      if (!(isField ? element.value : element.textContent).trim()) continue
      if (element.matches('[type=password], [autocomplete$=password]')) typed.password = true
      else if (!isField || element === root.activeElement || element.matches(':user-valid, :user-invalid')) typed.text = true
    }
  }
  lookIn(document)
  // Chromium's PDF viewer draws a PDF's own fields itself.
  const pdf = document.querySelector('pdf-viewer')
  if (pdf?.formFieldFocus_ === 'text' || pdf?.hasCommittedEdits_?.()) typed.text = true
  return typed
})()`
