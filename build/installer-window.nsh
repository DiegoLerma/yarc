; Draws the installer's progress window as a voyage: YARC's ship comes closer from the horizon while
; night turns to day, over a thin progress line. electron-builder shows its stock window and then runs
; customCheckAppRunning, so that is where it is redrawn.
; Many of the installer's steps take seconds in which its script can't draw. So the installer starts a
; second copy of itself that installs nothing: it only draws in the first one's window until that closes.
; The layers are PNGs that scripts/render-installer-voyage.mjs makes.

ManifestDPIAware true

!include "LogicLib.nsh"
!include "WinMessages.nsh"
!include "FileFunc.nsh"
!include "getProcessInfo.nsh"
Var pid

!macro customCheckAppRunning
  !ifndef BUILD_UNINSTALLER
    ${ifNot} ${Silent}
      !insertmacro startVoyage
    ${endIf}
  !endif
  !insertmacro IS_POWERSHELL_AVAILABLE
  !insertmacro _CHECK_APP_RUNNING
!macroend

; Runs first in the installer's .onInit.
!macro preInit
  !ifndef BUILD_UNINSTALLER
    ${GetParameters} $R0
    ClearErrors
    ${GetOptions} $R0 "--draw-voyage-in=" $R1
    ${ifNot} ${Errors}
      Push $R1
      Call sail
      Quit
    ${endIf}
  !endif
!macroend

!ifndef BUILD_UNINSTALLER

!define WINDOW_WIDTH 440
!define WINDOW_HEIGHT 324

; What the installer is doing, told to the copy that draws with a property of the window.
!define VOYAGE_STAGE "YarcVoyageStage"
!define STAGE_OPENING 1
!define STAGE_ARRIVED 2

Var windowsDpi
Var windowWidth
Var windowHeight
Var stockWindow
Var picturePart
Var progressBar
Var canvas
Var canvasBitmap
Var graphics
Var titleFont
Var textFont
Var voyage ; how far it is, 0 to 10000
Var skyNight
Var skyDawn
Var skyDay
Var landNight
Var landDawn
Var landDay
Var sun
Var shipNight
Var shipDay

; The window of the installer: this one's own, or for the copy that draws, the first one's.
Var installerWindow

!macro onScreen LENGTH RESULT
  System::Call 'kernel32::MulDiv(i ${LENGTH}, i $windowsDpi, i 96) i.s'
  Pop ${RESULT}
!macroend

; Cloaked rather than hidden: electron-builder shows its window itself, a moment before it can be redrawn.
!macro cloak ON
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 13, *i ${ON}, i 4)' ; DWMWA_CLOAK
!macroend

!define MUI_CUSTOMFUNCTION_GUIINIT hideStockWindow
Function hideStockWindow
  !insertmacro cloak 1
FunctionEnd

; Leaves the picture in $2, $6 by $7 in size, or its own size if $6 is 0. It is a copy in memory:
; GDI+ keeps the file of a picture it uses locked, and then the installer couldn't delete it.
!macro loadImage FILE
  File "/oname=$PLUGINSDIR\${FILE}" "${BUILD_RESOURCES_DIR}\installer-voyage\${FILE}"
  System::Call 'gdiplus::GdipCreateBitmapFromFile(w "$PLUGINSDIR\${FILE}", *p .r1)'
  ${if} $6 = 0
    System::Call 'gdiplus::GdipGetImageWidth(p r1, *i .r6)'
    System::Call 'gdiplus::GdipGetImageHeight(p r1, *i .r7)'
  ${endIf}
  System::Call 'gdiplus::GdipCreateBitmapFromScan0(i r6, i r7, i 0, i 0xE200B, p 0, *p .r2)' ; PixelFormat32bppPARGB
  System::Call 'gdiplus::GdipGetImageGraphicsContext(p r2, *p .r3)'
  System::Call 'gdiplus::GdipSetInterpolationMode(p r3, i 7)'
  System::Call 'gdiplus::GdipSetPixelOffsetMode(p r3, i 4)'
  System::Call 'gdiplus::GdipDrawImageRectI(p r3, p r1, i 0, i 0, i r6, i r7)'
  System::Call 'gdiplus::GdipDeleteGraphics(p r3)'
  System::Call 'gdiplus::GdipDisposeImage(p r1)'
