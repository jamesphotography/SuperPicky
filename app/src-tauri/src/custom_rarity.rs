//! 用户自备的罕见指数（0–10，越大越罕见），显示在内置罕见度旁边，不参与评星和排序。
//! 文件位置、表结构和按名字查的规则与引擎的 `core/custom_rarity.py` 相同，两边共用同一个文件。
//!
//! The user's own rarity index (0–10, higher is rarer), shown next to the built-in one; it takes no
//! part in ratings or sorting. Same file, table and lookup rule as the engine's `core/custom_rarity.py`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use rusqlite::{Connection, OpenFlags};

const FILE: &str = "custom_rarity.db";

/// 每个中文名、英文名对应的指数 / The index by Chinese name and by English name.
#[derive(Default, Debug)]
struct Tables {
    cn: HashMap<String, f64>,
    en: HashMap<String, f64>,
}

impl Tables {
    fn count(&self) -> usize {
        self.cn.len().max(self.en.len())
    }

    /// 中文名优先，查不到再用英文名 / Chinese first, then English.
    fn get(&self, cn: Option<&str>, en: Option<&str>) -> Option<f64> {
        let find = |map: &HashMap<String, f64>, name: Option<&str>| map.get(name?.trim()).copied();
        find(&self.cn, cn).or_else(|| find(&self.en, en))
    }
}

/// 出错时返回固定的原因码，界面据此显示文案 / Errors are fixed codes the interface has texts for.
fn read(path: &Path) -> Result<Tables, &'static str> {
    if !path.is_file() {
        return Err("notADatabase");
    }
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|_| "notADatabase")?;
    conn.query_row("SELECT count(*) FROM sqlite_master", [], |_| Ok(())).map_err(|_| "notADatabase")?;
    let mut stmt = conn
        .prepare("SELECT chinese_simplified, english_name, rarity_index FROM custom_rarity WHERE rarity_index IS NOT NULL")
        .map_err(|_| "missingTable")?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, f64>(2)?)))
        .map_err(|_| "notADatabase")?;
    let mut tables = Tables::default();
    for (cn, en, index) in rows.flatten() {
        for (map, name) in [(&mut tables.cn, cn), (&mut tables.en, en)] {
            // The first of two species with one name wins, as in the engine.
            if let Some(name) = name.as_deref().map(str::trim).filter(|n| !n.is_empty()) {
                map.entry(name.to_string()).or_insert(index);
            }
        }
    }
    if tables.count() == 0 { Err("empty") } else { Ok(tables) }
}

/// 先检查再替换：选错文件不会弄丢已经装好的数据。
/// Checked before it replaces anything: a wrong file never costs the data already installed.
fn install(src: &Path, dst: &Path) -> Result<usize, &'static str> {
    let count = read(src)?.count();
    let tmp = dst.with_extension("db.importing");
    let copied = dst
        .parent()
        .map_or(Ok(()), std::fs::create_dir_all)
        // Contents only: a read-only original must not make the installed copy read-only.
        .and_then(|()| std::fs::read(src))
        .and_then(|bytes| std::fs::write(&tmp, bytes))
        .and_then(|()| std::fs::rename(&tmp, dst));
    if copied.is_err() {
        let _ = std::fs::remove_file(&tmp);
        return Err("copyFailed");
    }
    Ok(count)
}

fn db_path() -> Option<PathBuf> {
    Some(crate::superpicky_engine::user_dir()?.join(FILE))
}

type Stamp = Option<(SystemTime, u64)>;
static CACHE: Mutex<Option<(Stamp, Arc<Tables>)>> = Mutex::new(None);

