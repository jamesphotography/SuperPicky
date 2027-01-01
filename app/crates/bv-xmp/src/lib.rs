//! Culling marks in XMP: star rating, pick/reject flag and colour label.
//!
//! Fields follow Lightroom Classic (13.2+), which other tools copy:
//! - `xmp:Rating` 0–5 (we never write -1: DxO PhotoLab has read it as 5★)
//! - `xmpDM:pick` -1 reject / 0 none / 1 pick, with `xmpDM:good` false/true
//! - `xmp:Label` free text that must match the reader's label-set name
//!
//! [`merge`] edits an existing packet and keeps every other byte of it:
//! descriptions, keywords and scores other tools (SuperPicky) wrote survive.
//! Files are untrusted input: parsing never panics and is size-bounded.

mod jpeg;
pub mod meta;

pub use jpeg::{MAX_JPEG_PACKET, embed_in_jpeg, jpeg_xmp_packet, without_xmp};
pub use meta::{
    ContactInfo, EditorPatch, KeywordsPatch, MetaUpdate, PlacePatch, PlaceUpdate, ReadMeta,
    apply_editor_patch, gps_coord, has_gps, merge_meta, read_meta,
};

use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::reader::NsReader;
use quick_xml::writer::Writer;
use quick_xml::XmlVersion;

pub const NS_RDF: &str = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
pub const NS_XMP: &str = "http://ns.adobe.com/xap/1.0/";
pub const NS_XMP_DM: &str = "http://ns.adobe.com/xmp/1.0/DynamicMedia/";
pub const NS_TIFF: &str = "http://ns.adobe.com/tiff/1.0/";

/// Packets larger than this are not parsed (real ones are a few KB).
pub const MAX_PACKET: usize = 4 << 20;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("xmp: {0}")]
    Xml(String),
    #[error("xmp: no rdf:RDF element; refusing to rewrite an unknown file")]
    NotXmp,
    #[error("xmp: packet too large")]
    TooLarge,
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("jpeg: {0}")]
    Jpeg(&'static str),
}

pub type Result<T> = std::result::Result<T, Error>;

/// Marks as found in one packet. `None` = the field is absent.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Marks {
    pub rating: Option<i32>,
    pub pick: Option<i32>,
    pub label: Option<String>,
    pub orientation: Option<u16>,
}

impl Marks {
    /// `self` with absent fields filled from `fallback` (e.g. sidecar over
    /// the camera's embedded packet).
    pub fn or(self, fallback: Marks) -> Marks {
        Marks {
            rating: self.rating.or(fallback.rating),
            pick: self.pick.or(fallback.pick),
            label: self.label.or(fallback.label),
            orientation: self.orientation.or(fallback.orientation),
        }
    }
}

/// What to write. Pick is always written (0 included); `rating: None` and
/// `label: None` leave the packet without that property (an existing one is
/// removed, so callers that mean "keep it" pass the current value);
/// `orientation: None` preserves any existing `tiff:Orientation`.
///
/// A packet without `xmp:Rating` means "never rated", which is not the same
/// as `xmp:Rating="0"` (rating cleared): Birdsville shows SuperPicky's rating
/// for the former only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Update {
    pub rating: Option<u8>,
    pub pick: i8,
    pub label: Option<String>,
    pub orientation: Option<u16>,
}

/// Namespaces we care about, resolved once per event so the reader's
/// borrow ends before we look at attributes.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Ns {
    Rdf,
    Xmp,
    XmpDm,
    Tiff,
    Other,
}