!macroend

; A layer the size of the window, in a device context of its own.
!macro loadPlate NAME FILE
  StrCpy $6 $windowWidth
  StrCpy $7 $windowHeight
  !insertmacro loadImage ${FILE}
  System::Call 'gdiplus::GdipCreateHBITMAPFromBitmap(p r2, *p .r4, i 0)'
  System::Call 'gdiplus::GdipDisposeImage(p r2)'
  System::Call 'gdi32::CreateCompatibleDC(p 0) p.r5'
  System::Call 'gdi32::SelectObject(p r5, p r4)'
  StrCpy $${NAME} $5
!macroend

!macro loadPicture NAME FILE
  StrCpy $6 0
  !insertmacro loadImage ${FILE}
  StrCpy $${NAME} $2
!macroend

!macro createFont SIZE WEIGHT RESULT
  !insertmacro onScreen ${SIZE} $2
  System::Call 'gdi32::CreateFont(i -$2, i 0, i 0, i 0, i ${WEIGHT}, i 0, i 0, i 0, i 1, i 0, i 0, i 5, i 0, t "Segoe UI") p.r3'
  StrCpy ${RESULT} $3
!macroend

Function loadVoyage
  System::Call 'user32::GetDC(p 0) p.r1'
  System::Call 'gdi32::GetDeviceCaps(p r1, i 88) i.r2' ; LOGPIXELSX
  StrCpy $windowsDpi $2
  !insertmacro onScreen ${WINDOW_WIDTH} $windowWidth
  !insertmacro onScreen ${WINDOW_HEIGHT} $windowHeight
  System::Call 'gdi32::CreateCompatibleDC(p r1) p.r2'
  StrCpy $canvas $2
  System::Call 'user32::ReleaseDC(p 0, p r1)'
  ; 24 bits: with an opacity channel, Windows would show the text see-through.
  System::Call '*(i 40, i $windowWidth, i $windowHeight, i 0x180001, i 0, i 0, i 0, i 0, i 0, i 0) p.r1'
  System::Call 'gdi32::CreateDIBSection(p 0, p r1, i 0, p 0, p 0, i 0) p.r2'
  System::Free $1
  System::Call 'gdi32::SelectObject(p $canvas, p r2)'
  StrCpy $canvasBitmap $2

  System::Call '*(i 1, p 0, i 0, i 0) p.r1'
  System::Call 'gdiplus::GdiplusStartup(*p .r2, p r1, p 0)'
  System::Free $1
  !insertmacro loadPlate skyNight sky-night.png
  !insertmacro loadPlate skyDawn sky-dawn.png
  !insertmacro loadPlate skyDay sky-day.png
  !insertmacro loadPlate landNight land-night.png
  !insertmacro loadPlate landDawn land-dawn.png
  !insertmacro loadPlate landDay land-day.png
  !insertmacro loadPicture sun sun.png
  !insertmacro loadPicture shipNight ship-night.png
  !insertmacro loadPicture shipDay ship-day.png

  !insertmacro createFont 22 700 $titleFont
  !insertmacro createFont 14 400 $textFont
  System::Call 'gdi32::SetBkMode(p $canvas, i 1)'
  System::Call 'gdi32::SetTextColor(p $canvas, i 0xFFFFFF)'

  FindWindow $stockWindow "#32770" "" $installerWindow
  FindWindow $stockWindow "#32770" "" $installerWindow $stockWindow
FunctionEnd

