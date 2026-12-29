import { expect, test, type Page } from '@playwright/test'
import { release } from 'node:os'
import type { AppState, Rect } from '../../src/shared/types'
import {
  activeTabId,
  app,
  captureNextMenu,
  capturedMenuLabels,
  chooseFromCapturedMenu,
  closeOverlay,
  dispatch,
  inActiveTab,
  mod,
  moveAddressTo,
  moveWindowOffThePointer,
  openCommandBar,
  openTab,
  overlay,
  overlayKind,
  pressInActiveTab,
  restart,
  sidebar,
  space,
  state,
  toasts,
  useApp
} from './app'

useApp()

/** macOS 26 (Darwin 25) spaces the window buttons 23pt apart instead of 20. */
const trafficLightsWidth = Number(release().split('.')[0]) >= 25 ? 60 : 54

const trafficLights = () => app.evaluate(() => (globalThis as any).arcBrowser.window.win.getWindowButtonPosition())
const trafficLightsAtRight = () => app.evaluate((_electron, width) => (globalThis as any).arcBrowser.window.size().width - 13 - width, trafficLightsWidth)

async function revealHiddenSidebar(): Promise<void> {
  await dispatch({ type: 'settings', patch: { sidebarVisible: false } })
  await dispatch({ type: 'sidebarReveal', show: true })
}

async function dragSidebarEdge(offsetX: number): Promise<void> {
  await moveWindowOffThePointer()
  const ui = await sidebar()
  const box = (await ui.locator('.sidebar-resize').boundingBox())!
  const pointerX = box.x + box.width / 2
  const pointerY = box.y + 200
  await ui.mouse.move(pointerX, pointerY)
  await ui.mouse.down()
  await ui.mouse.move(pointerX + offsetX, pointerY, { steps: 5 })
  await ui.mouse.up()
}

/** The buttons in sight that a click on their middle misses: another part of YARC's window, the page or the overlay is in front, or it is outside the window. */
async function buttonsOutOfReach(): Promise<string[]> {
  const inFront: { views: Rect[]; overlay?: Rect } = await app.evaluate(() => {
    const { cur, window } = (globalThis as any).arcBrowser
    return { views: cur.layout.views.map((view: { rect: Rect }) => view.rect), overlay: window.overlayMode.kind === 'none' ? undefined : window.overlay.getBounds() }
  })
  const missedIn = (page: Page, covers: Rect[]) =>
    page.evaluate((covers) => {
      const inSight = [...document.querySelectorAll('button')].filter((button) => button.checkVisibility({ opacityProperty: true }))
      const missed = inSight.filter((button) => {
        const box = button.getBoundingClientRect()
        const [middleX, middleY] = [box.x + box.width / 2, box.y + box.height / 2]
        const covered = covers.some(({ x, y, width, height }) => middleX >= x && middleX < x + width && middleY >= y && middleY < y + height)
        return covered || !button.contains(document.elementFromPoint(middleX, middleY))
      })
      return missed.map((button) => button.title)
    }, covers)
  const { views, overlay: shownOverlay } = inFront
  const missedInWindow = await missedIn(await sidebar(), shownOverlay ? [...views, shownOverlay] : views)
  return shownOverlay ? [...missedInWindow, ...(await missedIn(await overlay(), []))] : missedInWindow
}

const sidebarShown = async () => (await state()).settings.sidebarVisible

async function chooseFromSidebarMenu(...path: string[]): Promise<void> {
  await app.evaluate(() => delete (globalThis as any).sidebarMenu)
  await captureNextMenu('sidebarMenu')
  await (await sidebar()).locator('.sidebar').dispatchEvent('contextmenu')
  await capturedMenuLabels('sidebarMenu')
  await app.evaluate((_electron, labels) => {
    let items: Electron.MenuItem[] = (globalThis as any).sidebarMenu.items
    for (const label of labels.slice(0, -1)) items = items.find((item) => item.label === label)!.submenu!.items
    items.find((item) => item.label === labels[labels.length - 1])!.click()
  }, path)
}

test('on Windows and Linux, a toolbar shares the strip with the native window buttons: it drags the window, holds the address over the page, and the menu button opens Settings', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: macOS has the traffic lights and the menu bar instead')
  const ui = await sidebar()
  const toolbarHeight = 32
  await openTab('/toolbar')
  // Narrower than the address's 520px plus the buttons on either side: it stays centred by getting narrower.
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(1000, 700))
  await expect.poll(async () => (await state()).layout.content.width).toBeLessThan(800)

  const { content } = (await state()).layout
  expect(content.y).toBe(toolbarHeight)
  await expect.poll(() => ui.evaluate(() => (navigator as any).windowControlsOverlay?.visible)).toBe(true)
  await expect(ui.locator('.toolbar')).toHaveCSS('-webkit-app-region', 'drag')
  await expect(ui.locator('.toolbar')).toHaveCSS('height', `${toolbarHeight}px`)
  await expect(ui.locator('.sidebar .urlbar')).toHaveCount(0)
  await expect.poll(async () => {
    const address = (await ui.locator('.toolbar .urlbar').boundingBox())!
    return Math.abs(address.x + address.width / 2 - (content.x + content.width / 2))
  }, 'the address is centred over the page').toBeLessThanOrEqual(1)
  const back = ui.getByRole('button', { name: /^Back/ })
  expect((await back.boundingBox())!.x, 'back starts where the page starts').toBeGreaterThanOrEqual(content.x)

  await dispatch({ type: 'toggleSidebar' })
  await expect.poll(async () => (await back.boundingBox())?.x, 'back moves up beside the sidebar toggle').toBeLessThan(200)

  // Resizing can move the nav buttons into or out of the sidebar column, replacing them. Measure both sides in the same frame.
  const addressFits = (width: number) =>
    ui.getByRole('region', { name: 'Toolbar' }).evaluate((bar, width) => {
      const lastNav = bar.querySelector('.nav-buttons button:last-child')
      const address = bar.querySelector('.urlbar')
      if (bar.clientWidth !== width || !lastNav?.checkVisibility() || !address?.checkVisibility()) return false
      const field = address.getBoundingClientRect()
      return field.left > lastNav.getBoundingClientRect().right && field.right < width - 140 && address.scrollWidth <= address.clientWidth
    }, width)
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(800, 600))
  await expect.poll(() => addressFits(800), 'in a narrow window the address fits between the nav buttons and Windows’ buttons').toBe(true)

  await dispatch({ type: 'toggleSidebar' })
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(520, 600))
  await expect(ui.locator('.sidebar')).toBeVisible()
  await expect.poll(() => addressFits(520), 'at the narrowest window the whole address, with its buttons, fits between the nav buttons and Windows’ buttons').toBe(true)

  await captureNextMenu('appMenu')
  await ui.getByRole('button', { name: 'Menu', exact: true }).click()
  await capturedMenuLabels('appMenu')
  await chooseFromCapturedMenu('appMenu', 'Settings…')

  await expect.poll(overlayKind).toBe('settings')
})

