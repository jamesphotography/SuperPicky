use super::*;

/// Shape of what SuperPicky (via ExifTool) writes: element-form
/// properties, several Descriptions, text we must keep.
const SUPERPICKY: &str = "<?xpacket begin='\u{feff}' id='W5M0MpCehiHzreSzNTczkc9d'?>
<x:xmpmeta xmlns:x='adobe:ns:meta/' x:xmptk='Image::ExifTool 13.55'>
<rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>
 <rdf:Description rdf:about=''
  xmlns:dc='http://purl.org/dc/elements/1.1/'>
  <dc:description>
   <rdf:Alt>
    <rdf:li xml:lang='x-default'>3★ 优选 &amp; 头部清晰&#10;第二行</rdf:li>
   </rdf:Alt>
  </dc:description>
 </rdf:Description>
 <rdf:Description rdf:about=''
  xmlns:xmp='http://ns.adobe.com/xap/1.0/'>
  <xmp:Label>蓝色</xmp:Label>
  <xmp:Rating>3</xmp:Rating>
 </rdf:Description>
 <rdf:Description rdf:about=''
  xmlns:xmpDM='http://ns.adobe.com/xmp/1.0/DynamicMedia/'>
  <xmpDM:pick>0</xmpDM:pick>
 </rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end='w'?>";

fn upd(rating: u8, pick: i8, label: Option<&str>) -> Update {
    Update { rating: Some(rating), pick, label: label.map(String::from), orientation: None }
}

#[test]
fn orientation_round_trips_and_survives_mark_updates() {
    let xml = new_packet(&Update { rating: Some(3), pick: 1, label: Some("Blue".into()), orientation: Some(6) });
    let m = read(&xml);
    assert_eq!(m.orientation, Some(6));
    assert_eq!(m.rating, Some(3));

    // Updating rating with orientation: None preserves existing tiff:Orientation.
    let merged = merge(Some(&xml), &upd(5, 1, Some("Blue"))).unwrap();
    let m2 = read(&merged);
    assert_eq!(m2.orientation, Some(6));
    assert_eq!(m2.rating, Some(5));

    // Updating orientation overwrites tiff:Orientation.
    let rotated = merge(Some(&merged), &Update { rating: Some(5), pick: 1, label: Some("Blue".into()), orientation: Some(3) }).unwrap();
    assert_eq!(read(&rotated).orientation, Some(3));
}

#[test]
fn reads_element_form() {
    let m = read(SUPERPICKY);
    assert_eq!(m, Marks { rating: Some(3), pick: Some(0), label: Some("蓝色".into()), orientation: None });
    assert_eq!(label_id(m.label.as_deref().unwrap()), Some("blue"));
}

#[test]
fn reads_attribute_form_and_lightroom_reject() {
    let xml = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmlns:xmpDM="http://ns.adobe.com/xmp/1.0/DynamicMedia/"
        xmp:Rating="-1" xmpDM:pick="-1" xmpDM:good="false" xmp:Label="Red"/></rdf:RDF></x:xmpmeta>"#;
    assert_eq!(read(xml), Marks { rating: Some(-1), pick: Some(-1), label: Some("Red".into()), orientation: None });
}

#[test]
fn prefix_does_not_matter_namespace_does() {
    let xml = r#"<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description xmlns:a="http://ns.adobe.com/xap/1.0/" xmlns:xmp="urn:other" a:Rating="4" xmp:Rating="1"/></rdf:RDF>"#;
    assert_eq!(read(xml).rating, Some(4));
}

#[test]
fn merge_keeps_everything_else() {
    let out = merge(Some(SUPERPICKY), &upd(5, 1, Some("Red"))).unwrap();
    assert_eq!(read(&out), Marks { rating: Some(5), pick: Some(1), label: Some("Red".into()), orientation: None });
    assert!(out.contains("3★ 优选 &amp; 头部清晰&#10;第二行"), "{out}");
    assert!(out.contains("Image::ExifTool 13.55"));
    assert!(out.contains("xmpDM:good=\"true\""));
    // Old element-form values are gone, not duplicated.
    assert_eq!(out.matches("Rating").count(), 1, "{out}");
    assert_eq!(out.matches(":pick").count(), 1, "{out}");
    assert!(!out.contains("蓝色"));
}