!macro startVoyage
  StrCpy $installerWindow $HWNDPARENT
  Call loadVoyage

  ; No title bar; Windows 11 rounds the corners and adds the shadow.
  System::Call 'user32::SetWindowLong(p $HWNDPARENT, i -16, i 0x920A0000)' ; WS_POPUP, WS_VISIBLE, WS_CLIPCHILDREN, WS_SYSMENU, WS_MINIMIZEBOX
  System::Call 'user32::SetWindowLong(p $HWNDPARENT, i -20, i 0x40000)' ; WS_EX_APPWINDOW
  System::Call 'dwmapi::DwmSetWindowAttribute(p $HWNDPARENT, i 33, *i 2, i 4)'
  System::Call 'user32::GetSystemMetrics(i 0) i.r2'
  System::Call 'user32::GetSystemMetrics(i 1) i.r3'
  IntOp $2 $2 - $windowWidth
  IntOp $2 $2 / 2
  IntOp $3 $3 - $windowHeight
  IntOp $3 $3 / 2
  System::Call 'user32::SetWindowPos(p $HWNDPARENT, p 0, i r2, i r3, i $windowWidth, i $windowHeight, i 0x24)'

  ; The stock window's logo, which Windows repaints by itself, becomes the whole picture.
  GetDlgItem $picturePart $stockWindow 1025
  System::Call 'user32::SetParent(p $picturePart, p $HWNDPARENT)'
  System::Call 'user32::SetWindowLong(p $picturePart, i -16, i 0x5000000E)' ; WS_CHILD, WS_VISIBLE, SS_BITMAP
  System::Call 'user32::SetWindowPos(p $picturePart, p 0, i 0, i 0, i $windowWidth, i $windowHeight, i 0x24)'
  ShowWindow $stockWindow ${SW_HIDE}
  GetDlgItem $1 $HWNDPARENT 1028 ; the installer's name and version, in two layers
  ShowWindow $1 ${SW_HIDE}
  GetDlgItem $1 $HWNDPARENT 1256
  ShowWindow $1 ${SW_HIDE}

  StrCpy $voyage 0
  ${if} ${isUpdated}
    !insertmacro nameVoyage "Updating ${PRODUCT_NAME}"
  ${else}
    !insertmacro nameVoyage "Installing ${PRODUCT_NAME}"
  ${endIf}
  Call drawVoyage
  System::Call 'gdi32::DeleteDC(p $canvas)' ; Windows can't paint a bitmap that is in use here
  SendMessage $picturePart 0x172 0 $canvasBitmap ; STM_SETIMAGE, IMAGE_BITMAP
  System::Call 'user32::RedrawWindow(p $HWNDPARENT, p 0, p 0, i 0x185)'
  !insertmacro cloak 0
  Exec '"$EXEPATH" /NCRC --draw-voyage-in=$HWNDPARENT' ; /NCRC: the first copy has checked the file
!macroend

; The window's own title is what the picture, the taskbar and screen readers show.
!macro nameVoyage TITLE
  SendMessage $HWNDPARENT ${WM_SETTEXT} 0 "STR:${TITLE}"
!macroend

; How far $voyage is into the part of it that starts at FROM, easing in and out: 0 to 1000 in RESULT.
!macro passed FROM LENGTH RESULT
  IntOp ${RESULT} $voyage - ${FROM}
  IntOp ${RESULT} ${RESULT} * 1000
  IntOp ${RESULT} ${RESULT} / ${LENGTH}
  ${if} ${RESULT} < 0
    StrCpy ${RESULT} 0
  ${elseIf} ${RESULT} > 1000
    StrCpy ${RESULT} 1000
  ${endIf}
  IntOp $R9 ${RESULT} * -2
  IntOp $R9 $R9 + 3000
  IntOp ${RESULT} ${RESULT} * ${RESULT}
  IntOp ${RESULT} ${RESULT} / 1000
  IntOp ${RESULT} ${RESULT} * $R9
  IntOp ${RESULT} ${RESULT} / 1000
!macroend

