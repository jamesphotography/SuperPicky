//! IPTC/XMP metadata presets (creator, rights, keywords, place) merged into
//! a sidecar or JPEG packet without disturbing anything already there.
//!
//! Rules (spec §3): existing non-blank values win, keywords are unioned,
//! a place is written only when the packet has no GPS latitude. Blank
//! placeholders (`photoshop:Credit=""`) are replaced rather than duplicated.
//! Nothing to add means the input comes back unchanged.

use std::collections::HashSet;

use quick_xml::events::{BytesStart, Event};
use quick_xml::name::{Namespace, ResolveResult};
use quick_xml::reader::NsReader;
use quick_xml::writer::Writer;

use crate::{Error, MAX_PACKET, NS_RDF, Result, XML10, choose_prefix, declarations, unescape_entity, write};

const NS_DC: &str = "http://purl.org/dc/elements/1.1/";
const NS_PS: &str = "http://ns.adobe.com/photoshop/1.0/";
const NS_RIGHTS: &str = "http://ns.adobe.com/xap/1.0/rights/";
const NS_IPTC: &str = "http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/";
const NS_EXIF: &str = "http://ns.adobe.com/exif/1.0/";

/// More keywords than this are ignored (a preset has a handful).
const MAX_KEYWORDS: usize = 500;

#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ContactInfo {
    pub email: Option<String>,
    pub url: Option<String>,
    pub phone: Option<String>,
    pub city: Option<String>,
    pub country: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MetaUpdate {
    pub creator: Option<String>,
    pub credit: Option<String>,
    /// May contain `{year}`, see [`MetaUpdate::with_year`].
    pub rights: Option<String>,
    pub web_statement: Option<String>,
    pub usage_terms: Option<String>,
    pub contact: ContactInfo,
    pub keywords: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceUpdate {
    pub lat: f64,
    pub lon: f64,
    #[serde(default)]
    pub alt: Option<f64>,
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub city: Option<String>,
    #[serde(default)]
    pub state: Option<String>,
    #[serde(default)]
    pub country: Option<String>,
    #[serde(default)]
    pub country_code: Option<String>,
}

impl MetaUpdate {
    /// Copy with `{year}` in the rights text replaced.
    pub fn with_year(&self, year: &str) -> MetaUpdate {
        let mut m = self.clone();
        m.rights = m.rights.map(|r| r.replace("{year}", year));
        m
    }
}

/// XMP coordinate text: `DDD,MM.mmmmmmK` (degrees, decimal minutes, hemisphere).
pub fn gps_coord(deg: f64, pos: char, neg: char) -> String {
    // Millionths of a minute, so rounding carries into the degrees.
    let total = (deg.abs() * 60.0 * 1e6).round() as u64;
    let (d, m) = (total / 60_000_000, total % 60_000_000);
    format!("{d},{}.{:06}{}", m / 1_000_000, m % 1_000_000, if deg < 0.0 { neg } else { pos })
}

type Key = (&'static str, &'static str);

const SUBJECT: Key = (NS_DC, "subject");
const TITLE: Key = (NS_DC, "title");
const DESCRIPTION: Key = (NS_DC, "description");
const CREATOR: Key = (NS_DC, "creator");
const RIGHTS: Key = (NS_DC, "rights");
const CREDIT: Key = (NS_PS, "Credit");
const CITY: Key = (NS_PS, "City");
const STATE: Key = (NS_PS, "State");
const COUNTRY: Key = (NS_PS, "Country");
const MARKED: Key = (NS_RIGHTS, "Marked");
const WEB_STATEMENT: Key = (NS_RIGHTS, "WebStatement");
const USAGE_TERMS: Key = (NS_RIGHTS, "UsageTerms");
const LOCATION: Key = (NS_IPTC, "Location");
const COUNTRY_CODE: Key = (NS_IPTC, "CountryCode");
const CONTACT: Key = (NS_IPTC, "CreatorContactInfo");
const CI_EMAIL: Key = (NS_IPTC, "CiEmailWork");
const CI_URL: Key = (NS_IPTC, "CiUrlWork");
const CI_TEL: Key = (NS_IPTC, "CiTelWork");
const CI_CITY: Key = (NS_IPTC, "CiAdrCity");
const CI_CTRY: Key = (NS_IPTC, "CiAdrCtry");
const GPS_VERSION: Key = (NS_EXIF, "GPSVersionID");
const GPS_LAT: Key = (NS_EXIF, "GPSLatitude");
const GPS_LON: Key = (NS_EXIF, "GPSLongitude");
const GPS_ALT: Key = (NS_EXIF, "GPSAltitude");
const GPS_ALT_REF: Key = (NS_EXIF, "GPSAltitudeRef");

const CONTACT_FIELDS: [Key; 5] = [CI_EMAIL, CI_URL, CI_TEL, CI_CITY, CI_CTRY];

const TRACKED: [Key; 25] = [
    SUBJECT, TITLE, DESCRIPTION, CREATOR, RIGHTS, CREDIT, CITY, STATE, COUNTRY, MARKED, WEB_STATEMENT, USAGE_TERMS,
    LOCATION, COUNTRY_CODE, CONTACT, CI_EMAIL, CI_URL, CI_TEL, CI_CITY, CI_CTRY, GPS_VERSION, GPS_LAT, GPS_LON,
    GPS_ALT, GPS_ALT_REF,
];

fn preferred_prefix(ns: &str) -> &'static str {
    match ns {
        NS_DC => "dc",
        NS_PS => "photoshop",
        NS_RIGHTS => "xmpRights",
        NS_IPTC => "Iptc4xmpCore",
        NS_EXIF => "exif",
        _ => "rdf",
    }
}

/// The known namespace a resolved name is in, as an owned `'static` value so
/// the reader's borrow can end.
type NsId = Option<&'static str>;

fn ns_id(ns: &ResolveResult) -> NsId {
    let ResolveResult::Bound(Namespace(n)) = ns else { return None };
    [NS_RDF, NS_DC, NS_PS, NS_RIGHTS, NS_IPTC, NS_EXIF].into_iter().find(|u| u == n)
}

fn tracked(ns: NsId, local: &str) -> Option<Key> {
    TRACKED.iter().copied().find(|(u, l)| Some(*u) == ns && *l == local)
}

fn is_rdf(ns: NsId, local: &str, want: &str) -> bool {
    ns == Some(NS_RDF) && local == want
}

fn qname(prefix: &str, local: &str) -> String {
    if prefix.is_empty() { local.to_string() } else { format!("{prefix}:{local}") }
}