#[test]
fn merge_twice_is_stable() {
    let once = merge(Some(SUPERPICKY), &upd(2, -1, None)).unwrap();
    let twice = merge(Some(&once), &upd(2, -1, None)).unwrap();
    assert_eq!(once, twice);
    assert_eq!(read(&twice), Marks { rating: Some(2), pick: Some(-1), label: None, orientation: None });
}

#[test]
fn merge_does_not_shadow_another_binding() {
    // `xmp` is bound to something else; our properties must use another prefix.
    let xml = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/" xmlns:xmp="urn:other"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
      <rdf:Description rdf:about=""><xmp:Thing>keep</xmp:Thing></rdf:Description></rdf:RDF></x:xmpmeta>"#;
    let out = merge(Some(xml), &upd(3, 0, None)).unwrap();
    assert_eq!(read(&out).rating, Some(3));
    assert!(out.contains("<xmp:Thing>keep</xmp:Thing>"));
    assert!(out.contains("xmlns:xmp_=\"http://ns.adobe.com/xap/1.0/\""), "{out}");
}

#[test]
fn merge_into_rdf_without_description() {
    let xml = r#"<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"></rdf:RDF></x:xmpmeta>"#;
    let out = merge(Some(xml), &upd(1, 0, Some("Green"))).unwrap();
    assert_eq!(read(&out), Marks { rating: Some(1), pick: Some(0), label: Some("Green".into()), orientation: None });
}

#[test]
fn new_packet_round_trips_and_escapes() {
    let p = new_packet(&upd(4, -1, Some("a\"<&b")));
    assert_eq!(read(&p), Marks { rating: Some(4), pick: Some(-1), label: Some("a\"<&b".into()), orientation: None });
    assert_eq!(merge(None, &upd(4, -1, Some("a\"<&b"))).unwrap(), p);
}

#[test]
fn refuses_non_xmp_and_garbage() {
    assert!(matches!(merge(Some("<html><body/></html>"), &upd(1, 0, None)), Err(Error::NotXmp)));
    assert!(merge(Some("<rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'><a></b>"), &upd(1, 0, None)).is_err());
    assert_eq!(read("\0\0garbage<<<"), Marks::default());
    let huge = "a".repeat(MAX_PACKET + 1);
    assert!(matches!(merge(Some(&huge), &upd(1, 0, None)), Err(Error::TooLarge)));
}

#[test]
fn ratings_are_clamped() {
    let xml = |r: &str| format!(r#"<rdf:Description xmlns:rdf="{NS_RDF}" xmlns:xmp="{NS_XMP}" xmp:Rating="{r}"/>"#);
    assert_eq!(read(&xml("9")).rating, Some(5));
    assert_eq!(read(&xml("2.6")).rating, Some(3));
    assert_eq!(read(&xml("x")).rating, None);
}

#[test]
fn labels_follow_the_language() {
    assert_eq!(label_text("red", LabelLang::of_tag("zh-CN")), Some("红色"));
    assert_eq!(label_text("red", LabelLang::of_tag("zh-TW")), Some("紅色"));
    assert_eq!(label_text("red", LabelLang::of_tag("en")), Some("Red"));
    assert_eq!(label_text("red", LabelLang::of_tag("fr")), Some("Red"));
    assert_eq!(label_text("pink", LabelLang::Simplified), None);
}

#[test]
fn labels_map_both_ways() {
    for (id, text) in LABELS {
        assert_eq!(label_id(text), Some(id));
        assert_eq!(label_text(id, LabelLang::English), Some(text));
        for lang in [LabelLang::Simplified, LabelLang::Traditional] {
            assert_eq!(label_id(label_text(id, lang).unwrap()), Some(id));
        }
    }
    assert_eq!(label_id("紅色"), Some("red"));
    assert_eq!(label_id(" GREEN "), Some("green"));
    assert_eq!(label_id("Second"), None);
}

fn tiny_jpeg(extra: &[u8]) -> Vec<u8> {
    // SOI, APP0 (JFIF), [extra], SOS with 2 bytes of "scan data", EOI.
    let mut j = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x06, b'J', b'F', b'I', b'F'];
    j.extend_from_slice(extra);
    j.extend_from_slice(&[0xFF, 0xDA, 0x00, 0x02, 0x12, 0x34, 0xFF, 0xD9]);
    j
}