test('on Windows and Linux, the address can move to the sidebar: the strip across the top goes, the page keeps its tab, and a title bar YARC draws drops down from the top edge, or stays when locked', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: on macOS the address is always in the sidebar')
  const tab = await openTab('/address-in-sidebar')

  await moveAddressTo('sidebar')
  await expect.poll(async () => (await state()).layout.content.y, 'the page reaches up to the top').toBe(8)
  expect(await activeTabId()).toBe(tab)
  const ui = await sidebar()
  await expect.poll(() => ui.evaluate(() => (navigator as any).windowControlsOverlay?.visible ?? false), 'no native window buttons').toBe(false)
  await expect(ui.locator('.toolbar')).toHaveCount(0)
  await expect(ui.locator('.sidebar .urlbar')).toBeVisible()
  await expect(ui.locator('.sidebar .topbar')).toHaveCSS('-webkit-app-region', 'drag')
  await expect(ui.locator('.sidebar .topbar').getByRole('button', { name: 'Menu', exact: true })).toBeVisible()

  await moveWindowOffThePointer()
  await ui.locator('.title-bar-edge').hover()
  await expect.poll(overlayKind, 'the top edge brings down the title bar').toBe('title-bar')
  await expect((await overlay()).locator('.title-bar')).toHaveCSS('-webkit-app-region', 'drag')
  await expect((await overlay()).locator('.title-bar')).toContainText((await state()).live[tab].title)
  // Linux CI's Xvfb has no window manager to maximize or minimize a window, so the window's own calls are recorded instead.
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    const pressed: string[] = ((globalThis as any).pressedWindowButtons = [])
    for (const call of ['minimize', 'maximize', 'unmaximize', 'close']) win[call] = () => pressed.push(call)
  })
  const bar = await overlay()
  await bar.getByRole('button', { name: 'Maximize', exact: true }).click()
  await bar.getByRole('button', { name: 'Minimize', exact: true }).click()
  await bar.getByRole('button', { name: 'Close', exact: true }).click()
  await expect.poll(() => app.evaluate(() => (globalThis as any).pressedWindowButtons)).toEqual(['maximize', 'minimize', 'close'])
  await app.evaluate(() => {
    const win = (globalThis as any).arcBrowser.window.win
    for (const call of ['minimize', 'maximize', 'unmaximize', 'close']) delete win[call]
  })

  await ui.locator('.title-bar-edge').hover()
  await expect.poll(overlayKind).toBe('title-bar')
  await (await overlay()).getByRole('button', { name: 'Keep the title bar shown' }).click()
  await expect.poll(async () => (await state()).layout.content.y, 'locked, the title bar has its own place above the page').toBe(32)
  await expect.poll(overlayKind).toBe('none')
  await expect(ui.locator('.title-bar.locked')).toHaveCSS('-webkit-app-region', 'drag')
  await ui.getByRole('button', { name: 'Hide the title bar until the pointer reaches the top' }).click()
  await expect.poll(async () => (await state()).layout.content.y, 'unlocked, the page reaches up to the top again').toBe(8)
  await pressInActiveTab('S', ['control', 'shift'])
  await expect.poll(async () => (await state()).layout.content.y, 'Ctrl+Shift+S locks it').toBe(32)
  await pressInActiveTab('S', ['control', 'shift'])
  await expect.poll(async () => (await state()).layout.content.y, 'and unlocks it').toBe(8)

  await moveAddressTo('toolbar')
  await expect.poll(async () => (await state()).layout.content.y, 'the strip is back').toBe(32)
  await expect.poll(async () => (await sidebar()).evaluate(() => (navigator as any).windowControlsOverlay?.visible), 'the native buttons are back').toBe(true)
})

test('every button in sight can be clicked, wherever the address, the sidebar and the title bar are, with the sidebar at its narrowest', async () => {
  await openTab('/every-layout')
  await moveWindowOffThePointer()
  for (const addressPlace of process.platform === 'darwin' ? (['sidebar'] as const) : (['toolbar', 'sidebar'] as const)) {
    const drawsTitleBar = process.platform !== 'darwin' && addressPlace === 'sidebar'
    if (drawsTitleBar) await moveAddressTo('sidebar')
    const ui = await sidebar()
    for (const sidebarRight of [false, true]) {
      for (const titleBarLocked of drawsTitleBar ? [true, false] : [false]) {
        const layout = `address in the ${addressPlace}, sidebar on the ${sidebarRight ? 'right' : 'left'}, title bar ${titleBarLocked ? 'locked' : 'not locked'}`
        await dispatch({ type: 'settings', patch: { sidebarRight, titleBarLocked, sidebarVisible: true, sidebarWidth: 200 } })
        await expect(ui.locator('.sidebar')).toHaveCSS('width', '200px')
        await expect(ui.locator('.sidebar.right')).toHaveCount(sidebarRight ? 1 : 0)
        await expect(ui.locator('.title-bar.locked')).toHaveCount(titleBarLocked ? 1 : 0)
        await expect.poll(buttonsOutOfReach, layout).toEqual([])

        if (drawsTitleBar && !titleBarLocked) {
          await ui.mouse.move(400, 300)
          await ui.locator('.title-bar-edge').hover()
          await expect.poll(overlayKind).toBe('title-bar')
          await expect((await overlay()).getByRole('button', { name: 'Close', exact: true })).toBeVisible()
          await expect.poll(buttonsOutOfReach, `${layout}, but dropped down`).toEqual([])
          await closeOverlay()
        }

        await revealHiddenSidebar()
        await expect((await overlay()).locator('.sidebar.floating')).toBeVisible()
        await expect((await overlay()).locator('.sidebar-right')).toHaveCount(sidebarRight ? 1 : 0)
        await expect(ui.locator('.sidebar')).toHaveCount(0)
        await expect.poll(buttonsOutOfReach, `${layout}, but peeking`).toEqual([])
        await closeOverlay()
      }
    }
    if (!drawsTitleBar) continue
    await dispatch({ type: 'settings', patch: { sidebarRight: false, titleBarLocked: true, sidebarVisible: true, sidebarWidth: 480 } })
    await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(520, 360))
    await expect(ui.locator('.title-bar .close'), 'the widest sidebar in the smallest window leaves Close in sight').toBeInViewport({ ratio: 0.8 })
  }
})

