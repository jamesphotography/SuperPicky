; 看图版安装脚本：把自己登记到 Windows 的「打开方式」，从不改默认软件。
; 不用 Tauri 的 fileAssociations：它会把每种扩展名的默认软件改成自己。
; 格式和 scanner.rs 的 EXTENSIONS 一致，去掉 Windows 上还不能显示的 HEIF（viewer.test.ts 会核对）。
;
; Viewer installer hooks: offers the app under "Open with" and never changes a default program.
; Tauri's own fileAssociations is not used because it overwrites each extension's default.
; Same formats as EXTENSIONS in scanner.rs, without HEIF, which Windows builds cannot show yet
; (checked by viewer.test.ts).

; 本文件在 MAINBINARYNAME 定义之前就被引入，所以名称要到用时才定义。
; This file is included before MAINBINARYNAME exists, so the names are defined on first use.
!macro VIEWER_NAMES
  !ifndef VIEWER_PROGID
    !define VIEWER_PROGID "${MAINBINARYNAME}.Image"
    !define VIEWER_APPKEY "Applications\${MAINBINARYNAME}.exe"
  !endif
!macroend

!macro VIEWER_ADD_FORMAT EXT
  WriteRegStr SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${VIEWER_PROGID}" ""
  WriteRegStr SHCTX "Software\Classes\${VIEWER_APPKEY}\SupportedTypes" ".${EXT}" ""
!macroend

!macro VIEWER_REMOVE_FORMAT EXT
  DeleteRegValue SHCTX "Software\Classes\.${EXT}\OpenWithProgids" "${VIEWER_PROGID}"
!macroend

!macro VIEWER_EACH_FORMAT ACTION
  !insertmacro ${ACTION} "nef"
  !insertmacro ${ACTION} "nrw"
  !insertmacro ${ACTION} "cr3"
  !insertmacro ${ACTION} "cr2"
  !insertmacro ${ACTION} "arw"
  !insertmacro ${ACTION} "raf"
  !insertmacro ${ACTION} "orf"
  !insertmacro ${ACTION} "ori"
  !insertmacro ${ACTION} "dng"
  !insertmacro ${ACTION} "pef"
  !insertmacro ${ACTION} "rw2"
  !insertmacro ${ACTION} "jpg"
  !insertmacro ${ACTION} "jpeg"
  !insertmacro ${ACTION} "tif"
  !insertmacro ${ACTION} "tiff"
  !insertmacro ${ACTION} "png"
  !insertmacro ${ACTION} "webp"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  !insertmacro VIEWER_NAMES
  WriteRegStr SHCTX "Software\Classes\${VIEWER_PROGID}" "" "${PRODUCTNAME} Image"
  WriteRegStr SHCTX "Software\Classes\${VIEWER_PROGID}\DefaultIcon" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\",0"
  WriteRegStr SHCTX "Software\Classes\${VIEWER_PROGID}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  WriteRegStr SHCTX "Software\Classes\${VIEWER_APPKEY}" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr SHCTX "Software\Classes\${VIEWER_APPKEY}\shell\open\command" "" "$\"$INSTDIR\${MAINBINARYNAME}.exe$\" $\"%1$\""
  !insertmacro VIEWER_EACH_FORMAT VIEWER_ADD_FORMAT
  !insertmacro UPDATEFILEASSOC
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro VIEWER_NAMES
  !insertmacro VIEWER_EACH_FORMAT VIEWER_REMOVE_FORMAT
  DeleteRegKey SHCTX "Software\Classes\${VIEWER_PROGID}"
  DeleteRegKey SHCTX "Software\Classes\${VIEWER_APPKEY}"
  !insertmacro UPDATEFILEASSOC
!macroend