#[test]
fn jpeg_insert_then_replace() {
    let j = tiny_jpeg(&[]);
    assert_eq!(jpeg_xmp_packet(&mut std::io::Cursor::new(&j)).unwrap(), None);

    let p1 = new_packet(&upd(2, 0, None));
    let j1 = embed_in_jpeg(&j, &p1).unwrap();
    assert_eq!(&j1[..10], &j[..10], "inserted after APP0");
    assert_eq!(jpeg_xmp_packet(&mut std::io::Cursor::new(&j1)).unwrap().as_deref(), Some(p1.as_str()));

    let p2 = merge(Some(&p1), &upd(5, 1, Some("Blue"))).unwrap();
    let j2 = embed_in_jpeg(&j1, &p2).unwrap();
    assert_eq!(read(&jpeg_xmp_packet(&mut std::io::Cursor::new(&j2)).unwrap().unwrap()).rating, Some(5));
    assert_eq!(j2.len(), j.len() + 4 + 29 + p2.len());
    assert!(j2.ends_with(&[0xFF, 0xDA, 0x00, 0x02, 0x12, 0x34, 0xFF, 0xD9]), "scan data untouched");
}

#[test]
fn jpeg_rejects_bad_input() {
    assert!(embed_in_jpeg(b"not a jpeg", "x").is_err());
    assert!(embed_in_jpeg(&[0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF], "x").is_err(), "segment past end");
    assert!(embed_in_jpeg(&[0xFF, 0xD8, 0xFF, 0xE1, 0x00, 0x01], "x").is_err(), "length < 2");
    assert!(embed_in_jpeg(&tiny_jpeg(&[]), &"x".repeat(MAX_JPEG_PACKET + 1)).is_err());
    let mut fills = vec![0xFF, 0xD8];
    fills.extend(std::iter::repeat_n(0xFF, 10_000));
    assert!(embed_in_jpeg(&fills, "x").is_err(), "fill bytes are bounded");
}

/// `rating: None` writes no `xmp:Rating`: the packet still reads as "never rated"
/// (Birdsville then shows SuperPicky's rating), unlike an explicit 0.
#[test]
fn absent_rating_is_not_written() {
    let none = Update { rating: None, pick: 0, label: Some("Red".into()), orientation: None };
    let fresh = new_packet(&none);
    assert!(!fresh.contains("Rating"), "{fresh}");
    assert_eq!(read(&fresh), Marks { rating: None, pick: Some(0), label: Some("Red".into()), orientation: None });

    // SuperPicky-style sidecar with a label and no rating: merging keeps it unrated.
    let sp = "<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\
<rdf:Description rdf:about='' xmlns:xmp='http://ns.adobe.com/xap/1.0/' xmlns:dc='http://purl.org/dc/elements/1.1/'>\
<xmp:Label>红色</xmp:Label><dc:title><rdf:Alt><rdf:li xml:lang='x-default'>澳洲灰隼</rdf:li></rdf:Alt></dc:title>\
</rdf:Description></rdf:RDF></x:xmpmeta>";
    let merged = merge(Some(sp), &Update { rating: None, pick: 1, label: Some("Green".into()), orientation: None }).unwrap();
    assert_eq!(read(&merged).rating, None);
    assert_eq!(read(&merged).pick, Some(1));
    assert!(merged.contains("澳洲灰隼"), "other metadata kept");

    // An explicit 0 is written and reads back as 0, not as absent.
    let zero = merge(Some(sp), &upd(0, 0, None)).unwrap();
    assert_eq!(read(&zero).rating, Some(0));
}

#[test]
fn reads_cdata_in_element_form() {
    let xml = "<x:xmpmeta xmlns:x='adobe:ns:meta/'><rdf:RDF xmlns:rdf='http://www.w3.org/1999/02/22-rdf-syntax-ns#'>\
<rdf:Description rdf:about='' xmlns:xmp='http://ns.adobe.com/xap/1.0/'>\
<xmp:Label><![CDATA[Green]]></xmp:Label>\
<xmp:Rating><![CDATA[5]]></xmp:Rating>\
</rdf:Description></rdf:RDF></x:xmpmeta>";
    let m = read(xml);
    assert_eq!(m.label.as_deref(), Some("Green"));
    assert_eq!(m.rating, Some(5));
}
