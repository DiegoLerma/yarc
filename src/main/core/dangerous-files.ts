import { extname } from 'node:path'

const DANGEROUS = new Set([
  'exe', 'msi', 'msix', 'msixbundle', 'appx', 'appxbundle', 'bat', 'cmd', 'com', 'scr', 'pif', 'hta', 'js', 'jse', 'vbs', 'vbe',
  'wsf', 'wsh', 'ps1', 'psm1', 'lnk', 'reg', 'cpl', 'msc', 'msp', 'jar', 'appref-ms', 'application', 'url', 'scf', 'chm', 'inf',
  'settingcontent-ms', 'library-ms', 'search-ms', 'searchconnector-ms', 'vhd', 'vhdx',
  'app', 'command', 'tool', 'pkg', 'mpkg', 'terminal', 'workflow', 'scpt', 'scptd', 'applescript', 'fileloc', 'inetloc', 'action',
  'sh', 'bash', 'zsh', 'csh', 'run', 'bin', 'appimage', 'deb', 'rpm', 'desktop', 'py', 'pl', 'rb'
])

export function isDangerous(filename: string): boolean {
  return DANGEROUS.has(extname(filename).slice(1).toLowerCase())
}
