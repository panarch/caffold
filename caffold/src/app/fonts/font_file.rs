use ttf_parser::{Face, Language, Tag, name_id};

use super::{FaceWeight, FileFormat};

/// What an uploaded file says about itself.
#[derive(Debug, PartialEq)]
pub(super) struct FontFacts {
    pub(super) name: String,
    pub(super) format: FileFormat,
    pub(super) weight: FaceWeight,
    pub(super) italic: bool,
    pub(super) monospaced: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum UnreadableFont {
    NotAFont,
    WebFont,
    Collection,
}

/// Reads one TrueType or OpenType font. The format comes from the file's
/// first bytes, never from its name.
pub(super) fn inspect(bytes: &[u8]) -> Result<FontFacts, UnreadableFont> {
    let format = match bytes.get(..4) {
        Some([0, 1, 0, 0] | b"true") => FileFormat::Truetype,
        Some(b"OTTO") => FileFormat::Opentype,
        Some(b"ttcf") => return Err(UnreadableFont::Collection),
        Some(b"wOFF" | b"wOF2") => return Err(UnreadableFont::WebFont),
        _ => return Err(UnreadableFont::NotAFont),
    };

    let face = Face::parse(bytes, 0).map_err(|_| UnreadableFont::NotAFont)?;
    let name = family_name(&face).ok_or(UnreadableFont::NotAFont)?;
    let weight = face
        .variation_axes()
        .into_iter()
        .find(|axis| axis.tag == Tag::from_bytes(b"wght"))
        .map_or(
            FaceWeight::Fixed {
                weight: face.weight().to_number(),
            },
            |axis| FaceWeight::Range {
                min: axis.min_value.round() as u16,
                max: axis.max_value.round() as u16,
            },
        );
    Ok(FontFacts {
        name,
        format,
        weight,
        italic: face.is_italic() || face.is_oblique(),
        monospaced: monospaced(&face),
    })
}

/// The typographic family name, or the legacy family name, in English when
/// the font carries one.
fn family_name(face: &Face) -> Option<String> {
    for id in [name_id::TYPOGRAPHIC_FAMILY, name_id::FAMILY] {
        let names: Vec<_> = face
            .names()
            .into_iter()
            .filter(|name| name.name_id == id && name.is_unicode())
            .collect();
        let english = names
            .iter()
            .find(|name| name.language() == Language::English_UnitedStates);
        if let Some(name) = english
            .into_iter()
            .chain(&names)
            .find_map(|name| name.to_string())
            .map(|name| name.trim().to_string())
            .filter(|name| !name.is_empty())
        {
            return Some(name);
        }
    }
    None
}

/// Whether letters of very different widths take the same advance. A font
/// missing any of them cannot set code in columns.
fn monospaced(face: &Face) -> bool {
    let mut advances = "iImMW0. ".chars().map(|character| {
        face.glyph_index(character)
            .and_then(|glyph| face.glyph_hor_advance(glyph))
    });
    let Some(Some(first)) = advances.next() else {
        return false;
    };
    first > 0 && advances.all(|advance| advance == Some(first))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn facts(name: &str, format: FileFormat, weight: FaceWeight, monospaced: bool) -> FontFacts {
        FontFacts {
            name: name.to_string(),
            format,
            weight,
            italic: false,
            monospaced,
        }
    }

    #[test]
    fn reads_static_faces_of_both_outline_formats() {
        assert_eq!(
            inspect(include_bytes!("fixtures/GeistMono-Regular.ttf")),
            Ok(facts(
                "Geist Mono",
                FileFormat::Truetype,
                FaceWeight::Fixed { weight: 400 },
                true
            ))
        );
        assert_eq!(
            inspect(include_bytes!("fixtures/GeistMono-Bold.otf")),
            Ok(facts(
                "Geist Mono",
                FileFormat::Opentype,
                FaceWeight::Fixed { weight: 700 },
                true
            ))
        );
        assert_eq!(
            inspect(include_bytes!("fixtures/Geist-Regular.ttf")),
            Ok(facts(
                "Geist",
                FileFormat::Truetype,
                FaceWeight::Fixed { weight: 400 },
                false
            ))
        );
    }

    #[test]
    fn reads_a_variable_font_as_its_weight_range() {
        assert_eq!(
            inspect(include_bytes!("fixtures/GeistMono-Variable.ttf")),
            Ok(facts(
                "Geist Mono",
                FileFormat::Truetype,
                FaceWeight::Range { min: 100, max: 900 },
                true
            ))
        );
        assert_eq!(
            inspect(include_bytes!("fixtures/Geist-Variable.ttf")).map(|facts| facts.monospaced),
            Ok(false)
        );
    }

    #[test]
    fn prefers_the_typographic_family_name() {
        let medium = inspect(include_bytes!("fixtures/GeistMono-Medium.ttf")).unwrap();
        assert_eq!(medium.name, "Geist Mono");
        assert_eq!(medium.weight, FaceWeight::Fixed { weight: 500 });
    }

    #[test]
    fn reports_italic_faces() {
        let italic = inspect(include_bytes!("fixtures/GeistMono-Italic.ttf")).unwrap();
        assert!(italic.italic);
    }

    #[test]
    fn names_what_it_cannot_read() {
        assert_eq!(
            inspect(include_bytes!("fixtures/GeistMono.ttc")),
            Err(UnreadableFont::Collection)
        );
        assert_eq!(
            inspect(include_bytes!("fixtures/GeistMono-Regular.woff2")),
            Err(UnreadableFont::WebFont)
        );
        assert_eq!(inspect(b"%PDF-1.7"), Err(UnreadableFont::NotAFont));
        let truncated = &include_bytes!("fixtures/GeistMono-Regular.ttf")[..64];
        assert_eq!(inspect(truncated), Err(UnreadableFont::NotAFont));
    }
}