test('on Windows and Linux, a site’s question opens under the address in a sidebar on the right, which a locked title bar moves down', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: macOS has no title bar of YARC’s own')
  await moveAddressTo('sidebar')
  await dispatch({ type: 'settings', patch: { sidebarRight: true, titleBarLocked: true } })
  const address = (await sidebar()).locator('.sidebar.right .urlbar')
  await expect.poll(async () => (await address.boundingBox())?.y, 'the sidebar starts below the title bar').toBeGreaterThan(70)
  await openTab('/asks-for-the-location')

  await inActiveTab('navigator.geolocation.getCurrentPosition(() => {}, () => {})')

  const box = (await address.boundingBox())!
  const questionTop = () => app.evaluate(() => (globalThis as any).arcBrowser.window.prompt.view?.getBounds().y)
  const arrowTipBelowTop = 10
  await expect.poll(questionTop).toBe(box.y + box.height + 2 - arrowTipBelowTop)
})

test('on macOS, pages start just below the top of the window, with no Windows-style window buttons and no menu button, as the menu bar has the menus', async () => {
  test.skip(process.platform !== 'darwin', 'macOS only: the traffic lights sit over the sidebar, and the menu bar has the menus')
  const ui = await sidebar()

  expect((await state()).layout.content.y).toBe(8)
  expect(await ui.evaluate(() => (navigator as any).windowControlsOverlay?.visible ?? false)).toBe(false)
  await expect(ui.getByRole('button', { name: /^Back/ })).toBeVisible()
  await expect(ui.getByRole('button', { name: 'Menu', exact: true })).toHaveCount(0)
})

test('on macOS, the traffic lights sit at the outer top corner of the sidebar, on either side, also while it peeks', async () => {
  test.skip(process.platform !== 'darwin', 'macOS only: the traffic lights')
  expect(await trafficLights()).toEqual({ x: 13, y: 16 })

  await dispatch({ type: 'settings', patch: { sidebarRight: true } })

  expect(await trafficLights()).toEqual({ x: await trafficLightsAtRight(), y: 16 })

  for (const sidebarRight of [false, true]) {
    await dispatch({ type: 'settings', patch: { sidebarVisible: false, sidebarRight } })

    await dispatch({ type: 'overlay', mode: { kind: 'sidebar' } })

    await expect.poll(trafficLights).toEqual({ x: sidebarRight ? await trafficLightsAtRight() : 13, y: 20 })
    await closeOverlay()
  }
})

test('a peeking sidebar gets the traffic lights once it stands still, not while the page is still under them', async () => {
  // What shows them is macOS only, when they are to show is not.
  await app.evaluate(() => {
    const { window } = (globalThis as any).arcBrowser
    const setTrafficLights = window.setTrafficLights.bind(window)
    window.setTrafficLights = (visible: boolean, at: Electron.Point) => {
      ;(globalThis as any).trafficLightsShown = visible
      setTrafficLights(visible, at)
    }
  })
  const trafficLightsShown = () => app.evaluate(() => (globalThis as any).trafficLightsShown)
  await moveWindowOffThePointer()
  const peeking = await overlay()
  await peeking.evaluate(() => document.documentElement.style.setProperty('--duration-slide', '1000s'))
  await dispatch({ type: 'settings', patch: { sidebarVisible: false } })

  await dispatch({ type: 'overlay', mode: { kind: 'sidebar' } })

  await expect(peeking.locator('.sidebar.floating')).toBeVisible()
  expect(await trafficLightsShown()).toBe(false)
  await peeking.evaluate(() => document.documentElement.style.removeProperty('--duration-slide'))
  await expect.poll(trafficLightsShown).toBe(true)

  await closeOverlay()

  expect(await trafficLightsShown()).toBe(false)
})

test('on macOS, moving the sidebar to the right moves the traffic lights in every window', async () => {
  test.skip(process.platform !== 'darwin', 'macOS only: the traffic lights')
  await app.evaluate(() => (globalThis as any).arcBrowser.openNewWindow())
  const offsetsFromRightCorner = () =>
    app.evaluate((_electron, width) => {
      const wins = (globalThis as any).arcBrowser.wins
      return wins.map((mainWindow: any) => mainWindow.main.win.getWindowButtonPosition().x - (mainWindow.main.size().width - 13 - width))
    }, trafficLightsWidth)

  await dispatch({ type: 'settings', patch: { sidebarRight: true } })

  await expect.poll(offsetsFromRightCorner).toEqual([0, 0])
})

test('Ctrl/Cmd+S hides the sidebar, the page grows into its place, and Ctrl/Cmd+S shows the sidebar again', async () => {
  await openTab('/sidebar-keys')
  const before = (await state()).layout.content

  await pressInActiveTab('S', [mod])

  await expect.poll(sidebarShown).toBe(false)
  expect((await state()).layout.content.width).toBeGreaterThan(before.width)

  await pressInActiveTab('S', [mod])

  await expect.poll(sidebarShown).toBe(true)
})

const pagePlace = (): Promise<Rect> => app.evaluate(() => (globalThis as any).arcBrowser.activeTab().view.getBounds())

const rememberPagePlaces = () =>
  app.evaluate(() => {
    const { view } = (globalThis as any).arcBrowser.activeTab()
    const places: Rect[] = ((globalThis as any).pagePlaces = [])
    view.on('bounds-changed', () => places.push(view.getBounds()))
  })

const rememberedPagePlaces = (): Promise<Rect[]> => app.evaluate(() => (globalThis as any).pagePlaces)

test('hiding and showing the sidebar, the page slides over it and back and is laid out anew only once each way', async () => {
  await openTab('/slides')
  const besideSidebar = await pagePlace()
  await inActiveTab('window.widths = []; addEventListener("resize", () => widths.push(innerWidth))')
  await rememberPagePlaces()

  await pressInActiveTab('S', [mod])

  await expect.poll(async () => (await pagePlace()).x).toBeLessThan(20)
  const overSidebar = await pagePlace()
  expect((await rememberedPagePlaces())[0], 'the page is as wide as it will be before it moves').toEqual({ ...overSidebar, x: besideSidebar.x })
  await expect.poll(() => inActiveTab('widths')).toEqual([overSidebar.width])
  await expect((await sidebar()).locator('.sidebar')).toHaveCount(0)

  await pressInActiveTab('S', [mod])

  await expect.poll(pagePlace).toEqual(besideSidebar)
  await expect.poll(() => inActiveTab('widths')).toEqual([overSidebar.width, besideSidebar.width])
  await expect((await sidebar()).locator('.sidebar')).toBeVisible()
})