/// 文件换过才重新读；没有或读不了就当没有 / Read again only when the file changed; missing or broken means none.
fn tables() -> Arc<Tables> {
    let Some(path) = db_path() else { return Arc::default() };
    let stamp: Stamp = std::fs::metadata(&path).ok().and_then(|m| Some((m.modified().ok()?, m.len())));
    let mut cache = CACHE.lock().unwrap_or_else(|e| e.into_inner());
    match &*cache {
        Some((at, tables)) if *at == stamp => Arc::clone(tables),
        _ => {
            let tables = Arc::new(read(&path).unwrap_or_default());
            *cache = Some((stamp, Arc::clone(&tables)));
            tables
        }
    }
}

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|e| e.to_string())
}

/// 一种鸟的自定义指数，没有时为 `null` / One species' index, `null` without one.
#[tauri::command]
pub(crate) async fn custom_rarity_lookup(cn: Option<String>, en: Option<String>) -> Result<Option<f64>, String> {
    blocking(move || tables().get(cn.as_deref(), en.as_deref())).await
}

/// 已导入的鸟种数，0 为未启用 / Species imported; 0 when not in use.
#[tauri::command]
pub(crate) async fn custom_rarity_count() -> Result<usize, String> {
    blocking(|| tables().count()).await
}

/// 导入用户选的文件，返回鸟种数 / Installs the file the user picked and returns its species count.
#[tauri::command]
pub(crate) async fn custom_rarity_import(path: PathBuf) -> Result<usize, String> {
    blocking(move || {
        let dst = db_path().ok_or("copyFailed")?;
        let count = install(&path, &dst)?;
        *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = None;
        Ok::<_, &str>(count)
    })
    .await?
    .map_err(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("sp-rarity-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    fn db(path: &Path, sql: &str) {
        Connection::open(path).unwrap().execute_batch(sql).unwrap();
    }

    const TABLE: &str = "CREATE TABLE custom_rarity(chinese_simplified TEXT, english_name TEXT, rarity_index REAL);";

    #[test]
    fn looks_up_chinese_first_then_english() {
        let d = dir("lookup");
        let p = d.join("a.db");
        db(&p, &format!("{TABLE} INSERT INTO custom_rarity VALUES ('红耳绿鹦鹉','Musk Lorikeet',8.48),(NULL,'Galah',3),('无分','None',NULL),('红耳绿鹦鹉','Other',1);"));
        let t = read(&p).unwrap();
        assert_eq!(t.get(Some(" 红耳绿鹦鹉 "), None), Some(8.48));
        assert_eq!(t.get(Some("紅耳綠鸚鵡"), Some("Musk Lorikeet")), Some(8.48));
        assert_eq!(t.get(None, Some("Galah")), Some(3.0));
        assert_eq!(t.get(Some("无分"), Some("None")), None);
        assert_eq!(t.get(None, None), None);
        assert_eq!(t.count(), 3);
        std::fs::remove_dir_all(d).unwrap();
    }

    #[test]
    fn a_wrong_file_is_named_and_keeps_the_installed_one() {
        let d = dir("install");
        let (good, dst) = (d.join("good.db"), d.join("conf").join(FILE));
        db(&good, &format!("{TABLE} INSERT INTO custom_rarity VALUES ('甲','A',1);"));
        assert_eq!(install(&good, &dst), Ok(1));
        let installed = std::fs::read(&dst).unwrap();

        let (text, other, empty) = (d.join("t.db"), d.join("o.db"), d.join("e.db"));
        std::fs::write(&text, "这不是数据库，只是一段足够长的文字。".repeat(20)).unwrap();
        db(&other, "CREATE TABLE photos(id);");
        db(&empty, TABLE);
        assert_eq!(install(&text, &dst), Err("notADatabase"));
        assert_eq!(install(&d.join("missing.db"), &dst), Err("notADatabase"));
        assert_eq!(install(&other, &dst), Err("missingTable"));
        assert_eq!(install(&empty, &dst), Err("empty"));
        assert_eq!(std::fs::read(&dst).unwrap(), installed);
        // Picking the installed file itself is harmless.
        assert_eq!(install(&dst, &dst), Ok(1));
        std::fs::remove_dir_all(d).unwrap();
    }
}