; OPACITY: 0 to 1000.
!macro drawPlate NAME OPACITY
  ${if} ${OPACITY} > 0
    IntOp $R9 ${OPACITY} * 255
    IntOp $R9 $R9 / 1000
    IntOp $R9 $R9 << 16
    IntOp $R9 $R9 | 0x1000000 ; AC_SRC_ALPHA
    System::Call 'msimg32::AlphaBlend(p $canvas, i 0, i 0, i $windowWidth, i $windowHeight, p $${NAME}, i 0, i 0, i $windowWidth, i $windowHeight, i R9)'
  ${endIf}
!macroend

; A length out of 10000 of $8, how near the ship is.
!macro atDistance LENGTH OFFSET RESULT
  IntOp ${RESULT} $8 * ${LENGTH}
  IntOp ${RESULT} ${RESULT} / 10000
  IntOp ${RESULT} ${RESULT} + ${OFFSET}
!macroend

; At $R1, $R2, $R3 wide and $R4 high. ATTRIBUTES: GDI+ image attributes, or 0.
!macro drawPicture NAME ATTRIBUTES
  System::Call 'gdiplus::GdipGetImageWidth(p $${NAME}, *i .R5)'
  System::Call 'gdiplus::GdipGetImageHeight(p $${NAME}, *i .R6)'
  System::Call 'gdiplus::GdipDrawImageRectRectI(p $graphics, p $${NAME}, i R1, i R2, i R3, i R4, i 0, i 0, i R5, i R6, i 2, p ${ATTRIBUTES}, p 0, p 0)'
!macroend

; From the left end of the progress line to $R1.
!macro drawLine COLOR
  System::Call 'gdiplus::GdipCreatePen1(i ${COLOR}, i 0x43C80000, i 0, *p .R2)' ; 400.0 wide
  System::Call 'gdiplus::GdipSetPenLineCap197819(p R2, i 2, i 2, i 0)'
  System::Call 'gdiplus::GdipDrawLineI(p $graphics, p R2, i 7400, i 29800, i R1, i 29800)'
  System::Call 'gdiplus::GdipDeletePen(p R2)'
!macroend

!macro drawLabel FONT TOP HEIGHT TEXT
  System::Call 'gdi32::SelectObject(p $canvas, p ${FONT})'
  !insertmacro onScreen ${TOP} $R1
  !insertmacro onScreen ${HEIGHT} $R2
  IntOp $R2 $R1 + $R2
  System::Call '*(i 0, i R1, i $windowWidth, i R2) p.R3'
  System::Call 'user32::DrawText(p $canvas, t "${TEXT}", i -1, p R3, i 0x25)' ; DT_CENTER, DT_VCENTER, DT_SINGLELINE
  System::Free $R3
!macroend