test('hiding and showing the sidebar beside a split, both pages and their bars go to their new places at once and nothing covers the sidebar before the pages do', async () => {
  const left = await openTab('/left-half')
  await openTab('/right-half')
  await dispatch({ type: 'splitWith', id: left })
  const ui = await sidebar()
  await expect(ui.locator('.pane-bar')).toHaveCount(2)
  const panes = async () => (await state()).layout.views.map(({ rect }) => rect)
  await app.evaluate(() => {
    const { cur, live } = (globalThis as any).arcBrowser
    ;(globalThis as any).panePlaces = cur.layout.views.map(({ id }: { id: string }) => {
      const { view } = live.get(id)
      const places: Rect[] = []
      view.on('bounds-changed', () => places.push(view.getBounds()))
      return places
    })
  })
  const panePlaces = (): Promise<Rect[][]> => app.evaluate(() => (globalThis as any).panePlaces)
  await ui.evaluate(() => {
    const glides: string[] = ((window as any).glides = [])
    addEventListener('transitionrun', ({ propertyName, target }) => propertyName === 'left' && glides.push((target as Element).className))
    const coversOfSidebar: string[] = ((window as any).coversOfSidebar = [])
    const middleOfSidebar = document.querySelector('.sidebar')!.clientWidth / 2
    new MutationObserver(() => {
      const inFront = document.elementFromPoint(middleOfSidebar, innerHeight / 2)!
      if (document.querySelector('.jumping') && !inFront.closest('.sidebar')) coversOfSidebar.push(inFront.className)
    }).observe(document.body, { subtree: true, attributeFilter: ['class'] })
  })

  await dispatch({ type: 'toggleSidebar' })
  await expect(ui.locator('.sidebar')).toHaveCount(0)
  const overSidebar = await panes()
  await dispatch({ type: 'toggleSidebar' })
  await expect(ui.locator('.sidebar-hidden, .jumping')).toHaveCount(0)
  const besideSidebar = await panes()

  expect(await panePlaces()).toEqual([0, 1].map((pane) => [overSidebar[pane], besideSidebar[pane]]))
  expect(await ui.evaluate(() => (window as any).glides)).toEqual([])
  expect(await ui.evaluate(() => (window as any).coversOfSidebar)).toEqual([])
})

test('pressing Ctrl/Cmd+S again and again while the page still moves leaves it where the last press sends it', async () => {
  await openTab('/in-a-hurry')
  const besideSidebar = await pagePlace()
  const pressFourTimesOnTheWay = () =>
    app.evaluate((_electron, modifiers) => {
      const { view, wc } = (globalThis as any).arcBrowser.activeTab()
      const press = () => wc.sendInputEvent({ type: 'keyDown', keyCode: 'S', modifiers })
      let presses = 0
      view.on('bounds-changed', () => ++presses < 5 && setImmediate(press))
    }, [mod])
  await pressFourTimesOnTheWay()

  await pressInActiveTab('S', [mod])

  await expect.poll(async () => (await pagePlace()).x).toBeLessThan(20)
  await expect.poll(pagePlace).toEqual((await state()).layout.content)
  expect((await pagePlace()).width).toBeGreaterThan(besideSidebar.width)
  await expect((await sidebar()).locator('.sidebar')).toHaveCount(0)
})

test('making the window smaller a few times in a row keeps the address clear of the window buttons', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: on macOS the address is always in the sidebar')
  await openTab('/address')
  const field = (await sidebar()).locator('.toolbar .urlbar')

  await app.evaluate(() => {
    const { win } = (globalThis as any).arcBrowser.window
    for (const width of [1000, 800, 520]) win.setContentSize(width, 600)
  })

  const windowAndRoomBesideTheAddress = () => field.evaluate((element) => [window.innerWidth, window.innerWidth - element.getBoundingClientRect().right])
  await expect.poll(windowAndRoomBesideTheAddress).toEqual([520, 152])
})

test('hiding and showing the sidebar in a small window sends the address field straight to its new place', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: on macOS the address is always in the sidebar')
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(800, 600))
  await openTab('/address')
  const { content } = (await state()).layout
  const ui = await sidebar()
  const field = ui.locator('.toolbar .urlbar')
  await expect(field).toHaveCSS('left', `${content.x + content.width / 2}px`)
  await field.evaluate((element) => {
    const places: string[] = ((window as any).places = [])
    new MutationObserver(() => places.push(element.getAttribute('style')!)).observe(element, { attributeFilter: ['style'] })
  })

  await dispatch({ type: 'toggleSidebar' })
  await expect(ui.locator('.sidebar')).toHaveCount(0)
  await dispatch({ type: 'toggleSidebar' })
  await expect(ui.locator('.sliding')).toHaveCount(0)

  expect(await ui.evaluate(() => (window as any).places)).toHaveLength(2)
})

test('with Reduce Motion the page makes room for the sidebar at once', async () => {
  await openTab('/no-slide')
  await dispatch({ type: 'settings', patch: { reduceMotion: true } })
  const besideSidebar = await pagePlace()
  await rememberPagePlaces()

  await dispatch({ type: 'toggleSidebar' })
  await expect.poll(async () => (await pagePlace()).x).toBeLessThan(20)
  const overSidebar = await pagePlace()
  await dispatch({ type: 'toggleSidebar' })
  await expect.poll(pagePlace).toEqual(besideSidebar)

  expect(await rememberedPagePlaces()).toEqual([overSidebar, besideSidebar])
})

test("a shortcut changed in Settings by pressing new keys runs its command with them, and only its old keys reach the page", async () => {
  await openTab('/new-keys')
  await inActiveTab(`window.keys = []; addEventListener('keydown', (event) => keys.push(event.code))`)
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'shortcuts' } })
  const keys = (await overlay()).locator('.set-shortcut', { hasText: 'Toggle Sidebar' }).getByTitle('Change Shortcut')
  await keys.click()
  await expect(keys).toHaveText('Press keys…')

  await app.evaluate((_electron, modifiers) => {
    const wc = (globalThis as any).arcBrowser.window.overlay.webContents
    wc.focus()
    for (const type of ['keyDown', 'keyUp']) wc.sendInputEvent({ type, keyCode: 'Y', modifiers })
  }, [mod, 'shift'])

  await expect.poll(async () => (await state()).settings.shortcuts.toggleSidebar).toEqual([mod === 'meta' ? 'Cmd+Shift+Y' : 'Ctrl+Shift+Y'])
  await closeOverlay()

  await pressInActiveTab('S', [mod])

  await expect.poll(() => inActiveTab('keys.join()')).toBe('KeyS')
  expect(await sidebarShown()).toBe(true)

  await pressInActiveTab('Y', [mod, 'shift'])
  await expect.poll(sidebarShown).toBe(false)
  // Keys reach a page in the order they were sent: once A has arrived, Y would have too.
  await pressInActiveTab('A', [])
  await expect.poll(() => inActiveTab('keys.join()')).toBe('KeyS,KeyA')
})

