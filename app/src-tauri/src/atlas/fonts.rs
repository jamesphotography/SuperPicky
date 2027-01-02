//! 分享卡用的系统字体：列出来，并交出选中那款的文件内容。
//! 网页控件出于隐私不让页面按名字使用用户自己装的字体，所以要把文件读给它。
//!
//! Installed fonts for the share cards: lists them and hands over the file of the one chosen. For
//! privacy the WebView hides fonts the user installed from pages that name them, so it is given the file.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use fontdb::{Database, FaceInfo, Language, Style};
use serde::Serialize;
use ttf_parser::{Face, RawFace};

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FontFamily {
    pub name: String,
    /// 字体自带的中文名 / The Chinese name the font gives itself.
    pub zh: Option<String>,
    /// 能写简体、繁体、英文 / Whether it can write Simplified, Traditional and Latin.
    pub hans: bool,
    pub hant: bool,
    pub latin: bool,
}

/// 第一次用到时扫描一遍 / Scanned once, on first use.
fn installed() -> &'static Database {
    static FONTS: OnceLock<Database> = OnceLock::new();
    FONTS.get_or_init(|| {
        let mut db = Database::new();
        db.load_system_fonts();
        db
    })
}

fn name(face: &FaceInfo) -> Option<&str> {
    // 点开头的是系统内部字体 / A leading dot marks the system's private fonts.
    face.families.first().map(|(n, _)| n.as_str()).filter(|n| !n.is_empty() && !n.starts_with('.'))
}

fn zh_name(face: &FaceInfo) -> Option<String> {
    let own = |want: fn(&Language) -> bool| face.families.iter().find(|(_, l)| want(l)).map(|(n, _)| n.clone());
    own(|l| matches!(l, Language::Chinese_PeoplesRepublicOfChina | Language::Chinese_Singapore))
        .or_else(|| own(|l| l.primary_language() == "Chinese"))
}

/// 每款字体算一项，按名字排 / One entry per family, by name.
pub fn families() -> Vec<FontFamily> {
    let db = installed();
    let mut found: BTreeMap<String, FontFamily> = BTreeMap::new();
    for face in db.faces() {
        let Some(name) = name(face) else { continue };
        if found.contains_key(name) {
            continue;
        }
        let writes = db.with_face_data(face.id, |data, index| {
            let face = Face::parse(data, index).ok()?;
            let all = |text: &str| text.chars().all(|c| face.glyph_index(c).is_some_and(|g| g.0 != 0));
            Some((all("鸟种张"), all("鳥種張"), all("AZaz09")))
        });
        let Some(Some((hans, hant, latin))) = writes else { continue };
        if hans || hant || latin {
            found.insert(name.to_owned(), FontFamily { name: name.to_owned(), zh: zh_name(face), hans, hant, latin });
        }
    }
    found.into_values().collect()
}

/// 正体里粗细最接近的一个；没有粗体时两次给的是同一个。
/// The upright face nearest in weight; without a bold one, both requests get the same face.
pub fn font_file(family: &str, bold: bool) -> Result<Vec<u8>, String> {
    let db = installed();
    let want = if bold { 700 } else { 400 };
    let face = db
        .faces()
        .filter(|f| name(f) == Some(family))
        .min_by_key(|f| (f.style != Style::Normal, f.stretch.to_number().abs_diff(5), f.weight.0.abs_diff(want)))
        .ok_or_else(|| format!("no such font: {family}"))?;
    db.with_face_data(face.id, single_font)
        .flatten()
        .ok_or_else(|| format!("unreadable font: {family}"))
}

/// 字体合集里只取一款，网页控件不收合集 / Takes one font out of a collection, which the WebView would refuse.
fn single_font(data: &[u8], index: u32) -> Option<Vec<u8>> {
    if !data.starts_with(b"ttcf") {
        return Some(data.to_vec());
    }
    let face = RawFace::parse(data, index).ok()?;
    let tables: Vec<_> = face
        .table_records
        .into_iter()
        .map(|t| {
            let start = t.offset as usize;
            Some((t, data.get(start..start.checked_add(t.length as usize)?)?))
        })
        .collect::<Option<_>>()?;
    let count = u16::try_from(tables.len()).ok().filter(|n| *n > 0)?;
    let cff = tables.iter().any(|(t, _)| matches!(&t.tag.to_bytes(), b"CFF " | b"CFF2"));
    let power = count.ilog2() as u16;
    let range = 16u16 << power;
    let mut out = if cff { b"OTTO".to_vec() } else { vec![0, 1, 0, 0] };
    for n in [count, range, power, count * 16 - range] {
        out.extend(n.to_be_bytes());
    }
    let mut at = 12 + 16 * tables.len();
    for (t, body) in &tables {
        out.extend(t.tag.to_bytes());
        for n in [t.check_sum, u32::try_from(at).ok()?, t.length] {
            out.extend(n.to_be_bytes());
        }
        at += body.len().next_multiple_of(4);
    }
    for (_, body) in &tables {
        out.extend_from_slice(body);
        out.resize(out.len().next_multiple_of(4), 0);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_listed_family_can_be_handed_over() {
        // 精简系统可能一款都没有 / A bare system may have none.
        let all = families();
        assert!(all.iter().all(|f| !f.name.starts_with('.')));
        for f in all.iter().step_by(all.len() / 12 + 1) {
            for bold in [false, true] {
                let file = font_file(&f.name, bold).unwrap();
                assert!(!file.starts_with(b"ttcf"), "{}", f.name);
                let face = Face::parse(&file, 0).unwrap();
                assert!(face.number_of_glyphs() > 0, "{}", f.name);
            }
        }
    }

    #[test]
    fn takes_one_font_out_of_a_collection() {
        let db = installed();
        let Some(face) = db.faces().find(|f| f.index > 0) else { return };
        db.with_face_data(face.id, |data, index| {
            let file = single_font(data, index).unwrap();
            let (one, was) = (Face::parse(&file, 0).unwrap(), Face::parse(data, index).unwrap());
            assert_eq!(one.number_of_glyphs(), was.number_of_glyphs());
            assert_eq!(one.glyph_index('A'), was.glyph_index('A'));
            assert_eq!(one.weight(), was.weight());
        });
    }

    #[test]
    fn refuses_names_and_files_that_make_no_sense() {
        assert!(font_file("No Such Font Anywhere", false).is_err());
        assert!(single_font(b"ttcf\0\0\0\0", 0).is_none());
        assert!(single_font(b"ttcf\0\x01\0\0\0\0\0\x01\0\0\0\x10\0\x01\0\0\xff\xff", 3).is_none());
    }
}