fn esc(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

fn clean(s: &Option<String>) -> Option<String> {
    s.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(String::from)
}

fn prefix_of(e: &BytesStart) -> String {
    e.name().prefix().map(|p| p.as_ref().to_string()).unwrap_or_default()
}

/// What an existing packet already holds.
#[derive(Default)]
struct Scan {
    /// Properties with a non-blank value (attribute, element text or list item).
    present: HashSet<Key>,
    subject_items: Vec<String>,
    saw_rdf: bool,
}

fn note_attrs(r: &NsReader<&[u8]>, e: &BytesStart, out: &mut Scan) {
    for a in e.attributes().flatten() {
        let (ns, local) = r.resolver().resolve_attribute(a.key);
        if let Some(k) = tracked(ns_id(&ns), local.as_ref())
            && a.normalized_value(XML10).is_ok_and(|v| !v.trim().is_empty())
        {
            out.present.insert(k);
        }
    }
}

/// A non-blank attribute that is not RDF/namespace plumbing.
fn has_data_attr(e: &BytesStart) -> bool {
    e.attributes().flatten().any(|a| {
        let k = a.key.as_ref();
        !k.starts_with("xmlns") && !k.starts_with("rdf:") && a.normalized_value(XML10).is_ok_and(|v| !v.trim().is_empty())
    })
}

fn scan(xml: &str) -> Result<Scan> {
    if xml.len() > MAX_PACKET {
        return Err(Error::TooLarge);
    }
    let mut out = Scan::default();
    let mut r = NsReader::from_str(xml);
    // Open elements: tracked key, and whether non-blank text was seen inside.
    let mut stack: Vec<(Option<Key>, bool)> = Vec::new();
    let mut item: Option<String> = None;
    let mut in_subject = 0usize;
    loop {
        let (ns, ev) = r.read_resolved_event().map_err(|e| Error::Xml(e.to_string()))?;
        let ns = ns_id(&ns);
        let mut text = String::new();
        match ev {
            Event::Start(e) => {
                note_attrs(&r, &e, &mut out);
                if stack.iter().any(|f| f.0 == Some(CONTACT)) && has_data_attr(&e) {
                    out.present.insert(CONTACT);
                }
                let local = e.local_name();
                out.saw_rdf |= is_rdf(ns, local.as_ref(), "RDF");
                let key = tracked(ns, local.as_ref());
                if key == Some(SUBJECT) {
                    in_subject += 1;
                }
                if in_subject > 0 && is_rdf(ns, local.as_ref(), "li") {
                    item = Some(String::new());
                }
                stack.push((key, false));
            }
            Event::Empty(e) => {
                note_attrs(&r, &e, &mut out);
                if stack.iter().any(|f| f.0 == Some(CONTACT)) && has_data_attr(&e) {
                    out.present.insert(CONTACT);
                }
                out.saw_rdf |= is_rdf(ns, e.local_name().as_ref(), "RDF");
            }
            Event::Text(t) => text = t.xml_content(XML10).into_owned(),
            Event::CData(c) => text = c.into_inner().into_owned(),
            Event::GeneralRef(g) => match g.resolve_char_ref() {
                Ok(Some(c)) => text.push(c),
                _ => text.push_str(unescape_entity(&g.into_inner())),
            },
            Event::End(e) => {
                let (key, seen) = stack.pop().ok_or_else(|| Error::Xml("unbalanced end tag".into()))?;
                if let Some(k) = key {
                    if seen {
                        out.present.insert(k);
                    }
                    if k == SUBJECT {
                        in_subject -= 1;
                    }
                }
                if is_rdf(ns, e.local_name().as_ref(), "li")
                    && let Some(i) = item.take()
                    && !i.trim().is_empty()
                {
                    out.subject_items.push(i.trim().to_string());
                }
            }
            Event::Eof => break,
            _ => {}
        }
        if !text.is_empty() {
            if !text.trim().is_empty() {
                stack.iter_mut().for_each(|f| f.1 = true);
            }
            if let Some(i) = &mut item {
                i.push_str(&text);
            }
        }
    }
    if !stack.is_empty() {
        return Err(Error::Xml("unexpected end of document".into()));
    }
    Ok(out)
}

/// True when the packet has a non-blank `exif:GPSLatitude`.
pub fn has_gps(xml: &str) -> bool {
    scan(xml).is_ok_and(|s| s.present.contains(&GPS_LAT))
}

/// Everything to add, already filtered against what the packet holds.
#[derive(Default)]
struct Plan {
    /// Simple properties, written as attributes of the first `rdf:Description`.
    attrs: Vec<(Key, String)>,
    title: Option<String>,
    description: Option<String>,
    creator: Option<String>,
    rights: Option<String>,
    usage_terms: Option<String>,
    /// Keywords for a new `dc:subject` Bag.
    new_subject: Vec<String>,
    /// Keywords to append to the existing Bag.
    add_subject: Vec<String>,
    /// A whole new `CreatorContactInfo`.
    new_contact: Vec<(Key, String)>,
    /// Missing sub-fields of the existing `CreatorContactInfo`.
    add_contact: Vec<(Key, String)>,
    /// Existing blank occurrences of what we write; removed so nothing is duplicated.
    drop: HashSet<Key>,
}

impl Plan {
    fn is_empty(&self) -> bool {
        self.attrs.is_empty()
            && self.title.is_none()
            && self.description.is_none()
            && self.creator.is_none()
            && self.rights.is_none()
            && self.usage_terms.is_none()
            && self.new_subject.is_empty()
            && self.add_subject.is_empty()
            && self.new_contact.is_empty()
            && self.add_contact.is_empty()
            && self.drop.is_empty()
    }
}

fn plan(meta: Option<&MetaUpdate>, place: Option<&PlaceUpdate>, sc: &Scan) -> Result<Plan> {
    if let Some(p) = place {
        let ok = p.lat.is_finite()
            && p.lon.is_finite()
            && (-90.0..=90.0).contains(&p.lat)
            && (-180.0..=180.0).contains(&p.lon)
            && p.alt.is_none_or(f64::is_finite);
        if !ok {
            return Err(Error::Xml("invalid coordinates".into()));
        }
    }
    let mut pl = Plan::default();
    let absent = |k: Key| !sc.present.contains(&k);
    let attr = |pl: &mut Plan, k: Key, v: Option<String>| {
        if let Some(v) = v.filter(|_| absent(k)) {
            pl.attrs.push((k, v));
            pl.drop.insert(k);
        }
    };
    if let Some(m) = meta {
        attr(&mut pl, CREDIT, clean(&m.credit));
        attr(&mut pl, WEB_STATEMENT, clean(&m.web_statement));
        let rights = clean(&m.rights);
        attr(&mut pl, MARKED, rights.as_ref().map(|_| "True".to_string()));
        for (k, text, slot) in [(CREATOR, &m.creator, 0), (RIGHTS, &m.rights, 1), (USAGE_TERMS, &m.usage_terms, 2)] {
            if let Some(t) = clean(text).filter(|_| absent(k)) {
                pl.drop.insert(k);
                match slot {
                    0 => pl.creator = Some(t),
                    1 => pl.rights = Some(t),
                    _ => pl.usage_terms = Some(t),
                }
            }
        }
        let c = &m.contact;
        let contact: Vec<(Key, String)> = [CI_EMAIL, CI_URL, CI_TEL, CI_CITY, CI_CTRY]
            .into_iter()
            .zip([&c.email, &c.url, &c.phone, &c.city, &c.country])
            .filter_map(|(k, v)| clean(v).map(|v| (k, v)))
            .collect();
        if sc.present.contains(&CONTACT) || CONTACT_FIELDS.iter().any(|k| sc.present.contains(k)) {
            pl.add_contact = contact.into_iter().filter(|(k, _)| absent(*k)).collect();
            pl.drop.extend(pl.add_contact.iter().map(|(k, _)| *k));
        } else if !contact.is_empty() {
            pl.new_contact = contact;
            pl.drop.insert(CONTACT);
            pl.drop.extend(CONTACT_FIELDS);
        }
        let mut kws: Vec<String> = Vec::new();
        for k in m.keywords.iter().take(MAX_KEYWORDS).filter_map(|k| clean(&Some(k.clone()))) {
            if !kws.contains(&k) {
                kws.push(k);
            }
        }
        if sc.present.contains(&SUBJECT) {
            pl.add_subject = kws.into_iter().filter(|k| !sc.subject_items.contains(k)).collect();
        } else if !kws.is_empty() {
            pl.new_subject = kws;
            pl.drop.insert(SUBJECT);
        }
    }
    if let Some(p) = place.filter(|_| absent(GPS_LAT)) {
        attr(&mut pl, LOCATION, clean(&p.location));
        attr(&mut pl, CITY, clean(&p.city));
        attr(&mut pl, STATE, clean(&p.state));
        attr(&mut pl, COUNTRY, clean(&p.country));
        attr(&mut pl, COUNTRY_CODE, clean(&p.country_code));
        attr(&mut pl, GPS_VERSION, Some("2.3.0.0".into()));
        attr(&mut pl, GPS_LAT, Some(gps_coord(p.lat, 'N', 'S')));
        attr(&mut pl, GPS_LON, Some(gps_coord(p.lon, 'E', 'W')));
        if let Some(a) = p.alt {
            attr(&mut pl, GPS_ALT, Some(format!("{}/10", (a.abs() * 10.0).round() as u64)));
            attr(&mut pl, GPS_ALT_REF, Some(if a < 0.0 { "1" } else { "0" }.into()));
        }
    }
    Ok(pl)
}

const SKELETON: &str = "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n\
    <x:xmpmeta xmlns:x=\"adobe:ns:meta/\" x:xmptk=\"SuperPicky\">\n \
    <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n  \
    <rdf:Description rdf:about=\"\"/>\n \
    </rdf:RDF>\n</x:xmpmeta>\n<?xpacket end=\"w\"?>\n";

/// Copies a Description's attributes minus blank ones we replace.
/// Returns the element and the prefixes it declares itself.
fn filter_attrs(r: &NsReader<&[u8]>, e: &BytesStart, drop: &HashSet<Key>) -> (BytesStart<'static>, Vec<String>) {
    let mut out = BytesStart::new(e.name().as_ref().to_string());
    let mut here = Vec::new();
    for a in e.attributes().flatten() {
        let (ns, local) = r.resolver().resolve_attribute(a.key);
        if tracked(ns_id(&ns), local.as_ref()).is_some_and(|k| drop.contains(&k)) {
            continue;
        }
        if let Some(p) = a.key.as_ref().strip_prefix("xmlns:") {
            here.push(p.to_string());
        }
        out.push_attribute(a);
    }
    (out, here)
}

/// The first Description with our attributes added, and the child elements
/// (as text) that go inside it.
fn first_description(
    r: &NsReader<&[u8]>,
    e: &BytesStart,
    pl: &Plan,
    declared: &[(String, String)],
) -> (BytesStart<'static>, String) {
    let (mut out, mut here) = filter_attrs(r, e, &pl.drop);
    let own_rdf = prefix_of(e);
    let mut pfx = |uri: &str| -> String {
        if uri == NS_RDF && !own_rdf.is_empty() {
            return own_rdf.clone();
        }
        let p = choose_prefix(preferred_prefix(uri), uri, declared);
        if !here.contains(&p) {
            out.push_attribute((format!("xmlns:{p}").as_str(), uri));
            here.push(p.clone());
        }
        p
    };
    let mut attrs = Vec::new();
    for (k, v) in &pl.attrs {
        attrs.push((qname(&pfx(k.0), k.1), v.clone()));
    }
    let mut kids = String::new();
    let li = |rdf: &str, lang: bool, t: &str| {
        let l = qname(rdf, "li");
        format!("<{l}{}>{}</{l}>", if lang { " xml:lang=\"x-default\"" } else { "" }, esc(t))
    };
    let mut list = |kids: &mut String, key: Key, kind: &str, items: &[&str], lang: bool| {
        let (p, rdf) = (pfx(key.0), pfx(NS_RDF));
        let (el, c) = (qname(&p, key.1), qname(&rdf, kind));
        let inner: String = items.iter().map(|t| li(&rdf, lang, t)).collect();
        kids.push_str(&format!("<{el}><{c}>{inner}</{c}></{el}>"));
    };
    if let Some(t) = &pl.title {
        list(&mut kids, TITLE, "Alt", &[t], true);
    }
    if let Some(t) = &pl.description {
        list(&mut kids, DESCRIPTION, "Alt", &[t], true);
    }
    if let Some(t) = &pl.creator {
        list(&mut kids, CREATOR, "Seq", &[t], false);
    }
    if let Some(t) = &pl.rights {
        list(&mut kids, RIGHTS, "Alt", &[t], true);
    }
    if let Some(t) = &pl.usage_terms {
        list(&mut kids, USAGE_TERMS, "Alt", &[t], true);
    }
    if !pl.new_subject.is_empty() {
        let items: Vec<&str> = pl.new_subject.iter().map(String::as_str).collect();
        list(&mut kids, SUBJECT, "Bag", &items, false);
    }
    if !pl.new_contact.is_empty() {
        let (ip, rdf) = (pfx(NS_IPTC), pfx(NS_RDF));
        let el = qname(&ip, CONTACT.1);
        kids.push_str(&format!("<{el} {}=\"Resource\">", qname(&rdf, "parseType")));
        kids.push_str(&child_elements(&ip, &pl.new_contact));
        kids.push_str(&format!("</{el}>"));
    }
    for (name, v) in attrs {
        out.push_attribute((name.as_str(), v.as_str()));
    }
    (out, kids)
}

fn child_elements(prefix: &str, items: &[(Key, String)]) -> String {
    items
        .iter()
        .map(|(k, v)| {
            let n = qname(prefix, k.1);
            format!("<{n}>{}</{n}>", esc(v))
        })
        .collect()
}

/// An existing `CreatorContactInfo` being completed.
struct Contact {
    /// Depth of the element itself.
    idx: usize,
    /// Depth of the element that receives the missing sub-fields: the
    /// element itself, or a nested `rdf:Description`.
    container: usize,
    prefix: String,
}

/// Adds missing contact sub-fields as attributes (`<rdf:Description .../>` form).
fn add_contact_attrs(e: BytesStart<'static>, here: &[String], prefix: &str, items: &[(Key, String)]) -> BytesStart<'static> {
    let mut out = e;
    let p = if prefix.is_empty() {
        if !here.iter().any(|h| h == "Iptc4xmpCore") {
            out.push_attribute(("xmlns:Iptc4xmpCore", NS_IPTC));
        }
        "Iptc4xmpCore"
    } else {
        prefix
    };
    for (k, v) in items {
        out.push_attribute((qname(p, k.1).as_str(), v.as_str()));
    }
    out
}

/// Merges `meta` and `place` into `existing` (or a fresh packet).
/// Errors: unparsable or oversized input, not XMP, or non-finite or
/// out-of-range coordinates; then nothing is written.
pub fn merge_meta(existing: Option<&str>, meta: Option<&MetaUpdate>, place: Option<&PlaceUpdate>) -> Result<String> {
    let xml = existing.filter(|s| !s.trim().is_empty()).unwrap_or(SKELETON);
    let sc = scan(xml)?;
    if !sc.saw_rdf {
        return Err(Error::NotXmp);
    }
    let pl = plan(meta, place, &sc)?;
    if pl.is_empty() {
        return Ok(xml.to_string());
    }
    apply_plan(xml, &pl)
}

fn apply_plan(xml: &str, pl: &Plan) -> Result<String> {
    let declared = declarations(xml)?;
    let mut r = NsReader::from_str(xml);
    let mut w = Writer::new(Vec::with_capacity(xml.len() + 1024));
    let raw = |w: &mut Writer<Vec<u8>>, s: &str| w.get_mut().extend_from_slice(s.as_bytes());
    let (mut placed, mut saw_rdf) = (false, false);
    let mut skip = 0usize;
    let mut depth = 0usize;
    let mut subject_at: Option<usize> = None;
    let mut contact: Option<Contact> = None;

    loop {
        let (ns, ev) = r.read_resolved_event().map_err(|e| Error::Xml(e.to_string()))?;
        let ns = ns_id(&ns);
        let (key, desc, rdf_root) = match &ev {
            Event::Start(e) | Event::Empty(e) => {
                let l = e.local_name();
                (tracked(ns, l.as_ref()), is_rdf(ns, l.as_ref(), "Description"), is_rdf(ns, l.as_ref(), "RDF"))
            }
            _ => (None, false, false),
        };
        match ev {
            Event::Eof => break,
            _ if skip > 0 => match ev {
                Event::Start(_) => skip += 1,
                Event::End(_) => skip -= 1,
                _ => {}
            },
            Event::Start(_) if key.is_some_and(|k| pl.drop.contains(&k)) => skip = 1,
            Event::Empty(_) if key.is_some_and(|k| pl.drop.contains(&k)) => {}
            Event::Start(e) if desc && !placed => {
                let (out, kids) = first_description(&r, &e, pl, &declared);
                placed = true;
                write(&mut w, Event::Start(out))?;
                raw(&mut w, &kids);
                depth += 1;
            }
            Event::Empty(e) if desc && !placed => {
                let (out, kids) = first_description(&r, &e, pl, &declared);
                placed = true;
                if kids.is_empty() {
                    write(&mut w, Event::Empty(out))?;
                } else {
                    write(&mut w, Event::Start(out))?;
                    raw(&mut w, &kids);
                    raw(&mut w, &format!("</{}>", e.name().as_ref()));
                }
            }
            Event::Start(e) => {
                saw_rdf |= rdf_root;
                if key == Some(SUBJECT) && !pl.add_subject.is_empty() {
                    subject_at = Some(depth);
                }
                if key == Some(CONTACT) && !pl.add_contact.is_empty() {
                    contact = Some(Contact { idx: depth, container: depth, prefix: prefix_of(&e) });
                } else if desc
                    && let Some(c) = &mut contact
                    && c.container == c.idx
                    && depth == c.idx + 1
                {
                    c.container = depth;
                }
                if desc {
                    write(&mut w, Event::Start(filter_attrs(&r, &e, &pl.drop).0))?;
                } else {
                    write(&mut w, Event::Start(e))?;
                }
                depth += 1;
            }
            Event::Empty(e) => {
                let nested = contact.as_ref().is_some_and(|c| c.container == c.idx && depth == c.idx + 1);
                let empty_subject_list = subject_at.is_some_and(|s| depth == s + 1)
                    && matches!(e.local_name().as_ref(), "Bag" | "Seq" | "Alt")
                    && !pl.add_subject.is_empty();
                if empty_subject_list {
                    let rdf_prefix = prefix_of(&e);
                    let tag_name = e.name().as_ref().to_string();
                    write(&mut w, Event::Start(e.into_owned()))?;
                    let li = qname(&rdf_prefix, "li");
                    for k in &pl.add_subject {
                        raw(&mut w, &format!("<{li}>{}</{li}>", esc(k)));
                    }
                    raw(&mut w, &format!("</{tag_name}>"));
                } else if (key == Some(CONTACT) && !pl.add_contact.is_empty()) || (desc && nested) {
                    let (out, here) = filter_attrs(&r, &e, &pl.drop);
                    let prefix = contact.as_ref().map_or_else(|| prefix_of(&e), |c| c.prefix.clone());
                    if let Some(c) = &mut contact {
                        c.container = usize::MAX; // already completed through attributes
                    }
                    write(&mut w, Event::Empty(add_contact_attrs(out, &here, &prefix, &pl.add_contact)))?;
                } else if desc {
                    write(&mut w, Event::Empty(filter_attrs(&r, &e, &pl.drop).0))?;
                } else {
                    write(&mut w, Event::Empty(e))?;
                }
            }
            Event::End(e) => {
                let rdf_prefix = prefix_of(&BytesStart::new(e.name().as_ref().to_string()));
                if !placed && saw_rdf && is_rdf(ns, e.local_name().as_ref(), "RDF") {
                    // rdf:RDF without any Description: add one.
                    let start = BytesStart::new(qname(&rdf_prefix, "Description"))
                        .with_attributes([(qname(&rdf_prefix, "about").as_str(), "")]);
                    let (out, kids) = first_description(&r, &start, pl, &declared);
                    placed = true;
                    write(&mut w, Event::Start(out))?;
                    raw(&mut w, &kids);
                    raw(&mut w, &format!("</{}>", qname(&rdf_prefix, "Description")));
                }
                let idx = depth.saturating_sub(1);
                if let Some(s) = subject_at {
                    let l = e.local_name();
                    if depth == s + 2 && matches!(l.as_ref(), "Bag" | "Seq" | "Alt") {
                        let li = qname(&rdf_prefix, "li");
                        for k in &pl.add_subject {
                            raw(&mut w, &format!("<{li}>{}</{li}>", esc(k)));
                        }
                    }
                    if idx == s {
                        subject_at = None;
                    }
                }
                if let Some(c) = &contact {
                    if idx == c.container {
                        raw(&mut w, &child_elements(&c.prefix, &pl.add_contact));
                    }
                    if idx == c.idx {
                        contact = None;
                    }
                }
                depth = idx;
                write(&mut w, Event::End(e))?;
            }
            other => write(&mut w, other)?,
        }
    }
    if !placed {
        return Err(Error::NotXmp);
    }
    if w.get_ref().len() > MAX_PACKET {
        return Err(Error::TooLarge);
    }
    String::from_utf8(w.into_inner()).map_err(|e| Error::Xml(e.to_string()))
}

/// Editable XMP metadata fields read back from a sidecar or JPEG APP1 packet.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadMeta {
    pub title: Option<String>,
    pub description: Option<String>,
    pub creator: Option<String>,
    pub credit: Option<String>,
    pub rights: Option<String>,
    pub keywords: Vec<String>,
    pub location: Option<String>,
    pub city: Option<String>,
    pub state: Option<String>,
    pub country: Option<String>,
    pub country_code: Option<String>,
    pub has_gps: bool,
}

/// Reads common editable IPTC/XMP fields from an XMP packet.
pub fn read_meta(xml: &str) -> Result<ReadMeta> {
    if xml.len() > MAX_PACKET {
        return Err(Error::TooLarge);
    }
    let mut out = ReadMeta::default();
    let mut r = NsReader::from_str(xml);
    // Each stack frame holds: (tracked key, direct text buffer, collected rdf:li (xml:lang, text) pairs).
    type MetaFrame = (Option<Key>, String, Vec<(Option<String>, String)>);
    let mut stack: Vec<MetaFrame> = Vec::new();
    let mut in_subject = 0usize;
    let mut li_buf: Option<(Option<String>, String)> = None;

    let set_simple = |out: &mut ReadMeta, k: Key, val: &str| {
        let v = val.trim();
        if v.is_empty() {
            return;
        }
        match k {
            TITLE if out.title.is_none() => out.title = Some(v.to_string()),
            DESCRIPTION if out.description.is_none() => out.description = Some(v.to_string()),
            CREATOR if out.creator.is_none() => out.creator = Some(v.to_string()),
            CREDIT if out.credit.is_none() => out.credit = Some(v.to_string()),
            RIGHTS if out.rights.is_none() => out.rights = Some(v.to_string()),
            LOCATION if out.location.is_none() => out.location = Some(v.to_string()),
            CITY if out.city.is_none() => out.city = Some(v.to_string()),
            STATE if out.state.is_none() => out.state = Some(v.to_string()),
            COUNTRY if out.country.is_none() => out.country = Some(v.to_string()),
            COUNTRY_CODE if out.country_code.is_none() => out.country_code = Some(v.to_string()),
            GPS_LAT => out.has_gps = true,
            _ => {}
        }
    };

    let read_attrs = |r: &NsReader<&[u8]>, e: &BytesStart, out: &mut ReadMeta| {
        for a in e.attributes().flatten() {
            let (ns, local) = r.resolver().resolve_attribute(a.key);
            if let Some(k) = tracked(ns_id(&ns), local.as_ref())
                && let Ok(v) = a.normalized_value(XML10)
            {
                set_simple(out, k, &v);
            }
        }
    };

    loop {
        let (ns, ev) = r.read_resolved_event().map_err(|e| Error::Xml(e.to_string()))?;
        let ns = ns_id(&ns);
        let mut text = String::new();
        match ev {
            Event::Start(e) => {
                read_attrs(&r, &e, &mut out);
                let local = e.local_name();
                let key = tracked(ns, local.as_ref());
                if key == Some(SUBJECT) {
                    in_subject += 1;
                }
                if is_rdf(ns, local.as_ref(), "li") {
                    let lang = e.attributes().flatten().find_map(|a| {
                        let k = a.key.as_ref();
                        if k == "xml:lang" || a.key.local_name().as_ref() == "lang" {
                            a.normalized_value(XML10).ok().map(|v| v.trim().to_string())
                        } else {
                            None
                        }
                    });
                    li_buf = Some((lang, String::new()));
                }
                stack.push((key, String::new(), Vec::new()));
            }
            Event::Empty(e) => {
                read_attrs(&r, &e, &mut out);
            }
            Event::Text(t) => text = t.xml_content(XML10).into_owned(),
            Event::CData(c) => text = c.into_inner().into_owned(),
            Event::GeneralRef(g) => match g.resolve_char_ref() {
                Ok(Some(c)) => text.push(c),
                _ => text.push_str(unescape_entity(&g.into_inner())),
            },
            Event::End(e) => {
                let (key, buf, items) =
                    stack.pop().ok_or_else(|| Error::Xml("unbalanced end tag".into()))?;
                if let Some(k) = key {
                    if k == SUBJECT {
                        in_subject -= 1;
                    } else if !items.is_empty() {
                        // For rdf:Alt localized fields, prefer xml:lang="x-default",
                        // otherwise pick the first non-empty rdf:li (never concatenate).
                        let chosen = if matches!(k, TITLE | DESCRIPTION | RIGHTS | USAGE_TERMS) {
                            items
                                .iter()
                                .find(|(lang, txt)| {
                                    !txt.is_empty()
                                        && lang
                                            .as_deref()
                                            .is_some_and(|l| l.eq_ignore_ascii_case("x-default"))
                                })
                                .or_else(|| items.iter().find(|(_, txt)| !txt.is_empty()))
                                .map(|(_, txt)| txt.as_str())
                        } else {
                            items.iter().find(|(_, txt)| !txt.is_empty()).map(|(_, txt)| txt.as_str())
                        };
                        if let Some(val) = chosen {
                            set_simple(&mut out, k, val);
                        }
                    } else {
                        set_simple(&mut out, k, &buf);
                    }
                }
                if is_rdf(ns, e.local_name().as_ref(), "li")
                    && let Some((lang, item)) = li_buf.take()
                {
                    let trimmed = item.trim();
                    if in_subject > 0 {
                        if !trimmed.is_empty() && !out.keywords.iter().any(|x| x == trimmed) {
                            out.keywords.push(trimmed.to_string());
                        }
                    } else if !trimmed.is_empty()
                        && let Some((_, _, parent_items)) =
                            stack.iter_mut().rev().find(|(k, _, _)| k.is_some())
                    {
                        parent_items.push((lang, trimmed.to_string()));
                    }
                }
            }
            Event::Eof => break,
            _ => {}
        }
        if !text.is_empty() {
            if let Some((_, buf)) = &mut li_buf {
                buf.push_str(&text);
            } else {
                for (k, buf, _) in &mut stack {
                    if k.is_some() && *k != Some(SUBJECT) {
                        buf.push_str(&text);
                    }
                }
            }
        }
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, serde::Deserialize)]
#[serde(tag = "mode", content = "items", rename_all = "camelCase")]
pub enum KeywordsPatch {
    Append(Vec<String>),
    Remove(Vec<String>),
    Replace(Vec<String>),
}

#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase")]
pub enum PlacePatch {
    #[default]
    Keep,
    Set {
        place: PlaceUpdate,
        #[serde(default)]
        overwrite: bool,
    },
    Clear,
    /// 只写地名、不动坐标；照片已带任何地名时保持原样。
    /// Place names without coordinates; left alone when the photo already names a place.
    Names {
        #[serde(default)]
        location: Option<String>,
        #[serde(default)]
        state: Option<String>,
        #[serde(default)]
        country: Option<String>,
        #[serde(default, rename = "countryCode")]
        country_code: Option<String>,
    },
}

/// Interactive editor patch applied to one photo's XMP packet.
/// `None` leaves the existing value untouched; `Some("")` clears it.
#[derive(Debug, Clone, Default, PartialEq, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct EditorPatch {
    pub title: Option<String>,
    pub description: Option<String>,
    pub keywords: Option<KeywordsPatch>,
    pub preset: Option<MetaUpdate>,
    pub overwrite_preset: bool,
    pub place: PlacePatch,
}