test('dragging the edge of the sidebar resizes the sidebar and the page, down to 200 pixels at the narrowest', async () => {
  const before = (await state()).settings.sidebarWidth

  await dragSidebarEdge(60)

  await expect.poll(async () => (await state()).settings.sidebarWidth).toBe(before + 60)
  await expect.poll(async () => (await state()).layout.content.x).toBe(before + 60)
  await expect.poll(async () => (await (await sidebar()).locator('.sidebar').boundingBox())?.width).toBe(before + 60)

  await dragSidebarEdge(-1000)

  await expect.poll(async () => (await state()).settings.sidebarWidth).toBe(200)
})

test("a favorite shows at the top of the sidebar and belongs to the space's profile, and switching to it ends a rename started by a double-click, leaving the row clickable", async () => {
  // The double-click's second click used to give the keyboard to the page, which doesn't blur the
  // sidebar's field: after a tab switch the rename stayed open and swallowed clicks on its row.
  const favorite = await openTab('/fav-target')
  await dispatch({ type: 'addFavorite', id: favorite })
  const { profileId } = await space()
  const profile = (await state()).profiles.find((candidate) => candidate.id === profileId)!
  expect(profile.favorites.map((kept) => kept.id)).toEqual([favorite])
  const ui = await sidebar()
  await expect(ui.locator('.favorites .favorite')).toHaveCount(1)
  const tab = await openTab('/rename-me')
  const row = ui.locator('.row', { hasText: 'Page rename-me' })
  await expect(row).toBeVisible()
  const box = (await row.boundingBox())!
  await app.evaluate((_electron, at) => {
    const wc = (globalThis as any).arcBrowser.window.ui
    for (const clickCount of [1, 2]) for (const type of ['mouseDown', 'mouseUp']) wc.sendInputEvent({ type, ...at, button: 'left', clickCount })
  }, { x: Math.round(box.x + 60), y: Math.round(box.y + box.height / 2) })
  await expect(ui.locator('input.rename')).toBeFocused()
  await expect.poll(() => app.evaluate(() => (globalThis as any).arcBrowser.window.ui.isFocused())).toBe(true)

  // Cmd/Ctrl+1, typed in the sidebar, selects the first favorite.
  await app.evaluate((_electron, modifiers) => (globalThis as any).arcBrowser.window.ui.sendInputEvent({ type: 'keyDown', keyCode: '1', modifiers }), [mod])

  await expect.poll(activeTabId).toBe(favorite)
  await expect(ui.locator('input.rename')).toHaveCount(0)
  await row.click()
  await expect.poll(activeTabId).toBe(tab)
  // The sidebar's messages arrive in order: the click's came after anything the rename sent.
  expect((await space()).today.find((item) => item.id === tab)!.savedTitle, 'the untouched rename saved nothing').toBeUndefined()
})

test('in the smallest window many favorites scroll in a place of their own, so three rows of the list and the bottom bar stay, and a tile can still be moved or picked with its number', async () => {
  const names = Array.from({ length: 14 }, (_unused, index) => `/favorite-${index}`)
  for (const name of names) await dispatch({ type: 'addFavorite', id: await openTab(name) })
  await openTab('/in-the-list')
  if (process.platform !== 'darwin') await moveAddressTo('sidebar')
  const ui = await sidebar()
  const favorites = ui.locator('.favorites')
  const listHeight = async () => (await ui.locator('.scroll').boundingBox())?.height
  const scrolls = () => favorites.evaluate((grid) => grid.scrollHeight > grid.clientHeight)
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(1000, 700))
  await expect.poll(scrolls, 'in a tall window every favorite shows').toBe(false)

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.setContentSize(520, 360))

  await expect.poll(() => ui.evaluate(() => innerHeight)).toBeLessThanOrEqual(360)
  await expect.poll(listHeight, 'three rows of 40 and the gaps between them').toBeGreaterThan(124)
  await expect(ui.locator('.bottombar')).toBeInViewport({ ratio: 1 })
  expect(await scrolls()).toBe(true)
  const last = ui.locator('.favorite').last()
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport({ ratio: 1 })
  await last.dragTo(ui.locator('.favorite').nth(12), { targetPosition: { x: 4, y: 10 } })
  await expect.poll(async () => (await state()).profiles[0].favorites.slice(-2).map((favorite) => favorite.url.split('/').pop())).toEqual(['favorite-13', 'favorite-12'])

  await expect(ui.locator('.favorite').first()).not.toBeInViewport()
  await pressInActiveTab('1', [mod])
  await expect(ui.locator('.favorite').first()).toBeInViewport({ ratio: 1 })
})

test('a peeking sidebar stays out while the pointer is near it, slides back once it moves over the page, and hides when the window loses focus', async () => {
  await openTab('/peek-away')
  await moveWindowOffThePointer()
  await revealHiddenSidebar()
  const moveIn = (target: 'overlay' | 'page', pointX: number) =>
    app.evaluate(
      (_electron, [targetView, pagePointX]) => {
        const browser = (globalThis as any).arcBrowser
        const wc = targetView === 'overlay' ? browser.window.overlay.webContents : browser.activeTab().wc
        wc.sendInputEvent({ type: 'mouseMove', x: pagePointX, y: 200 })
      },
      [target, pointX] as const
    )
  await inActiveTab(`window.moves = 0; addEventListener('mousemove', () => moves++)`)
  await moveIn('overlay', 40)

  // Just past the sidebar's edge, over the page, is still near it: no timer to hide it.
  await moveIn('page', 10)
  // Main sees a mouse move before the page does.
  await expect.poll(() => inActiveTab('moves')).toBeGreaterThan(0)
  expect(await app.evaluate(() => (globalThis as any).arcBrowser.cur.hideOnLeave)).toBeUndefined()
  expect(await overlayKind()).toBe('sidebar')

  await moveIn('page', 600)
  await expect.poll(overlayKind).toBe('none')

  await revealHiddenSidebar()
  expect(await overlayKind()).toBe('sidebar')

  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.emit('blur'))

  await expect.poll(overlayKind).toBe('none')
  expect((await state()).sidebarReveal).toBe(false)
})

