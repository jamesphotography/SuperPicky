# Delivery: SuperPicky 5.0 全库代码审计缺陷修复（P0–P3）

- **日期 / Date**: 2026-12-22
- **范围 / Scope**: 全部 25 项审计缺陷（P0–P3）修复与回归测试补齐

## 一、修复清单与文件行号

### 批次 1：P0（致命数据安全 & 必现崩溃 & 死锁）
| 编号 | 文件与行号 | 修改内容 |
| --- | --- | --- |
| P0-1 (#1) | `core/photo_processor.py:518-535` | 新增 `PhotoProcessor._is_cancelled(self) -> bool` 纯布尔查询并由 `_check_cancelled()` 复用，修复第 975/5487 行断点续传与视频联动 `AttributeError` |
| P0-2 (#2) | `app/src-tauri/src/batch_rename.rs:233-253` | Phase 2 失败回滚改为两阶段：先将已落位 `final_dst` 退回各自唯一 `.bv-ren-*` 临时路径，再统一还原 `orig`，杜绝链式/循环重命名覆盖原片 |
| P0-3 (#3) | `app/crates/bv-xmp/src/meta.rs:1391-1455` | 经实测验证 `quick-xml 0.42` 的 `BytesStart::push_attribute((&str, &str))` 已内置 XML 实体转义（重复手写 `escape_attr` 会导致 `&amp;amp;` 双重转义）；保留原写入逻辑并新增含 `&`/`"`/`<`/中文的 round-trip 回归测试锁定此契约（详见下方第四节说明） |
| P0-4 (#4) | `core/engine_server.py:313-321, 338-348`<br>`superpicky_cli.py:230-234, 346-347` | ① 改用 `get_i18n(target_lang)` + `set_primary_language(target_lang)`；② `cmd_process` 保存 `saved_stdout = sys.stdout` 并在 `finally` 恢复 `saved_stdout`；③ 异常兜底帧改用 `"event": "error"` / `"event": "done"` |
| P0-5 (#5) | `app/src-tauri/src/engine_worker.rs:152-171, 224-237` | stdout 线程不再持 `child` 锁阻塞 `wait()`，改用短轮询 `try_wait()`；`shutdown()` 超时后 `take()` 并 `kill()` + `wait()`，解除死锁 |
| P0-6 (#25) | `tests/test_raw_embed_integrity_check.py:567` | 更新 `_reset_xmp_sidecar` mock 签名接受 `preserve_species=False` |

### 批次 2：P1（核心数据流完整性 & 跨平台 & 解析器安全）
| 编号 | 文件与行号 | 修改内容 |
| --- | --- | --- |
| P1-1 (#6) | `app/src-tauri/src/staging.rs:444-456, 498-515` | `classify()` 与 `plan_writeback()` 纳入新增/修改的 `.xmp` 并按 sidecar 冲突策略写回 `source_root`，失败时不删除批次 |
| P1-2 (#7) | `app/src-tauri/src/ingest.rs:998-1208` | `plan_ingest` 按 `(date, stem_lower)` 将 `Raw` 与 `PairedJpeg` 绑定为同一碰撞检测单元并共享 `-k` 后缀（同时避免合并双卡同文件名备份副本以保留跨卡去重） |
| P1-3 (#8) | `app/src-tauri/src/replace.rs:72-97` | 先 `set_modified(t)` 再 `set_permissions`；Windows 替换前临时清除目标只读属性并在 `rename` 失败时恢复 |
| P1-4 (#9) | `app/src-tauri/src/fileops.rs:230-244` | `is_cross_device` 在 Windows 下识别 `ERROR_NOT_SAME_DEVICE (17)` 与 `io::ErrorKind::CrossesDevices` |
| P1-5 (#10) | `app/src-tauri/src/focus.rs:124-137, 173-179, 241-243` | 补写 `-charset\nfilename=utf8`；复用 `crate::exiftool::find_exiftool(None)`；Windows 启动添加 `CREATE_NO_WINDOW` |
| P1-6 (#11) | `app/crates/bv-xmp/src/meta.rs:706-830` | `read_meta` 解析 `<rdf:li>` 的 `xml:lang`，对 `TITLE`/`DESCRIPTION`/`RIGHTS`/`USAGE_TERMS` 优先取 `x-default`，否则取首项，禁止串联多语言文本 |
| P1-7 (#12) | `app/crates/bv-preview/src/source.rs:52-61` | `read_vec` 分配 `vec![0; len]` 前先执行 `off.checked_add(len)` 与 `<= self.len` 校验，越界直接返回 `UnexpectedEof` |
| P1-8 (#13) | `app/crates/bv-xmp/src/jpeg.rs:77-86` | 存在 NUL 时同时清理尾部 `\0` 与 ASCII 空白符并过滤内部非法 `\0`；超 64KB 保持返回结构化 `Error::TooLarge` 且不破坏原 JPEG（详见第四节说明） |

### 批次 3：P2（前端事件泄漏 & 契约对齐 & 解析器边界 & 跨平台体验）
| 编号 | 文件与行号 | 修改内容 |
| --- | --- | --- |
| P2-1 (#14) | `SuperPicky_engine.spec:104-112`<br>`app/engine.lock.json:23-25` | `hiddenimports` 补齐 `core.engine_server`、`tools.cli_video`、`core.video_batch_engine`、`core.video_analyzer`、`core.birdid_adapter`、`core.flight_adapter`；`engine.lock.json` 补 `"serve"` |
| P2-2 (#15) | `app/src/tauriListen.ts`（新增）<br>`app/src/App.tsx:431, 1485-1535, 2320`<br>`app/src/UpdateCheckDialog.tsx:70-74`<br>`app/src/ApplePhotosDialog.tsx:68-72`<br>`app/src/panels/FolderPanel.tsx:255-265` | 抽取 `listenSafe`（`disposed` 标志防卸载竞态泄漏），替换上述全部异步 `listen()` 订阅 |
| P2-3 (#16) | `tools/cli_exports.py:24-56, 85-109` | `_publish` 捕获 `ENOTSUP`/`EOPNOTSUPP`/`EPERM`/`EXDEV` 降级为存在检查 + `os.replace`；`_load_photos` 只读 WAL 失败时回退 `mode=ro&immutable=1` |
| P2-4 (#17, #18) | `app/crates/bv-preview/src/cr3.rs:74-103, 128-134, 165-171`<br>`app/crates/bv-preview/src/jpeg.rs:79-86` | `cr3.rs`：`checked_sub(4)`、`MAX_DEPTH = 32`、`stsz` 校验 `sample_count > 0`；`jpeg.rs`：`exif_tiff_offset` 补跳过 `0x01 | 0xD0..=0xD7` |
| P2-5 (#19) | `app/src-tauri/src/focus.rs:220-239, 260-265`<br>`app/src-tauri/src/lib.rs:2276-2278, 2315, 2880` | `ExifToolProc::drop` 增加 500ms 超时轮询 `try_wait` 后强杀；`RunEvent::Exit` 显式调用 `focus_exit.shutdown_on_exit()` |
| P2-6 (#20) | `app/src-tauri/src/staging.rs:626-660`<br>`app/src-tauri/src/ingest.rs:192-218`<br>`app/src-tauri/src/editors.rs:72-79` | Windows 接入 `GetDiskFreeSpaceExW`（直接链接 `kernel32`，无需额外 crate 变更）；`editors::reveal` 改用 `explorer.exe` + `spawn()` |

### 批次 4：P3（锁粒度优化 & 安全加固 & 边缘兼容）
| 编号 | 文件与行号 | 修改内容 |
| --- | --- | --- |
| P3-1 (#21) | `app/src-tauri/src/batch_rename.rs:415-530` | 将 `collect_bundle`、碰撞校验与 `apply_rename_pairs` 磁盘 I/O 移出 `store.with_write_lock`，仅在重命名前做短暂写锁屏障 |
| P3-2 (#22) | `app/src-tauri/tauri.conf.json:31`<br>`app/src-tauri/src/update_check.rs:59-80` | 配置最小可用 CSP（放行 `thumb://`、`preview://`、`birdthumb://`、`pano://`、`asset:`、`ipc:` 及本地样式/媒体）；`SUPERPICKY_DOWNLOAD_*` 环境变量覆写仅在 `cfg!(debug_assertions)` 生效 |
| P3-3 (#23) | `app/crates/bv-xmp/src/meta.rs:608-625`<br>`app/crates/bv-xmp/src/lib.rs:161-164` | `Event::Empty` 遇到 `dc:subject` 内自闭合 `<rdf:Bag/>`/`<rdf:Seq/>`/`<rdf:Alt/>` 且需追加关键词时展开写入；`lib.rs` `read()` 补 `Event::CData` 分支 |
| P3-4 (#24) | `app/src-tauri/src/birdid_media.rs:10-16, 44-50, 66, 99, 112` | 引入 `AtomicU64` 递增序号 `unique_stamp()` 防同毫秒临时文件名碰撞 |

---

## 二、新增回归测试用例清单

- **Python (`tests/`)**
  - `tests/test_engine_server_p0.py`：`test_handle_process_switches_language_and_emits_event_tag_on_error`、`test_cmd_process_restores_saved_stdout_not_custom_jsonl_stdout`
  - `tests/test_cli_exports_p2.py`：`test_publish_falls_back_when_link_unsupported_on_exfat`、`test_load_photos_falls_back_to_immutable_on_readonly_wal_error`
- **Rust (`app/crates/` & `app/src-tauri/`)**
  - `batch_rename::tests::phase2_rollback_preserves_cyclic_and_chained_files`
  - `engine_worker::tests::shutdown_kills_hung_child_even_after_stdout_eof_without_deadlock`
  - `bv_xmp::meta::tests::xml_special_chars_in_attributes_round_trip`
  - `bv_xmp::meta::tests::read_meta_prefers_x_default_in_multilang_rdf_alt_without_concatenation`
  - `bv_xmp::meta::tests::self_closing_rdf_bag_expands_when_appending_keywords`
  - `bv_xmp::tests::reads_cdata_in_element_form`
  - `bv_xmp::jpeg::tests::jpeg_xmp_packet_strips_mixed_nul_and_whitespace_padding`
  - `bv_xmp::jpeg::tests::embed_in_jpeg_rejects_oversized_packet_cleanly`
  - `bv_preview::source::tests::read_vec_rejects_out_of_bounds_before_allocation`
  - `bv_preview::cr3::tests::prvw_marker_at_offset_less_than_4_does_not_underflow`
  - `bv_preview::cr3::tests::deeply_nested_moov_boxes_stop_at_max_depth`
  - `bv_preview::cr3::tests::stsz_with_zero_sample_size_and_zero_count_ignores_trailing_bytes`
  - `bv_preview::jpeg::tests::exif_tiff_offset_skips_standalone_markers`
  - `staging::tests::xmp_new_and_modified_written_back_without_losing_edits`
  - `ingest::tests::paired_raw_and_jpeg_share_collision_suffix`
  - `replace::tests::replaces_readonly_file_preserving_mtime_and_readonly`
  - `birdid_media::tests::rapid_saves_produce_distinct_filenames_without_collision`
- **Frontend (`app/src/`)**
  - `app/src/tauriListen.test.ts`：覆盖 `listen()` resolve 前卸载立即调用 `unlisten()`、resolve 后卸载及重复清理幂等性

---

## 三、全量验收结果

1. **Python (`py_compile` + `python3 -m pytest -q`)**:
   - `py_compile` 全部通过
   - `1414 passed, 1 skipped, 2 warnings`（0 失败）
2. **Rust (`cargo clippy --all-targets -- -D warnings && cargo test`)**:
   - `cargo clippy --all-targets -- -D warnings`：0 警告、0 错误
   - `bv-preview`：41 passed (21 unit + 6 malformed_meta + 13 samples + 1 doc-test), 0 failed
   - `bv-xmp`：40 passed (38 unit + 2 samples), 0 failed
   - `superpicky_lib`：465 passed, 0 failed, 13 ignored
3. **Frontend (`pnpm test && npx tsc --noEmit`)**:
   - `vitest run`：52 test files / 298 tests passed, 0 failed（含 `styleGuard.test.ts` 与 `tauriListen.test.ts`）
   - `npx tsc --noEmit`：0 错误

---

## 四、技术核实与折中说明

1. **P0-3 (`bv-xmp` `push_attribute` XML 转义)**：
   - 本仓库使用 `quick-xml = "0.42"`，其 `BytesStart::push_attribute((&str, &str))` 内部已自动对 `&`/`<`/`>`/`"` 执行 XML 实体转义。若在调用前手动 `escape_attr`，实测会出现双重转义（`&` → `&amp;amp;`），直接导致既有 `new_packet_has_all_fields` 测试失败。因此保留 `quick-xml` 原生转义，并新增 `xml_special_chars_in_attributes_round_trip` 回归测试覆盖 `Label`、`Credit`、`WebStatement`、`Location`、`City`、`State`、`Country` 及属性形式 `CreatorContactInfo` 中的 `&`、`"`、`<` 和中文字符。
2. **P1-8 (`bv-xmp` 超 64KB ExtendedXMP)**：
   - 完整实现 Adobe ExtendedXMP 需要引入 MD5 GUID、多段 APP1 分片/重组与 `xmpNote:HasExtendedXMP` 双向协议，改动面大且选片/IPTC 包通常在 1–8 KB。按最小改动原则保留 `embed_in_jpeg` 在写入前校验 `MAX_JPEG_PACKET` 并返回结构化 `Error::TooLarge`（不触碰原 JPEG），同时补齐了混合 `\0   ` 尾部清理、内部非法 NUL 过滤及对应单元测试。
3. **P2-1 (`SuperPicky_engine.spec` & `app/engine.lock.json`)**：
   - 仅更新源码配置与能力锁，未重新打包/签名内置引擎二进制（后续由发布/CI 流程重建）。