Function drawVoyage
  System::Store "S"
  !insertmacro passed 1500 3500 $2 ; dawn
  !insertmacro passed 5500 4000 $3 ; day
  !insertmacro passed 2500 4000 $4 ; daylight on the ship
  !insertmacro passed 3000 7000 $5 ; the sun's climb

  ${if} $2 < 1000
    !insertmacro drawPlate skyNight 1000
  ${endIf}
  !insertmacro drawPlate skyDawn $2
  !insertmacro drawPlate skyDay $3

  ; In hundredths of the window's own pixels, for a ship that moves smoothly.
  System::Call 'gdiplus::GdipCreateFromHDC(p $canvas, *p .r6)'
  StrCpy $graphics $6
  IntOp $6 $windowsDpi * 1000
  IntOp $6 $6 / 96
  IntFmt $6 "0.%05d" $6
  System::Call 'oleaut32::VarR4FromStr(w r6, i 0x409, i 0, *i .r7)'
  System::Call 'gdiplus::GdipScaleWorldTransform(p $graphics, i r7, i r7, i 0)'
  System::Call 'gdiplus::GdipSetInterpolationMode(p $graphics, i 7)'
  System::Call 'gdiplus::GdipSetPixelOffsetMode(p $graphics, i 4)'
  System::Call 'gdiplus::GdipSetSmoothingMode(p $graphics, i 4)'

  StrCpy $R1 2600
  IntOp $R2 $5 * -122
  IntOp $R2 $R2 / 10
  IntOp $R2 $R2 + 10000
  StrCpy $R3 14000
  StrCpy $R4 14000
  !insertmacro drawPicture sun 0
  System::Call 'gdiplus::GdipFlush(p $graphics, i 1)'

  ${if} $2 < 1000
    !insertmacro drawPlate landNight 1000
  ${endIf}
  !insertmacro drawPlate landDawn $2
  !insertmacro drawPlate landDay $3

  ; From 1100 on the horizon to 10000, slowly at first.
  IntOp $8 $voyage * $voyage
  IntOp $8 $8 / 10000
  IntOp $8 $8 * 43
  IntOp $9 $voyage * 57
  IntOp $8 $8 + $9
  IntOp $8 $8 / 100
  IntOp $8 $8 * 89
  IntOp $8 $8 / 100
  IntOp $8 $8 + 1100
  !insertmacro atDistance -23014 31000 $R1
  !insertmacro atDistance -10115 14200 $R2
  !insertmacro atDistance 34410 0 $R3
  !insertmacro atDistance 19530 0 $R4
  !insertmacro drawPicture shipNight 0
  ${if} $4 = 1000
    StrCpy $6 1
  ${else}
    IntFmt $6 "0.%03d" $4
  ${endIf}
  System::Call 'oleaut32::VarR4FromStr(w r6, i 0x409, i 0, *i .r7)'
  ; A colour matrix that only changes the opacity.
  System::Call '*(i 0x3F800000, i 0, i 0, i 0, i 0, i 0, i 0x3F800000, i 0, i 0, i 0, i 0, i 0, i 0x3F800000, i 0, i 0, i 0, i 0, i 0, i r7, i 0, i 0, i 0, i 0, i 0, i 0x3F800000) p.r6'
  System::Call 'gdiplus::GdipCreateImageAttributes(*p .r7)'
  System::Call 'gdiplus::GdipSetImageAttributesColorMatrix(p r7, i 0, i 1, p r6, p 0, i 0)'
  !insertmacro drawPicture shipDay r7
  System::Call 'gdiplus::GdipDisposeImageAttributes(p r7)'
  System::Free $6

  StrCpy $R1 36600
  !insertmacro drawLine 0x4DFFFFFF
  IntOp $R1 $voyage * 292
  IntOp $R1 $R1 / 100
  IntOp $R1 $R1 + 7400
  !insertmacro drawLine 0xFFFFFFFF
  System::Call 'gdiplus::GdipDeleteGraphics(p $graphics)'

  System::Call 'user32::GetWindowText(p $installerWindow, t .r1, i ${NSIS_MAX_STRLEN})'
  !insertmacro drawLabel $titleFont 230 30 $1
  !insertmacro drawLabel $textFont 260 20 "It opens by itself when it’s done."
  System::Store "L"
FunctionEnd

