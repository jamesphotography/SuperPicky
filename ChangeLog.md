# SuperPicky 5.1.2

**What's new since 5.1.1:**

- **New: By Species.** See every photo of a bird across all the folders you have culled, as one wall of pictures. Sort by date, overall score, sharpness, aesthetics or stars, filter by year, place or flight, and crown one as your best. Click a photo to open it in the usual browser; Esc takes you back. It is under Tools > Photos by Species. Newly culled folders are added by themselves; for earlier ones, click **Add culled folders** and pick a parent folder. Your photos are not changed
- **Share card**: turn a photo, or a year of birding, into a picture to post. Four styles for a photo and three for a year, in Chinese or English, with your own fonts and name. Right-click an artwork in the Tree of Life, or use Quick Export
- **Photo reel**: make a silent MP4 from 5 to 20 photos in six styles: Cinema, Gallery, Field guide, Quick cuts, Photo wall and Dominoes, in 9:16, 3:4 or 16:9. Start from the Tree of Life's Portfolio, or from Quick Export with any photos you have selected
- **Tree of Life: Recap.** A year at a glance: species, new species, species by month and where you took them. The map and Regional Needs can show a single year too
- Cards and reels show the state or province at most, never coordinates
- **Fixed**: sorting by capture time could mix up photos numbered `(2)`, such as `A (2).NEF` next to `A.NEF`, taken at different times
- **Fixed**: in Quick Export, previews of photos picked in the grid could show as broken pictures
- Windows: By Species, share cards and reels have passed automated tests but have not been tried by hand on a Windows PC yet. If something looks wrong, please open an issue

---

# SuperPicky 5.1.2（中文）

**相比 5.1.1 的更新：**

- **新增「按鸟种看」**：把选过的所有文件夹里同一种鸟的照片铺在一起看。可以按时间、综合分、锐度、美学或星级排序，按年份、地点、飞版筛选，还能给一张戴上皇冠，定为这种鸟的最佳。点开照片就是平时的看图界面，按 Esc 返回。入口在「工具 → 按鸟种看照片」。以后选完片的文件夹会自动收进来；以前选过的，点「收进以前选过的」选一个上级文件夹即可。不会改动照片
- **分享卡**：把一张照片或一年的拍鸟成果做成图片，直接发到社交平台。单张四款、年度三款，可选中英文、自己电脑里的字体和署名。在生命树里右键成片，或在快速导出里制作
- **影集视频**：用 5–20 张照片生成没有声音的 MP4，六种款式：银幕、画展、图鉴、快闪、照片墙、多米诺；画幅有 9:16、3:4、16:9。可以从生命树的作品集开始，也可以在快速导出里直接用选中的照片做
- **生命树新增「回顾」**：一年拍了多少种、新增多少种、每个月多少种、在哪里拍的。地图和「地区缺鸟」也可以只看某一年
- 分享卡和影集上的地点最多写到省州，不会出现坐标
- **修复**：按拍摄时间排序时，文件名带 `(2)` 的照片（例如 `A (2).NEF` 和 `A.NEF`）拍摄时间不同，却会被排在一起，顺序错乱
- **修复**：快速导出里，从网格多选的照片有时预览显示为坏图
- Windows：「按鸟种看」、分享卡和影集通过了自动测试，但还没有在 Windows 电脑上实际试用过。遇到问题请提 issue

---

# SuperPicky 5.1.1

**What's new since 5.1.0:**

