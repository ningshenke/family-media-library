use crate::format::{self, Archive};
use ring::digest::{SHA1_FOR_LEGACY_USE_ONLY, digest};
use roxmltree::Node;
use std::collections::{BTreeMap, HashMap, HashSet};

const ENC: &str = "http://www.w3.org/2001/04/xmlenc#";
const OCF: &str = "urn:oasis:names:tc:opendocument:xmlns:container";
const IDPF: &str = "http://www.idpf.org/2008/embedding";
const ADOBE: &str = "http://ns.adobe.com/pdf/enc#RC";

#[derive(Clone, Copy)]
pub enum FontKey {
    Idpf([u8; 20]),
    Adobe([u8; 16]),
}

impl FontKey {
    pub fn restore(self, bytes: &mut [u8]) {
        let (key, limit): (&[u8], usize) = match &self {
            Self::Idpf(key) => (key, 1040),
            Self::Adobe(key) => (key, 1024),
        };
        for (index, byte) in bytes.iter_mut().take(limit).enumerate() {
            *byte ^= key[index % key.len()];
        }
    }
}

fn uuid(value: &str) -> Option<[u8; 16]> {
    let uuid = value
        .get(..9)
        .filter(|prefix| prefix.eq_ignore_ascii_case("urn:uuid:"))
        .map_or(value, |_| &value[9..]);
    if uuid.len() != 36
        || ![8, 13, 18, 23]
            .into_iter()
            .all(|i| uuid.as_bytes()[i] == b'-')
    {
        return None;
    }
    let mut key = [0; 16];
    hex::decode_to_slice(uuid.replace('-', ""), &mut key).ok()?;
    Some(key)
}

fn keys(package: Node) -> (Option<FontKey>, Option<FontKey>) {
    let primary = package.attribute("unique-identifier");
    let mut idpf = None;
    let mut adobe_primary = None;
    let mut alternate = None;
    if let Some(metadata) = format::find(package, "metadata") {
        for id in metadata.children().filter(|n| {
            n.is_element()
                && n.tag_name().name() == "identifier"
                && matches!(
                    n.tag_name().namespace(),
                    None | Some("http://purl.org/dc/elements/1.1/")
                )
        }) {
            let value: String = id
                .descendants()
                .filter(Node::is_text)
                .filter_map(|n| n.text())
                .flat_map(str::chars)
                .filter(|c| !matches!(c, ' ' | '\t' | '\n' | '\r'))
                .collect();
            if value.is_empty() {
                continue;
            }
            let adobe = uuid(&value).map(FontKey::Adobe);
            if alternate.is_none() {
                alternate = adobe;
            }
            if primary.is_some() && primary == id.attribute("id") {
                let mut key = [0; 20];
                key.copy_from_slice(digest(&SHA1_FOR_LEGACY_USE_ONLY, value.as_bytes()).as_ref());
                idpf = Some(FontKey::Idpf(key));
                adobe_primary = adobe;
            }
        }
    }
    (idpf, adobe_primary.or(alternate))
}

// Only a font declared by this package is eligible. All reads stay inside the archive.
pub fn declared(
    zip: &mut Archive,
    package: Node,
    assets: &HashMap<String, &'static str>,
) -> BTreeMap<String, FontKey> {
    let mut fonts = BTreeMap::new();
    let path = "META-INF/encryption.xml";
    if zip.index_for_name(path).is_none() {
        return fonts;
    }
    let Ok(raw) = format::entry(zip, path, &mut (1024 * 1024)) else {
        return fonts;
    };
    let Ok(xml) = format::xml(&raw) else {
        return fonts;
    };
    let root = xml.root_element();
    if !root.has_tag_name((OCF, "encryption")) {
        return fonts;
    }
    let (idpf, adobe) = keys(package);
    let mut seen = HashSet::new();
    for item in root
        .children()
        .filter(|n| n.has_tag_name((ENC, "EncryptedData")))
    {
        let reference = item
            .children()
            .find(|n| n.has_tag_name((ENC, "CipherData")))
            .and_then(|n| {
                n.children()
                    .find(|c| c.has_tag_name((ENC, "CipherReference")))
            });
        let Some(uri) = reference
            .and_then(|n| n.attribute("URI"))
            .filter(|p| !p.contains(['?', '#']))
        else {
            continue;
        };
        let Ok(path) = format::resolve("", uri) else {
            continue;
        };
        if !assets.get(&path).is_some_and(|m| m.starts_with("font/")) {
            continue;
        }
        if !seen.insert(path.clone()) {
            fonts.remove(&path);
            continue;
        }
        let algorithm = item
            .children()
            .find(|n| n.has_tag_name((ENC, "EncryptionMethod")))
            .and_then(|n| n.attribute("Algorithm"));
        if let Some(key) = match algorithm {
            Some(IDPF) => idpf,
            Some(ADOBE) => adobe,
            _ => None,
        } {
            fonts.insert(path, key);
        }
    }
    fonts
}