test('the revealed sidebar uses the same optional dark landscape gradient as the frame over a web page', async () => {
  await dispatch({ type: 'settings', patch: { theme: 'dark', solidLandscapeFrame: true } })
  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'harbour' })
  await openTab('/reading')
  await moveWindowOffThePointer()
  const ui = await sidebar()
  await expect(ui.locator('html')).toHaveAttribute('data-appearance', 'dark')
  await expect(ui.locator('body')).toHaveClass(/\bsea-space\b/)
  const frame = await ui.locator('body').evaluate((body) => getComputedStyle(body).backgroundImage)
  expect(frame).toContain('radial-gradient')
  await revealHiddenSidebar()
  const floating = await overlay()
  await expect(floating.locator('.sidebar.floating')).toBeVisible()
  await expect(floating.locator('html')).toHaveAttribute('data-appearance', 'dark')
  await expect(floating.locator('.sidebar.floating')).toHaveCSS('background-image', frame)
  await expect(floating.locator('.sidebar.floating')).toHaveCSS('transform', 'none')
  const edgeOpacity = () => app.evaluate(async () => {
    const view = (globalThis as any).arcBrowser.window.overlay
    const { width, height } = view.getBounds()
    const strip = await view.webContents.capturePage({ x: width - 4, y: Math.floor(height / 2), width: 4, height: 4 })
    const pixels: Buffer = strip.toBitmap()
    return Math.max(...pixels.filter((_, index) => index % 4 === 3))
  })
  await expect.poll(edgeOpacity, 'the gap beside the floating sidebar leaves the page untouched').toBe(0)
})

test('with the sidebar on the right, the peeking sidebar stays on the right while a tab is dragged from it', async () => {
  await openTab('/right-drag')
  await dispatch({ type: 'settings', patch: { sidebarRight: true } })
  await moveWindowOffThePointer()
  await revealHiddenSidebar()
  const floating = await overlay()
  await expect(floating.locator('.sidebar.floating .row .title', { hasText: 'Page right-drag' })).toBeVisible()
  const gapAtRight = () =>
    floating.evaluate(() => {
      const box = document.querySelector('.sidebar.floating')!.getBoundingClientRect()
      return Math.round(innerWidth - box.right)
    })
  await expect.poll(gapAtRight).toBe(4)

  await floating.evaluate(() => {
    const row = [...document.querySelectorAll('.row')].find((candidate) => candidate.querySelector('.title')?.textContent === 'Page right-drag')!
    row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }))
  })
  await expect(floating.locator('.split-drop')).toBeVisible()
  const windowWidth = await app.evaluate(() => (globalThis as any).arcBrowser.window.size().width)
  await expect.poll(() => floating.evaluate(() => innerWidth), { message: 'the overlay covers the window' }).toBe(windowWidth)
  await expect.poll(gapAtRight).toBe(4)
})

test('a tab dragged inside the peeking sidebar drops in the sidebar, not on the split zones', async () => {
  const favoriteTab = await openTab('/peek-fav')
  const tube = await openTab('/peek-tube')
  await dispatch({ type: 'addFavorite', id: favoriteTab })
  await moveWindowOffThePointer()
  await revealHiddenSidebar()
  const floating = await overlay()
  await expect(floating.locator('.sidebar.floating .row .title', { hasText: 'Page peek-tube' })).toBeVisible()
  // Start dragging the tab: the overlay grows over the whole window for the split zones.
  await floating.evaluate(() => {
    const pageGlobals = window as any
    pageGlobals.dragged = [...document.querySelectorAll('.row')].find((row) => row.querySelector('.title')?.textContent === 'Page peek-tube')
    pageGlobals.transfer = new DataTransfer()
    pageGlobals.dragged.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: pageGlobals.transfer }))
  })
  await expect(floating.locator('.split-drop')).toBeVisible()

  // Drop on the favorites, at whatever is on top there, as a real drag would hit it.
  const droppedOnSidebar = await floating.evaluate(() => {
    const pageGlobals = window as any
    const rect = document.querySelector('.favorites')!.getBoundingClientRect()
    const dropX = rect.right - 10
    const dropY = rect.top + rect.height / 2
    const target = document.elementFromPoint(dropX, dropY)!
    for (const type of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientX: dropX, clientY: dropY, dataTransfer: pageGlobals.transfer }))
    pageGlobals.dragged.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: pageGlobals.transfer }))
    return !!target.closest('.sidebar')
  })

  expect(droppedOnSidebar).toBe(true)
  await expect.poll(async () => (await state()).profiles[0].favorites.map((favorite) => favorite.id)).toContain(tube)
  expect((await space()).splits).toHaveLength(0)
})

test("the sidebar's menu moves the sidebar to the right, changes the appearance and starts a new space", async () => {
  await chooseFromSidebarMenu('Sidebar on the Right')
  await expect.poll(async () => (await state()).settings.sidebarRight).toBe(true)

  await chooseFromSidebarMenu('Appearance', 'Dark')
  await expect.poll(async () => (await state()).settings.theme).toBe('dark')

  await chooseFromSidebarMenu('New Space…')

  await expect.poll(overlayKind).toBe('space-editor')
})

test("right-clicking a tab in the sidebar shows the tab's menu, not the sidebar's", async () => {
  await openTab('/sidebar-menu')
  const ui = await sidebar()
  // The native menu can't be driven by a test: keep every menu that pops up instead.
  await app.evaluate(({ Menu }) => {
    const shown: string[][] = ((globalThis as any).shownMenus = [])
    Menu.prototype.popup = function (this: Electron.Menu) {
      shown.push(this.items.map((item) => item.label))
    }
  })
  const shownMenus = (): Promise<string[][]> => app.evaluate(() => (globalThis as any).shownMenus)

  await ui.locator('.row', { hasText: 'Page sidebar-menu' }).click({ button: 'right' })

  await expect.poll(async () => (await shownMenus()).length).toBeGreaterThan(0)
  // Messages from one page arrive in order: once this one is handled, every menu the right-click asked for has opened.
  await ui.evaluate(() => (window as any).arc.dispatch({ type: 'overlay', mode: { kind: 'none' } }))
  const menus = await shownMenus()
  expect(menus).toHaveLength(1)
  expect(menus[0]).not.toContain('New Space…')
})

test('the app icon can follow the day, preview another time, and go back to Classic', async () => {
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })
  const settings = await overlay()
  await expect(settings.getByRole('radio', { name: 'Classic' })).toBeChecked()
  await settings.getByRole('radio', { name: 'Day cycle' }).click()
  const preview = settings.getByRole('slider', { name: 'Preview time of day' })
  const image = settings.locator('.set-icon-preview')
  await expect(image).toHaveJSProperty('naturalWidth', 256)

  await preview.fill('0')
  await expect(preview).toHaveAttribute('aria-valuetext', '00:00')
  await expect(image).toHaveAttribute('src', 'day-cycle/0000.png')
  await preview.fill('57')
  await expect(preview).toHaveAttribute('aria-valuetext', '14:15')
  await expect(image).toHaveAttribute('src', 'day-cycle/1415.png')
  await settings.getByRole('button', { name: 'Now', exact: true }).click()
  await expect(settings.getByText('Current time', { exact: true })).toBeVisible()

  await restart()
  expect((await state()).settings.appIcon).toBe('dynamic')
  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })
  const reopened = await overlay()
  await reopened.getByRole('radio', { name: 'Classic' }).click()
  await expect(reopened.getByRole('radio', { name: 'Classic' })).toBeChecked()
  await expect(reopened.getByRole('slider', { name: 'Preview time of day' })).toHaveCount(0)
})