; Draws in the window on top of the stack until it closes. The first copy's progress bar runs from start
; to end while it unpacks, and starts over before and after that. The rest reports nothing, so the ship
; keeps coming closer there, slower and slower.
Function sail
  Pop $installerWindow
  Call loadVoyage
  GetDlgItem $picturePart $installerWindow 1025
  GetDlgItem $progressBar $stockWindow 1001
  System::Call 'user32::GetDC(p $picturePart) p.r9'
  StrCpy $R0 0 ; $voyage, but a hundred times as precise
  StrCpy $R1 0 ; where the bar was
  StrCpy $R2 0 ; how often it started over
  System::Call 'kernel32::GetTickCount() i.R3'
  ${do}
    ; $0: the point to sail to, $1: the pace, in milliseconds for most of the way there
    System::Call 'user32::GetProp(p $installerWindow, t "${VOYAGE_STAGE}") i.r2'
    ${if} $2 = ${STAGE_ARRIVED}
      StrCpy $0 1000000
      StrCpy $1 80
    ${elseIf} $2 = ${STAGE_OPENING}
      StrCpy $0 990000
      StrCpy $1 8000
    ${else}
      System::Call 'user32::SendMessageTimeout(p $progressBar, i 0x408, p 0, p 0, i 2, i 100, *p .r3)' ; PBM_GETPOS
      ${if} $3 < $R1
        IntOp $R2 $R2 + 1
      ${endIf}
      StrCpy $R1 $3
      ${if} $R2 = 0
        StrCpy $0 450000
        StrCpy $1 7000
      ${elseIf} $R2 = 1
        IntOp $0 $3 * 8 ; the bar ends at 30000
        IntOp $0 $0 + 450000
        StrCpy $1 500
      ${else}
        StrCpy $0 820000
        StrCpy $1 3000
      ${endIf}
    ${endIf}
    System::Call 'kernel32::GetTickCount() i.r4'
    IntOp $5 $4 - $R3
    StrCpy $R3 $4
    ${if} $5 > $1
      StrCpy $5 $1
    ${endIf}
    IntOp $0 $0 - $R0
    ${if} $0 > 0
      System::Call 'kernel32::MulDiv(i r0, i r5, i r1) i.r0'
      IntOp $R0 $R0 + $0
    ${endIf}
    IntOp $voyage $R0 / 100

    Call drawVoyage
    System::Call 'gdi32::BitBlt(p r9, i 0, i 0, i $windowWidth, i $windowHeight, p $canvas, i 0, i 0, i 0xCC0020)'
    Sleep 20
    System::Call 'user32::IsWindow(p $installerWindow) i.r2'
  ${loopUntil} $2 = 0
FunctionEnd

!endif

; $R0: the window of the YARC that was just installed, or 0.
!macro findYarcWindow
  StrCpy $R0 0
  ${do}
    FindWindow $R0 "Chrome_WidgetWin_1" "" 0 $R0
    ${if} $R0 == 0
      ${exitDo}
    ${endIf}
    System::Call 'user32::IsWindowVisible(p R0) i.r1'
    ${if} $1 != 0
      System::Call 'user32::GetWindowThreadProcessId(p R0, *i .r2)'
      System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r2) p.r3' ; PROCESS_QUERY_LIMITED_INFORMATION
      System::Call 'kernel32::QueryFullProcessImageName(p r3, i 0, t .r4, *i ${NSIS_MAX_STRLEN})'
      System::Call 'kernel32::CloseHandle(p r3)'
      ${if} $4 == $appExe
        ${exitDo}
      ${endIf}
    ${endIf}
  ${loop}
!macroend

; The first start of a new version can take many seconds while Windows scans its files. electron-builder
; closes the window before starting the app, so YARC is opened here and the ship sails on until its window shows.
!macro openYarcBehindVoyage
  !insertmacro nameVoyage "Opening ${PRODUCT_NAME}"
  System::Call 'user32::SetProp(p $HWNDPARENT, t "${VOYAGE_STAGE}", p ${STAGE_OPENING})'
  StrCpy $1 ""
  ${if} ${isUpdated}
    StrCpy $1 "--updated"
  ${endIf}
  ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"

  ${forEach} $R1 1 300 + 1
    Sleep 200
    !insertmacro findYarcWindow
    ${if} $R0 != 0
      System::Call 'user32::SetProp(p $HWNDPARENT, t "${VOYAGE_STAGE}", p ${STAGE_ARRIVED})'
      Sleep 500 ; for the ship to arrive
      System::Call 'user32::SetForegroundWindow(p R0)' ; only the program in front may pass that on
      ${exitFor}
    ${endIf}
  ${next}
  !insertmacro quitSuccess
!macroend
