# SuperPicky 4.6.5 RC11

**What's new since RC9** (RC10 was an internal build):

- **"Continue" after stopping a cull now gives the same results as an uninterrupted run.** Since the
  batch-relative rating was introduced, bird photos analysed before you pressed Stop never received
  their final star rating and were left in the main folder after you continued (a photo that should
  be 2★ could end up 0★). Continue now re-analyses the whole interrupted batch so every photo is rated
  against the full batch; previews already extracted from RAW files are reused. This applies to the
  app and to the command line.
- **"Write inside RAW" now works for Sony ARW and Panasonic RW2.** With this option on, every ARW and
  RW2 quietly fell back to an .xmp sidecar, yet ARW still paid for the attempt (about 1 second per
  photo on Windows). The safety check now compares the right data for these formats. Thanks @yblpoi
  for the measurements. (#172)
- **Safer "Write inside RAW" for Nikon NEF.** The check that makes sure only metadata changed was
  comparing an empty block on Z8/Z9 files instead of the RAW image data. It now verifies the real
  image data in every format; a corrupted write is always caught and the original is left untouched.
- **ExifTool updated to 13.66** (from 13.55), including ExifTool's own fix for written ARW files in
  Sony Imaging Edge.
- **Console text no longer turns centered** after culling a folder and then switching to another one. (#175)
- **Command line for other apps:** `SuperPicky --cli` runs the command line from the installed app,
  `process --jsonl` reports progress as JSON lines, and a running job can be cancelled by writing
  `cancel` to its input. This lets companion apps run culling in the background.
- This test build has no CUDA 13 installer; RTX 50 users can use the CPU or CUDA 11.8 build.

---

# SuperPicky 4.6.5 RC11（中文）

**相比 RC9 的变化**（RC10 为内部版本）：

- **中途停止后「继续处理」，结果和一次处理完完全一致。** 自从加入批内相对评星，按了停止之后，停止前已经分析过的
  鸟片拿不到最终星级，继续处理后还一直留在根目录（本该 2★ 的照片可能变成 0★）。现在继续处理会把被打断的那一批
  整批重新检测评分，每张照片都在完整的一批里比较；已从 RAW 提取的预览会复用。软件界面和命令行都适用。
- **索尼 ARW、松下 RW2 现在可以「写入 RAW 本体」了。** 以前打开这个选项后，ARW 和 RW2 每一张都会悄悄改写成
  .xmp 边车文件，ARW 还要白白付出尝试的时间（Windows 上每张约 1 秒）。现在安全校验对这两种格式比对的是正确的
  数据。感谢 @yblpoi 的实测。（#172）
- **尼康 NEF「写入 RAW 本体」更安全。** 用来确认「只改了元数据」的校验，在 Z8/Z9 文件上比对的其实是一个空数据块，
  而不是 RAW 图像数据。现在所有格式都校验真正的图像数据；一旦写坏一定会被发现，原文件保持不动。
- **ExifTool 升级到 13.66**（原 13.55），包含 ExifTool 官方修复的「写过的 ARW 在 Sony Imaging Edge 中打开不正常」问题。
- **选完一个目录再换到另一个目录后，控制台文字不再变成居中。**（#175）
- **供其他软件调用的命令行：** `SuperPicky --cli` 可以直接从安装好的软件运行命令行，`process --jsonl` 以逐行 JSON
  报告进度，向它的输入写入 `cancel` 即可取消正在进行的任务。配套软件可以借此在后台选片。
- 本测试版不提供 CUDA 13 安装包，RTX 50 显卡请用 CPU 版或 CUDA 11.8 版。

---

# SuperPicky 4.6.5 RC9

**What's new since RC8:**

- **Faster culling, especially on Windows.** Decoding, bird detection, keypoints and aesthetics now run
  side by side instead of one after another, and the EXIF data for each photo is read once instead of
  three times. The contributor measured about 11% faster culling on Windows with an NVIDIA GPU and about
  39% faster on Windows without one (CPU only); on Apple silicon Macs speed is about the same as RC8 and
  memory use is slightly lower. Ratings and all other results are the same as RC8. Thanks @yblpoi. (PR #174)
- **Windows testers:** please compare a folder culled with RC8 and RC9 and tell us the total time from
  the log, and whether culling ever stalls or uses much more memory.
- This test build has no CUDA 13 installer; RTX 50 users can use the CPU build, which gains the most here.

---

# SuperPicky 4.6.5 RC9（中文）

**相比 RC8 的变化：**

- **选片更快，Windows 上尤其明显。** 解码、鸟检测、关键点和美学评分改为同时进行，不再一步等一步；每张照片的
  EXIF 也从读三次改为读一次。贡献者实测：Windows + NVIDIA 显卡快约 11%，没有显卡（只用 CPU）快约 39%；
  苹果芯片的 Mac 速度与 RC8 基本相同，内存略少。星级和其他选片结果与 RC8 完全一致。感谢 @yblpoi。（PR #174）
- **Windows 用户请帮忙对比：** 同一个目录分别用 RC8 和 RC9 选片，告诉我们日志里的总耗时，以及有没有出现
  卡住不动或内存明显变多的情况。
- 本测试版不提供 CUDA 13 安装包，RTX 50 显卡请用 CPU 版，这次提速最多的正是 CPU 版。

---

# SuperPicky 4.6.5 RC8

**What's new since RC7:**

- **Changing a rating now moves burst photos too.** Photos inside a burst folder (burst_xxx) stayed where
  they were when their rating changed. The whole burst folder now moves to match the highest rating left in
  the group, the same rule used when culling; it stays put while the group still has a photo at the old
  highest rating. (#173)
- **The results browser no longer shows the previous folder.** If you left it in full screen or compare
  view and then opened another folder, it could still show the old folder's photos, and ratings or deletes
  there could act on the wrong photo. Opening a folder now always starts at the thumbnail grid. (#172)
- **JPEG-only photos no longer report "a file with the same name already exists"** when you change their
  species, and changing their rating keeps the right path. (#171)
- This test build has no CUDA 13 installer; RTX 50 users can use the CPU or CUDA 11.8 build.

---

# SuperPicky 4.6.5 RC8（中文）

**相比 RC7 的变化：**

- **改星级时连拍照片也会换目录。** 连拍文件夹（burst_xxx）里的照片改了星级，文件却一直留在原处。现在整个
  连拍文件夹按「组里剩下的最高星级」移动，与选片时的规则相同；组里还有原最高星级的照片时不移动。（#173）
- **结果浏览器不再显示上一个目录。** 在全屏或对比页离开后再打开另一个目录，可能仍显示上个目录的照片，
  在那里打星或删除也可能作用到错的照片。现在打开目录一律从缩略图网格开始。（#172）
- **纯 JPEG 照片改鸟种不再误报「目标目录已有同名文件」**，改星级后记录的路径也正确了。（#171）
- 本测试版不提供 CUDA 13 安装包，RTX 50 显卡请用 CPU 版或 CUDA 11.8 版。

---

# SuperPicky 4.6.5 RC7

**What's new since RC6:**

- **Quitting no longer crashes on macOS.** Cmd+Q or Quit from the Dock could end in a crash report,
  and the Bird ID server and ExifTool kept running in the background. They now shut down with the app.
- **Sony bursts are grouped again.** Burst detection also uses the camera's own burst sequence number, so
  bodies shooting around 6 frames per second get burst groups instead of none. The log now shows burst
  statistics, with a hint when the Burst Speed setting looks too high. Thanks @lincleejun. (#168, PR #169)
- **Reset is safer.** Reset, Batch Reset and the command line now share one implementation. It no
  longer deletes a photo when a file with the same name is already in the folder, only removes folders
  that are empty, and does not follow symbolic links out of the photo folder.
- **GPU problems no longer stop a cull.** The keypoint, flight and aesthetic models load on the CPU first;
  if the graphics card fails, they fall back to the CPU and the log names the model.
- **Real place names are kept.** If a photo or its .xmp sidecar already has a real City, State/Province or
  Country, SuperPicky no longer writes sharpness, aesthetics or focus there, and Reset leaves those
  fields alone. Settings now explain which fields are borrowed for scores.
- **Region fixes.** The English start confirmation no longer shows "Australia - 整个国家", and your
  common countries/regions list is kept by Restore Defaults.
- **Command line (running from source).** `process --resume` and Ctrl+C to pause, plus new `report`,
  `export-ebird` and `video` commands. Thanks @Bensonson. (PR #170)
- This test build has no CUDA 13 installer; RTX 50 users can use the CPU or CUDA 11.8 build.

---

# SuperPicky 4.6.5 RC7（中文）

**相比 RC6 的变化：**

- **修正 macOS 退出时崩溃。** 按 ⌘Q 或从程序坞退出时可能弹出崩溃报告，识鸟服务和 ExifTool 还留在后台。
  现在会随软件一起关闭。
- **Sony 连拍重新能分组。** 连拍检测同时参考相机记录的连拍序号，约 6 张/秒的机身不再一组都分不出。日志里
  会写出连拍统计，「连拍速度」设得偏高时会提示。感谢 @lincleejun。（#168，PR #169）
- **重置更安全。** 重置、批量重置和命令行改用同一套逻辑：目录里已有同名文件时不再删照片，只删除已经空了
  的文件夹，也不会顺着符号链接跑到照片目录外面。
- **显卡出问题不再中断选片。** 关键点、飞版和美学模型先在 CPU 上加载；显卡出错时退回 CPU，并在日志里
  写明是哪个模型。
- **保留照片里的真实地名。** 照片或 .xmp 边车里已有真实的城市、省/州或国家时，不再往这些字段写锐度、
  美学和对焦，重置也不会清掉它们。设置里加了说明，写明哪些字段被借来存分数。
- **国家/地区相关修正。** 中文界面「国家」统一改为「国家/地区」；英文界面开始确认框不再显示
  「Australia - 整个国家」；恢复默认设置会保留常用国家/地区列表。
- **命令行（源码运行）。** `process --resume` 续跑、Ctrl+C 暂停，新增 `report`、`export-ebird`、
  `video` 命令。感谢 @Bensonson。（PR #170）
- 本测试版不提供 CUDA 13 安装包，RTX 50 显卡请用 CPU 版或 CUDA 11.8 版。

---

# SuperPicky 4.6.5 RC6

**What's new since RC5:**

- **Rating filter and Rating sort follow your changes.** With a Rating filter on, a photo you re-rate
  out of the filter now drops out of the grid; with Sort by Rating, it moves to its new place. This
  happens when you move on to another photo, so pressing Down twice still changes the same photo and a
  batch rating change keeps your ticks. (#167)
- **Drag to select in the results browser.** Drag across thumbnails (starting on a photo or in the gaps)
  to tick every photo the box touches; hold Cmd/Ctrl or Shift while dragging to add to the current
  ticks. Dragging to the top or bottom edge scrolls.
- **Shift selection fixed.** Shift-click now starts from the outlined photo, including after moving with
  the arrow keys or right after opening; a second Shift-click replaces the previous range instead of
  adding to it. Shift+Left/Right extends the range one photo at a time.
- **Clearer wording.** The confidence setting is now called Detection Confidence, and several messages and
  titles were reworded.
- This test build has no CUDA 13 installer; RTX 50 users can use the CPU or CUDA 11.8 build.

---

# SuperPicky 4.6.5 RC6（中文）

**相比 RC5 的变化：**

- **星级筛选和按星级排序会跟着改动更新。** 在星级筛选下把照片改成不在筛选范围内的星级，它会从网格里移走；
  按星级排序时，它会挪到新位置。更新发生在你切到别的照片时，所以连按两次 ↓ 改的仍是同一张，批量改星级后
  勾选也不会被清掉。（#167）
- **结果浏览器支持拖动框选。** 在缩略图上拖动（从照片上或照片间的空隙开始都可以），选框碰到的照片都会被
  勾上；拖动时按住 ⌘/Ctrl 或 Shift 是在原有勾选上加选。拖到上下边缘会自动滚动。
- **修正 Shift 多选。** Shift+点击现在从带绿框的那张开始算，用方向键翻过或刚打开浏览器时也一样；再次
  Shift+点击会替换上一次的范围，而不是越选越多。Shift+←/→ 可以逐张扩大或缩小选择。
- **界面用语更清楚。** 置信度设置改称「检测置信度」，另有几处提示和标题改了措辞。
- 本测试版不提供 CUDA 13 安装包，RTX 50 显卡请用 CPU 版或 CUDA 11.8 版。

---

# SuperPicky 4.6.5 RC5

**What's new since RC4:**

- **Starting a folder that was already culled asks first.** Previously pressing Start again
  re-rated every photo and overwrote your manual star and species changes. Now you get Cancel,
  View Results, or Reset & Re-cull, and Reset & Re-cull asks a second time. (#161)
- **Labs: Incremental culling.** With Settings > Labs > Incremental culling on, Start on a folder
  with new files processes only the new ones and leaves earlier photos (and your edits) alone; new
  photos are rated against the earlier ones. Stars of earlier photos are not recalculated. (#161)
- **"Also write into proprietary RAW files" now really does.** The safety check compared file
  positions that ExifTool normally moves, so CR2, NEF and RAF always fell back to an .xmp sidecar,
  and CR3 did so at random. It now compares the image data itself. Titles, keywords, species changes
  and Reset also go through the check, and any fallback is listed in the log. If you had this on,
  NEF/CR2/RAF files will now be written for the first time. (#165)
- **Portrait photos stay upright in full screen.** They used to flip to landscape a moment after
  opening. (#164)
- **Burst-unified species are labelled.** When a photo's species came from the best frame of its
  burst, the detail panel says "Unified from burst: <file>" and Change Bird Species explains why
  re-identifying this photo can give different candidates. Takes effect for folders culled with
  RC5. (#162)
- **Re-identify several photos at once.** With two or more photos ticked, Change Bird Species
  offers "Re-identify these N photos": each photo is identified on its own and listed for review,
  and nothing changes until you click Apply. (#163)
- **Results browser:** search by file name (e.g. `0103`, `*A02*`); file name and aperture in the
  info panel; Left/Right arrows clear the ticks; the English Focus filter no longer overlaps. (#166)
- This test build has no CUDA 13 installer; RTX 50 users can use the CPU or CUDA 11.8 build.

---

# SuperPicky 4.6.5 RC5（中文）

**相比 RC4 的变化：**

- **已选过片的目录再点开始会先问一下。** 以前再点开始会全部重新评星，覆盖手动改过的星级和鸟种。现在会
  先让你选择取消、查看结果或「重置并重选」，「重置并重选」还会再确认一次。（#161）
- **实验室：增量选片。** 在「设置 → 实验室」打开后，对有新文件的目录点开始只处理新文件，之前的照片和你的
  修改都不动；新照片会参照之前的照片评星。之前照片的星级不会重算。（#161）
- **「同时写入专有 RAW 本体」现在真的会写进去。** 原来的安全校验比的是数据在文件里的位置，而 ExifTool
  写元数据时本来就会挪动它，于是 CR2、NEF、RAF 一直悄悄改写成 .xmp 边车，CR3 则随机出现。现在改为直接
  比对图像数据本身；标题、关键字、改鸟种和重置也都经过同样的校验，改写边车时会在日志里列出。之前开过这个
  开关的话，NEF/CR2/RAF 文件这次会第一次被真正写入。（#165）
- **竖拍照片全屏不再变成横的。** 以前打开后过一会儿会变成横躺。（#164）
- **标明连拍统一来的鸟种。** 照片的鸟种来自同组置信度最高的一帧时，详情面板会写「连拍统一自 文件名」，
  改鸟种弹窗也会说明为什么重新识别这张的候选可能不同。用 RC5 选过的目录才有。（#162）
- **可以一次重新识别多张照片。** 勾选两张以上时，改鸟种弹窗里有「重新识别这 N 张」：逐张识别、列出来
  核对，点「应用修改」才会写入。（#163）
- **结果浏览器：** 可按文件名搜索（如 `0103`、`*A02*`）；详情面板显示文件名和光圈；按左右方向键会清掉
  勾选；英文界面的对焦筛选不再重叠。（#166）
- 本测试版不提供 CUDA 13 安装包，RTX 50 显卡请用 CPU 版或 CUDA 11.8 版。

---

# SuperPicky 4.6.5 RC4

**What's new since RC3:**

- **Settings reorganised into four pages: Common, Advanced, Labs, About.** Everyday options
  (skill level, flight/burst detection, Bird ID region, folder layout) are on Common; everything
  else is grouped on Advanced in collapsible sections. Interface language is now changed only
  from the Settings menu.
- **Out-of-focus shots no longer get 3★ (Rating V2).** If the camera's focus point was outside
  the bird and the head is not sharp enough to overrule it, the photo is capped at 2★ and the
  caption says why. The line is adjustable in Settings > Advanced > Rating (default 520). (#158)
- **Labs: Report, eBird export, multi-folder culling and video.** Report and eBird export are now
  hidden until you switch them on in Settings > Labs. New in Labs: add several folders and cull
  them one after another, with results shown per folder and Reset applying to the whole list.
  Video processing has moved to Labs; if you had it on, it stays on.
- **Change stars for many photos at once.** With several photos ticked in the results browser,
  number keys 0-5, Up/Down, the panel arrows and the new right-click "Set Rating" apply to all of
  them (asks first when more than 5 photos would change).
- Photos without focus information are no longer hidden by the focus filter, so a 0★ photo you
  re-rated stays visible. (#159)
- Ctrl/Cmd+click after a single click now includes the first photo, as in Explorer and Finder.
  (#160)
- Reset now also restores folders named with older bird names and the "No bird" video folders.
- This test build has no CUDA 13 installer; RTX 50 users can use the CPU or CUDA 11.8 build.

---

# SuperPicky 4.6.5 RC4（中文）

**相比 RC3 的变化：**

- **设置整合为四页：常用、高级、实验室、关于。** 日常会改的（摄影水平、飞鸟/连拍检测、识鸟地区、
  分类目录布局）都在「常用」；其余按类别收在「高级」里，可以折叠。界面语言改为只在「设置」菜单里切换。
- **脱焦照片不再拿 3★（V2 评星）。** 相机对焦点在鸟外、鸟头又不够清晰到足以推翻时，最多给 2★，题注写明
  原因。判定线可在「设置 → 高级 → 评星」里调（默认 520）。（#158）
- **实验室：生成报告、导出 eBird、多目录选鸟和视频。** 生成报告和导出 eBird 默认隐藏，需在「设置 →
  实验室」里打开。实验室新增多目录选鸟：一次加入多个文件夹，按顺序逐个处理，结果按目录分开显示，
  重置作用于整个列表。视频处理也移到了实验室；原来开着的会保持开启。
- **可以一次给多张照片改星级。** 在结果浏览器勾选多张后，数字键 0-5、上下方向键、面板上的箭头以及
  右键新增的「设置星级」都作用于全部勾选的照片（星级会变的超过 5 张时先确认）。
- 没有对焦信息的照片不再被对焦筛选挡掉，改过星级的 0★ 照片不会从网格里消失。（#159）
- 单击一张后再 Ctrl/Cmd+点击，第一张也算选中，与资源管理器和访达一致。（#160）
- 重置时，用旧鸟名建的鸟种文件夹和视频的「无鸟」文件夹也能复原。
- 本测试版不提供 CUDA 13 安装包，RTX 50 显卡请用 CPU 版或 CUDA 11.8 版。

---

# SuperPicky 4.6.5 RC3

**What's new since RC2:**

- **100% zoom is sharp for RAW + small JPEG shooting.** When your camera saves a small JPEG
  next to each RAW, full-screen 100% zoom now uses the large preview inside the RAW instead of
  enlarging the small JPEG.
- **Deleting many photos is much faster, with a progress bar.** Deletion runs in the background
  and can be cancelled; moving 150 files to the Trash on an external drive went from about 29 to
  3 seconds. Finder's own "Moving to Trash" window no longer pops up, and Put Back still works.
- **Choose Move to Trash or Delete Permanently.** The delete prompt now offers both (Move to
  Trash is the default). Permanent deletion is much faster but cannot be undone, so it always
  asks first, even if you turned off delete confirmation. Shortcut: Cmd+Option+Delete on Mac,
  Shift+Delete on Windows, or right-click > Delete Permanently.
- **Deleting a collapsed burst deletes the whole burst.** Previously only its cover photo was
  deleted, so "select all, delete" kept leaving photos behind. The prompt now lists the stars in
  those bursts (for example "3★ ×2, 2★ ×3, 1 with 👑 Pick") and offers Expand Bursts to Choose.
  Full-screen deletion still removes only the photo on screen.
- **Every identified species keeps at least one 2★ photo (Rating V2).** If all photos of a
  species would end at 0★ or 1★, the best one is raised to 2★, so deleting 0★/1★ never removes a
  species entirely. 3★ rules are unchanged, and the caption explains the raise.
- **Settings > About > Restore Defaults.** Resets every setting to its first-install value;
  your language, anonymous-stats choice, recent folders and window position are kept, and the
  old settings are backed up first.
- Progress dialogs (delete, copy, species change, report, Apple Photos import) are no longer
  squashed into a thin line with the percentage hidden.
- This test build has no CUDA 13 installer; RTX 50 users can use the CPU or CUDA 11.8 build.

---

# SuperPicky 4.6.5 RC3（中文）

**相比 RC2 的变化：**

- **RAW + 小尺寸 JPEG 拍摄时，100% 放大不再模糊。** 相机同时存了小 JPEG 时，全屏放大到 100% 改用
  RAW 里内嵌的大图，不再把小 JPEG 拉大。
- **多张删除快得多，并有进度条。** 删除在后台进行、可以取消；外接盘上 150 个文件移到废纸篓从约
  29 秒缩短到 3 秒。不再弹出访达自己的「移到废纸篓」窗口，「放回原处」照常可用。
- **可以选「移到废纸篓」或「永久删除」。** 删除确认框两种都有，默认是移到废纸篓。永久删除快得多但
  无法恢复，所以即使关掉了删除确认也一定会先问一次。快捷键：Mac 上 ⌘⌥⌫，Windows 上 Shift+Delete，
  也可以右键「永久删除…」。
- **删除折叠的连拍会删整组。** 以前只删了封面那一张，「全选删除」后总会剩下几张。确认框会列出这些
  连拍里各星级的张数（如「3★ 2 张、2★ 3 张，含 👑 精选 1 张」），也可以选「展开连拍，逐张挑选」。
  全屏里删除仍然只删当前这张。
- **每个识别出的鸟种至少留一张 2★（V2 评星）。** 某个鸟种的照片如果全都只有 0★/1★，会把其中最好的
  一张提到 2★，删 0★/1★ 时不会把这种鸟整个删掉。3★ 的规则不变，题注里写明提级原因。
- **设置 → 关于 → 恢复默认设置。** 把所有设置恢复为初次安装时的值；界面语言、匿名统计开关、最近打开
  的文件夹和窗口位置会保留，恢复前自动备份原来的设置。
- 删除、复制、改鸟种、导出报告、导入 Apple 照片等进度框不再被压成一条细线、看不到百分比。
- 本测试版不提供 CUDA 13 安装包，RTX 50 显卡请用 CPU 版或 CUDA 11.8 版。

---

# SuperPicky 4.6.5 RC2

**What's new since RC1:**

- **A locked progress file no longer fails a photo (Windows).** If antivirus or a sync app
  (such as OneDrive) briefly had `.superpicky/resume_state.json` open, a photo that was already
  rated and identified was reported as "hit an error and was skipped". SuperPicky now retries,
  and if the file stays locked it logs one warning and carries on. Error messages now name the
  original photo (e.g. `_T3A2095.CR3`) instead of its cached preview. (#156)
- **The grid no longer goes empty after re-identifying the last photo of a species.** When the
  species you were viewing disappears, the dropdown falls back to **All** and the grid now shows
  all photos to match. (#157)
- This test build has no CUDA 13 installer; RTX 50 users can use the CPU or CUDA 11.8 build.

---

# SuperPicky 4.6.5 RC2（中文）

**相比 RC1 的变化：**

- **进度文件被占用不再让照片判为失败（Windows）。** 杀毒软件或同步程序（如 OneDrive）短暂打开
  `.superpicky/resume_state.json` 时，已经评星、识鸟完成的照片会被报成「处理异常，已跳过」。现在会
  重试，仍被占用就只记一条警告、继续选片。出错提示改为显示原片名（如 `_T3A2095.CR3`），不再显示
  缓存预览图路径。（#156）
- **把某鸟种的最后一张改成别的鸟种后，网格不再变空。** 正在看的鸟种消失时，下拉退回「全部鸟种」，
  网格也跟着显示全部照片。（#157）
- 本测试版不提供 CUDA 13 安装包，RTX 50 显卡请用 CPU 版或 CUDA 11.8 版。

---

# SuperPicky 4.6.5 RC1

**What's new since 4.6.4:**

- **Choose which metadata fields SuperPicky writes.** **Settings → Output → Fields to Write**
  lists the 12 fields SuperPicky writes into photos (rating, flag, color label, species name,
  rating explanation, sharpness in City, aesthetics in State / Province, focus status in
  Country, species keyword, IUCN category, global rarity, species beauty). Only checked fields
  are written. **Lean** keeps just rating, flag, caption, sharpness and aesthetics; **Select
  All** turns everything back on. Unchecked fields are also left alone when you reset, so your
  own City or Country stays. Everything is on by default, so nothing changes until you untick
  something. The species-keyword switch has moved here from the Bird ID page; if you had
  turned it off, it stays off. (#153)
- **4-letter bird codes match as you type.** In **Change Species** and the bird-name lookup,
  typing the first letters of a 4-letter code now finds it: `bcc` already lists Black-capped
  Chickadee (BCCH), and the full `bcch` puts it first. (#155)
- **Pinyin search only in the Simplified Chinese interface.** In English and Traditional
  Chinese, short inputs such as `bcc` no longer match Chinese pinyin abbreviations and pull
  in unrelated birds. Simplified Chinese works as before. (#155)

---

# SuperPicky 4.6.5 RC1（中文）

**相比 4.6.4 的变化：**

- **可以选择写入照片的元数据字段。** 「设置 → 输出 → 写入哪些字段」列出 SuperPicky 写进照片的
  12 个字段（星级、旗标、色标、鸟种名、评分说明、锐度〔城市〕、美学分〔省/自治区〕、对焦状态
  〔国家/地区〕、鸟种关键字、IUCN 保护等级、全球罕见度、鸟种颜值），只写勾选的字段。「一键精简」
  只保留星级、旗标、题注、锐度和美学分，「全部勾选」恢复全部。取消勾选的字段在重置时也不会被
  清除，你自己填的城市、国家会保留。默认全部勾选，不改设置就和以前一样。「写入鸟种关键字」开关
  从识鸟页移到了这里，以前关掉的仍保持关闭。（#153）
- **4 位鸟种代码输前几位就能找到。** 「修改鸟种」和鸟名查询里，输入代码的前几位即可命中：输入
  `bcc` 就能看到黑顶山雀（BCCH），输全 `bcch` 时它排第一。（#155）
- **拼音搜索只在简体中文界面生效。** 英文和繁体中文界面下，像 `bcc` 这样的短输入不再匹配中文
  拼音缩写、搜出不相干的鸟。简体中文界面不变。（#155）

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