- **Shortcuts changed to match Lightroom Classic**: **S** now expands or collapses the burst of the current photo, in the grid and the single view. The slideshow, which used to be S, is now **⌘Enter** (Ctrl+Enter on Windows). ⌥S (Alt+S) still turns burst stacking on or off (#217, thanks to @realhamburger)
- **Fixed**: on Windows, a memory card in a card reader could be listed twice when importing, so every photo was copied twice (#218)
- **Fixed**: Empty Card refused cards from recent Canon cameras because of their XFVC video folder (#219)
- **After an import**, Open Destination opens the day folder the photos went into instead of the top folder; with several days, the latest one (#220)
- **Culling page**: once every listed folder is culled, the button says **Cull again** instead of Start culling, and View results is highlighted (#221)

---

# SuperPicky 5.1.1（中文）

**相比 5.1.0 的更新：**

- **快捷键有变，和 Lightroom Classic 一致**：**S** 改为展开或折叠当前照片所在的连拍，网格和单图里都能用；幻灯片放映原来是 S，现在改为 **⌘Enter**（Windows 是 Ctrl+Enter）。⌥S（Alt+S）仍是连拍堆叠的总开关（#217，感谢 @realhamburger）
- **修复**：Windows 上用读卡器导入时，同一张存储卡可能列出两次，每张照片都被复制两份（#218）
- **修复**：新款佳能相机的卡上有 XFVC 视频文件夹，导入后「清空存储卡」被拒绝（#219）
- **导入之后**，「打开目标文件夹」直接打开照片所在的日期文件夹，不再停在最上层；有几天的照片时打开最近一天（#220）
- **选片页**：列表里的文件夹都选过之后，按钮改为「重新选片」，并突出显示「查看结果」（#221）

---

# SuperPicky 5.1.0

**What's new since 5.0.9:**

- **Portfolio & Atlas is now called Tree of Life.** It opens on the tree; your archived photos are under Portfolio. Nothing you have collected changes
- **Tree of Life opening**: your photos fly in as a flock and land on the tree. It plays once a day when the page is first opened; click or press any key to skip, watch it again any time with Play animation at the top, or turn it off in Archive Settings. Right-click an artwork to make it the opening photo. While your tree is still empty, a demo with bundled photos plays once
- **Export the animation as a video.** Export video at the top of Tree of Life makes an MP4 from your own photos, landscape or portrait, to share anywhere. Place and date, and the SuperPicky name at the end, can be turned off
- **Tree of Life: Record from Culls.** Choose a culled folder, or a whole year, check the list of birds found and light them all at once. Unsure identifications are left unticked; **Record All** takes them too, and a batch can be undone. In the grid, select several photos and right-click to record just those. Past batches are listed next to the button and can be undone later
- **Tree of Life** can show a single country or state
- **Start page**: SuperPicky now opens with the Tree of Life. Choose Tree of Life, culling or the library (formerly Quick browse) when asked, or later in Settings > General, and your choice is kept; if you had set Quick browse, it stays
- **Folder tree**: select several folders (⌘ / Ctrl click, Shift click) and move them together by right-clicking or dragging
- **Change species** is back in the photo's right-click menu: one photo, all selected photos, or every photo of a species
- **Changing a whole species** first shows how many photos and bursts change and which folders they move to
- **To review** on the home screen is now off by default. Turn it on in Settings > General if you review photos after importing or culling
- **Change species** stays in the right-click menu, greyed out with the reason, when a photo has no culling record. The results bar also says why when no record matches
- **Folders without culling records** (for example after moving photos in Lightroom, which leaves the records behind) can now be culled again or reset. You are asked first, as all ratings are cleared
- **Fixed**: resetting a parent folder could take apart day folders inside it that had no culling records
- **Change species** now opens with the species found in this cull, most photographed first, and lists them first in searches; double-click to apply
- Resetting a folder more than 2 levels deep now needs a second confirmation, and one holding several day folders is refused, so a parent folder picked by mistake is not mixed up
- **Edited versions** such as `A_DxO.dng` saved next to the original now show right behind it with an "Edited" tag, and pass the same species and culling filters. They are not counted as culled photos
- **Fixed**: species searches, including **Change species**, now find banding codes (SEOW, NOHA) and eBird codes (sheowl) (#215)
- **New sort order, Overall score**: puts the best photos first, in the same order as the "#1 of 14 same-species" ranking. **Beauty** now uses it within a species too. Folders culled before 5.1 need a re-cull to get the score; until then they sort by stars and sharpness (#210)
- **Fixed**: changing the species while importing a finished photo left the old species keywords in the archived copy

---

# SuperPicky 5.1.0（中文）

**相比 5.0.9 的更新：**

- **「作品图鉴」改名为「生命树」**：点进来先看到树图，归档的成片在「作品集」里。已经收录的照片都不变
- **生命树开场动画**：您拍的照片像鸟群一样飞来，落到树上。每天第一次打开生命树时播放，点一下或按任意键跳过；想再看就点顶部的「播放动画」，也可以在「成片归档设置」里关掉。右键一张成片可以设为开场照片。还没有照片时，会用软件自带的照片演示一次
- **导出动画视频**：点生命树顶部的「导出视频」，用您自己的照片生成 MP4，横屏竖屏都可以，直接发到社交平台。拍摄地点和日期、结尾的软件名都可以不显示
- **生命树新增「从选片结果收录」**：选一个选过片的文件夹（也可以选整年），核对列出的鸟种后一次点亮。识别把握低的默认不勾，也可以按「全部收入」一起收；收完可以整批撤销。在照片网格里选中多张后右键，可以只收录这些照片。以前的批量收录列在按钮旁边，之后也能整批撤销
- **生命树**可以只看一个国家或省州
- **启动页**：启动后先打开生命树。可以在页面提示里或「设置 → 通用」选生命树、选鸟或图库（原来叫「快速看图」），选过就一直记住；以前设成快速看图的不变
- **文件夹树**：可以多选文件夹（⌘ / Ctrl 点击、Shift 连选），右键或拖动一起移动
- **改鸟种**回到照片右键菜单：可改一张、改选中的多张，或把整个鸟种一起改掉
- **整个鸟种一起改之前**，先列出会改多少张、多少个连拍组、照片会移到哪些文件夹
- **首页的「待复核」**改为默认关闭，需要复核的人可以在「设置 → 通用」打开
- **改鸟种**：照片没有选片记录时，右键菜单里显示为灰色并说明原因；一条记录都没对上时，选片结果栏也会说明
- **没有选片记录的文件夹**（例如在 Lightroom 里移动过照片，记录不会跟着走）现在也能重新选片或重置。会先请你确认，因为星级会全部清除
- **修复**：重置上级文件夹时，可能把里面没有选片记录的日期文件夹拆开
- **改鸟种**打开就列出这次拍到的鸟种，张数多的在前，搜索时也排在最前；双击直接改
- 重置超过 2 层子文件夹的文件夹要再确认一次；里面有多个日期文件夹时不能一起重置，避免误选上级文件夹把照片混在一起
- **修后的版本**：存在原片旁边的 `原名_DxO.dng` 等文件会紧跟在原片后面，带「已修」标记；按鸟种或选片结果筛选时和原片一起出现，不计入选片张数
- **修复**：改鸟种等处搜索鸟种时，可以用北美四字母代码（SEOW、NOHA）和 eBird 代码（sheowl）查到（#215）
- **新增「按综合分降序」排序**：最好的照片排在最前，只看一种鸟时和说明里的同种名次一致；按颜值排序时，同种照片也按综合分排。5.1 之前选过的文件夹要重新选片才有综合分，在那之前按星级和锐度排（#210）
- **修复**：导入成片时改了鸟种，归档的文件里还留着旧鸟种的关键词

---

# SuperPicky 5.0.9

**What's new since 5.0.8:**

- **Portfolio & Atlas (Labs)** is now on by default: archive finished photos by species and light up the Tree of Life. A short introduction to Labs appears once after updating; you can turn it off in Settings > Labs
- **Single photo view**: the zoom percentage no longer changes when you resize the window or go full screen
- **Fixed**: on Windows, the photo could disappear after clicking to zoom
- **Sort order** is remembered, instead of going back to sharpness every time you open a folder
- **When culling fails**, the message now shows the actual error and exit code
- **Fixed**: after renaming culled photos, culling them again wrongly said there were no photos to process
- **Fixed**: resetting a folder no longer moves photos out of subfolders that were culled on their own
- **Fixed**: changing the species of a burst could report success when nothing was changed. It now changes the photos it can and tells you which ones failed
- **Culling start screen**: when a folder can't be added because it overlaps another one, it now says which. Folders that can't be culled no longer block their subfolders
- **Fixed**: the update window could open behind Settings
- **Easier to see**: the thumbnail size slider, and icons in the Grey theme

---

# SuperPicky 5.0.9（中文）

**相比 5.0.8：**

- **作品图鉴（实验室）**现在默认打开：按鸟种归档成片，点亮生命之树。更新后会出现一次实验室介绍；不需要可在「设置 → 实验室」关闭
- **单图查看**：调整窗口大小或切换全屏时，缩放比例不再改变
- **修复**：Windows 上点击缩放后照片可能消失
- **排序方式**会记住，不再每次打开文件夹都回到按锐度排序
- **选片失败时**会显示真实的错误和退出码
- **修复**：选片后给照片改过名，再选片时误报「没有可处理的照片」
- **修复**：重置文件夹时，不再把单独选过片的子文件夹里的照片搬出来
- **修复**：给一组连拍改鸟种，有时没改成却显示成功。现在能改的照常改，没改成的会告诉你是哪几张
- **选片首页**：文件夹因为互相包含而没加入时，会说明和哪个重叠；不能选片的文件夹不再挡住它的子文件夹
- **修复**：更新窗口可能被设置窗口挡住
- **更容易看清**：缩略图大小滑块，以及灰色主题下的图标

---

# SuperPicky 5.0.8

**What's new since 5.0.7:**

- **Burst animations**: turn a burst into a GIF or MP4, with optional watermark and focus box. Select the burst and press Ctrl/⌘ + Shift + G, or right-click
- **Portfolio & Atlas (Labs)**: archive your finished photos by species and see which birds you have photographed. Drop photos or folders in, check the species, and archive. It replaces the Bird Stats & Lifers Dashboard; turn it on in Settings > Labs
- **Import**: two new folder layouts that sort photos by day
- **Several photos selected**: dragging in the grid now moves all of them
- **Export folders** no longer show up among your photos; Settings can turn them back on
- **Fixed**: parts of the picture could go missing while zooming a single photo
- **Fixed**: on Windows, "Show in Explorer" now finds photos inside subfolders
- **Fixed**: the Quick Export preview cut off the edges of the photo
- **Culling start screen** now says why a folder cannot be culled

---

# SuperPicky 5.0.8（中文）

**相比 5.0.7：**

- **连拍动图**：把一组连拍导出成 GIF 或 MP4，可叠加水印和对焦框。选中连拍后按 Ctrl/⌘ + Shift + G，或用右键菜单
- **作品图鉴（实验室）**：把修好的成片按鸟种归档，看看自己拍到了哪些鸟。拖入照片或文件夹，核对鸟种后归档。取代原来的「鸟类统计与生涯图鉴」，在「设置 → 实验室」打开
- **从存储卡导入**：新增两种按天分文件夹的目录格式
- **网格里多选后拖动**，会移动全部选中的照片
- **导出目录**里的照片默认不再混进照片列表，设置里可以重新打开
- **修复**：单张照片缩放时画面可能缺一块
- **修复**：Windows 上「在资源管理器中显示」找不到子文件夹里的照片
- **修复**：快速导出的预览会切掉照片边缘
- **选片首页**会说明某个文件夹为什么不能选片

---

# SuperPicky 5.0.7

**What's new since 5.0.6:**

- **Fixed**: on some Chinese-language Windows PCs with older integrated graphics, starting a cull failed at once with "[Errno 22] Invalid argument"
- **Bursts in single-photo view**: ←/→ stay inside the expanded burst or your selection, and the filmstrip shows which photos belong together
- **Deleting a collapsed burst** now asks: only the cover, or the whole burst. Deleting a frame no longer splits the burst
- **Rating filter**: choose ≥, = or ≤, or show only unrated photos
- **Bird ID country** can be picked right on the culling start screen; the empty list of common countries is fixed
- **"Other birds"** in the species filter shows birds that were not identified
- **Quick Export**: choose the aspect ratio and padding for crop-to-bird, and optionally draw the camera's focus box
- **Side panels** can be dragged to any width

---

# SuperPicky 5.0.7（中文）

**相比 5.0.6：**

- **修复**：部分中文 Windows 旧核显电脑点「开始选片」立即报「[Errno 22] Invalid argument」
- **单图里看连拍**：←/→ 只在展开的连拍组或所选照片里走，胶片条能看出哪些是同一组
- **删除收起的连拍**会先问：只删封面，还是整组；删掉中间一张不再把连拍拆成两组
- **星级筛选**可选 ≥、=、≤，也可以只看未评星
- **识鸟国家**可以直接在选片首页选择；修复常用国家列表是空的
- 鸟种筛选新增**「其他鸟类」**，找出没认出鸟种的照片
- **快速导出**：按鸟裁剪可选比例和留白，还可以叠加相机对焦框
- **左右侧栏**可以拖动调整宽度

---

# SuperPicky 5.0.6

**What's new since 5.0.5:**

- **CPU-only option**: if an old graphics card or an unstable driver crashes during culling, turn on Settings → Advanced → Performance → "Use CPU only, not the graphics card". It is slower
- **Automatic protection on Windows**: if SuperPicky quits unexpectedly while using the graphics card, the next run switches to the CPU and tells you. You can turn this off again in Settings
- **Mark several photos in single-photo view**: select more than one there, and flags, stars and color labels apply to all of them
- **Fixed**: folders with only JPGs had no burst groups. Cull the folder again to get them
- **Fixed**: with photos left in place, changing the species of a burst skipped the selected photo
- **Fixed**: returning to the grid from a photo moved it to the bottom row; the grid now stays where it was
- **Fixed**: Space zoomed the photo behind an open dialog. Space or Enter now confirms moving to the Trash, and Esc cancels
- **Narrower dialogs**: Settings, Change species and similar windows no longer stretch across large screens
- **Mac**: SuperPicky and SuperPicky Photo now state that they need macOS 15 or later

---

# SuperPicky 5.0.6（中文）

**相比 5.0.5：**

- **可以只用 CPU**：显卡老旧或驱动不稳、选鸟时崩溃，可在设置 → 高级 → 性能打开「只用 CPU，不用显卡」，速度会变慢
- **Windows 自动保护**：用显卡时程序异常退出，下次会自动改用 CPU 并提示你，可以在设置里关掉
- **单图里可以一次标多张**：在单图模式选中多张后，旗标、星级和色标会标到全部选中的照片
- **修复只拍 JPG 的文件夹分不出连拍组**，重新选一次片就能分组
- **修复照片「留在原处」时给连拍组改鸟种**，被选中的那张没有改到
- **修复从大图回到网格时照片跳到最后一行**，现在停在原来的位置
- **修复弹窗打开时按空格会放大后面的照片**；移到废纸篓的确认框可以按空格或回车确认，按 Esc 取消
- **弹窗不再过宽**：设置、改鸟种等窗口在大屏上不会拉得很长
- **Mac**：完整版和摄影版都会标明需要 macOS 15 或更新的系统

---

# SuperPicky 5.0.5

**What's new since 5.0.4:**

- **Cull right after importing**: turn on "Cull after importing" in the import window (off by default). Folders culled before only get their new photos added; nothing is reset
- **To review**: imported days and folders you have culled are listed at the top of the culling page as one batch. SuperPicky remembers which photos you have seen and opens at the first one you have not
- **Finish a review**: after you confirm, the photos you rejected go to the Trash and everything else stays where it is. Picks and quick-collection photos can go straight to your editor or Quick Export
- **No more double imports**: inserting the same card again skips photos already imported, even after they were sorted or renamed. Photos you deleted in SuperPicky are not brought back unless you ask
- **Safer "ready to format"**: shown only after the files were actually checked. Unsupported files and file types you left out are pointed out
- **Empty the card** after an import, once you confirm. This cannot be undone
- **Your own completion sound**: choose a WAV, MP3, M4A or FLAC file in Settings → Culling, with preview. At most 10 seconds are played
- **Smaller Mac update** (about 87 MB instead of 127 MB)
- **New splash photo**: "Blue Sea Blossoms", Australia
- **Fixed**: choosing where photos go after culling (such as leaving them in place) on the culling page failed with "Invalid value", and later changes there were not saved either
- **Fixed on Windows**: culling results on a NAS or network share could not be read, so Statistics showed "databases could not be read" and stars were missing in folders opened by their network path

---

# SuperPicky 5.0.5（中文）

**相比 5.0.4：**

- **导入后可自动选鸟**：在导入窗口打开「导入后自动选鸟」（默认关闭）。选过的文件夹只补新照片，不会重置
- **待复核**：导入的几天照片、选完鸟的文件夹会合成一批，列在选片台最上方。软件记住看过哪些，再次打开停在第一张没看的
- **完成复核**：确认后把你排除的照片移入废纸篓，其余留在原位。留用和快速收藏的照片可以直接发送到编辑器或快速导出
- **不再重复导入**：再插同一张存储卡会跳过导入过的照片，整理或改名后也认得。在软件里删掉的不会再导回来，除非你要求重新导入
- **「可以格式化」更可靠**：文件真正核对过才显示。不支持的文件、没勾选的类型都会说明
- **导入后可清空存储卡**：需要你确认，清空后无法恢复
- **提示音可以换成自己的**：在设置 → 选片里选 WAV、MP3、M4A 或 FLAC 文件，可以试听，最多播放 10 秒
- **Mac 更新包更小**：约 127 MB 减到 87 MB
- **启动画面换新**：澳大利亚的《碧海繁花》
- **修复选片台「选片后」选「留在原处」等选项时报「值不合法」**，之后改的其他参数也存不进去
- **修复 Windows 上读不了 NAS（网络共享）里的选片结果**：统计页提示「数据库无法读取」，用网络路径打开的文件夹不显示星级

---

# SuperPicky 5.0.4

**What's new since 5.0.3:**

- **New: "Bird" zoom in the single view** (Shift+Z): fills the view with the bird and remembers your choice. Dark birds are brightened on screen while you look; hold L to see the original brightness, or turn it off in Settings so birds are brightened only while L is held. Photos are never changed
- **Rarity is back**: the photo info and the bird name lookup show the level, colour and score again, as in 4.6.4
- **Your own rarity index is back**: import it in Settings → Culling to see it next to the rarity
- **Progress for batch work**: deleting, moving and copying many photos now shows a progress bar and the current file name
- **Fixed on Windows**: changing the stars of hundreds of photos at once could fail with "the file name or extension is too long"
- **Fixed on Windows**: dragging a folder into the app could fail with a WebView2 no-response error

---

# SuperPicky 5.0.4（中文）

**相比 5.0.3：**

- **单张视图新增「适合鸟」**（Shift+Z）：让鸟占满画面，并记住你的选择。暗处的鸟看的时候自动调亮，按住 L 看原亮度；也可以在设置里改为只在按住 L 时调亮。只影响显示，不改照片
- **罕见度回来了**：照片信息和鸟名查询重新显示等级、颜色和分数，和 4.6.4 一样
- **自定义罕见指数回来了**：在「设置 → 选片」导入后，显示在罕见度旁边
- **批量操作显示进度**：删除、移动和复制很多照片时，现在有进度条和正在处理的文件名
- **修复 Windows 上一次改几百张星级会失败**，提示「文件名或扩展名太长」
- **修复 Windows 上拖入文件夹报 WebView2 无应答**

---

# SuperPicky 5.0.3

**What's new since 5.0.2:**

- **Fixed: manual focus shots marked as missed focus.** On Panasonic, Canon, Fujifilm, Sony and Olympus / OM System cameras, sharp photos taken with manual focus could get a red label and a lower star rating. **To update photos you have already culled, cull that folder again**
- **Fixed: Panasonic RW2 photos were blank.** Thumbnails and the full view now show, and shooting data is complete
- **Fixed**: with burst stacking or a filter on, pressing X to reject a photo could jump back to the first photo in the folder. It now stays where you were
- **Fixed**: when comparing the photos of a collapsed burst, a second mark could land on a different photo from the one you were looking at
- **Easier to see**: the buttons that hide the side panels are now always visible and wider, and the filmstrip's scroll bar is lighter and thicker
- **Fixed: resetting or re-culling a folder deleted its `.xmp` files, including Lightroom edits.** Files holding edits from other apps, or places and keywords you added, are now kept, and only what SuperPicky wrote is cleared. `.xmp` files in subfolders you made yourself are no longer touched
- **Fixed**: when sorting photos into folders, DxO PhotoLab `.dop` files were left behind and `.JPG` could be renamed to `.jpg`. The `.dop` files now move with their photos and file names stay as they were
- **Clearer when stars are not written**: if Star rating or metadata writing is turned off in Settings, the culling page and the log now say that Lightroom and Bridge will not show the stars
- **Sorting inside a burst**: with burst stacking on, an expanded burst now follows the chosen sort, such as sharpness or aesthetics, instead of always being in shooting order
- **More reliable in-app updates**: an interrupted update download now continues where it stopped, and a server that stalls or is very slow is replaced by another one
- **Colour labels in your language**: labels you add by hand now use the app's language, like the ones added by culling, so Lightroom in the same language can show their colours
- **Fixed**: after culling several folders was stopped or failed part-way, the folder being culled still showed its old stars and photos
- **Fixed**: a successful reset could report photos as "not found"

---

# SuperPicky 5.0.3（中文）

**相比 5.0.2：**

- **修复手动对焦的照片被误判为脱焦**：松下、佳能、富士、索尼和奥林巴斯 / OM System 相机用手动对焦拍的照片，即使清晰也可能被打上红标、星级偏低。**已经选过的照片，需要对那个文件夹重新选片才会更新**
- **修复松下 RW2 照片没有画面**：缩略图和大图现在都能正常显示，拍摄参数也更完整
- **修复按 X 排除照片后跳回第一张**：打开连拍堆叠或使用筛选时可能出现，现在会停在原来的位置
- **修复对比时标记打错照片**：对比一组收起的连拍时，连续标记的第二下可能打到另一张照片上
- **更容易看到的按钮和滑块**：两侧面板的折叠按钮现在一直可见，也更宽；底部胶片条的滑块颜色更浅、更粗
- **修复重置或重新选片会删掉 `.xmp` 文件（包括 Lightroom 修图）**：里面有其他软件的修图，或你自己填的地点、关键字时，现在会保留文件，只清掉 SuperPicky 写的部分。你自己建的子文件夹里的 `.xmp` 也不再改动
- **修复整理文件夹时漏掉 DxO 修图文件**：DxO PhotoLab 的 `.dop` 现在跟着照片一起搬，`.JPG` 也不会再被改成 `.jpg`
- **星级没有写进照片时会提醒**：设置里关掉了「星级评分」或选了「不写入」时，选片页和日志会说明 Lightroom、Bridge 里看不到星级
- **连拍组内也能排序**：打开连拍叠堆后，展开的一组现在跟随所选的排序（锐度、美学等），不再固定按拍摄顺序
- **应用内更新更容易下完**：下载更新包中途断开后会接着下，不用从头来；线路卡住或太慢时会自动换一条
- **手动打的色标跟随界面语言**：和选片自动打的一致，界面语言相同的 Lightroom 能正确显示颜色
- **修复多文件夹选片中途停止后不刷新**：停止或失败的那个文件夹，现在会马上显示最新的星级和照片
- **修复重置成功却提示「文件未找到」**

---

# SuperPicky 5.0.2

**What's new since 5.0.1:**

- **New: SuperPicky Photo**: a separate, small download for anyone who just wants to look through photos fast. It opens RAW files at once, with star ratings and filters, appears under "Open with" for photos, and has no bird culling or AI models. It can be installed next to SuperPicky
- **Drop folders to start culling**: drag photo folders from Finder or File Explorer onto the culling page, several at a time if you like
- **The last step of culling is much faster**: writing the scores of 600 RAW files went from 11.5 to 1.5 seconds in our test, and the progress is now shown
- **Culling starts sooner**: reading the capture times of 1,585 Nikon RAW files went from 15 to 3 seconds in our test, and the progress is now shown from the start
- **Update notice**: SuperPicky checks for a new version once at startup and only tells you when there is one. Nothing is downloaded by itself; you can turn it off in Settings → About
- **Fixed**: "Organize by" had no effect in 5.0, so culled photos always stayed in one folder. Photos now go into species or rating folders again, as you set it. **Prefer them left where they are? Choose "Leave in place" on the culling page before you start**
- **Fixed**: a change made in Settings, such as turning on automatic bird identification, could be missed when culling was started right after it. The log now also says whether bird identification was on
- **Fixed**: a folder whose photos had already been sorted into subfolders, including by 4.x, was reported as having no photos and could not be culled again
- **Fixed on Windows**: apps you added for editing no longer show as "not found"
- **Fixed**: the temporary workspace listed ordinary folders as "damaged batches", and its location could then not be changed. Your photos were not affected
- **Fixed**: scores were not written to some Nikon high-efficiency NEF files
- **Fixed**: text in menus and toolbars overlapping or cut off in small windows or with large text; the info panel now hides by itself when the window is narrow
- **Mac: macOS 15 or newer is now required.** Every Mac with Apple silicon can update to it for free

---

# SuperPicky 5.0.2（中文）

**相比 5.0.1：**

- **新增 SuperPicky 摄影版**：给只想快速看照片的人，单独下载，体积很小。RAW 点开就看，能打星、能筛选，也会出现在照片的「打开方式」里；不含选鸟功能和 AI 模型，可以和 SuperPicky 同时安装
- **拖入文件夹就能开始选片**：从访达或文件资源管理器把照片文件夹拖到选片页面，可以一次拖多个
- **选片最后一步快了很多**：实测 600 张 RAW 写入评分从 11.5 秒降到 1.5 秒，并且会显示进度
- **选片开始得更快**：实测读取 1585 张尼康 RAW 的拍摄时间从 15 秒降到 3 秒，并且从一开始就显示进度
- **新版本提示**：启动时检查一次，有新版本才提示，不会自动下载；可以在「设置 → 关于」里关闭
- **修复「组织方式」设置不起作用**：5.0 里不管怎么选，选片后照片都平铺在原文件夹。现在会按设置分到鸟种或星级文件夹。**如果你习惯照片留在原处，请在开始前把选片页面的「选片后」改成「留在原处」**
- **修复刚改完设置就开始选片时，可能仍按旧设置处理**：比如刚打开自动识鸟，却没有识别鸟种。日志开头现在会写明这次有没有开识鸟、照片怎么分文件夹
- **修复已经分好文件夹的照片无法重选**：包括 4.x 整理过的文件夹，之前会提示没有照片
- **修复 Windows 上添加的修图软件显示「找不到该应用」**
- **修复临时工作区误报「损坏的批次」**：普通文件夹被当成了批次，还导致工作区位置改不了。照片没有受影响
- **修复部分尼康高效压缩 NEF 没有写入评分**
- **修复小窗口或大字号下菜单、工具栏文字重叠或显示不全**；窗口变窄时，右侧信息栏会自动收起
- **Mac 版现在需要 macOS 15 或更新的系统**。所有苹果芯片的 Mac 都可以免费升级

---

# SuperPicky 5.0.1

**What's new since 5.0.0:**

- **Fixed on Windows**: on a Chinese-language system, culling a folder whose path contains Chinese characters found 0 photos or stopped with "unable to open database file". Bird ID had the same problem with such paths. If you ran into this, a folder with a garbled name may be left next to your photo folder; check that it holds no photos of yours, then delete it
- **The window opens the way you left it**: SuperPicky remembers its size, position and whether it was maximized. If the display it was on is no longer connected, it opens on the main one

---

# SuperPicky 5.0.1（中文）

**相比 5.0.0：**

- **修复 Windows 上中文路径无法选片**：中文系统里，照片文件夹的路径含中文时，选片会显示 0 张照片，或者报错「unable to open database file」。识鸟遇到这类路径也有同样的问题，一并修好。如果遇到过，照片文件夹旁边可能多出一个名字是乱码的文件夹（例如「娴嬭瘯」），确认里面没有你的照片后可以直接删除
- **记住窗口大小**：再次打开时，恢复上次的窗口大小、位置和最大化状态。原来的显示器没接上时，会在主显示器上打开

---

# SuperPicky 5.0.0

**What's new since 4.6.5 — a new app:**

- **A new, much faster photo browser**: SuperPicky 5.0 replaces the old window. Folders of thousands of RAW files open straight away from the camera's own previews; grid, single view and side-by-side compare; stars, pick / reject and colour labels are saved to XMP so Lightroom reads them
- **Tuned to each drive**: SuperPicky measures how fast each drive reads. On slower drives such as hard disks and NAS, thumbnails you have seen are cached on your computer, so opening the folder again is much faster. Photos on very slow drives are copied to a local workspace before they open in your editor
- **Smart bird crops**: in culled folders, grid thumbnails zoom in on the bird, always keeping the head and whole body. On by default and display only, photos are not changed; switch it with the toolbar button or Z. Quick Export can use the same crops
- **True colours**: photos shot in Adobe RGB, RAW previews included, are shown in their real colours; Quick Export converts them to sRGB so they look right everywhere
- **More picture formats**: TIFF, PNG and WebP files are shown next to your RAW files, and HEIC / HIF on Mac. An edited picture with the same name as a RAW stays separate, with its own stars
- **Viewing**: hold the mouse button for a magnifier; slideshow (S); with dual monitors, show the current photo on the other one (D); photos added to the open folder appear by themselves; optionally go to the next photo after each star
- **A culling home page**: add folders, set the star split, sharpness, aesthetics, flight, burst and Bird ID in one place, and watch the bird crops and the log while it runs. You can keep browsing during a cull; photos in the folders being culled are locked against moving, deleting, renaming and editing until it finishes
- **Choose clarity or aesthetics**: a new slider in the culling settings sets how much each counts in the ranking, from head clarity only to aesthetics only
- **Better picks when the eye is visible**: the clarity side of the ranking now looks at the eye, the beak and how sure the AI is of the bird as well as sharpness, so photos with a clearly visible head rank higher. Folders culled before keep their stars until you cull them again; SuperPicky tells you before culling only the new photos in them
- **Results in the browser**: species, focus, head sharpness, aesthetics and burst groups become filters and sorts, bursts are stacked, and changing a rating or species is written back to SuperPicky's results
- **Several folders in one go**: they are culled one after another. A stopped folder continues where it left off; a folder already culled only processes photos added since, so your own ratings stay. Culling everything again is one click away and asks first
- **Identify a bird**: drop, choose or paste any photo, or take a screenshot. One click confirms the species for the photo and its burst
- **Bird name lookup**: search by English, Chinese, pinyin or scientific name, eBird code or 4-letter code
- **Custom tags**: a photo can be labelled with something other than a bird, such as a mammal or a landscape; tags you use often are one click away (#179)
- **Not a bird**: when a photo was taken for a bird by mistake, mark it in the Change species window; its species is cleared and it moves to the low-rating folder. Culled folders can also be sorted by stars
- **Batch rename**: templates with date, species, camera and sequence number, a live preview and undo. Ratings, species and bursts follow the new names
- **More tools**: card import that can write a second backup copy at the same time, with a read-back check that tells you when the card is safe to format; send to your editor (Mac and Windows); quick export; on Mac, import to Apple Photos. Video thumbnails and hover previews are Mac only for now
- **Labs** (**Settings → Labs**, all off by default): HTML report; eBird checklist (CSV, saved only on your computer); video analysis; bird statistics with your life list by year and region
- **The new AI engine from 4.7**: all models run on ONNX Runtime instead of PyTorch, with the same ratings and species. Windows uses almost any graphics card through DirectML; Mac uses the Apple GPU through CoreML (the first cull after installing takes about 30–40 seconds longer while macOS prepares the models). The engine now stays loaded, so the next cull or Bird ID starts without waiting
- **Lightroom Classic plug-in**: works as in 4.x — identify birds from inside Lightroom while SuperPicky is open. The menu item now also appears under File, and the plug-in's menus and messages follow Lightroom's language (Simplified and Traditional Chinese; before, they were always in English). An older plug-in keeps working; the Mac installer updates it, and on Windows you click Install in Settings to update. Install it from the Mac installer or, on both systems, from Settings
- **The log is still there**: open a folder you culled before, with 5.0 or 4.x, and the console shows its processing log again
- **A sound when a cull finishes**, now on Windows too; switch it off in the culling settings
- **Anonymous usage statistics**, as in 4.6: app version, system, language and a random ID that changes daily, never photos or paths. Turn it off in **Settings → About**
- **Your settings are kept**: 5.0 reads the settings of your current SuperPicky. On Mac it replaces 4.x
- **Not in 5.0**: the old 4.x window with its crop workspace, and Intel Macs — Intel Macs stay on the 4.6 series
- **Windows**: the installer is not code-signed yet; if SmartScreen warns, choose "More info → Run anyway"
- **System requirements**: Mac with Apple silicon on **macOS 14 Sonoma or newer**; Windows 10/11 64-bit

Thanks to @al-caughey for testing and suggestions.

---

# SuperPicky 5.0.0（中文）

**相比 4.6.5：全新的应用**

- **全新的看图浏览器，快得多**：SuperPicky 5.0 取代了原来的窗口。几千张 RAW 的文件夹直接用相机内嵌预览打开，不用等；网格、单张、并排对比；星级、留用 / 排除、色标写进 XMP，Lightroom 能直接读到
- **针对不同硬盘自动优化**：自动测出每个硬盘的读取速度。机械盘、NAS 等慢盘会把看过的缩略图缓存在本机，再次打开快得多；特别慢的盘上的照片发送到修图软件时，会先复制到本机工作区再打开
- **缩略图智能裁剪**：选过鸟的文件夹里，网格缩略图自动放大到鸟，保证鸟头和整只鸟完整。默认开启，只影响显示，不改照片；工具栏按钮或 Z 键切换。快速导出也可以用同样的裁剪
- **颜色准确**：用 Adobe RGB 拍的照片（包括 RAW 预览）按真实颜色显示；快速导出会转成 sRGB，发到哪里颜色都正常
- **支持更多图片格式**：TIFF、PNG、WebP 和 RAW 一起显示，Mac 上还支持 HEIC / HIF。修好的图即使和 RAW 同名也单独显示，星级互不影响
- **看图更方便**：按住鼠标出现放大镜；幻灯片放映（S）；双显示器时，可在另一台显示器上全屏显示当前照片（D）；文件夹里新增的照片会自动出现；可以设置打星后自动跳到下一张
- **选鸟首页**：添加文件夹，在一处调好星级配额、锐度、美学、飞行检测、连拍分组和自动识鸟，选片时能看到鸟的实时裁剪画面和日志。选片期间可以照常看图；正在选片的文件夹里，照片会锁定，结束前不能移动、删除、改名或修改
- **更看重清晰还是美学，你来定**：选片设置里新增「美学占比」滑块，决定排名时美学分占多少，可以从只看头部清晰度一直调到只看美学
- **眼睛看得清的照片排得更靠前**：清晰度这一侧除了锐度，现在还看眼睛、鸟喙是否清楚，以及 AI 认鸟的把握。以前选过的文件夹星级不变，重新选片后才会更新；只补选其中的新照片前，SuperPicky 会先提醒你
- **结果直接在浏览器里用**：鸟种、对焦、头部锐度、美学分、连拍组都能用来筛选和排序，连拍自动堆叠；改星级、改鸟种会同步写回 SuperPicky 的结果
- **一次选多个文件夹**：按顺序一个个选片。中途停过的接着上次继续；已选过的只处理后来加入的照片，你手动改的星级不受影响。想全部重选也只需点一下，开始前会先确认
- **识鸟**：拖入、选择或粘贴任意照片，也可以直接截图。一键确认，这张照片和同一组连拍都会设为该鸟种
- **鸟名查询**：可以用中文名、拼音、英文名、学名、eBird 代码或四字母代码查
- **自定义标签**：拍到的不是鸟（兽类、风景等）也能标注，常用标签点一下就能用（#179）
- **这不是鸟**：照片被误认成鸟时，在「更改鸟种」窗口里标一下，鸟名会清掉，照片移到低星文件夹。选过片的文件夹还可以按星级排序
- **批量重命名**：模板支持日期、鸟种、机身、序号等，实时预览，可以撤销。星级、鸟种和连拍分组会跟着新文件名走
- **更多工具**：存储卡导入（可同时多备份一份，并回读校验，核对无误才提示可以格式化）、发送到修图软件（Mac 和 Windows）、快速导出；Mac 上还能导入到 Apple Photos。视频封面和悬停预览目前仅限 Mac
- **实验室**（「设置 → 实验室」，默认全部关闭）：HTML 报告、eBird 清单（CSV，只保存在本机）、视频分析、鸟类统计（按年份和地区的生涯鸟种）
- **沿用 4.7 的新 AI 引擎**：所有模型改用 ONNX Runtime，不再使用 PyTorch，评星和识鸟结果不变。Windows 通过 DirectML 几乎任何显卡都能加速；Mac 通过 CoreML 使用苹果 GPU（安装后第一次选片会多花约 30–40 秒，系统在为这台 Mac 准备模型）。引擎加载后会一直待命，下一次选片或识鸟不用再等
- **Lightroom Classic 插件**：和 4.x 一样，SuperPicky 开着时可以在 Lightroom 里直接识鸟。「文件」菜单里也加了入口；插件的菜单和提示跟随 Lightroom 的语言（简体、繁体中文；以前一直是英文）。旧插件可以继续用；Mac 安装时会自动更新，Windows 在设置里点「安装」即可更新。没装过的，Mac 安装时会询问，两个系统也都可以在设置里安装
- **处理日志还能找回**：重新打开选过片的文件夹（5.0 或 4.x 选的都行），控制台会显示当时的处理日志
- **选片完成提示音**：现在 Windows 也有，可在选片设置里关闭
- **匿名使用统计**：与 4.6 相同，只含版本号、系统、语言和每日变更的随机编号，不含照片和路径，可在「设置 → 关于」关闭
- **保留原有设置**：5.0 沿用你现在 SuperPicky 的设置。Mac 上安装后会替换 4.x
- **5.0 不包含**：4.x 的旧窗口和裁剪工作区，也不支持 Intel Mac——Intel Mac 请继续使用 4.6 系列
- **Windows**：安装包暂未代码签名，如果 SmartScreen 拦截，点「更多信息 → 仍要运行」
- **系统要求**：Mac 需 Apple 芯片、**macOS 14 Sonoma 或更新**；Windows 10/11 64 位

感谢 @al-caughey 参与测试并提出建议。

---

# SuperPicky 4.7.0

**What's new since 4.6.5:**

- **A new AI engine, PyTorch removed**: all five models (bird detection, eye, flight, aesthetics and Bird ID) now run on ONNX Runtime, with the same ratings and species as before
- **Windows uses almost any graphics card**: DirectML speeds up NVIDIA, AMD and Intel graphics alike (DirectX 12); about 0.1 s per photo on an RTX 4090 laptop. Without a usable GPU it runs on the CPU automatically
- **One Windows installer instead of three**: no more choosing between CPU, CUDA 11.8 and CUDA 13; the installer is about 730 MB instead of 2 GB. Install it over your current version
- **Mac uses the Apple GPU through CoreML.** The first culling after installing takes about 30–40 seconds longer while macOS prepares the models for your Mac; after that it starts straight away
- **More stable**: if the graphics card fails during culling, every model switches to the CPU and the batch finishes; the log now says which engine each model used, and a crash leaves a trace for diagnosis
- **Bird ID**: eBird lists for Canada's 13 provinces and territories, so Canadian photos get a tighter species list (#178)
- **Removed**: Smart Retouch (denoise and color) in the crop workspace
- **Fixes**: captions written on Windows keep their line breaks; Bird ID no longer leaves a temporary JPG behind on Windows; a crash when closing the results browser while it was still working; faster startup on Mac
- **System requirements**: Mac with Apple silicon on **macOS 14 Sonoma or newer**; Windows 10/11 64-bit. Intel Macs stay on the 4.6 series

Thanks to @al-caughey for the Canadian province suggestion and testing.

---

# SuperPicky 4.7.0（中文）

**相比 4.6.5：**

- **换上新的 AI 引擎，不再使用 PyTorch**：鸟检测、鸟眼、飞鸟、美学、识鸟五个模型都改用 ONNX Runtime，评星和识鸟结果与之前一致
- **Windows 几乎任何显卡都能加速**：DirectML 支持 NVIDIA、AMD、Intel 显卡（需 DirectX 12）；RTX 4090 笔记本约 0.1 秒一张。没有可用显卡时自动用 CPU
- **Windows 只有一个安装包**：不用再在 CPU、CUDA 11.8、CUDA 13 之间选，安装包从 2 GB 降到约 730 MB，直接覆盖安装即可
- **Mac 通过 CoreML 使用苹果 GPU**。安装后第一次选片会多花约 30–40 秒，系统在为这台 Mac 准备模型，之后直接开始
- **更稳定**：选片中显卡出错时所有模型自动改用 CPU，把这一批跑完；日志里会写明每个模型用的是哪种引擎，程序崩溃也会留下排查记录
- **识鸟**：新增加拿大 13 个省和地区的 eBird 名录，加拿大的照片候选鸟种更准（#178）
- **下架**：裁剪工作区里的「智能修图」（降噪与调色）
- **修复**：Windows 上写入的说明不再丢换行；Windows 上识鸟不再残留临时 JPG；结果浏览器仍在后台工作时关闭会崩溃；Mac 启动更快
- **系统要求**：Mac 需 Apple 芯片、**macOS 14 Sonoma 或更新**；Windows 10/11 64 位。Intel Mac 请继续使用 4.6 系列

感谢 @al-caughey 提出加拿大省级名录的建议并参与测试。

---

# SuperPicky 4.6.5

**What's new since 4.6.4:**

- **Faster on Windows**: decoding, detection and scoring now run side by side; CPU-only PCs gain the most
- **More stable**: if the graphics card fails, culling carries on with the CPU; quitting on macOS no longer crashes; Reset never deletes photos by mistake
- **Writing inside RAW files really works**: CR2, CR3, NEF, RAF, ARW and RW2 are written in place; a bad write falls back to an .xmp sidecar automatically
- **Settings in four pages**: Common, Advanced, Labs and About, with one-click Restore Defaults
- **Labs**: incremental culling, multi-folder culling, report and eBird export, video
- **Smarter ratings**: out-of-focus shots get at most 2★; every species keeps at least one 2★ photo
- **Results browser**: rate and re-identify many photos at once, drag to select, search by file name, faster deleting
- **Choose which metadata fields are written**
- **Starting a folder that was already culled asks first**, so your manual edits are not overwritten
- **Fixes**: wrong results after Stop and Continue, burst photos not moving when re-rated, Sony bursts not grouped, and more

Thanks to @al-caughey for extensive testing and feedback, and to @yblpoi, @lincleejun and @Bensonson for code contributions.

---

# SuperPicky 4.6.5（中文）

**相比 4.6.4：**

- **Windows 提速**：解码、检测、评分同时进行，只用 CPU 的电脑提速最明显
- **稳定性增强**：显卡出错自动改用 CPU 继续，macOS 退出不再崩溃，重置不会误删照片
- **RAW 本体写入真正可用**：CR2、CR3、NEF、RAF、ARW、RW2 都能写进原文件，写坏会自动退回边车文件
- **设置分为四页**：常用、高级、实验室、关于，可一键恢复默认
- **实验室**：增量选片、多目录选片、报告与 eBird 导出、视频
- **评星更合理**：脱焦照片最多 2★；每种鸟至少留一张 2★
- **结果浏览器**：多张一起改星级、重新识别，支持框选和文件名搜索，删除更快
- **可选写入哪些元数据字段**
- **已选过的目录再点开始会先确认**，不会覆盖你手改的结果
- **修复**：停止后继续处理结果不对、改星级连拍不跟着移动、索尼连拍分不出组等

感谢 @al-caughey 的大量测试和反馈，感谢 @yblpoi、@lincleejun、@Bensonson 贡献代码。

---

# SuperPicky 4.6.4

This release brings a more accurate bird-ID model, a GPU build for RTX 50 series
cards, and a results browser that lets you delete, copy and open photos in bulk.

## What's new

1. **BirdTrace is now the bird-ID model** (FastViT-MA36, about 10,000 species, by
   Warden, [Hugging Face](https://huggingface.co/warden123/BirdTrace-FastViT-MA36-10K),
   CC BY-NC 4.0). In our hand-checked test batches it was clearly more accurate than
   the previous OSEA model (Victoria 97% vs 89.7%), and it knows recently split
   species that OSEA never learned (Opalton Grasswren: 98% vs 0%). OSEA has been
   removed. Culling now also sends BirdTrace a square crop around the bird with the
   real background, instead of a rectangle squashed into a square, which raised
   accuracy on the same batch from 96.0% to 97.1%. The command-line `--model` and
   `--tta` options were removed along with OSEA.

2. **A GPU installer for RTX 50 series cards (CUDA 13).** The regular CUDA installer
   has no GPU code for RTX 5050/5060/5070/5080/5090. On those cards it used to run
   without errors but identify the wrong species; it now detects this, uses the CPU
   so the results are correct, and says so in the log. The new `FullCUDA13`
   installer (PyTorch 2.14.1 + CUDA 13.0) runs on the GPU from GTX 16 series up to
   RTX 50 series and needs **NVIDIA driver 580 or newer**. It is about 2.2 GB, more
   than GitHub allows in one file, so it comes as one `.exe` plus two `.bin` files:
   download all three into the same folder, don't rename them, and run the `.exe`.

3. **Stop culling midway.** While culling runs, **Start Culling** becomes **Stop**.
   Photos already processed keep their ratings; next time you can continue from
   where it stopped or start over. (#144)

4. **No more silent wait at "100%".** The final steps — finishing Bird ID, assigning
   star ratings, writing ratings into the photos, organizing, cleaning up and
   videos — now show what they are doing and how far along they are, counting
   photos (a RAW+JPEG pair counts as one). If ExifTool stops responding (often
   antivirus scanning the photo folder), SuperPicky notices within 60 seconds
   instead of waiting over 5 minutes per batch, stops after two timeouts in a row
   and explains what to do. (#150)

5. **Delete, copy and open photos in bulk from the results browser.**
   - **Delete**: press **Delete** in the grid, or use **Delete…** in the right-click
     menu. If the photo you right-click is checked, every checked photo is deleted.
     The photo's `.xmp` sidecar and, for RAW+JPEG shots, the camera JPEG go to the
     Trash / Recycle Bin with it, and its cached previews are removed. (#127 #129
     #130 #131 #132 #133)
   - **Copy to Folder…** copies the checked photos, with their sidecars and paired
     JPEGs, to a folder you choose. Existing files are never overwritten; a name
     clash is saved as "name (1)".
   - **Open with an external app** now opens every checked photo, and **⌘1…⌘9**
     (Ctrl+1…Ctrl+9 on Windows) opens the current photo with the 1st…9th app in
     **Settings → External Apps**. Opening more than 20 at once asks first. (#128)

6. **Rating filter, navigation and sorting.** The Rating Filter has **All** and
   **None** buttons, and the chips follow one rule: lit is shown, unlit is hidden.
   **Previous / Next** are greyed out at either end. A new **Rating** sort puts the
   highest rating first, picked photos first within each rating, then the
   sharpest. (#137)

7. **Choose which file formats to process.** **Settings → Culling → File formats to
   process** lets you tick formats by camera brand, plus DNG, HEIF and *Standalone
   JPEG*. A JPEG with the same name as a RAW follows that RAW. Unprocessed files stay
   where they are, and the log lists how many of each format were skipped. (#126)

8. **Country for Bird ID, easier to set.** The Start Culling confirmation has a
   **Change Country…** link. Countries you pick in **More Countries** are added to
   the list, **Edit…** lets you remove them or restore the defaults, and **More
   Countries** now lists every country. (#143 #145)

9. **The region filter never widens to the whole world.** If nothing matches your
   state's eBird list, SuperPicky still widens to the country list, but a photo that
   matches nothing there now gets no species instead of a bird from another
   continent. 34 recently split species (Little Heron, Sahul Sunbird, Mongolian
   Gull …) are mapped back to their model class, so birds such as Striated Heron
   and Olive-backed Sunbird are no longer filtered out in Australia and China.

10. **Closing the window asks what you want.** The first time you close the main
    window, SuperPicky asks whether to keep running in the tray (for the Lightroom
    plugin) or quit, and remembers your choice (**Settings → External Apps**).
    Launching it again brings the running copy to the front instead of starting a
    second one. (#123)

11. **Find species more ways.** The species editor and bird-name lookup accept
    **eBird species codes** (`cangoo`, or a prefix like `cang`), North American
    **4-letter codes** (`CANG`; `GWTE` is now Green-winged Teal), and eBird / US
    English names such as *American Pipit* or *Gray Catbird*. (#119 #122 #140)

12. **Paste to identify.** Press **Ctrl+V** (**⌘V** on Mac) in the Bird ID panel to
    identify the image on the clipboard — a screenshot from any tool, or an image
    file copied in Explorer or Finder.

13. **Chinese interface:** the English name is shown under the Chinese bird name on
    thumbnails and in the detail panel, and species on China's *List of Wildlife
    under Special State Protection* (National Forestry and Grassland Administration
    and Ministry of Agriculture and Rural Affairs, 2021) show their protection
    class (国家一级 / 国家二级) in the detail panel, the bird-name lookup, the crop
    view and the shared report. This is display only and is not written into photos.

14. **Smaller conveniences.** Drop-down lists highlight the item under the mouse
    (#149); the HTML report's title starts with *SuperPicky* and has the app icon
    (#134); for tools that use the Bird ID API, each candidate carries pinyin, GBIF
    rarity and IUCN status, plus a new `all_results` list — contributed by
    @OscarKing888 (#114 #115).

## Fixes

15. **Flat layout: actions on RAW photos hit a hidden preview** (#118). *Open with*,
    *Copy Path*, *Show in Finder/Explorer*, star changes and deletion acted on the
    internal preview JPG instead of the RAW. Folders processed earlier are corrected
    automatically when opened.

16. **Topaz DNG files no longer stop the whole run** (#125). RAW files without a
    readable preview are skipped and listed in the log. When a camera RAW and a DNG
    share a name, the camera RAW is now always the one processed, instead of
    whichever the file system listed last.

17. **Lightroom shows 4★ / 5★ after promoting a photo**; it used to keep reading 3★.

18. **Screenshot identification works on Windows** (#113), and waits up to 3 minutes
    for the capture.

19. **The Bird ID country can no longer be saved as "── More Countries ──"** (#122),
    which silently turned off the regional filter for photos without GPS.

20. **Folders and wording.** In English and Traditional Chinese, low-rated photos no
    longer end up in a separate Simplified Chinese "其他鸟类" folder; the "Other
    birds" item in the species list works and is labelled properly (#148); dialogs no
    longer say files will be moved when *Organize by* is *Flat* or burst folders are
    off (#120 #145); the *Write to file* option no longer claims ratings go into CR3
    and other proprietary RAW files (#139).

21. **Reset really clears the folder on Windows** (#146); three report files used to
    be left behind.

22. **Results browser.** The fullscreen star rating no longer shows the previous
    photo's stars (#151); arrow keys in the full-size view update the crop image
    (#127); after deleting, the photo can't come back and the grid leaves no gap;
    after changing species in bulk, writing the new names runs in the background
    instead of freezing the window (#147).

23. **Rarity corrected** for Western Whistler, Brush Cuckoo, Arafura Shrikethrush,
    Japanese Tit and Great Tit, which were wrongly shown as *Legendary*.

## Which installer?

| Your computer | Download |
|---|---|
| Mac (Apple silicon) | `SuperPicky_v4.6.4_arm64_….dmg` |
| Mac (Intel) | `SuperPicky_v4.6.4_x86_64_….dmg` (built separately, may appear a little later) |
| Windows, no NVIDIA card (works on any PC) | `SuperPicky_Setup_Full_Win64_….exe` (CPU) |
| Windows, NVIDIA GTX 9/10/16, RTX 20/30/40 | `SuperPicky_Setup_FullCUDA_Win64_….exe` (CUDA 11.8) |
| Windows, NVIDIA RTX 50 (driver 580+) | `SuperPicky_Setup_FullCUDA13_Win64_….exe` **plus** both `….bin` files (CUDA 13) |

The two CUDA installers replace each other; your settings are kept.

---

# SuperPicky 4.6.4（中文）

这一版带来更准的识鸟模型、给 RTX 50 系显卡的 GPU 安装包，以及可以批量删除、复制、
打开照片的结果浏览器。

## 这一版有什么新东西

1. **识鸟改用 BirdTrace 模型**（FastViT-MA36，约 1 万种，作者 Warden，
   [Hugging Face](https://huggingface.co/warden123/BirdTrace-FastViT-MA36-10K)，CC BY-NC 4.0）。
   在我们人工核对过的测试批次里明显比原来的 OSEA 准（维州 97% 对 89.7%），并且认得 OSEA
   没学过的新拆分物种（锈色草鹩莺 98% 对 0%）。OSEA 已删除。选片时送给 BirdTrace 的也改成
   以鸟为中心、带真实背景的正方形裁剪，不再把长方形硬压成正方形，同一批次准确率从 96.0%
   提到 97.1%。命令行随 OSEA 一起去掉了 `--model` 和 `--tta` 参数。

2. **给 RTX 50 系显卡的 GPU 安装包（CUDA 13）。** 原有的 CUDA 安装包没有为 RTX
   5050/5060/5070/5080/5090 编译 GPU 代码，以前在这些显卡上不报错、但识别出的鸟种是错的；
   现在会自动检测并改用 CPU，结果正确，日志里也会写明。新的 `FullCUDA13` 安装包（PyTorch
   2.14.1 + CUDA 13.0）从 GTX 16 系列到 RTX 50 系列都能用 GPU，需要 **NVIDIA 驱动 580 或更新**。
   它约 2.2 GB，超过 GitHub 单个文件的上限，所以分成一个 `.exe` 和两个 `.bin`：三个都下载到
   同一个文件夹、不要改名，然后运行 `.exe`。

3. **选片中途可以停止。** 处理时「开始选片」按钮变成「停止」。已处理的照片保留评分；下次
   开始可以从停下的地方继续，或重新开始。（#144）

4. **不再在「100%」干等。** 收尾几步——汇总识鸟、定星、把评分写入照片、整理与清理、视频——
   现在会显示在做什么、做到哪，按照片张数计（RAW+JPEG 一组算一张）。ExifTool 没有响应时
   （常见是杀毒软件在扫描照片文件夹），60 秒内就会发现，不再每批干等 5 分多钟；连续两次超时
   就停止并说明怎么办。（#150）

5. **在结果浏览器里批量删除、复制、打开照片。**
   - **删除**：网格里按 **Delete** 键，或右键「删除…」。右键点的照片在勾选里时，删除全部勾选
     的照片。同名 `.xmp` 边车以及 RAW+JPEG 拍摄的相机 JPEG 一起移入回收站，缓存的预览图也会
     删掉。（#127 #129 #130 #131 #132 #133）
   - **复制到文件夹…**：把勾选的照片连同边车和配套 JPEG 复制到你选的文件夹。绝不覆盖已有
     文件，重名的存成「文件名 (1)」。
   - **用外部应用打开**现在会打开全部勾选的照片；**⌘1…⌘9**（Windows 为 Ctrl+1…Ctrl+9）用
     **设置 → 外部应用**里第 1…9 个应用打开当前照片。一次超过 20 张会先确认。（#128）

6. **评分筛选、翻页与排序。** 「评分筛选」新增「全选」「全不选」，星级筹码统一为亮着的显示、
   熄灭的不显示；「上一张 / 下一张」到头时置灰；新增「星级」排序：星级从高到低，同一星级内
   精选在前，其余按锐度从高到低。（#137）

7. **可以选择只处理哪些文件格式。** **设置 → 精选 → 处理的文件格式**可以按相机品牌勾选，另有
   DNG、HEIF 和「单独的 JPEG」。与 RAW 同名的 JPEG 跟随那张 RAW。不处理的文件原地保留，日志
   列出各格式跳过了多少个。（#126）

8. **识鸟国家更好设置。** 开始选片的确认框里有「更换国家…」链接；在「更多国家」里选过的国家
   会自动加进列表，「编辑…」可以移除或恢复默认；「更多国家」现在列出全部国家。（#143 #145）

9. **地区过滤不再放宽到全世界。** 省州 eBird 名录里找不到时仍会放宽到国家名录，但国家名录里
   也没有的照片现在不定鸟种，而不是给出别的大洲的鸟。34 个近年拆分的物种（Little Heron、
   Sahul Sunbird、Mongolian Gull……）已对回模型类别，绿鹭、黄腹花蜜鸟等在澳洲和中国不再被
   误过滤。

10. **关闭窗口时会先问你。** 第一次关闭主窗口时询问「留在托盘继续运行」（Lightroom 插件需要）
    还是「完全退出」，并记住选择（**设置 → 外部应用**可改）。再次启动会把已在运行的窗口调到
    前面，不再另起一个。（#123）

11. **找鸟种的方式更多。** 改鸟种弹窗和鸟名查询可以输入 **eBird 物种代码**（`cangoo`，或前缀
    `cang`）、北美 **4 位代码**（`CANG`；`GWTE` 现在指向美洲绿翅鸭），以及 eBird 叫法和美式
    拼写的英文名，例如 *American Pipit*、*Gray Catbird*。（#119 #122 #140）

12. **粘贴识别。** 在识鸟面板按 **Ctrl+V**（Mac 为 **⌘V**），直接识别剪贴板里的图片——任何
    截图软件截的图，或在资源管理器 / 访达里复制的图片文件都行。

13. **中文界面：** 缩略图和详情面板在中文鸟名下显示英文名；列入《国家重点保护野生动物名录》
    （国家林业和草原局、农业农村部，2021 年）的鸟种，会在详情面板、鸟名查询、裁剪界面和
    分享报告里显示「国家一级」或「国家二级」。只用于显示，不写入照片。

14. **其他便利。** 下拉列表会高亮鼠标所在的一项（#149）；HTML 报告标题以 *SuperPicky* 开头并
    带程序图标（#134）；给调用识鸟接口的工具，每个候选新增拼音、GBIF 罕见度和 IUCN 等级，另有
    `all_results` 列表，由 @OscarKing888 贡献（#114 #115）。

## 修复

15. **「平铺」方式下，对 RAW 的操作作用到了隐藏的预览图上**（#118）。「用外部应用打开」
    「复制路径」「在访达 / 资源管理器中显示」、改星级和删除，作用的都是内部预览 JPG 而不是
    RAW。之前处理过的目录打开时会自动纠正。

16. **Topaz 导出的 DNG 不再让整批处理中止**（#125）。读不到预览图的 RAW 会被跳过并在日志中
    列出。相机 RAW 与 DNG 同名时，现在总是处理相机 RAW，而不是看文件系统排在后面的那个。

17. **照片升到 4★ / 5★ 后，Lightroom 能读到新星级**，以前仍显示 3★。

18. **Windows 上截图识别恢复正常**（#113），等你截图的时间放宽到 3 分钟。

19. **识鸟国家不会再被存成「── 更多国家 ──」**（#122），这曾让没有 GPS 的照片悄悄失去地区过滤。

20. **文件夹与说明文字。** 英文和繁体界面下，低星照片不会再被移进单独的简体「其他鸟类」文件夹；
    鸟种下拉的「其他鸟类」恢复正常（#148）；「组织方式」为平铺或关闭连拍文件夹时，弹窗不再说会
    移动文件（#120 #145）；「写入文件」不再声称评分会写进 CR3 等专有 RAW 文件（#139）。

21. **Windows 上重置会真正清干净**（#146），以前会残留 3 个报告文件。

22. **结果浏览器。** 全屏顶部的星级不再残留上一张的（#151）；大图模式下用方向键翻页，右侧裁切图
    跟着更新（#127）；删除后照片不会再翻回来、网格不留空格；批量改鸟种后写入鸟名改在后台进行，
    界面不再卡住（#147）。

23. **修正罕见度**：西方啸鹟、灌丛杜鹃、棕鵙鹟、大山雀和欧亚大山雀此前被误判为「传奇」。

## 该下载哪个？

| 你的电脑 | 下载 |
|---|---|
| Mac（Apple 芯片） | `SuperPicky_v4.6.4_arm64_….dmg` |
| Mac（Intel） | `SuperPicky_v4.6.4_x86_64_….dmg`（单独构建，可能稍晚出现） |
| Windows，没有 N 卡（任何电脑都能用） | `SuperPicky_Setup_Full_Win64_….exe`（CPU） |
| Windows，NVIDIA GTX 9/10/16、RTX 20/30/40 | `SuperPicky_Setup_FullCUDA_Win64_….exe`（CUDA 11.8） |
| Windows，NVIDIA RTX 50（驱动 580+） | `SuperPicky_Setup_FullCUDA13_Win64_….exe` **加上**两个 `….bin`（CUDA 13） |

两个 CUDA 安装包会互相覆盖，设置会保留。国内下载慢可以用官网的大陆镜像。

---

# SuperPicky 4.6.3

This release is about correcting the AI when it is plainly wrong, about bird
names that agree everywhere you see them, and about a new Traditional Chinese
(Taiwan) interface.

## What's new

1. **Traditional Chinese (Taiwan) interface.** A new `繁體中文 TW` language with
   Taiwan wording throughout. Bird names use the Taiwan names from the IOC list
   (e.g. 白頭翁, 黑面琵鷺), and so do the folders SuperPicky creates
   (`3星_優選`, `其他鳥類`) and the titles and keywords written for Lightroom and
   Apple Photos. You can search by Taiwan names too. It is picked automatically
   when your system language is Traditional Chinese. Reset, re-scan and burst
   sorting still recognise folders created in any of the three languages.

2. **Choose the language in Settings, and everything follows it.** The bottom of
   the Settings sidebar has an always-visible language picker: Follow system,
   简体中文, 繁體中文 TW or English. Restart the app after changing it. Messages,
   logs and both command line tools (`superpicky_cli`, `birdid_cli`, including
   `--help`) now use the chosen language; previously about 350 messages were
   fixed in one language.

3. **Tell SuperPicky "this is not a bird".** Every so often the detector calls a
   crocodile — or a branch, or a rock — a bird, and until now you could change
   the species but not remove it. The species dialog now has a **Not a bird**
   button. It clears the species, drops the photo to 0 stars, moves it to the
   reject pile and takes it out of the report's species list, all in one step.
   Tick several thumbnails first and the whole selection goes at once. Got it
   wrong? Just set a species again.

4. **Re-identify a photo from the species dialog.** When a photo landed in
   "other birds", or the identification simply looks wrong, **Re-identify this
   photo** re-runs the models on the full image — detecting the bird afresh
   rather than reusing the crop made during culling — and lists every candidate
   with its confidence, including low ones.

5. **The species picker opens with the birds you actually photographed.** A
   misidentified bird is usually mistaken for a species you also shot that day,
   so the dialog now lists this shoot's species first, most-shot at the top;
   once you type, they still sort to the top of the matches. It searches the
   same names Bird ID uses, and old or alternative names still find the bird.

6. **"Other birds" shows what Bird ID was unsure about.** Photos below the
   confidence threshold still go to "other birds", but thumbnails and the detail
   panel now read "Species name (unconfirmed N%)", and 2-star-and-up photos get
   the same line in their EXIF title (as a title only, never as a keyword).
   Candidates below 30% are not shown.

7. **A burst is no longer split across two species folders.** Frames of one burst
   could be identified as different species, sending one burst into two folders.
   The whole burst now takes the species of its most confident frame, before
   star ratings are assigned, so quotas, folders and the report all see one
   species.

8. **Bird ID's location filter uses eBird's regional checklists.** For China,
   Australia and the United States you can again pick a province or state in
   Settings, and when a photo carries GPS the region is worked out offline from
   the coordinates. Overseas territories use their own checklist instead of the
   mother country's. The 35 MB grid database this replaces is gone, so the
   download is that much smaller.

9. **Picks show as Pick flags in Lightroom Classic** (13.2 or later). Before, the
   crown pick was never recognised there. Photos with no bird now show as
   Rejected. For photos already in your catalog, use *Metadata → Read Metadata
   from Files* to pick up the change.

10. **Captions explain the rating.** The Lightroom caption and the browser's
    culling note open with the verdict and why — the photo's rank among shots of
    the same species and where the star cut-offs fall, or which rule kept it from
    3★ — then each check with ✓/✗. The detail panel, sorting, the Bird ID panel
    and exported reports all show the same values the rating actually uses.

11. **Reopening a processed folder brings back what you saw last time.** The
    console replays that folder's log, the Bird ID panel shows the completion
    summary again, and dropping an already-processed photo into the panel shows
    what the previous run recorded instead of decoding the RAW and re-running the
    models. Contributed by @OscarKing888 (#109). The summary also reflects any
    species, rating or no-bird changes you made in the browser.

12. **One set of Chinese bird names everywhere.** SuperPicky, the 慧眼观鸟 app,
    OZBirds and the eBird Chinese-name extension now take their names from one
    shared database, so Bird ID results, the species dialog and the name lookup
    no longer disagree. Names follow IOC 15.1, with the current ChinaBirds
    checklist for species that occur in China (thanks to @lhy1024, #110). Where a
    recent split is still one species to the ID model, the whole-species name is
    kept; newly split species the model does not know yet (e.g. Tasmanian
    Boobook) can still be picked, labelled "Not in ID model".

    **Four names now belong to a different species.** Folders, the report's
    species list and the eBird export key on the Chinese name, so this matters if
    you have older batches:

    | Name | Used to mean | Now means |
    |---|---|---|
    | 大山雀 | Parus major (Great Tit) | Parus cinereus (Cinereous Tit) |
    | 灰眉岩鹀 | Emberiza cia (Rock Bunting) | Emberiza godlewskii |
    | 虎斑地鸫 | Zoothera dauma (Scaly Thrush) | Zoothera aurea |
    | 红眉朱雀 | Carpodacus davidianus | Carpodacus pulcherrimus |

    Batches processed before this update keep the names they were filed under;
    nothing is renamed on disk. Browsing several batches together groups by name,
    so old and new batches using the same name show as one species. The eBird
    export cross-checks Chinese and English names, so affected records land in
    its "needs verification" list.

13. **Chinese bird names show their pinyin** (Simplified Chinese interface only)
    in the name lookup, the species dialog, the detail panel and Bird ID result
    cards. Readings are tone-marked and were checked by hand where sources
    disagreed.

14. **"Write into the file" can now cover proprietary RAW.** NEF, CR2, CR3, ARW,
    RAF, ORF, RW2, PEF, 3FR and IIQ have always received an `.xmp` sidecar
    instead, so software that does not read sidecars (Nikon NX Studio, for
    example) never saw any of it. Settings → Output now has **Also write into
    proprietary RAW files**, off by default. With it on, each photo takes about
    0.2 s longer and is verified on a copy first, so the original is never left
    damaged; on memory cards and external drives that copy is noticeably slower.

15. **An Export menu in the browser toolbar.** Share report, eBird records and
    import to Apple Photos now sit together under **Export ▾**, and each item says
    which photos it covers and what it produces. Toolbar buttons line up, and
    every control has a tooltip explaining what it does.

16. **Changing a species also changes its rarity, conservation status and beauty
    score**, looked up again from the new species — for single photos, multiple
    selections, whole-species merges and every frame of a burst. Before, a photo
    corrected to a Barn Swallow could top the report wearing the old species'
    "very rare" and "endangered" badges.

17. **Emptied folders are removed.** After changing a species or a rating in the
    browser, species and rating folders left empty are deleted, and processing no
    longer leaves empty rating folders behind when bursts are gathered into a
    `burst_` folder. Only empty folders and system files (`.DS_Store`,
    `Thumbs.db`, `desktop.ini`, orphaned `._` files) are ever removed; photos,
    sidecars and your own files are never touched.

18. **Smaller conveniences.** The results browser opens maximized; the folder
    chooser accepts several folders at once when merging; the whole-species merge
    confirmation says how many batches it spans; your own rarity index shows next
    to the global one in the name lookup, and on its own for species the global
    index does not cover; Singapore is in the country dropdown's top-10, and
    "More countries" search matches Chinese names and country codes in any
    interface language.

19. **The NVIDIA GPU (CUDA) installer is on the GitHub release page and is
    smaller.** It was long believed to exceed GitHub's 2 GiB file limit and was
    only on cloud drives; it never did (it is 1.9 GiB). A cuDNN component this
    app never uses has been removed, saving about 100 MB. Every download now comes
    from GitHub, with a China mirror on the website for faster downloads in
    mainland China.

## Fixes

20. **Corrections now reach the report, and stay put.** After you corrected a
    species, the exported report, the eBird export and the "birds you
    photographed this session" list still showed the old one; expanding a burst
    group or paging in full screen could bring the old name back; and the
    report's star breakdown counted a photo's old rating. All of these now follow
    your edits, and the report's species list uses the same 2-star line as the
    browser's species dropdown and the eBird export, so all three agree.

21. **The main window no longer opens with its buttons off-screen.** A window
    saved while the Dock was hidden came back with **Start** and **Reset** under a
    pinned Dock. The saved placement is now kept within the screen's usable area.

22. **78 common species are no longer labelled "legendary".** A flaw in matching
    rarity data scored them as impossibly rare — the Eastern Cattle Egret among
    them. All affected entries have been rebuilt.

23. **XMP sidecars no longer appear with metadata writing switched off.** Changing
    a star rating or marking a photo as no-bird ignored the setting and wrote an
    `.xmp` every time.

24. **Dropping a NEF into Bird ID no longer opens a second copy of the app** on
    the Mac, with the original panel spinning forever.

25. **The species line no longer vanishes from photo descriptions.** The rating
    pass used to overwrite the "Species:" and "Alternative species" lines.

26. **Rating V2 checks focus on every photo.** Photos below your V1 sharpness
    threshold were never checked and were all shown as in focus.

27. **Smaller fixes.** Changing a species updates the thumbnail caption straight
    away; a file move that fails during a correction is now reported instead of
    looking like success; the *Species beauty* sort is remembered; and the
    Windows installer's memory use during extraction has been lowered to fix an
    "Out of memory" error on some Windows 11 machines (#112 — we could not test
    this on Windows ourselves, so please tell us if you still see it).

---

# SuperPicky 4.6.3（中文）

这一版是关于三件事：AI 认错得离谱时你能纠正它，同一种鸟在各处叫同一个名字，
以及新增的繁体中文（台湾）界面。

## 这一版有什么新东西

1. **新增繁体中文（台湾）界面。** 语言选项「繁體中文 TW」，全程台湾用词。鸟名用
   IOC 名录里的台湾叫法（如 白頭翁、黑面琵鷺），SuperPicky 建的文件夹
   （`3星_優選`、`其他鳥類`）和写给 Lightroom / Apple Photos 的标题、关键词也一样；
   也能用台湾鸟名搜索。系统语言是繁体中文时自动选用。重置、重扫与连拍整理仍认得
   任何一种语言建的文件夹。

2. **在设置里选界面语言，处处跟着变。** 设置中心左栏底部常驻语言选择：跟随系统、
   简体中文、繁體中文 TW、English，切换后重启生效。提示、日志和两个命令行工具
   （`superpicky_cli`、`birdid_cli`，含 `--help`）都按所选语言显示；此前约 350 处
   文字写死成一种语言。

3. **可以告诉 SuperPicky「这不是鸟」。** 识别偶尔会把鳄鱼——或者一根树枝、一块
   石头——当成鸟，而此前你只能改鸟种，不能说「这压根不是鸟」。改鸟种的弹窗里现在
   多了**「这不是鸟」**：鸟种清空、降为 0 星、移进废片堆，报告的鸟种名录里也不再
   有它，一步到位。先勾几张再点，整批一起标掉。标错了？重新指定鸟种即可。

4. **可以在改鸟种弹窗里重新识别这张照片。** 照片被归进「其他鸟类」、或识别结果
   不对劲时，点**「重新识别这张」**会对整张图重跑模型——重新检测鸟的位置，而不是
   沿用选片时裁好的框——并列出全部候选及其置信度，低置信度的也列。

5. **选鸟种时先列出你今天真拍到的那些。** 认错多半是认成了当天也拍到的隔壁那种，
   所以弹窗打开时先按张数列出本次拍到的鸟种；开始搜索后，它们仍排在匹配结果最前。
   搜的就是识鸟用的那套鸟名，搜旧名或别名照样能找到。

6. **「其他鸟类」会显示识鸟没把准的那个鸟种。** 置信度低于阈值的照片仍归入
   「其他鸟类」，但缩略图和详情面板现在会显示「鸟名（待确定 N%）」，2 星及以上的
   照片也把同样的文字写进 EXIF 标题（只写标题、不写关键字）。置信度低于 30% 的
   候选不显示。

7. **同一组连拍不会再被拆进两个鸟种目录。** 逐帧识鸟可能给同一组连拍判出不同鸟种。
   现在整组统一采用置信度最高那一帧的鸟种，而且发生在评星之前，所以配额、分目录和
   报告看到的都是同一个鸟种。

8. **识鸟的地理过滤改用 eBird 区域清单。** 中国、澳大利亚、美国重新可以在设置里
   选省/州；照片带 GPS 时，离线根据坐标判断区域。海外领地改用自己的清单，不再并入
   宗主国。被替换掉的网格库有 35 MB，下载包也相应变小。

9. **精选（皇冠）在 Lightroom Classic 里显示为「留用」旗标**（13.2 及以上）。此前
   Lightroom 从未识别出精选。无鸟照片今后显示为「排除」。已导入目录的照片，请用
   「元数据 → 从文件读取元数据」更新。

10. **题注说清楚为什么是这个星级。** Lightroom 题注与浏览器选片备注第一行是结论和
    原因——在同种照片里排第几、各星级的分界在哪，或者卡在哪条规则没拿到 3★——再列
    ✓/✗ 逐项依据。详情面板、排序、识鸟面板和导出报告显示的都是评星实际用的数值。

11. **重新打开处理过的目录，会恢复上次那一屏。** 控制台回放该目录的日志，识鸟面板
    重新显示完成统计；把已处理过的照片拖进面板，直接显示上次的结果，不再重新解码
    RAW、重跑模型。由 @OscarKing888 贡献（#109）。在浏览器里改过的鸟种、星级或无鸟
    标记，完成统计也会跟着更新。

12. **各处中文鸟名统一为同一套。** SuperPicky、慧眼观鸟、OZBirds 与 eBird 中文鸟名
    插件现在共用同一个鸟名库，识鸟结果、改鸟种弹窗和鸟名查询不再各说各的。鸟名以
    IOC 15.1 为准，中国有分布的鸟种用现行 ChinaBirds 名录（感谢 @lhy1024，#110）。
    模型仍当作一个种的新拆分种保留整种名；模型还不认识的新拆分种（如塔岛鹰鸮）
    仍可选，并标注「识鸟模型未收录」。

    **其中 4 个名字现在指的是另一个鸟种了。** 分目录、报告的鸟种清单、eBird 导出
    都以中文鸟名为准，所以如果你有旧批次，这条值得看一眼：

    | 名字 | 原来指 | 现在指 |
    |---|---|---|
    | 大山雀 | Parus major（欧亚大山雀） | Parus cinereus（苍背山雀） |
    | 灰眉岩鹀 | Emberiza cia（淡灰眉岩鹀） | Emberiza godlewskii（戈氏岩鹀） |
    | 虎斑地鸫 | Zoothera dauma（小虎斑地鸫） | Zoothera aurea（怀氏虎鸫） |
    | 红眉朱雀 | Carpodacus davidianus（中华朱雀） | Carpodacus pulcherrimus |

    之前处理的批次仍沿用当时归档的名字，磁盘上不会有任何目录被改名。合并浏览多个
    批次时按名字分组，旧批次与新批次用同一个名字会显示成同一个鸟种；eBird 导出会
    交叉核对中英文名，受影响的记录会进「待核对」清单。

13. **中文鸟名会显示汉语拼音**（仅简体中文界面），在鸟名查询、改鸟种弹窗、详情面板
    和识鸟结果卡片四处。拼音带声调，数据源有分歧的地方都经过人工核对。

14. **「写入文件」现在可以对专有 RAW 生效。** NEF、CR2、CR3、ARW、RAF、ORF、RW2、
    PEF、3FR、IIQ 一直只写 `.xmp` 边车，于是不读边车的软件（例如尼康 NX Studio）
    看不到这些信息。设置 → 输出新增**「专有 RAW 也写入文件本体」**，默认关闭。打开
    后每张约多 0.2 秒，并先在副本上校验，原文件不会被留在损坏状态；在存储卡和外置盘
    上这次复制会明显更慢。

15. **浏览器工具栏新增「导出」菜单。** 分享报告、eBird 记录、导入「照片」App 收进
    **「导出 ▾」**，每项写明作用于哪些照片、产出什么。工具栏按钮对齐，每个控件都有
    说明功能的提示。

16. **改鸟种时，罕见度、IUCN 等级和鸟种颜值会跟着一起改**，按新鸟种重新查——单张、
    多选、整种合并和整组连拍都一样。此前一张被改成「家燕」的照片，会顶着旧鸟种的
    「极罕见 + 濒危」标记排在报告最前面。

17. **搬空的文件夹会被删掉。** 在浏览器里改鸟种或星级后，搬空的鸟种目录与星级目录会
    删除；处理时连拍归入 `burst_` 目录后，也不再留下空的星级目录。只删空目录与系统
    文件（`.DS_Store`、`Thumbs.db`、`desktop.ini`、孤立的 `._` 文件），照片、边车
    文件和你自己的文件一概不碰。

18. **几处小改进。** 选鸟结果浏览器默认最大化打开；合并目录时可以一次选中好几个；
    整种合并的确认弹窗会写明跨了几个批次；鸟名查询并排显示你自己的罕见指数，全球
    罕见度没有收录的鸟种也能单独显示；国家下拉的 Top10 加入新加坡，「更多国家」在
    任何界面语言下都能用中文名和国家代码搜索。

19. **N 卡（CUDA）安装包直接放在 GitHub 发布页上，而且变小了。** 它一直被以为超过了
    GitHub 单文件 2 GiB 上限，只能放网盘；其实从来没超过（1.9 GiB）。另外去掉了一个
    程序用不到的 cuDNN 组件，省下约 100 MB。所有安装包今后都从 GitHub 发布，官网另提供
    大陆镜像，国内下载更快。

## 修复

20. **纠错会进到报告里，而且不会变回去。** 改完鸟种后，导出的报告、eBird 导出和
    「本次拍到的鸟种」列表仍是旧鸟种；展开连拍组或全屏翻页可能让旧鸟名回来；报告的
    星级分布按旧星级统计。现在这些都跟着你的修改走，而且报告的鸟种清单与浏览器的
    鸟种下拉、eBird 导出采用同一条 2 星线，三处一致。

21. **主窗口不会再把按钮开到屏幕外面。** 在 Dock 自动隐藏时存下的窗口位置，等 Dock
    固定显示后再打开，**「开始处理」**和**「重置」**会被压在下面。现在记住的位置会
    限制在屏幕可用区域内。

22. **78 个常见鸟种不再被标成「传奇」。** 罕见度数据匹配有误，把它们算成了稀世罕见
    ——牛背鹭就在其中。所有受影响的条目都已重建。

23. **关掉元数据写入后，不再生成 XMP 边车。** 改星级和标记无鸟此前不检查这个设置，
    每操作一次就写一个 `.xmp`。

24. **在 Mac 上把 NEF 拖进识鸟面板，不会再多开一个程序**、原面板一直转圈。

25. **照片说明里的鸟种行不再消失。** 评星环节此前会抹掉「鸟种：」「备选鸟种」两行。

26. **评星 V2 对每张照片都检查对焦。** 锐度低于 V1 门槛的照片此前从不检查，一律显示
    为合焦。

27. **其他修复。** 改完鸟种，缩略图下的鸟名立刻更新；纠错时文件移动失败会提示出来，
    不再看起来和成功一样；「鸟种颜值」排序会被记住；Windows 安装包解压时的内存占用
    已降低，修复部分 Windows 11 机器上报「Out of memory」的问题（#112——我们没有
    Windows 机器实测，如果你仍遇到，请告诉我们）。

---

# SuperPicky 4.6.2

This release is about looking at more than one shoot at a time: pick any folders
you like — from any drive — and see them as a single set of results.

## What's new

1. **Merge several folders into one set of results.** Open a folder that holds
   more than one processed batch and SuperPicky now asks which ones you want,
   then shows them together: one photo count, one species count, one report. The
   list is yours to build — an **Add Folder…** button lets you keep adding
   folders from anywhere, including other drives, so the days you want to
   combine no longer have to sit under a common parent. Add a parent folder and
   it offers to pull in every processed batch inside it at once. Each row shows
   that folder's photo and species count before you commit to opening it, and
   you can remove any row you did not mean to add. The same **Merge Folders…**
   button sits in the browser toolbar, so you can widen or narrow the set at any
   time without going back to the main window.

2. **The report now lists every species up front.** Under the "Species (N)"
   heading there is now a compact index of every species and how many photos you
   took of it, in the same rarity order as the gallery below. Click a name to
   jump straight to its block. The gallery shows at most four frames per
   species, so the per-species totals were previously nowhere to be found.

3. **The species dropdown is numbered.** The filter's species list now numbers
   its entries, so the last number tells you how many species the batch holds
   without counting them yourself — useful when ten merged days run to forty or
   fifty species.

## Fixes

4. **Merging more than ten folders no longer silently drops data.** SQLite
   allows at most ten databases to be attached at once, and the eleventh onward
   failed silently: the photo and species counts covered only the first ten
   folders, with nothing to indicate the rest were missing. Wrong numbers that
   look right are worse than an error message. Every folder is now queried on
   its own, with no limit.

5. **Folders processed by older versions can be merged again.** Databases
   written by different versions do not all have the same columns, and one
   folder with four leftover columns from an abandoned feature was enough to
   make the whole merge fail with an unreadable SQL error. Columns are now
   matched by name: missing ones read as empty, extra ones are ignored.

6. **A batch nested inside another is no longer counted twice.** If a processed
   folder contains another processed folder of the same photos — which happens
   when a batch is re-run into a subfolder — both used to be included, inflating
   every total. Only the outer one is kept now. A batch inside an *unprocessed*
   folder (a camera card folder, say) is still counted, because there it is the
   real batch.

7. **Merging folders across different drives works.** Combining a folder on an
   external drive with one on the internal drive used to fail outright on
   Windows. This is a common way to work — today's shoot on the portable drive,
   last week's already copied to the internal one — so it now simply works.

---

# SuperPicky 4.6.2（中文）

这一版是为了「一次看不止一次外拍」：你可以自由挑任意几个目录——哪怕在不同硬盘
上——把它们当成一份结果来看。

## 这一版有什么新东西

1. **把几个目录的选鸟结果合成一份。** 打开一个含多个已处理批次的文件夹时，
   SuperPicky 会先问你要哪几个，然后合起来显示：一个总张数、一个鸟种数、一份
   报告。这份清单完全由你决定——**「添加目录…」**按钮可以一直往里加，任意位置、
   任意硬盘都行，要合并的那几天不必挤在同一个父目录下。加进来的若是父目录，它会
   问一句要不要把里面的批次全部加入。每一行都先写明该目录有多少张、多少种，你
   不必打开就知道量有多大，加错了也可以单独移除。工具栏上有同样的**「合并目录…」**
   按钮，看完一天之后想把前几天也算进来，随时可以改，不用退回主界面。

2. **报告开头先列出所有鸟种。** 「本次鸟种 (N)」标题下多了一段名录：每个鸟种加
   它的张数，顺序与下方画廊一致（按罕见度）。点鸟名直接跳到对应的图片区块。画廊
   每种最多放 4 张，所以某种到底拍了多少张，以前在报告里根本查不到。

3. **鸟种下拉带序号了。** 筛选栏的鸟种列表逐项编号，拉到底看末位序号就知道这批
   有多少种，不必自己数——合并十天常有四五十种。

## 修复

4. **合并超过 10 个目录不再静默丢数据。** SQLite 一次最多只能挂 10 个数据库，
   第 11 个起会失败，而失败被吞掉了：你看到的张数和鸟种数只含前 10 个目录，界面
   上却没有任何提示。看起来正常的错数字比报错危险得多。现在每个目录单独查询，
   没有数量上限。

5. **老版本处理过的目录又能参与合并了。** 不同版本写的数据库列数不一样，只要有
   一个目录残留着某个已废弃功能的四个字段，整个合并就会抛一句读不懂的 SQL 错误
   而失败。现在按列名对齐：缺的算空，多的忽略。

6. **嵌套在里面的重复批次不再被算两遍。** 一个已处理目录里若还套着另一个装着同一
   批照片的已处理目录（把同一批重跑进子目录时会出现），原先两个都算，所有合计
   数字都会翻倍。现在只取外层。若外层目录本身没被处理过（比如相机卡目录），
   里层仍然照常计入——那才是真正的批次。

7. **跨硬盘合并目录能用了。** 把移动盘上的一个目录和内置盘上的一个目录合在一起，
   在 Windows 上原先会直接失败。而这恰恰是常见的用法——当天的在移动盘、上周的
   早已拷进内置盘——现在正常工作。

---

# SuperPicky 4.6.1

This release is about getting your sightings out of the app and into eBird, and
about making species corrections actually stick.

## What's new

1. **Export your sightings to eBird.** The results browser has a new Export
   eBird button. It turns the birds you photographed into an eBird checklist
   file you can upload on the eBird website — one checklist per shooting day,
   one row per species, count of 1. You type the location name once; the
   coordinates come from your photos' GPS automatically (the median of that
   day's fixes, so one stray reading cannot drag the location off). Only photos
   rated 2 stars or higher with an identified species are included. Species are
   identified by scientific name, which works regardless of what display
   language your eBird account uses — a common name that is correct globally can
   still be rejected by an Australian or British account, and this avoids the
   whole problem. Upload it on eBird under Import Data → eBird Record Format
   (Extended).

2. **Show a second rarity figure of your own.** If you have your own rarity
   dataset — a 0 to 10 score per species from any source you trust — you can
   import it in Settings → Bird ID, and the detail panel will show it next to
   the built-in global rarity, like "Legendary (91.5 - 7.97)". SuperPicky ships
   no such data; it only provides the slot. Star ratings and sorting are
   unaffected — this is for your reference only.

3. **RAW extraction now reports progress and can be stopped.** Extracting
   previews from a large batch of RAW files used to look frozen. It now shows
   progress as it goes, and the Stop button works during that stage instead of
   only after it.

## Fixes

4. **Changing a bird's species now actually moves the photo.** Correcting a
   species used to update the name but leave the file in the old species folder
   — and a second correction on the same photo would silently do nothing at all.
   Both are fixed. The correction also now writes the new name into the photo's
   XMP metadata (title and keywords), so Lightroom and other tools see it too;
   previously the file on disk kept the wrong name forever.

5. **Correct several photos at once.** Tick multiple thumbnails, right-click,
   and the species change applies to all of them. Burst groups are handled as a
   whole, so correcting one frame corrects the entire burst.

6. **Fixed a random crash.** The app could abort at unpredictable moments
   because thumbnail loading threads were destroyed while still running. This
   accounted for half the crash reports collected on the development machine.

7. **The Video page is back in Settings.** It had been removed from the
   settings navigation while the underlying feature was still active, which left
   the video toggle unreachable for anyone who had not turned it on before
   upgrading.

8. **Cross-folder burst merging no longer creates folders from low-confidence
   names.** A burst spanning two folders could end up filed under a species name
   the identifier was not confident about.

---

# SuperPicky 4.6.1（中文）

这一版的重点是把你的观测记录送进 eBird，以及让「改鸟种」真正生效。

## 这一版有什么新东西

1. **导出 eBird 观测记录。** 选鸟结果浏览器新增「导出 eBird」按钮，把你拍到的
   鸟整理成 eBird 清单文件，可直接在 eBird 网站上传。按拍摄日期一天一份清单，
   同一天同一鸟种一行，数量固定 1。地点名你填一次，坐标自动取自照片 GPS（取
   当天的中位数，个别漂移点不会把位置带偏）。只统计 2 星以上、已识别出鸟种的
   照片。鸟种用学名标识，因此不受你 eBird 账号显示语言的影响——一个全球通用
   的英文名在澳洲或英国账号下仍可能被拒收，用学名可以完全绕开这个问题。上传
   时在 eBird 选「Import Data」→「eBird Record Format (Extended)」。

2. **可以显示你自己的第二套罕见度。** 如果你手上有一份自己信得过的鸟种罕见度
   数据（每种 0 到 10 分），可以在「设置 → 识鸟」里导入，详情页就会把它显示在
   内置的全球罕见度旁边，形如「传奇 (91.5 - 7.97)」。SuperPicky 本身不附带任何
   这类数据，只提供接口。评星与排序完全不受影响，纯属参考。

3. **RAW 提取阶段现在有进度，也能中途停止。** 处理大批 RAW 时的预览提取过去
   看起来像卡住了，现在会持续报告进度，「停止」按钮在这一阶段也能立即响应，
   不必等它跑完。

## 修复

4. **改鸟种现在真的会把照片移过去。** 过去改完鸟种，名字变了但文件还留在原来的
   鸟种目录里；对同一张照片改第二次更是完全没有反应。两个问题都已修复。改鸟种
   现在还会把新鸟名写进照片的 XMP 元数据（标题与关键字），Lightroom 等软件也能
   看到——过去磁盘上的文件会一直保留着错误的鸟名。

5. **可以一次改多张。** 勾选多张缩略图后右键改鸟种，会一次性全部改掉。连拍组
   整组处理，改其中一张等于改整组。

6. **修复了一个随机崩溃。** 缩略图加载线程在仍然运行时被销毁，会让程序在不确定
   的时刻整个退出。开发机上收集到的崩溃报告有一半源于此。

7. **设置中心的「视频」页回来了。** 之前它被从设置导航里摘掉，而视频功能本身
   还在运行，导致升级前没开过该功能的人再也打不开这个开关。

8. **跨目录连拍合并不再用低置信度鸟名建目录。** 跨两个目录的连拍组可能被归到
   一个识别器本身并不确定的鸟种名下。

---

# SuperPicky 4.6.0

This release is about getting your results out of the app: export a shareable
report of the day's shoot, send your keepers to Apple Photos, and fix a whole
misidentified species in one go.

## What's new

1. **Export a shareable report of your shoot.** The results browser has a new
   Export Report button. It produces a single HTML file in your picking folder
   that opens by double-clicking, with the photos embedded inside it — send it
   to a friend, post it in a group, or keep it as your own record. It works
   offline and the images never go missing. The report opens on your best frame
   of the day, then gives each species its own section ordered by rarity, with
   its Chinese and scientific names, a rarity badge, an IUCN badge for
   threatened species, and up to four photos. Burst frames are collapsed to one
   per burst, so you get four different moments rather than four near-identical
   ones. Every photo carries its exposure settings, and the lead shot of each
   species also shows its sharpness, aesthetics and species beauty scores.
   Below that is a breakdown of your stars, keeper rate, in-flight and sharp
   counts, burst groups and gear. Click any photo to enlarge it. A Save as PDF
   button prints it on white paper. A typical shoot — 284 photos, 12 species —
   comes to about 4 MB.

2. **Send your keepers straight to Apple Photos (macOS only).** The results
   browser has an Add to Photos button. It imports the RAW file whenever one
   exists, and writes the bird's name, your star rating and the quality figures
   into the Photos title, description and keywords, so you can search for a
   species inside Photos itself. Photos you have already sent across are
   skipped, so running it a second time will not duplicate anything. If you have
   ticked any thumbnails, only those are imported; if you have ticked none, the
   whole filtered list goes. Each run creates or reuses an album named after the
   folder and the date, filed under a SuperPicky Imports folder. Your RAW files
   are never modified, and XMP sidecars are never sent to Photos. Contributed by
   @orientaldollarbird.

3. **Fix a whole misidentified species in one go.** When a batch gets the same
   bird wrong from end to end, right-click any of those photos and pick
   Change all <species> to…. It retags every photo of that species in the
   database — not just the ones currently filtered on screen — and moves them
   into the new species' folders, keeping burst groups together. Before anything
   moves you get a confirmation showing how many photos are involved, how many
   burst groups, and the exact target folders, so a batch organised in English
   won't quietly grow a second set of folders in Chinese. Related fix: changing
   a species used to fail silently when a file with the same name already sat in
   the target folder — the database was updated while the file stayed put. Now
   the file and the database never disagree.

4. **4 and 5 stars get their own folders.** Photos you promote by hand are no
   longer filed with the 3-star ones, and the keyboard now goes all the way to
   5. Your manual promotions also count in the statistics: the keeper rate is
   now 3 stars and above, so promoting a photo no longer makes the number go
   down.

5. **Picked only is its own switch, and your picks always sort first.** The
   crown used to sit in the row of star filters, where it looked like it added
   photos to the list — it actually cut the list down to just your picks. It is
   now a separate checkbox under that row. And because a pick is the overlap of
   the sharpest and the best-looking of your 3-star shots, sorting by sharpness
   or rarity alone used to scatter them: in one test the twelve picks landed at
   positions 2, 4, 8 … 44, and as far down as 120 when sorted by rarity. Picks
   now always come first, with your chosen sort applied inside them. Sorting by
   filename is left alone, since its whole point is shooting order.

6. **Anonymous usage statistics — and a switch to turn them off.** Settings →
   About now has a switch for anonymous usage statistics, and the first launch
   tells you what is collected before anything is sent. What is sent: the app
   version, your operating system, the interface language, and a random ID that
   changes every day. What is never sent: photos, file paths, or personal
   information.

7. **Check for a newer version from the About page.** The About page has its
   website link back, plus a button that looks up the current release when you
   ask it to. Nothing is checked in the background and nothing is downloaded or
   installed — it only reads the version number when you click.

8. **Dark menus no longer show white edges.** Drop-down lists throughout the app
   — filters, sorting, the bird ID country and region pickers, Settings — were
   drawn on top of the macOS light panel, leaving white strips above and below
   the list. Right-click menus in text fields carried icons drawn for a light
   theme, which were all but invisible on a dark menu.

9. **The app no longer hangs forever when an external tool stops responding.**
   Thirteen places that call out to external programs had no time limit, so one
   stuck call could freeze the app for good.

10. **Folders processed by older versions open again.** A results database
    written by an earlier version could be missing columns the browser expects;
    missing columns are now filled in on open.

11. **What the app tells you now matches what it does.** The star rules on the
    console and in step 2 of the usage guide describe the batch-quota system
    actually in use, the burst note quotes the minimum you configured instead of
    a hard-coded 4, and a few Chinese strings that leaked into the English
    interface are gone.

12. **Smaller fixes.** On macOS the app no longer leaves behind the helper that
    keeps your Mac awake after you quit; deleting files copes with unusual
    characters in filenames; the aesthetics threshold can go as low as the
    slider allows instead of snapping back; and cancelling an Apple Photos
    import now actually stops.

---

# SuperPicky 4.6.0（中文）

这一版的重点是把成果带出软件：导出一份可以直接发给别人的报告、把选出的照片送进
Apple 照片、以及一次改掉整个认错的鸟种。

## 这一版有什么新东西

1. **导出一份可以分享的拍摄报告。** 选鸟浏览器新增「导出报告」按钮，会在选鸟目录
   里生成一个 HTML 文件，双击就能打开，照片直接嵌在文件里——发给鸟友、发到群里，
   或者留着自己回顾都行。断网也能看，图片永远不会丢。报告开头是这次最好的一张，
   接着每个鸟种一块、按罕见度排序，带中文名、学名、罕见度标签，受威胁鸟种还有
   IUCN 标签，每种最多四张。同一组连拍只取一张，所以看到的是四个不同瞬间，而不是
   四张几乎一样的照片。每张都标着曝光参数，每种的代表作还会显示锐度、美学和鸟种
   颜值。下面是星级分布、命中率、飞版数、精焦数、连拍组数和器材统计。点任意一张
   可以放大。还有「存为 PDF」按钮，会转成白底适合打印。一次外拍的量——284 张照片、
   12 个鸟种——大约 4 MB。

2. **把选出的照片直接送进 Apple 照片（仅 macOS）。** 选鸟浏览器新增「添加到照片」
   按钮。有 RAW 就导入 RAW，并把鸟种名、你打的星级和质量数据写进照片的标题、描述
   和关键词，这样在「照片」里就能直接搜鸟种。已经送过去的会自动跳过，再点一次不会
   重复。勾选了缩略图就只导入勾选的，一张没勾就导入当前筛选出的全部。每次运行会
   按文件夹名和日期建一个相簿，收在「SuperPicky Imports」文件夹下。你的 RAW 文件
   不会被改动，XMP 边车也不会送进「照片」。由 @orientaldollarbird 贡献。

3. **一次改掉整个认错的鸟种。** 一批照片从头到尾认成同一种错鸟时，右键任意一张选
   「把整个「某某鸟」改为…」。它会把数据库里这个鸟种的**全部**照片改掉——不只是
   当前筛选出来的那些——并搬进新鸟种的文件夹，连拍组整组一起走。动手之前会先给你
   一份确认：涉及多少张、多少个连拍组、目标文件夹的确切名字，所以用英文整理过的
   目录不会悄悄多出一套中文文件夹。顺带修了一个老问题：改鸟种时如果目标文件夹里
   已有同名文件，以前会静默失败——数据库改了、文件却没动。现在文件和数据库不会再
   各说各话。

4. **4 星和 5 星有了自己的文件夹。** 手动升上去的照片不再和 3 星混在一起，键盘打星
   也放开到了 5 星。手动升的星现在也计入统计：命中率改成「3 星及以上」，升一张星
   不会再让命中率反而下降。

5. **「只看精选」变成独立开关，精选永远排在最前面。** 皇冠原来挤在星级筛选那一排
   里，看着像是往列表里加照片，实际上是把列表缩到只剩精选。现在它是那一排下面单独
   的一个勾选框。另外，精选是「3 星里又锐又好看」的交集，所以单按锐度或罕见度排序
   会把它们打散：实测十二张精选分别落在第 2、4、8……44 位，按罕见度排时最远的排到
   第 120 位。现在精选永远排在最前面，你选的排序在精选内部生效。按文件名排序不受
   影响，因为它的意义就是拍摄顺序。

6. **匿名使用统计，以及一个可以关掉它的开关。** 设置 →「关于」新增匿名使用统计
   开关，首次启动会在发送任何数据之前告诉你收集了什么。发送的是：软件版本、操作
   系统、界面语言，以及一个每天都会变的随机 ID。绝不发送：照片、文件路径、个人
   信息。

7. **可以在「关于」页查最新版本。** 「关于」页恢复了官网入口，并新增一个按钮，点了
   才去查当前发布版本。后台不做任何检查，也不下载、不安装——只有你点的时候才读一次
   版本号。

8. **深色界面的菜单不再露白边。** 全软件的下拉列表——筛选、排序、识鸟的国家和地区
   选择、设置——原本画在 macOS 的浅色面板上，列表上下会露出白条。文本框的右键菜单
   用的是浅色主题的图标，在深色菜单上几乎看不见。

9. **外部工具卡住时软件不会再永久无响应。** 十三处调用外部程序的地方没有超时限制，
   一次卡住就会让软件永远转圈。

10. **旧版本处理过的目录又能打开了。** 早期版本写的结果数据库可能缺少浏览器需要的
    列，现在打开时会自动补上。

11. **软件说的和它做的对上了。** 控制台和使用步骤第 2 步里的星级规则，现在描述的是
    实际在用的批内配额；连拍提示引用的是你自己设的最小张数，不再是写死的 4；漏进
    英文界面的几处中文也清掉了。

12. **一些小修复。** macOS 上退出软件后不会再留下那个让 Mac 保持唤醒的辅助进程；
    删除文件能正确处理文件名里的特殊字符；美学阈值可以调到滑块允许的最低值而不会
    弹回；取消 Apple 照片导入现在是真的会停下来。

---
