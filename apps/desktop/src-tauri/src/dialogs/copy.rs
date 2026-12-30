use crate::locale::Locale;

pub(super) struct OverwriteCopy {
    pub(super) title: &'static str,
    format_body: fn(&str) -> String,
    pub(super) replace_label: &'static str,
    pub(super) cancel_label: &'static str,
}

impl OverwriteCopy {
    pub(super) fn body(&self, file_name: &str) -> String {
        (self.format_body)(file_name)
    }
}

const OVERWRITE_EN: OverwriteCopy = OverwriteCopy {
    title: "Confirm Overwrite",
    format_body: |file_name| format!("\"{file_name}\" already exists. Do you want to replace it?"),
    replace_label: "Replace",
    cancel_label: "Cancel",
};

const OVERWRITE_ZH: OverwriteCopy = OverwriteCopy {
    title: "确认覆盖",
    format_body: |file_name| format!("“{file_name}”已存在。是否要替换它？"),
    replace_label: "替换",
    cancel_label: "取消",
};

const OVERWRITE_JA: OverwriteCopy = OverwriteCopy {
    title: "上書きの確認",
    format_body: |file_name| format!("「{file_name}」はすでに存在します。置き換えますか？"),
    replace_label: "置き換える",
    cancel_label: "キャンセル",
};

const OVERWRITE_KO: OverwriteCopy = OverwriteCopy {
    title: "덮어쓰기 확인",
    format_body: |file_name| format!("\"{file_name}\" 파일이 이미 있습니다. 바꾸시겠습니까?"),
    replace_label: "바꾸기",
    cancel_label: "취소",
};

pub(super) fn overwrite_copy(locale: Locale) -> &'static OverwriteCopy {
    match locale {
        Locale::En => &OVERWRITE_EN,
        Locale::Zh => &OVERWRITE_ZH,
        Locale::Ja => &OVERWRITE_JA,
        Locale::Ko => &OVERWRITE_KO,
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use super::*;

    #[test]
    fn overwrite_copy_returns_localized_strings_for_all_supported_locales() {
        let en = overwrite_copy(Locale::En);
        assert_eq!(en.title, "Confirm Overwrite");
        assert_eq!(
            en.body("roadmap.md"),
            "\"roadmap.md\" already exists. Do you want to replace it?"
        );
        assert_eq!(en.replace_label, "Replace");
        assert_eq!(en.cancel_label, "Cancel");

        let zh = overwrite_copy(Locale::Zh);
        assert_eq!(zh.title, "确认覆盖");
        assert_eq!(zh.body("roadmap.md"), "“roadmap.md”已存在。是否要替换它？");
        assert_eq!(zh.replace_label, "替换");
        assert_eq!(zh.cancel_label, "取消");

        let ja = overwrite_copy(Locale::Ja);
        assert_eq!(ja.title, "上書きの確認");
        assert_eq!(
            ja.body("roadmap.md"),
            "「roadmap.md」はすでに存在します。置き換えますか？"
        );
        assert_eq!(ja.replace_label, "置き換える");
        assert_eq!(ja.cancel_label, "キャンセル");

        let ko = overwrite_copy(Locale::Ko);
        assert_eq!(ko.title, "덮어쓰기 확인");
        assert_eq!(
            ko.body("roadmap.md"),
            "\"roadmap.md\" 파일이 이미 있습니다. 바꾸시겠습니까?"
        );
        assert_eq!(ko.replace_label, "바꾸기");
        assert_eq!(ko.cancel_label, "취소");

        let titles: HashSet<&str> = [en.title, zh.title, ja.title, ko.title]
            .into_iter()
            .collect();
        let replace_labels: HashSet<&str> = [
            en.replace_label,
            zh.replace_label,
            ja.replace_label,
            ko.replace_label,
        ]
        .into_iter()
        .collect();
        let cancel_labels: HashSet<&str> = [
            en.cancel_label,
            zh.cancel_label,
            ja.cancel_label,
            ko.cancel_label,
        ]
        .into_iter()
        .collect();
        assert_eq!(titles.len(), 4);
        assert_eq!(replace_labels.len(), 4);
        assert_eq!(cancel_labels.len(), 4);
    }
}