test('Reduce motion in Settings turns off animations across the main window, overlay, toasts and incognito, pauses the start sea and survives a restart', async () => {
  const durationSeconds = (page: Awaited<ReturnType<typeof sidebar>>, selector: string) =>
    page.locator(selector).first().evaluate((element) => Number.parseFloat(getComputedStyle(element).animationDuration))
  const hasReduceMotion = (page: Awaited<ReturnType<typeof sidebar>>) => page.evaluate(() => document.documentElement.hasAttribute('data-reduce-motion'))

  await dispatch({ type: 'updateSpace', id: (await space()).id, background: 'sea' })
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.focus())
  const mainSidebar = await sidebar()
  await expect.poll(async () => (await state()).seaMoving).toBe(true)
  await expect(mainSidebar.locator('.sea[data-moving]')).toHaveCount(1)

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })
  const settings = await overlay()
  const toggle = settings.getByRole('switch', { name: 'Reduce motion' })
  await expect(toggle).not.toBeChecked()

  await toggle.click()

  await expect.poll(async () => (await state()).settings.reduceMotion).toBe(true)
  await expect.poll(async () => (await state()).seaMoving).toBe(false)
  await expect(mainSidebar.locator('.sea[data-moving]')).toHaveCount(0)
  await expect.poll(() => hasReduceMotion(mainSidebar)).toBe(true)
  await expect.poll(() => hasReduceMotion(settings)).toBe(true)

  await app.evaluate(() => (globalThis as any).arcBrowser.toast('Instant toast'))
  const toastPage = await toasts()
  await expect(toastPage.locator('.toast', { hasText: 'Instant toast' })).toBeVisible()
  expect(await hasReduceMotion(toastPage)).toBe(true)
  expect(await durationSeconds(toastPage, '.toast')).toBeLessThan(0.001)

  await app.evaluate(() => {
    const downloads = (globalThis as any).arcBrowser.downloads
    downloads.items.push({ id: 'dl-indeterminate', filename: 'stream.bin', path: '/tmp/stream.bin', url: 'https://example.com/stream.bin', state: 'progressing', received: 512, total: 0, startedAt: Date.now() })
    ;(globalThis as any).arcBrowser.emitSoon()
  })
  await dispatch({ type: 'overlay', mode: { kind: 'library', tab: 'downloads' } })
  const library = await overlay()
  const indeterminateBar = library.locator('.progress.indeterminate > span')
  await expect(indeterminateBar).toBeVisible()
  expect(await indeterminateBar.evaluate((element) => getComputedStyle(element).animationIterationCount)).toBe('infinite')
  expect(await durationSeconds(library, '.progress.indeterminate > span')).toBeGreaterThan(0.5)
  await app.evaluate(() => {
    const downloads = (globalThis as any).arcBrowser.downloads
    downloads.items = downloads.items.filter((item: { id: string }) => item.id !== 'dl-indeterminate')
    ;(globalThis as any).arcBrowser.emitSoon()
  })

  await closeOverlay()
  await dispatch({ type: 'settings', patch: { sidebarVisible: false } })
  await revealHiddenSidebar()
  const floating = await overlay()
  await expect(floating.locator('.sidebar.floating')).toBeVisible()
  expect(await durationSeconds(floating, '.sidebar.floating')).toBeLessThan(0.001)

  const openSidebars = () => app.windows().filter((page) => page.url().includes('index.html'))
  await app.evaluate(() => {
    ;(globalThis as any).incognitoReduceMotion = (globalThis as any).arcBrowser.openIncognito()
  })
  await expect.poll(() => openSidebars().length).toBe(2)
  const incognitoSidebar = openSidebars().find((page) => page !== mainSidebar)!
  await expect.poll(() => hasReduceMotion(incognitoSidebar)).toBe(true)

  await app.evaluate(() => (globalThis as any).incognitoReduceMotion.dispatch({ type: 'settings', patch: { reduceMotion: false } }))
  await expect.poll(async () => (await state()).settings.reduceMotion).toBe(false)
  await expect.poll(() => hasReduceMotion(mainSidebar)).toBe(false)
  await expect.poll(() => hasReduceMotion(incognitoSidebar)).toBe(false)
  await app.evaluate(() => (globalThis as any).incognitoReduceMotion.window.win.close())
  await expect.poll(() => openSidebars().length).toBe(1)

  await dispatch({ type: 'settings', patch: { reduceMotion: true } })
  await expect.poll(async () => (await state()).settings.reduceMotion).toBe(true)
  await restart()
  expect((await state()).settings.reduceMotion).toBe(true)
  await expect.poll(async () => hasReduceMotion(await sidebar())).toBe(true)

  await dispatch({ type: 'overlay', mode: { kind: 'settings', section: 'general' } })
  const reopened = await overlay()
  await reopened.getByRole('switch', { name: 'Reduce motion' }).click()
  await expect.poll(async () => (await state()).settings.reduceMotion).toBe(false)
  await expect.poll(async () => hasReduceMotion(await sidebar())).toBe(false)
  await expect.poll(() => hasReduceMotion(reopened)).toBe(false)
  await app.evaluate(() => (globalThis as any).arcBrowser.toast('Normal toast'))
  const normalToastPage = await toasts()
  await normalToastPage.emulateMedia({ reducedMotion: 'no-preference' })
  await expect(normalToastPage.locator('.toast', { hasText: 'Normal toast' })).toBeVisible()
  expect(await durationSeconds(normalToastPage, '.toast')).toBeGreaterThan(0.05)
})

/** Windows and Linux keep the puzzle button in the toolbar unless the address is in the sidebar. */
async function peekingSidebarWithPuzzleButton(): Promise<Page> {
  if (process.platform !== 'darwin') await moveAddressTo('sidebar')
  await moveWindowOffThePointer()
  // The window that was just opened again, or another app, can still take the focus, which hides a peeking sidebar.
  await app.evaluate(() => (globalThis as any).arcBrowser.window.win.removeAllListeners('blur'))
  await revealHiddenSidebar()
  const floating = await overlay()
  await expect(floating.locator('.sidebar.floating')).toBeVisible()
  return floating
}