const GPS_AND_PLACE_KEYS: [Key; 10] = [
    GPS_VERSION,
    GPS_LAT,
    GPS_LON,
    GPS_ALT,
    GPS_ALT_REF,
    LOCATION,
    CITY,
    STATE,
    COUNTRY,
    COUNTRY_CODE,
];

/// Applies an interactive `EditorPatch` to `existing` (or a new XMP packet),
/// preserving all untouched marks (rating/flag/label/orientation) and unknown tags.
pub fn apply_editor_patch(existing: Option<&str>, patch: &EditorPatch) -> Result<String> {
    let xml = existing.filter(|s| !s.trim().is_empty()).unwrap_or(SKELETON);
    let sc = scan(xml)?;
    if !sc.saw_rdf {
        return Err(Error::NotXmp);
    }

    let mut pl = Plan::default();

    // 1. Title & Description (explicit overwrite or clear)
    if let Some(ref t) = patch.title {
        pl.drop.insert(TITLE);
        let trimmed = t.trim();
        if !trimmed.is_empty() {
            pl.title = Some(trimmed.to_string());
        }
    }
    if let Some(ref d) = patch.description {
        pl.drop.insert(DESCRIPTION);
        let trimmed = d.trim();
        if !trimmed.is_empty() {
            pl.description = Some(trimmed.to_string());
        }
    }

    // 2. Keywords (append / remove / replace)
    if let Some(ref kp) = patch.keywords {
        let norm = |list: &[String]| -> Vec<String> {
            let mut out = Vec::new();
            for s in list {
                let t = s.trim();
                if !t.is_empty() && !out.iter().any(|x| x == t) {
                    out.push(t.to_string());
                }
            }
            out.truncate(MAX_KEYWORDS);
            out
        };
        let final_kw: Vec<String> = match kp {
            KeywordsPatch::Append(add) => {
                let mut cur = sc.subject_items.clone();
                for s in norm(add) {
                    if !cur.iter().any(|x| x == &s) {
                        cur.push(s);
                    }
                }
                cur.truncate(MAX_KEYWORDS);
                cur
            }
            KeywordsPatch::Remove(rem) => {
                let drop_set: HashSet<String> = norm(rem).into_iter().collect();
                sc.subject_items
                    .iter()
                    .filter(|x| !drop_set.contains(*x))
                    .cloned()
                    .collect()
            }
            KeywordsPatch::Replace(rep) => norm(rep),
        };
        if final_kw != sc.subject_items {
            pl.drop.insert(SUBJECT);
            pl.new_subject = final_kw;
        }
    }

    // 3. Preset fields (creator / credit / rights / webStatement / usageTerms / contact / preset keywords)
    if let Some(ref m) = patch.preset {
        let should_write = |k: Key| patch.overwrite_preset || !sc.present.contains(&k);
        for (k, val) in [
            (CREDIT, clean(&m.credit)),
            (WEB_STATEMENT, clean(&m.web_statement)),
        ] {
            if let Some(v) = val.filter(|_| should_write(k)) {
                pl.drop.insert(k);
                pl.attrs.push((k, v));
            }
        }
        if let Some(r) = clean(&m.rights).filter(|_| should_write(RIGHTS)) {
            pl.drop.insert(RIGHTS);
            pl.drop.insert(MARKED);
            pl.rights = Some(r);
            pl.attrs.push((MARKED, "True".to_string()));
        }
        if let Some(c) = clean(&m.creator).filter(|_| should_write(CREATOR)) {
            pl.drop.insert(CREATOR);
            pl.creator = Some(c);
        }
        if let Some(u) = clean(&m.usage_terms).filter(|_| should_write(USAGE_TERMS)) {
            pl.drop.insert(USAGE_TERMS);
            pl.usage_terms = Some(u);
        }
        let contact_pairs: Vec<(Key, String)> = [
            (CI_EMAIL, clean(&m.contact.email)),
            (CI_URL, clean(&m.contact.url)),
            (CI_TEL, clean(&m.contact.phone)),
            (CI_CITY, clean(&m.contact.city)),
            (CI_CTRY, clean(&m.contact.country)),
        ]
        .into_iter()
        .filter_map(|(k, v)| v.map(|s| (k, s)))
        .collect();
        if !contact_pairs.is_empty() && should_write(CONTACT) {
            pl.drop.insert(CONTACT);
            pl.new_contact = contact_pairs;
        }
        if !m.keywords.is_empty() && patch.keywords.is_none() {
            let mut cur = sc.subject_items.clone();
            let mut changed = false;
            for s in &m.keywords {
                let t = s.trim();
                if !t.is_empty() && !cur.iter().any(|x| x == t) {
                    cur.push(t.to_string());
                    changed = true;
                }
            }
            if changed {
                cur.truncate(MAX_KEYWORDS);
                pl.drop.insert(SUBJECT);
                pl.new_subject = cur;
            }
        }
    }

    // 4. Place / GPS (keep / set / clear)
    match &patch.place {
        PlacePatch::Keep => {}
        PlacePatch::Names { location, state, country, country_code } => {
            if ![LOCATION, CITY, STATE, COUNTRY, COUNTRY_CODE].iter().any(|k| sc.present.contains(k)) {
                for (k, v) in [
                    (LOCATION, clean(location)),
                    (STATE, clean(state)),
                    (COUNTRY, clean(country)),
                    (COUNTRY_CODE, clean(country_code)),
                ] {
                    if let Some(v) = v {
                        pl.attrs.push((k, v));
                    }
                }
            }
        }
        PlacePatch::Clear => {
            for k in GPS_AND_PLACE_KEYS {
                if sc.present.contains(&k) {
                    pl.drop.insert(k);
                }
            }
        }
        PlacePatch::Set { place, overwrite } => {
            let ok = place.lat.is_finite()
                && place.lon.is_finite()
                && (-90.0..=90.0).contains(&place.lat)
                && (-180.0..=180.0).contains(&place.lon)
                && place.alt.is_none_or(f64::is_finite);
            if !ok {
                return Err(Error::Xml("invalid coordinates".into()));
            }
            if *overwrite || !sc.present.contains(&GPS_LAT) {
                for k in GPS_AND_PLACE_KEYS {
                    pl.drop.insert(k);
                }
                pl.attrs.push((GPS_VERSION, "2.2.0.0".to_string()));
                pl.attrs.push((GPS_LAT, gps_coord(place.lat, 'N', 'S')));
                pl.attrs.push((GPS_LON, gps_coord(place.lon, 'E', 'W')));
                if let Some(alt) = place.alt {
                    let frac = (alt.abs() * 100.0).round() as u64;
                    pl.attrs.push((GPS_ALT, format!("{frac}/100")));
                    pl.attrs.push((GPS_ALT_REF, if alt < 0.0 { "1" } else { "0" }.to_string()));
                }
                for (k, v) in [
                    (LOCATION, clean(&place.location)),
                    (CITY, clean(&place.city)),
                    (STATE, clean(&place.state)),
                    (COUNTRY, clean(&place.country)),
                    (COUNTRY_CODE, clean(&place.country_code)),
                ] {
                    if let Some(v) = v {
                        pl.attrs.push((k, v));
                    }
                }
            }
        }
    }

    if pl.is_empty() {
        return Ok(xml.to_string());
    }
    apply_plan(xml, &pl)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Error, MAX_PACKET, read};
    use std::collections::HashMap;

    fn full() -> MetaUpdate {
        MetaUpdate {
            creator: Some("James".into()),
            credit: Some("James Photo".into()),
            rights: Some("© {year} James".into()),
            web_statement: Some("https://example.com/rights".into()),
            usage_terms: Some("All rights reserved".into()),
            contact: ContactInfo {
                email: Some("a@b.c".into()),
                url: Some("https://example.com".into()),
                phone: Some("+61 1".into()),
                city: Some("Melbourne".into()),
                country: Some("Australia".into()),
            },
            keywords: vec!["鸟类".into(), "野生动物".into()],
        }
        .with_year("2026")
    }

    fn place() -> PlaceUpdate {
        PlaceUpdate {
            lat: -25.901630,
            lon: 139.35084,
            alt: Some(-12.5),
            location: Some("Waterhole & South".into()),
            city: Some("Birdsville".into()),
            state: Some("Queensland".into()),
            country: Some("Australia".into()),
            country_code: Some("AU".into()),
        }
    }

    /// qualified name -> texts (attribute values, element text, rdf:li items).
    fn read_meta_fields(xml: &str) -> HashMap<String, Vec<String>> {
        use quick_xml::events::Event;
        let mut out: HashMap<String, Vec<String>> = HashMap::new();
        let mut r = quick_xml::Reader::from_str(xml);
        let mut stack: Vec<String> = Vec::new();
        loop {
            match r.read_event().unwrap() {
                Event::Start(e) | Event::Empty(e) => {
                    let name = e.name().as_ref().to_string();
                    for a in e.attributes().flatten() {
                        let k = a.key.as_ref().to_string();
                        if !k.starts_with("xmlns") {
                            out.entry(k).or_default().push(a.normalized_value(crate::XML10).unwrap().to_string());
                        }
                    }
                    stack.push(name);
                }
                Event::Text(t) => {
                    let text = t.xml_content(crate::XML10).to_string();
                    if text.trim().is_empty() {
                        continue;
                    }
                    let key = stack.iter().rev().find(|n| !matches!(n.as_str(), "rdf:li" | "rdf:Seq" | "rdf:Bag" | "rdf:Alt"));
                    if let Some(k) = key {
                        out.entry(k.clone()).or_default().push(text);
                    }
                }
                Event::End(_) => {
                    stack.pop();
                }
                Event::Eof => break,
                _ => {}
            }
        }
        out
    }

    fn one(m: &HashMap<String, Vec<String>>, k: &str) -> String {
        match m.get(k) {
            Some(v) if v.len() == 1 => v[0].clone(),
            other => panic!("{k}: {other:?}"),
        }
    }

    #[test]
    fn new_packet_has_all_fields() {
        let xml = merge_meta(None, Some(&full()), Some(&place())).unwrap();
        let m = read_meta_fields(&xml);
        assert_eq!(one(&m, "dc:creator"), "James");
        assert_eq!(one(&m, "dc:rights"), "© 2026 James");
        assert_eq!(one(&m, "xmpRights:Marked"), "True");
        assert_eq!(one(&m, "xmpRights:WebStatement"), "https://example.com/rights");
        assert_eq!(one(&m, "xmpRights:UsageTerms"), "All rights reserved");
        assert_eq!(one(&m, "photoshop:Credit"), "James Photo");
        assert_eq!(one(&m, "Iptc4xmpCore:CiEmailWork"), "a@b.c");
        assert_eq!(one(&m, "Iptc4xmpCore:CiUrlWork"), "https://example.com");
        assert_eq!(one(&m, "Iptc4xmpCore:CiTelWork"), "+61 1");
        assert_eq!(one(&m, "Iptc4xmpCore:CiAdrCity"), "Melbourne");
        assert_eq!(one(&m, "Iptc4xmpCore:CiAdrCtry"), "Australia");
        assert_eq!(m["dc:subject"], vec!["鸟类", "野生动物"]);
        assert_eq!(one(&m, "exif:GPSLatitude"), "25,54.097800S");
        assert_eq!(one(&m, "exif:GPSLongitude"), "139,21.050400E");
        assert_eq!(one(&m, "exif:GPSAltitude"), "125/10");
        assert_eq!(one(&m, "exif:GPSAltitudeRef"), "1");
        assert_eq!(one(&m, "exif:GPSVersionID"), "2.3.0.0");
        assert_eq!(one(&m, "Iptc4xmpCore:Location"), "Waterhole & South");
        assert_eq!(one(&m, "photoshop:City"), "Birdsville");
        assert_eq!(one(&m, "photoshop:State"), "Queensland");
        assert_eq!(one(&m, "photoshop:Country"), "Australia");
        assert_eq!(one(&m, "Iptc4xmpCore:CountryCode"), "AU");
        assert!(has_gps(&xml));
    }

    fn wrap(desc: &str) -> String {
        format!(
            "<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"{}\">{desc}</rdf:RDF></x:xmpmeta>",
            crate::NS_RDF
        )
    }

    #[test]
    fn existing_values_win() {
        let xml = wrap(
            "<rdf:Description rdf:about=\"\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\">\
             <dc:creator><rdf:Seq><rdf:li>Other</rdf:li></rdf:Seq></dc:creator>\
             <dc:rights><rdf:Alt><rdf:li xml:lang=\"x-default\">Old</rdf:li></rdf:Alt></dc:rights>\
             </rdf:Description>",
        );
        let out = merge_meta(Some(&xml), Some(&full()), None).unwrap();
        let m = read_meta_fields(&out);
        assert_eq!(one(&m, "dc:creator"), "Other");
        assert_eq!(one(&m, "dc:rights"), "Old");
        assert_eq!(one(&m, "photoshop:Credit"), "James Photo");
    }

    #[test]
    fn blank_existing_is_replaced_not_duplicated() {
        let xml = wrap(
            "<rdf:Description rdf:about=\"\" xmlns:photoshop=\"http://ns.adobe.com/photoshop/1.0/\" photoshop:Credit=\" \" \
             xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><dc:creator><rdf:Seq/></dc:creator></rdf:Description>",
        );
        let out = merge_meta(Some(&xml), Some(&full()), None).unwrap();
        let m = read_meta_fields(&out);
        assert_eq!(one(&m, "photoshop:Credit"), "James Photo");
        assert_eq!(one(&m, "dc:creator"), "James");
    }

    #[test]
    fn keywords_union() {
        let xml = wrap(
            "<rdf:Description rdf:about=\"\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\">\
             <dc:subject><rdf:Bag><rdf:li>鸟类</rdf:li><rdf:li>A</rdf:li></rdf:Bag></dc:subject></rdf:Description>",
        );
        let meta = MetaUpdate { keywords: vec!["鸟类".into(), "B".into(), "B".into()], ..Default::default() };
        let out = merge_meta(Some(&xml), Some(&meta), None).unwrap();
        assert_eq!(read_meta_fields(&out)["dc:subject"], vec!["鸟类", "A", "B"]);
    }

    #[test]
    fn existing_contact_filled_per_subfield() {
        let xml = wrap(
            "<rdf:Description rdf:about=\"\" xmlns:Iptc4xmpCore=\"http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/\">\
             <Iptc4xmpCore:CreatorContactInfo rdf:parseType=\"Resource\">\
             <Iptc4xmpCore:CiEmailWork>mine@x.y</Iptc4xmpCore:CiEmailWork></Iptc4xmpCore:CreatorContactInfo>\
             </rdf:Description>",
        );
        let out = merge_meta(Some(&xml), Some(&full()), None).unwrap();
        let m = read_meta_fields(&out);
        assert_eq!(one(&m, "Iptc4xmpCore:CiEmailWork"), "mine@x.y");
        assert_eq!(one(&m, "Iptc4xmpCore:CiAdrCity"), "Melbourne");
        assert_eq!(m.get("Iptc4xmpCore:CreatorContactInfo").map(|v| v.len()), None);
        assert_eq!(out.matches("CreatorContactInfo ").count() + out.matches("CreatorContactInfo>").count(), 2);
    }

    #[test]
    fn existing_gps_blocks_place() {
        let xml = wrap(
            "<rdf:Description rdf:about=\"\" xmlns:exif=\"http://ns.adobe.com/exif/1.0/\" \
             exif:GPSLatitude=\"10,0.000000N\" exif:GPSLongitude=\"20,0.000000E\"/>",
        );
        assert!(has_gps(&xml));
        let out = merge_meta(Some(&xml), Some(&full()), Some(&place())).unwrap();
        let m = read_meta_fields(&out);
        assert!(!m.contains_key("photoshop:City"));
        assert!(!m.contains_key("Iptc4xmpCore:Location"));
        assert!(!m.contains_key("photoshop:Country"));
        assert_eq!(one(&m, "exif:GPSLatitude"), "10,0.000000N");
        assert_eq!(one(&m, "dc:creator"), "James");
        assert!(!has_gps(&wrap("<rdf:Description rdf:about=\"\"/>")));
    }

    #[test]
    fn keeps_marks_and_unknown() {
        let xml = wrap(
            "<rdf:Description rdf:about=\"\" xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\" xmp:Rating=\"3\" \
             xmlns:xmpDM=\"http://ns.adobe.com/xmp/1.0/DynamicMedia/\" xmpDM:pick=\"1\" xmlns:my=\"urn:my\">\
             <my:Thing>keep me</my:Thing></rdf:Description>",
        );
        let out = merge_meta(Some(&xml), Some(&full()), Some(&place())).unwrap();
        assert_eq!(read(&out).rating, Some(3));
        assert_eq!(read(&out).pick, Some(1));
        assert!(out.contains("<my:Thing>keep me</my:Thing>"));
        assert!(out.contains("xmpDM:pick=\"1\""));
    }


    #[test]
    fn existing_contact_nested_description_forms() {
        let head = "<rdf:Description rdf:about=\"\" xmlns:Iptc4xmpCore=\"http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/\"><Iptc4xmpCore:CreatorContactInfo>";
        for inner in [
            "<rdf:Description Iptc4xmpCore:CiAdrCity=\"Perth\"/>",
            "<rdf:Description Iptc4xmpCore:CiAdrCity=\"Perth\"></rdf:Description>",
        ] {
            let xml = wrap(&format!("{head}{inner}</Iptc4xmpCore:CreatorContactInfo></rdf:Description>"));
            let out = merge_meta(Some(&xml), Some(&full()), None).unwrap();
            let m = read_meta_fields(&out);
            assert_eq!(one(&m, "Iptc4xmpCore:CiAdrCity"), "Perth", "{out}");
            assert_eq!(one(&m, "Iptc4xmpCore:CiEmailWork"), "a@b.c", "{out}");
            assert_eq!(one(&m, "Iptc4xmpCore:CiAdrCtry"), "Australia", "{out}");
        }
    }

    #[test]
    fn existing_untracked_contact_fields_are_kept() {
        let ns = "xmlns:Iptc4xmpCore=\"http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/\"";
        let elem = wrap(&format!("<rdf:Description rdf:about=\"\" {ns}><Iptc4xmpCore:CreatorContactInfo rdf:parseType=\"Resource\">\
            <Iptc4xmpCore:CiAdrExtadr>1 Main St</Iptc4xmpCore:CiAdrExtadr><Iptc4xmpCore:CiAdrPcode>4482</Iptc4xmpCore:CiAdrPcode>\
            </Iptc4xmpCore:CreatorContactInfo></rdf:Description>"));
        let attrs = wrap(&format!("<rdf:Description rdf:about=\"\" {ns}><Iptc4xmpCore:CreatorContactInfo>\
            <rdf:Description Iptc4xmpCore:CiAdrExtadr=\"1 Main St\" Iptc4xmpCore:CiAdrPcode=\"4482\"/>\
            </Iptc4xmpCore:CreatorContactInfo></rdf:Description>"));
        for xml in [elem, attrs] {
            let out = merge_meta(Some(&xml), Some(&full()), None).unwrap();
            let m = read_meta_fields(&out);
            assert_eq!(one(&m, "Iptc4xmpCore:CiEmailWork"), "a@b.c", "{out}");
            assert!(out.contains("1 Main St") && out.contains("4482"), "{out}");
            assert_eq!(out.matches("CreatorContactInfo").count(), 2, "{out}");
        }
    }

    #[test]
    fn empty_description_and_empty_rdf() {
        let a = wrap("<rdf:Description rdf:about=\"\"/>");
        let b = wrap("");
        for xml in [a, b] {
            let out = merge_meta(Some(&xml), Some(&full()), Some(&place())).unwrap();
            let m = read_meta_fields(&out);
            assert_eq!(one(&m, "dc:creator"), "James");
            assert_eq!(one(&m, "exif:GPSLatitude"), "25,54.097800S");
        }
    }

    #[test]
    fn unchanged_when_nothing_to_add() {
        let xml = merge_meta(None, Some(&full()), Some(&place())).unwrap();
        assert_eq!(merge_meta(Some(&xml), Some(&full()), Some(&place())).unwrap(), xml);
    }

    #[test]
    fn with_year() {
        let m = MetaUpdate { rights: Some("© {year} James".into()), ..Default::default() };
        assert_eq!(m.with_year("2025").rights.as_deref(), Some("© 2025 James"));
    }

    #[test]
    fn gps_format() {
        assert_eq!(gps_coord(-25.901630, 'N', 'S'), "25,54.097800S");
        assert_eq!(gps_coord(139.35084, 'E', 'W'), "139,21.050400E");
        assert_eq!(gps_coord(-0.5, 'E', 'W'), "0,30.000000W");
        assert_eq!(gps_coord(10.9999999999, 'N', 'S'), "11,0.000000N");
    }

    #[test]
    fn blank_values_are_unset() {
        let meta = MetaUpdate { creator: Some("  ".into()), credit: Some("".into()), keywords: vec![" ".into()], ..Default::default() };
        let out = merge_meta(None, Some(&meta), None).unwrap();
        assert!(!out.contains("dc:creator") && !out.contains("Credit") && !out.contains("dc:subject"));
    }

    #[test]
    fn bad_input_no_panic() {
        let meta = full();
        assert!(merge_meta(Some("<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:Description"), Some(&meta), None).is_err());
        let trunc = wrap("<rdf:Description rdf:about=\"\">");
        assert!(merge_meta(Some(&trunc[..trunc.len() - 30]), Some(&meta), None).is_err());
        let big = " ".repeat(MAX_PACKET + 1) + "<a/>";
        assert!(matches!(merge_meta(Some(&big), Some(&meta), None), Err(Error::TooLarge)));
        assert!(!has_gps(&big));
        let mut p = place();
        p.lat = f64::NAN;
        assert!(merge_meta(None, Some(&meta), Some(&p)).is_err());
        p.lat = 91.0;
        assert!(merge_meta(None, Some(&meta), Some(&p)).is_err());
        assert!(merge_meta(Some("not xml at all"), Some(&meta), None).is_err());
    }

    #[test]
    fn real_lightroom_sidecar() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../samples/xmp-test/lightroom");
        let Ok(rd) = std::fs::read_dir(&dir) else { return };
        let mut n = 0;
        for f in rd.flatten().map(|f| f.path()).filter(|p| p.extension().is_some_and(|e| e == "xmp")) {
            let xml = std::fs::read_to_string(&f).unwrap();
            let out = merge_meta(Some(&xml), Some(&full()), Some(&place())).unwrap();
            assert_eq!(read(&out), read(&xml), "{f:?}");
            assert_eq!(merge_meta(Some(&out), Some(&full()), Some(&place())).unwrap().len(), out.len(), "idempotent {f:?}");
            n += 1;
        }
        eprintln!("checked {n} sidecars");
    }

    #[test]
    fn editor_patch_round_trips_title_desc_keywords_and_gps() {
        let base = crate::merge(
            None,
            &crate::Update {
                rating: Some(4),
                label: Some("Blue".into()),
                pick: 1,
                orientation: None,
            },
        )
        .unwrap();

        let xml1 = apply_editor_patch(
            Some(&base),
            &EditorPatch {
                title: Some("紫冠细尾鹩莺".into()),
                description: Some("Morning light".into()),
                keywords: Some(KeywordsPatch::Append(vec!["鸟类".into(), "Flight".into()])),
                place: PlacePatch::Set {
                    place: place(),
                    overwrite: true,
                },
                ..Default::default()
            },
        )
        .unwrap();
        let m1 = read_meta(&xml1).unwrap();
        assert_eq!(m1.title.as_deref(), Some("紫冠细尾鹩莺"));
        assert_eq!(m1.description.as_deref(), Some("Morning light"));
        assert_eq!(m1.keywords, vec!["鸟类", "Flight"]);
        assert!(m1.has_gps);
        assert_eq!(crate::read(&xml1).rating, Some(4));

        // Remove one keyword, clear title & GPS.
        let xml2 = apply_editor_patch(
            Some(&xml1),
            &EditorPatch {
                title: Some(String::new()),
                keywords: Some(KeywordsPatch::Remove(vec!["Flight".into()])),
                place: PlacePatch::Clear,
                ..Default::default()
            },
        )
        .unwrap();
        let m2 = read_meta(&xml2).unwrap();
        assert_eq!(m2.title, None);
        assert_eq!(m2.description.as_deref(), Some("Morning light"));
        assert_eq!(m2.keywords, vec!["鸟类"]);
        assert!(!m2.has_gps);
        assert_eq!(crate::read(&xml2).rating, Some(4));
    }

    #[test]
    fn xml_special_chars_in_attributes_round_trip() {
        // Test &, ", < and Chinese text in Label, Location, City, State, Country, Credit,
        // WebStatement, and Contact attributes (both fresh and existing attribute-form contact).
        let base = crate::merge(
            None,
            &crate::Update {
                rating: Some(5),
                label: Some("Red & \"Blue\" <绿>".into()),
                pick: 1,
                orientation: None,
            },
        )
        .unwrap();
        // Merge into existing packet so rewrite_description's push_attribute path is also exercised.
        let merged_label = crate::merge(
            Some(&base),
            &crate::Update {
                rating: Some(5),
                label: Some("A&B \"C\" <鸟>".into()),
                pick: 1,
                orientation: None,
            },
        )
        .unwrap();
        assert_eq!(crate::read(&merged_label).label.as_deref(), Some("A&B \"C\" <鸟>"));

        let meta = MetaUpdate {
            credit: Some("James & Co. \"Studio\" <摄>".into()),
            web_statement: Some("https://example.com/license?a=1&b=\"2\"&c=<3>".into()),
            contact: ContactInfo {
                email: Some("bird&\"test\"<1>@example.com".into()),
                url: Some("https://example.com/?x=1&y=2".into()),
                ..Default::default()
            },
            ..Default::default()
        };
        let p = PlaceUpdate {
            lat: -33.8688,
            lon: 151.2093,
            alt: None,
            location: Some("Park & \"Reserve\" <湿地>".into()),
            city: Some("Sydney & <港>".into()),
            state: Some("NSW \"East\"".into()),
            country: Some("AU & <澳>".into()),
            country_code: Some("AU".into()),
        };
        let out = merge_meta(Some(&merged_label), Some(&meta), Some(&p)).unwrap();
        let read_back = read_meta(&out).unwrap();
        assert_eq!(read_back.credit.as_deref(), Some("James & Co. \"Studio\" <摄>"));
        assert!(out.contains("https://example.com/license?a=1&amp;b=&quot;2&quot;&amp;c=&lt;3&gt;"));
        assert_eq!(read_back.location.as_deref(), Some("Park & \"Reserve\" <湿地>"));
        assert_eq!(read_back.city.as_deref(), Some("Sydney & <港>"));
        assert_eq!(read_back.state.as_deref(), Some("NSW \"East\""));
        assert_eq!(read_back.country.as_deref(), Some("AU & <澳>"));

        // Also test add_contact_attrs (existing attribute-form CreatorContactInfo)
        let attr_contact_xml = wrap(
            r#"<rdf:Description rdf:about="" xmlns:Iptc4xmpCore="http://iptc.org/std/Iptc4xmpCore/1.0/xmlns/">
  <Iptc4xmpCore:CreatorContactInfo Iptc4xmpCore:CiAdrCity="Melbourne"/>
</rdf:Description>"#,
        );
        let out2 = merge_meta(Some(&attr_contact_xml), Some(&meta), None).unwrap();
        // Verify valid XML by parsing it with quick_xml / read_meta without error.
        let _ = read_meta(&out2).unwrap();
        assert!(out2.contains("bird&amp;&quot;test&quot;&lt;1&gt;@example.com"));
    }

    #[test]
    fn read_meta_prefers_x_default_in_multilang_rdf_alt_without_concatenation() {
        let xml = wrap(
            r#"<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:title>
    <rdf:Alt>
      <rdf:li xml:lang="zh-CN">紫冠细尾鹩莺</rdf:li>
      <rdf:li xml:lang="x-default">Purple-crowned Fairywren</rdf:li>
    </rdf:Alt>
  </dc:title>
  <dc:description>
    <rdf:Alt>
      <rdf:li xml:lang="en-US">First language</rdf:li>
      <rdf:li xml:lang="zh-CN">第二语言</rdf:li>
    </rdf:Alt>
  </dc:description>
  <dc:rights>
    <rdf:Alt>
      <rdf:li xml:lang="x-default">© 2026 James</rdf:li>
      <rdf:li xml:lang="zh-CN">© 2026 詹姆斯</rdf:li>
    </rdf:Alt>
  </dc:rights>
</rdf:Description>"#,
        );
        let m = read_meta(&xml).unwrap();
        assert_eq!(m.title.as_deref(), Some("Purple-crowned Fairywren"));
        assert_eq!(m.description.as_deref(), Some("First language"));
        assert_eq!(m.rights.as_deref(), Some("© 2026 James"));

        // Editing title and reading back should remain clean and un-concatenated.
        let patched = apply_editor_patch(
            Some(&xml),
            &EditorPatch {
                title: Some("Updated Title".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let m2 = read_meta(&patched).unwrap();
        assert_eq!(m2.title.as_deref(), Some("Updated Title"));
        assert_eq!(m2.description.as_deref(), Some("First language"));
    }

    #[test]
    fn self_closing_rdf_bag_expands_when_appending_keywords() {
        let xml = wrap(
            r#"<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <dc:subject><rdf:Bag/></dc:subject>
</rdf:Description>"#,
        );
        let out = apply_editor_patch(
            Some(&xml),
            &EditorPatch {
                keywords: Some(KeywordsPatch::Append(vec!["翠鸟".into(), "Kingfisher".into()])),
                ..Default::default()
            },
        )
        .unwrap();
        let m = read_meta(&out).unwrap();
        assert_eq!(m.keywords, vec!["翠鸟", "Kingfisher"]);
    }
}