fn classify(ns: &ResolveResult) -> Ns {
    match ns {
        ResolveResult::Bound(Namespace(n)) if *n == NS_RDF => Ns::Rdf,
        ResolveResult::Bound(Namespace(n)) if *n == NS_XMP => Ns::Xmp,
        ResolveResult::Bound(Namespace(n)) if *n == NS_XMP_DM => Ns::XmpDm,
        ResolveResult::Bound(Namespace(n)) if *n == NS_TIFF => Ns::Tiff,
        _ => Ns::Other,
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Prop {
    Rating,
    Label,
    Pick,
    Good,
    Orientation,
}

fn prop(ns: Ns, local: &str) -> Option<Prop> {
    match (ns, local) {
        (Ns::Xmp, "Rating") => Some(Prop::Rating),
        (Ns::Xmp, "Label") => Some(Prop::Label),
        (Ns::XmpDm, "pick") => Some(Prop::Pick),
        (Ns::XmpDm, "good") => Some(Prop::Good),
        (Ns::Tiff, "Orientation") => Some(Prop::Orientation),
        _ => None,
    }
}

fn set(m: &mut Marks, p: Prop, value: &str) {
    let v = value.trim();
    match p {
        Prop::Rating => m.rating = v.parse::<f32>().ok().map(|r| r.round().clamp(-1.0, 5.0) as i32),
        Prop::Pick => m.pick = v.parse::<i32>().ok().map(|p| p.clamp(-1, 1)),
        Prop::Label => m.label = (!v.is_empty()).then(|| v.to_string()),
        Prop::Good => {}
        Prop::Orientation => {
            m.orientation = v.parse::<u16>().ok().filter(|&o| (1..=8).contains(&o));
        }
    }
}

/// Reads the marks from an XMP packet. Malformed input yields what was
/// found before the error.
pub fn read(xml: &str) -> Marks {
    let mut m = Marks::default();
    if xml.len() > MAX_PACKET {
        return m;
    }
    let mut r = NsReader::from_str(xml);
    let mut current: Option<Prop> = None;
    let mut text = String::new();
    while let Ok((ns, ev)) = r.read_resolved_event() {
        let ns = classify(&ns);
        match ev {
            Event::Start(e) => {
                read_attrs(&r, &e, &mut m);
                current = prop(ns, e.local_name().as_ref());
                text.clear();
            }
            Event::Empty(e) => read_attrs(&r, &e, &mut m),
            Event::Text(t) if current.is_some() => text.push_str(&t.xml_content(XML10)),
            Event::CData(c) if current.is_some() => text.push_str(&c.into_inner()),
            Event::GeneralRef(g) if current.is_some() => match g.resolve_char_ref() {
                Ok(Some(c)) => text.push(c),
                _ => text.push_str(unescape_entity(&g.into_inner())),
            },
            Event::End(_) => {
                if let Some(p) = current.take() {
                    set(&mut m, p, &text);
                }
            }
            Event::Eof => break,
            _ => {}
        }
    }
    m
}

const XML10: XmlVersion = XmlVersion::Implicit1_0;

/// The five predefined entities; XMP has no DTD to define others.
fn unescape_entity(name: &str) -> &'static str {
    match name {
        "amp" => "&",
        "lt" => "<",
        "gt" => ">",
        "quot" => "\"",
        "apos" => "'",
        _ => "",
    }
}

fn read_attrs(r: &NsReader<&[u8]>, e: &BytesStart, m: &mut Marks) {
    for a in e.attributes().flatten() {
        let (ns, local) = r.resolver().resolve_attribute(a.key);
        if let Some(p) = prop(classify(&ns), local.as_ref())
            && let Ok(v) = a.normalized_value(XML10)
        {
            set(m, p, &v);
        }
    }
}

/// A fresh sidecar holding only the marks.
pub fn new_packet(u: &Update) -> String {
    let mut attrs = format!("\n    xmlns:xmp=\"{NS_XMP}\"\n    xmlns:xmpDM=\"{NS_XMP_DM}\"");
    if let Some(r) = u.rating {
        attrs.push_str(&format!("\n    xmp:Rating=\"{}\"", r.min(5)));
    }
    attrs.push_str(&format!("\n    xmpDM:pick=\"{}\"", u.pick.clamp(-1, 1)));
    if u.pick != 0 {
        attrs.push_str(&format!("\n    xmpDM:good=\"{}\"", u.pick > 0));
    }
    if let Some(l) = &u.label {
        attrs.push_str(&format!("\n    xmp:Label=\"{}\"", escape_attr(l)));
    }
    if let Some(o) = u.orientation.filter(|&o| (1..=8).contains(&o)) {
        attrs.push_str(&format!("\n    xmlns:tiff=\"{NS_TIFF}\"\n    tiff:Orientation=\"{o}\""));
    }
    format!(
        "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n\
         <x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"SuperPicky\">\n \
         <rdf:RDF xmlns:rdf=\"{NS_RDF}\">\n  \
         <rdf:Description rdf:about=\"\"{attrs}/>\n \
         </rdf:RDF>\n</x:xmpmeta>\n<?xpacket end=\"w\"?>\n"
    )
}

fn escape_attr(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('"', "&quot;")
}

/// Rewrites `existing` with the marks in `u`, keeping everything else.
/// Our four properties are removed wherever they appear (as attributes or
/// elements, under any prefix) and written once, as attributes of the first
/// `rdf:Description`. With no existing packet, returns [`new_packet`].
pub fn merge(existing: Option<&str>, u: &Update) -> Result<String> {
    let Some(xml) = existing.filter(|s| !s.trim().is_empty()) else {
        return Ok(new_packet(u));
    };
    if xml.len() > MAX_PACKET {
        return Err(Error::TooLarge);
    }
    let declared = declarations(xml)?;
    let mut r = NsReader::from_str(xml);
    let mut w = Writer::new(Vec::with_capacity(xml.len() + 256));
    let mut saw_rdf = false;
    let mut placed = false;
    // Depth of a property element being dropped (0 = not dropping).
    let mut skip = 0usize;

    loop {
        let (ns, ev) = match r.read_resolved_event() {
            Ok((ns, ev)) => (classify(&ns), ev),
            Err(e) => return Err(Error::Xml(e.to_string())),
        };
        let is_rdf = ns == Ns::Rdf;
        match ev {
            Event::Eof => break,
            _ if skip > 0 => match ev {
                Event::Start(_) => skip += 1,
                Event::End(_) => skip -= 1,
                _ => {}
            },
            Event::Start(e) if should_drop(prop(ns, e.local_name().as_ref()), u) => skip = 1,
            Event::Empty(e) if should_drop(prop(ns, e.local_name().as_ref()), u) => {}
            Event::Start(e) if is_rdf && e.local_name().as_ref() == "Description" => {
                let out = rewrite_description(&r, &e, (!placed).then_some(u), u.orientation.is_some(), &declared);
                placed = true;
                write(&mut w, Event::Start(out))?;
            }
            Event::Empty(e) if is_rdf && e.local_name().as_ref() == "Description" => {
                let out = rewrite_description(&r, &e, (!placed).then_some(u), u.orientation.is_some(), &declared);
                placed = true;
                write(&mut w, Event::Empty(out))?;
            }
            Event::Start(e) if is_rdf && e.local_name().as_ref() == "RDF" => {
                saw_rdf = true;
                write(&mut w, Event::Start(e))?;
            }
            Event::End(e) if !placed && saw_rdf && e.local_name().as_ref() == "RDF" => {
                // rdf:RDF without any Description: add one.
                let prefix = e.name().prefix().map_or_else(|| "rdf".to_string(), |p| p.as_ref().to_string());
                let desc = BytesStart::new(format!("{prefix}:Description")).with_attributes([(format!("{prefix}:about").as_str(), "")]);
                let desc = rewrite_description(&r, &desc, Some(u), u.orientation.is_some(), &declared);
                placed = true;
                write(&mut w, Event::Empty(desc))?;
                write(&mut w, Event::End(e))?;
            }
            other => write(&mut w, other)?,
        }
    }
    if !saw_rdf || !placed {
        return Err(Error::NotXmp);
    }
    String::from_utf8(w.into_inner()).map_err(|e| Error::Xml(e.to_string()))
}

fn write(w: &mut Writer<Vec<u8>>, ev: Event) -> Result<()> {
    w.write_event(ev).map_err(|e| Error::Xml(e.to_string()))
}

/// Every `xmlns:prefix="uri"` in the document, to pick prefixes that cannot
/// shadow another binding.
fn declarations(xml: &str) -> Result<Vec<(String, String)>> {
    let mut r = NsReader::from_str(xml);
    let mut out = Vec::new();
    loop {
        match r.read_event() {
            Ok(Event::Start(e) | Event::Empty(e)) => {
                for a in e.attributes().flatten() {
                    if let Some(p) = a.key.as_ref().strip_prefix("xmlns:") {
                        let v = a.normalized_value(XML10).map(|v| v.into_owned()).unwrap_or_default();
                        out.push((p.to_string(), v));
                    }
                }
            }
            Ok(Event::Eof) => return Ok(out),
            Ok(_) => {}
            Err(e) => return Err(Error::Xml(e.to_string())),
        }
    }
}

/// A prefix for `uri`: one the document already uses for it and for nothing
/// else, or a fresh one used nowhere.
fn choose_prefix(want: &str, uri: &str, declared: &[(String, String)]) -> String {
    let only_for = |p: &str| declared.iter().filter(|(q, _)| q == p).all(|(_, v)| v == uri);
    if let Some((p, _)) = declared.iter().find(|(p, v)| v == uri && only_for(p)) {
        return p.clone();
    }
    let mut p = want.to_string();
    while declared.iter().any(|(q, _)| *q == p) {
        p.push('_');
    }
    p
}

fn should_drop(p: Option<Prop>, u: &Update) -> bool {
    match p {
        None => false,
        Some(Prop::Orientation) => u.orientation.is_some(),
        Some(_) => true,
    }
}

/// Copies a Description's attributes minus our properties; with `u`, adds
/// ours, declaring the namespaces on this element when it does not already.
fn rewrite_description(
    r: &NsReader<&[u8]>,
    e: &BytesStart,
    u: Option<&Update>,
    drop_orientation: bool,
    declared: &[(String, String)],
) -> BytesStart<'static> {
    let mut out = BytesStart::new(e.name().as_ref().to_string());
    let mut here: Vec<String> = Vec::new();
    for a in e.attributes().flatten() {
        let (ns, local) = r.resolver().resolve_attribute(a.key);
        match prop(classify(&ns), local.as_ref()) {
            Some(Prop::Orientation) if !drop_orientation => {}
            Some(_) => continue,
            None => {}
        }
        if let Some(p) = a.key.as_ref().strip_prefix("xmlns:") {
            here.push(p.to_string());
        }
        out.push_attribute(a);
    }
    let Some(u) = u else { return out };

    let mut ns = |want: &str, uri: &str| -> String {
        let p = choose_prefix(want, uri, declared);
        if !here.contains(&p) {
            out.push_attribute((format!("xmlns:{p}").as_str(), uri));
            here.push(p.clone());
        }
        p
    };
    let xmp = ns("xmp", NS_XMP);
    let dm = ns("xmpDM", NS_XMP_DM);
    let tiff = u.orientation.filter(|&o| (1..=8).contains(&o)).map(|o| (ns("tiff", NS_TIFF), o));
    if let Some(r) = u.rating {
        out.push_attribute((format!("{xmp}:Rating").as_str(), r.min(5).to_string().as_str()));
    }
    out.push_attribute((format!("{dm}:pick").as_str(), u.pick.clamp(-1, 1).to_string().as_str()));
    if u.pick != 0 {
        out.push_attribute((format!("{dm}:good").as_str(), if u.pick > 0 { "true" } else { "false" }));
    }
    if let Some((p, o)) = tiff {
        out.push_attribute((format!("{p}:Orientation").as_str(), o.to_string().as_str()));
    }
    if let Some(l) = &u.label {
        out.push_attribute((format!("{xmp}:Label").as_str(), l.as_str()));
    }
    out
}