async function openExtensionsList(floating: Page): Promise<void> {
  await floating.getByRole('button', { name: 'Extensions', exact: true }).click()
  await expect.poll(overlayKind).toBe('extensions')
  await expect(floating.locator('.popover')).toBeVisible()
}

const overlayBounds = () => app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.getBounds())

test('the extensions list opens over the peeking sidebar without redrawing it, and Escape or a click beside it leaves the sidebar out and the page with the keyboard', async () => {
  await openTab('/keyboard-after-list')
  const floating = await peekingSidebarWithPuzzleButton()
  await floating.evaluate(() => ((document.querySelector('.sidebar.floating') as any).drawnBeforeTheList = true))

  await openExtensionsList(floating)
  expect(await floating.evaluate(() => (document.querySelector('.sidebar.floating') as any)?.drawnBeforeTheList), 'the same sidebar, not a new one sliding in').toBe(true)

  const focused = () =>
    app.evaluate(() => {
      const browser = (globalThis as any).arcBrowser
      return { page: browser.activeTab().wc.isFocused(), overlay: browser.window.overlay.webContents.isFocused() }
    })
  await app.evaluate(() => (globalThis as any).arcBrowser.window.overlay.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }))
  await expect.poll(overlayKind, 'Escape').toBe('sidebar')
  await expect(floating.locator('.sidebar.floating')).toBeVisible()
  await expect.poll(focused).toEqual({ page: true, overlay: false })

  await openExtensionsList(floating)
  await closeOverlay()
  expect(await overlayKind(), 'a click beside the list').toBe('sidebar')
  await expect.poll(focused).toEqual({ page: true, overlay: false })
})

test('on Windows and Linux, the toolbar’s puzzle button clicked while the sidebar peeks opens the list across the window, under the button', async () => {
  test.skip(process.platform === 'darwin', 'Windows and Linux only: on macOS the puzzle button is always in the sidebar')
  await moveWindowOffThePointer()
  await revealHiddenSidebar()
  await expect.poll(overlayKind).toBe('sidebar')
  await (await sidebar()).locator('.toolbar').getByRole('button', { name: 'Extensions', exact: true }).click()
  await expect.poll(overlayKind).toBe('extensions')
  const { width } = await app.evaluate(() => (globalThis as any).arcBrowser.window.size())
  expect(await overlayBounds()).toEqual({ x: 0, y: 0, width, height: expect.any(Number) })
})

for (const sidebarRight of [false, true]) {
  test(`the extensions list opens inside the narrowest peeking sidebar on the ${sidebarRight ? 'right' : 'left'}, which keeps its place and size, below the top bar`, async () => {
    await dispatch({ type: 'settings', patch: { sidebarRight, sidebarWidth: 200 } })
    const floating = await peekingSidebarWithPuzzleButton()
    const strip = await overlayBounds()

    await openExtensionsList(floating)
    expect(await overlayBounds()).toEqual(strip)
    const fits = await floating.evaluate(() => {
      const box = document.querySelector('.popover')!.getBoundingClientRect()
      return box.left >= 0 && box.right <= innerWidth
    })
    expect(fits, 'the list fits inside the sidebar').toBe(true)
  })
}

test('moving the pointer over the page puts the extensions list away with the peeking sidebar', async () => {
  await openTab('/list-away')
  await openExtensionsList(await peekingSidebarWithPuzzleButton())
  await app.evaluate(() => (globalThis as any).arcBrowser.activeTab().wc.sendInputEvent({ type: 'mouseMove', x: 600, y: 200 }))
  await expect.poll(overlayKind).toBe('none')
})

test('showing the sidebar while the extensions list is open over the peeking one closes both', async () => {
  await openExtensionsList(await peekingSidebarWithPuzzleButton())
  await dispatch({ type: 'toggleSidebar' })
  expect(await sidebarShown()).toBe(true)
  await expect.poll(overlayKind).toBe('none')
})

test('hovering anywhere in the sidebar reveals the Clear button, and only then the line beside it makes room', async () => {
  await openTab('/one')
  const ui = await sidebar()
  const clearButton = ui.getByRole('button', { name: /Clear/ })
  const roomBesideTheLine = () =>
    ui.locator('.divider').evaluate((divider) => Math.round(divider.getBoundingClientRect().right - divider.querySelector('hr')!.getBoundingClientRect().right))

  await ui.mouse.move(600, 300)
  await expect(clearButton).toHaveCSS('opacity', '0')
  expect(await roomBesideTheLine()).toBe(0)
  await ui.locator('.space-name').hover()
  await expect(clearButton).toHaveCSS('opacity', '1')
  expect(await roomBesideTheLine()).toBeGreaterThan((await clearButton.boundingBox())!.width)
})

test('the row of the tab or canvas you choose lights up together with its page', async () => {
  const tab = await openTab('/tab')
  const canvas: string = await app.evaluate(() => {
    const browser = (globalThis as any).arcBrowser
    return browser.canvases.create(browser.space, 'Notes').id
  })
  await (await sidebar()).evaluate(() => (window as any).arc.onState((state: AppState) => ((window as any).chosen = state.spaces[0].activeItemId)))

  const chosenAtOnce = (id: string) =>
    app.evaluate((_electron, itemId) => {
      const browser = (globalThis as any).arcBrowser
      browser.activate(itemId)
      return browser.window.ui.executeJavaScript('window.chosen')
    }, id)

  expect(await chosenAtOnce(canvas)).toBe(canvas)
  expect(await chosenAtOnce(tab)).toBe(tab)
})

test('names line up: the space with its tabs, and what you type in the command bar with its results', async () => {
  await openTab('/one')
  await openTab('/two')
  const leftOfWords = (page: Page, selectors: string[]) =>
    page.evaluate(
      (each) =>
        each.map((selector) => {
          const element = document.querySelector(selector)!
          if (element instanceof HTMLInputElement) return Math.round(element.getBoundingClientRect().left + parseFloat(getComputedStyle(element).paddingLeft))
          const words = document.createRange()
          words.selectNodeContents([...element.childNodes].find((node) => node instanceof Text)!)
          return Math.round(words.getBoundingClientRect().left)
        }),
      selectors
    )

  const [spaceName, tabTitle] = await leftOfWords(await sidebar(), ['.space-name', '.row:not(.newtab) .title'])
  expect(spaceName).toBe(tabTitle)

  const bar = await openCommandBar()
  await expect(bar.getByRole('option').first()).toBeVisible()
  await bar.getByRole('dialog', { name: 'Command Bar' }).evaluate((panel) => Promise.all(panel.getAnimations().map((opening) => opening.finished)))
  const [typed, result] = await leftOfWords(bar, ['.field input', '.result .t'])
  expect(typed).toBe(result)
})
