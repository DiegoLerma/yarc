// YARC's look comes from the tokens in src/renderer/src/tokens.css (docs/design.md). A raw value needs a disable comment saying why.
export default {
  ignoreFiles: ['src/renderer/src/tokens.css', 'src/renderer/src/canvas.css', 'src/renderer/src/panels/spotlights.css'],
  reportDescriptionlessDisables: true,
  reportNeedlessDisables: true,
  reportInvalidScopeDisables: true,
  rules: {
    'color-no-hex': [true, { message: 'Use a colour token from tokens.css' }],
    'color-named': ['never', { message: 'Use --white, --black or another colour token' }],
    'function-disallowed-list': [['rgb', 'rgba', 'hsl', 'hsla'], { message: 'Use a colour token, or one mixed with transparent' }],
    'declaration-property-unit-allowed-list': [
      {
        '/^border(-[a-z]+)*-radius$/': ['%'],
        '/^font(-size)?$/': ['%'],
        '/^(transition|animation)(-duration|-delay)?$/': [],
        '/^(padding|margin)(-[a-z-]+)?$/': [],
        '/^(gap|row-gap|column-gap)$/': []
      },
      { message: 'Use a --radius-, --type-, --duration- or --spacing- token, or a named custom property for geometry' }
    ]
  }
}