/// Colour labels by id. Readers match `xmp:Label` against their label-set
/// names: Lightroom's English set and DxO PhotoLab use these English words.
pub const LABELS: [(&str, &str); 5] =
    [("red", "Red"), ("yellow", "Yellow"), ("green", "Green"), ("blue", "Blue"), ("purple", "Purple")];

/// `xmp:Label` text → colour id. Knows English and the Chinese names that
/// Lightroom's Chinese label sets and SuperPicky write.
pub fn label_id(text: &str) -> Option<&'static str> {
    let t = text.trim().to_lowercase();
    Some(match t.as_str() {
        "red" | "红色" | "紅色" | "红" | "紅" => "red",
        "yellow" | "黄色" | "黃色" | "黄" | "黃" => "yellow",
        "green" | "绿色" | "綠色" | "绿" | "綠" => "green",
        "blue" | "蓝色" | "藍色" | "蓝" | "藍" => "blue",
        "purple" | "紫色" | "紫" => "purple",
        _ => return None,
    })
}

/// The language labels are written in. Lightroom shows a colour only when the text is the
/// name in its own language, so labels follow the app's language as culling does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LabelLang {
    English,
    Simplified,
    Traditional,
}

impl LabelLang {
    /// From the app's language tag ("zh-CN", "zh-TW", "en"); anything else is English.
    pub fn of_tag(tag: &str) -> Self {
        match tag {
            "zh-CN" => Self::Simplified,
            "zh-TW" => Self::Traditional,
            _ => Self::English,
        }
    }
}

/// Colour id → the text we write.
pub fn label_text(id: &str, lang: LabelLang) -> Option<&'static str> {
    let (_, english) = LABELS.iter().find(|(i, _)| *i == id)?;
    Some(match (lang, id) {
        (LabelLang::English, _) => english,
        (LabelLang::Simplified, "red") => "红色",
        (LabelLang::Simplified, "yellow") => "黄色",
        (LabelLang::Simplified, "green") => "绿色",
        (LabelLang::Simplified, "blue") => "蓝色",
        (LabelLang::Traditional, "red") => "紅色",
        (LabelLang::Traditional, "yellow") => "黃色",
        (LabelLang::Traditional, "green") => "綠色",
        (LabelLang::Traditional, "blue") => "藍色",
        (_, "purple") => "紫色",
        _ => english,
    })
}

#[cfg(test)]
mod tests;
