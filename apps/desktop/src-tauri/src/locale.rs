pub const LOCALE_TABLE: &[(&str, Locale)] = &[
    ("en", Locale::En),
    ("zh", Locale::Zh),
    ("ja", Locale::Ja),
    ("ko", Locale::Ko),
];

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Locale {
    En,
    Zh,
    Ja,
    Ko,
}

impl Locale {
    pub fn from_code(code: Option<&str>) -> Self {
        let Some(raw) = code else {
            return Self::En;
        };
        let normalized = raw.trim().to_ascii_lowercase();
        if normalized.is_empty() {
            return Self::En;
        }
        LOCALE_TABLE
            .iter()
            .copied()
            .filter(|&(prefix, _)| {
                normalized == prefix
                    || normalized
                        .strip_prefix(prefix)
                        .is_some_and(|rest| rest.starts_with('-'))
            })
            .max_by_key(|&(prefix, _)| prefix.len())
            .map_or(Self::En, |(_, locale)| locale)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn from_code_matches_exact_and_subtag_locales() {
        assert_eq!(Locale::from_code(Some("en")), Locale::En);
        assert_eq!(Locale::from_code(Some("en-GB")), Locale::En);
        assert_eq!(Locale::from_code(Some("zh")), Locale::Zh);
        assert_eq!(Locale::from_code(Some("zh-CN")), Locale::Zh);
        assert_eq!(Locale::from_code(Some("zh-TW")), Locale::Zh);
        assert_eq!(Locale::from_code(Some("zh-Hans-CN")), Locale::Zh);
        assert_eq!(Locale::from_code(Some("ja")), Locale::Ja);
        assert_eq!(Locale::from_code(Some("ja-JP")), Locale::Ja);
        assert_eq!(Locale::from_code(Some("ko")), Locale::Ko);
        assert_eq!(Locale::from_code(Some("ko-KR")), Locale::Ko);
    }

    #[test]
    fn from_code_trims_and_lowercases_input() {
        assert_eq!(Locale::from_code(Some("  ZH-cn  ")), Locale::Zh);
        assert_eq!(Locale::from_code(Some("\tJA-jp\n")), Locale::Ja);
        assert_eq!(Locale::from_code(Some(" KO-KR ")), Locale::Ko);
    }

    #[test]
    fn from_code_falls_back_to_en_for_partial_subtags_and_unknowns() {
        for tag in [
            "jam", "kok", "zha", "zho", "fr", "fr-FR", "und", "", "   ", "-ja",
        ] {
            assert_eq!(
                Locale::from_code(Some(tag)),
                Locale::En,
                "expected English fallback for {tag:?}"
            );
        }
        assert_eq!(Locale::from_code(None), Locale::En);
    }

    #[test]
    fn locale_table_matches_all_variants() {
        let codes: Vec<&str> = LOCALE_TABLE.iter().map(|&(code, _)| code).collect();
        assert_eq!(codes, vec!["en", "zh", "ja", "ko"]);
        for &(code, expected) in LOCALE_TABLE {
            assert_eq!(Locale::from_code(Some(code)), expected);
        }
    }
}
